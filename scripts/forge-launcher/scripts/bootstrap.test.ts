import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bootstrap, bootstrapCli, HARNESS_ROOTS } from "./bootstrap.ts";
import { loadAuthoringConfig } from "./authoring-config.ts";
import { expandPath, detectRepoRoot, resolveInputFile } from "./paths.ts";

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "fl-bootstrap-"));
}

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));

/**
 * Runs `bootstrap` through `cli.ts` in a subprocess so the shared `--runner`
 * pre-pass in `main()` is exercised for real. Calling `bootstrapCli` directly
 * skips it, and it is the only thing that carries the flag to the subcommand.
 */
function bootstrapViaCli(target: string, args: string[]): string {
  return execFileSync(process.execPath, ["--import", "tsx", CLI, "bootstrap", target, ...args], {
    encoding: "utf8", timeout: 120_000, env: { ...process.env },
  });
}

test("harness roots map to the right directories", () => {
  assert.equal(HARNESS_ROOTS.agents, ".agents");
  assert.equal(HARNESS_ROOTS.github, ".github");
  assert.equal(HARNESS_ROOTS.claude, ".claude");
  assert.equal(HARNESS_ROOTS.opencode, ".opencode");
});

test("bootstrap copies agents, skills, prompt-playbook, and excludes artifacts", async () => {
  const target = tmpDir();
  fs.mkdirSync(path.join(target, ".git"));
  await bootstrap({ targetDir: target, harness: "agents", force: true, nonInteractive: true });

  assert.ok(fs.existsSync(path.join(target, ".agents", "agents", "project-orchestrator.md")));
  assert.ok(fs.existsSync(path.join(target, ".agents", "skills", "forge-auto-build", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(target, ".agents", "skills", "forge-retire-project", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(target, "docs", "prompt-playbook.md")));
  assert.ok(!fs.existsSync(path.join(target, ".agents", "skills", "forge-workflow-engine", "node_modules")));
  assert.ok(!fs.existsSync(path.join(target, ".agents", "skills", "forge-workflow-engine", "dist")));
  // Maintenance-only tooling stays in the package but is not bootstrapped.
  assert.ok(!fs.existsSync(path.join(target, ".agents", "skills", "forge-skill-review-updater")));
});

test("bootstrap prunes retired forge skills but keeps project-authored ones", async () => {
  const target = tmpDir();
  fs.mkdirSync(path.join(target, ".git"));

  // Simulate a repository bootstrapped by an older version that still has
  // retired / renamed forge skills.
  const retired = path.join(target, ".agents", "skills", "forge-auto-build-prd");
  fs.mkdirSync(retired, { recursive: true });
  fs.writeFileSync(path.join(retired, "SKILL.md"), "retired\n");

  // A project-authored skill must survive the prune.
  const projectSkill = path.join(target, ".agents", "skills", "my-project-skill");
  fs.mkdirSync(projectSkill, { recursive: true });
  fs.writeFileSync(path.join(projectSkill, "SKILL.md"), "mine\n");

  await bootstrap({ targetDir: target, harness: "agents", force: true, nonInteractive: true });

  assert.ok(!fs.existsSync(retired));
  assert.ok(fs.existsSync(path.join(projectSkill, "SKILL.md")));
});

test("bootstrap rewrites .agents/ paths for a non-default harness", async () => {
  const target = tmpDir();
  fs.mkdirSync(path.join(target, ".git"));
  await bootstrap({ targetDir: target, harness: "opencode", force: true, nonInteractive: true });

  const skill = fs.readFileSync(
    path.join(target, ".opencode", "skills", "forge-auto-build", "SKILL.md"),
    "utf8",
  );
  assert.ok(!skill.includes(".agents/"));
  assert.ok(skill.includes(".opencode/"));
  assert.ok(!fs.existsSync(path.join(target, ".agents")));
});

test("bootstrap adds gitignore entries without duplicating existing ones", async () => {
  const target = tmpDir();
  fs.mkdirSync(path.join(target, ".git"));
  fs.writeFileSync(path.join(target, ".gitignore"), "node_modules/\ncustom-output/\ndocs/extraction-results/\n");
  await bootstrap({ targetDir: target, harness: "agents", force: true, nonInteractive: true });

  const gi = fs.readFileSync(path.join(target, ".gitignore"), "utf8");
  const lines = gi.split("\n");
  assert.ok(lines.includes("docs/engine-run.log"));
  assert.ok(lines.includes("docs/extraction-results/"));
  assert.ok(lines.includes("docs/artifacts/"));
  assert.ok(lines.includes("custom-output/"));
  assert.equal(lines.filter((l) => l === "node_modules/").length, 1);
  await bootstrap({ targetDir: target, harness: "agents", force: true, nonInteractive: true });
  assert.equal(fs.readFileSync(path.join(target, ".gitignore"), "utf8"), gi);
});

test("bootstrap writes progress to the repository-local Console log", async () => {
  const target = tmpDir();
  fs.mkdirSync(path.join(target, ".git"));
  await bootstrap({ targetDir: target, harness: "agents", force: true, nonInteractive: true });

  const log = path.join(target, "docs", "engine-run.log");
  assert.ok(fs.existsSync(log));
  assert.match(fs.readFileSync(log, "utf8"), /Bootstrap complete/);
});

test("bootstrap persists the requested authoring runner and leaves it unset otherwise", async () => {
  const chosen = tmpDir();
  fs.mkdirSync(path.join(chosen, ".git"));
  await bootstrap({ targetDir: chosen, harness: "claude", force: true, nonInteractive: true, runner: "claude" });

  const config = path.join(chosen, "docs", "authoring-config.json");
  assert.ok(fs.existsSync(config));
  assert.match(fs.readFileSync(config, "utf8"), /"runner": "claude"/);
  assert.equal(loadAuthoringConfig(chosen).runner, "claude");

  const inherited = tmpDir();
  fs.mkdirSync(path.join(inherited, ".git"));
  await bootstrap({ targetDir: inherited, harness: "claude", force: true, nonInteractive: true });
  assert.ok(!fs.existsSync(path.join(inherited, "docs", "authoring-config.json")));
});

test("bootstrapCli rejects an unknown runner before doing any work", async () => {
  const target = tmpDir();
  fs.mkdirSync(path.join(target, ".git"));

  await assert.rejects(
    () => bootstrapCli([target, "--runner", "gpt"]),
    /Unsupported authoring runner: gpt\. Use copilot, opencode, claude, freehand, or inherit\./,
  );
  assert.ok(!fs.existsSync(path.join(target, ".agents")));
  assert.ok(!fs.existsSync(path.join(target, "docs", "authoring-config.json")));
});

test("the CLI carries --runner through to the bootstrapped repository", () => {
  const chosen = tmpDir();
  fs.mkdirSync(path.join(chosen, ".git"));
  bootstrapViaCli(chosen, ["--harness", "claude", "--runner", "claude", "--force"]);
  assert.match(fs.readFileSync(path.join(chosen, "docs", "authoring-config.json"), "utf8"), /"runner": "claude"/);

  const inherited = tmpDir();
  fs.mkdirSync(path.join(inherited, ".git"));
  bootstrapViaCli(inherited, ["--harness", "claude", "--runner", "inherit", "--force"]);
  const config = path.join(inherited, "docs", "authoring-config.json");
  if (fs.existsSync(config)) assert.equal(JSON.parse(fs.readFileSync(config, "utf8")).runner, undefined);
});

test("a corrupt authoring config warns instead of failing a completed bootstrap", async () => {
  const target = tmpDir();
  fs.mkdirSync(path.join(target, ".git"));
  fs.mkdirSync(path.join(target, "docs"), { recursive: true });
  fs.writeFileSync(path.join(target, "docs", "authoring-config.json"), "{ not json", "utf8");

  const code = await bootstrap({ targetDir: target, harness: "claude", force: true, nonInteractive: true, runner: "claude" });
  assert.equal(code, 0);
  assert.ok(fs.existsSync(path.join(target, ".claude", "agents", "project-orchestrator.md")));

  const log = fs.readFileSync(path.join(target, "docs", "engine-run.log"), "utf8");
  assert.match(log, /Authoring runner 'claude' was not saved/);
  assert.match(log, /docs[\\/]authoring-config\.json/);
  assert.match(log, /Bootstrap complete/);
  assert.equal(fs.readFileSync(path.join(target, "docs", "authoring-config.json"), "utf8"), "{ not json");
});

test("expandPath expands ~, ~/..., $VAR and ${VAR}", () => {
  assert.equal(expandPath("~"), os.homedir());
  assert.equal(expandPath("~/x"), path.join(os.homedir(), "x"));
  process.env.FL_TEST_HOME = "/tmp";
  assert.equal(path.normalize(expandPath("$FL_TEST_HOME/y")), path.normalize(path.join("/tmp", "y")));
  assert.equal(path.normalize(expandPath("${FL_TEST_HOME}/y")), path.normalize(path.join("/tmp", "y")));
  delete process.env.FL_TEST_HOME;
});

test("resolveInputFile reports existing files and explains failures", () => {
  const dir = tmpDir();
  const file = path.join(dir, "a.txt");
  fs.writeFileSync(file, "x");
  assert.equal(resolveInputFile(file).ok, true);
  assert.equal(resolveInputFile(path.join(dir, "missing.txt")).ok, false);
  assert.ok(resolveInputFile(path.join(dir, "missing.txt")).reason.includes("file not found"));
});

test("detectRepoRoot walks up to find .git", () => {
  const dir = tmpDir();
  const nested = path.join(dir, "a", "b", "c");
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(path.join(dir, ".git"));
  assert.equal(detectRepoRoot(nested), dir);
});
