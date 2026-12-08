#!/usr/bin/env node
import path from "node:path";
import { bootstrapCli } from "./bootstrap.ts";
import { consoleCli } from "./console/cli.ts";
import { engineRunCli } from "./engine-run.ts";
import { fail } from "./format.ts";
import { continueFeatureIncrement, runCompileManifest, runDraftExistingPrd, runDraftPrd, runDraftTeam, runDraftSkills, runFeaturePrd, runGo, runLauncher, runNext, runRederive, runResume } from "./launcher.ts";
import { runRetire } from "./retire.ts";
import { REDERIVE_STEPS, type RederiveStepId } from "./rederive-state.ts";
import { AUTHORING_STAGES, isRunnerChoice, loadAuthoringConfig, saveAuthoringConfig, type AuthoringModels, type AuthoringOptions, type AuthoringRunnerChoice } from "./authoring-config.ts";
import { readAuthoringInventory, refreshAuthoringInventory } from "./authoring-inventory.ts";
import { detectRepoRoot } from "./paths.ts";
import { PromptCancelled, prompts } from "./prompts.ts";
import { checkForUpdate, printUpdateNotice } from "./update-check.ts";

const USAGE = `forge-launcher - One command from zero to auto-build

Start here:
  forge-launcher go                     # drive a repo or empty dir to its next checkpoint
  forge-launcher go --harness freehand  # Freehand authoring + execution profile
  forge-launcher console                # local web UI
  /forge                                # in an agent session (after bootstrap)

Usage:
  forge-launcher [options]
  forge-launcher help
  forge-launcher bootstrap [TARGET_DIR] [--harness agents|freehand|github|claude|opencode] [--force] [--init-git]
                           [--runner copilot|opencode|claude|freehand|inherit]
  forge-launcher console [--repo <path>] [--port <n>] [--external-origin <https-origin>] [--no-open]
  forge-launcher engine-run [--repo <path>] [--harness <h>] [--granularity <fine|coarse>]
                            [--concurrency <n>] [--task-timeout-ms <ms>] [--max-retries <n>]
                            [--retry-delay-ms <ms>] [--heartbeat-ms <ms>] [--yes] [--dry-run]
                            [--viz [--viz-port <n>]] [--no-open]
                            [--allow-noop] [--run-validation]
                            [--log-harness-activity|--no-log-harness-activity]
                            [--auto-commit|--no-auto-commit] [--commit-message-template <tmpl>]
                            [--execution-mode <auto|manual>] [--selection-scope <single|range|list>]
                            [--selected-tasks <id,id,...>] [--stop] [--pause]
                            # harness: opencode | copilot | claude | freehand | openai | stub
  forge-launcher resume [--repo <path>] [--non-interactive] [--dry-run]
  forge-launcher next [--repo <path>] [--json]
  forge-launcher go [--repo <path>] [--harness <agents|freehand|github|claude|opencode>]
                     [--non-interactive] [--dry-run] [--grill]
  forge-launcher draft-prd [--repo <path>]      # reports the interactive PRD handoff (ADR-060)
  forge-launcher draft-existing-prd [--repo <path>] # reports the interactive PRD handoff
  forge-launcher draft-team [--repo <path>]     # headless: PRD → agent team
  forge-launcher draft-skills [--repo <path>]   # headless: skill candidates → project skills
  forge-launcher authoring-config [--repo <path>] [--prd-model <id|inherit>] [--team-model <id|inherit>] [--skills-model <id|inherit>]
                                  [--runner <copilot|opencode|claude|freehand|inherit>]
  forge-launcher authoring-models [--repo <path>] [--runner copilot|opencode|claude|freehand] [--refresh]
  forge-launcher feature-prd [--repo <path>] [--prompt <text>] # author in docs/features/
  forge-launcher feature-increment [--repo <path>] [--prompt <text>] [--run] # author, update team, compile, optionally run
  forge-launcher feature-increment-continue [--repo <path>] # update team and compile after interactive feature authoring
  forge-launcher compile-manifest [--repo <path>]  # headless: team → execution manifest
  forge-launcher rederive [--repo <path>] [--from team|skills|manifest]
                                # headless chain: team → project skills → manifest
  forge-launcher retire [--repo <path>] [--apply] [--archive] [--keep <glob>]...
                        [--allow-dirty] [--commit] [--run-checks]
                        # retire Forge scaffolding, keep a support team

Launcher options:
  --prd-model <id|inherit>     Select the PRD authoring model.
  --team-model <id|inherit>    Select the team authoring model.
  --skills-model <id|inherit>  Select the skills authoring model.
  --runner <copilot|opencode|claude|freehand|inherit>
                      Select the authoring runner (inherit uses the harness rule).
  --non-interactive   Skip all interactive prompts (requires env vars; see docs/forge-launcher.md).
  --headless          Drive the queued skill directly from the terminal via
                      'opencode run --auto', 'claude -p', 'copilot -p --yolo', or
                      'freehand -p' instead of opening a CLI.
                      Stops with a handoff when no PRD exists; the PRD is never
                      authored headlessly (ADR-060).
  --draft             Pre-answer "yes" to the optional auto-draft stages (agent team
                      and project skills). The PRD is always interactive.
  --dry-run           Print commands without executing them.
  --debug             Print the skill-run log tail after headless runs (also FORGE_LAUNCHER_DEBUG=1).
  --no-update-check   Skip the daily npm update check.
  -h, --help          Show this help.

Model and runner flags are saved to docs/authoring-config.json when creating a project.
On draft/feature/resume subcommands they override only that invocation.

Go options:
  --repo <path>        Repository to advance (default: current directory).
  --harness <name>     Bootstrap root. 'freehand' selects .agents and persists the
                       Freehand authoring runner + engine harness.
  --grill              Hand off to /forge-grill-idea before the PRD (optional).
  --non-interactive    Print state and the exact next commands; never executes.
  --dry-run            Print actions without writing.

engine-run control:
  --stop              Stop a running detached engine after the current task
                      (writes docs/engine-control.json + SIGTERMs docs/engine.pid).
  --pause             Pause a running engine after the current task (same, no signal).

engine-run auto-commit:
  --auto-commit       Commit the working tree after each completed task (default: on).
  --no-auto-commit    Disable per-task auto-commit.
  --commit-message-template <tmpl>  Commit message with {taskId}/{taskTitle} placeholders.

engine-run harness activity:
  --log-harness-activity     Stream harness CLI stdout/stderr into docs/engine-run.log as it
                             arrives (default: off). May contain sensitive repository content
                             and increase log volume. Command invocation logging is always on.
  --no-log-harness-activity  Force activity logging off, overriding
                             FORGE_ENGINE_LOG_HARNESS_ACTIVITY and any saved Console setting.

Resume options:
  --repo <path>       Repository to resume (default: current directory).
  --non-interactive   Print current state and the exact next commands to run.
  --dry-run           Print what would run without executing.

Retire options:
  --apply             Perform the retirement (default is a read-only inventory).
  --archive           Move removed paths to .forge-archive/<timestamp>/.
  --keep <glob>       Preserve a matching path. Repeatable.
  --allow-dirty       Proceed with uncommitted changes (default: refuse).
  --commit            Commit the retirement after verification passes.
  --run-checks        Run package.json typecheck, lint, test, and build scripts.

Forge skills run with FORGE_HEADLESS=1 so their headless gate fires
deterministically. Requirements stages (PRD, feature documents, legacy
conversion) are never run headlessly: FORGE_HEADLESS is withheld from them and
they report an interactive handoff instead. Authoring runners are copilot,
opencode, claude, and freehand; set FORGE_RUN_WITH to one, or to stub (plus
FORGE_STUB_NOOP=1) to run the authoring stages offline against canned artifacts.
`;

async function main(): Promise<number> {
  const input = process.argv.slice(2);
  const args: string[] = [];
  const models: AuthoringModels = {};
  let requestedRunner: string | undefined;
  for (let i = 0; i < input.length; i++) {
    const argument = input[i]!;
    if (argument === "--runner") {
      const value = input[++i];
      if (!value || value.startsWith("--")) throw new Error("--runner requires copilot, opencode, claude, freehand, or inherit.");
      // Rejected here so an unusable runner fails before any repo is created.
      const trimmed = value.trim();
      if (trimmed !== "inherit" && !isRunnerChoice(trimmed)) {
        throw new Error(`Unsupported authoring runner: ${value}. Use copilot, opencode, claude, freehand, or inherit.`);
      }
      requestedRunner = value;
      continue;
    }
    const stage = AUTHORING_STAGES.find((name) => argument === `--${name}-model`);
    if (!stage) { args.push(argument); continue; }
    const value = input[++i];
    if (!value || value.startsWith("--")) throw new Error(`${argument} requires a model ID or inherit.`);
    models[stage] = value;
  }
  const authoringOptions: AuthoringOptions = { models, ...(requestedRunner !== undefined ? { runner: requestedRunner } : {}) };

  if (args[0] === "authoring-config" || args[0] === "authoring-models") {
    let repo = detectRepoRoot();
    let refresh = false;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--repo") {
        const value = args[++i];
        if (!value) throw new Error("--repo requires a path.");
        repo = path.resolve(value);
      } else if (args[i] === "--refresh") refresh = true;
      else throw new Error(`Unknown option: ${args[i]}`);
    }
    if (args[0] === "authoring-models") {
      // Per-invocation inventory listing: this axis never inherits.
      if (requestedRunner !== undefined && !isRunnerChoice(requestedRunner)) {
        throw new Error("--runner requires copilot, opencode, or claude.");
      }
      const runner: AuthoringRunnerChoice = (requestedRunner as AuthoringRunnerChoice | undefined) ?? "opencode";
      process.stdout.write(`${JSON.stringify(refresh ? await refreshAuthoringInventory(repo, runner) : readAuthoringInventory(repo), null, 2)}\n`);
    } else {
      const config = loadAuthoringConfig(repo);
      for (const stage of AUTHORING_STAGES) {
        if (models[stage] === "inherit") delete config.models[stage];
        else if (models[stage] !== undefined) config.models[stage] = models[stage];
      }
      if (requestedRunner === "inherit") delete config.runner;
      else if (requestedRunner !== undefined) {
        if (!isRunnerChoice(requestedRunner)) throw new Error("--runner requires copilot, opencode, claude, freehand, or inherit.");
        config.runner = requestedRunner;
      }
      const changed = Object.keys(models).length > 0 || requestedRunner !== undefined;
      process.stdout.write(`${JSON.stringify(changed ? saveAuthoringConfig(repo, config) : config, null, 2)}\n`);
    }
    return 0;
  }

  // `forge-launcher <subcommand> --help` prints the shared command reference.
  if (args.length > 1 && (args[1] === "-h" || args[1] === "--help")) {
    process.stdout.write(USAGE);
    return 0;
  }

  // Subcommands
  if (args[0] === "bootstrap") {
    // `--runner` is consumed by the shared parse above, so hand the bootstrap
    // parser its own copy; without this the flag never reaches `bootstrapCli`.
    const rest = args.slice(1);
    if (requestedRunner !== undefined) rest.push("--runner", requestedRunner);
    return bootstrapCli(rest);
  }
  if (args[0] === "retire") {
    let repo: string | undefined;
    let apply = false;
    let archive = false;
    let allowDirty = false;
    let commit = false;
    let runChecks = false;
    let dryRun = false;
    const keep: string[] = [];
    const rest = args.slice(1);
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a === "--repo") {
        repo = rest[++i];
        if (!repo || repo.startsWith("--")) throw new Error("--repo requires a path.");
      } else if (a === "--apply") apply = true;
      else if (a === "--archive") archive = true;
      else if (a === "--allow-dirty") allowDirty = true;
      else if (a === "--commit") commit = true;
      else if (a === "--run-checks") runChecks = true;
      else if (a === "--dry-run") dryRun = true;
      else if (a === "--keep") {
        const value = rest[++i];
        if (!value || value.startsWith("--")) throw new Error("--keep requires a glob.");
        keep.push(value);
      } else if (a === "-h" || a === "--help") {
        process.stdout.write(USAGE);
        return 0;
      } else {
        fail(`Unknown option: ${a}`);
        process.stdout.write("\n" + USAGE);
        return 1;
      }
    }
    if (apply && dryRun) throw new Error("--apply and --dry-run are mutually exclusive.");
    return runRetire({
      repo: repo ? path.resolve(repo) : undefined,
      apply,
      archive,
      keep,
      allowDirty,
      commit,
      runChecks,
      dryRun,
      runner: authoringOptions.runner,
    });
  }
  if (args[0] === "console") return consoleCli(args.slice(1));
  if (args[0] === "engine-run") return engineRunCli(args.slice(1));
  if (args[0] === "draft-prd" || args[0] === "draft-existing-prd" || args[0] === "draft-team" || args[0] === "draft-skills" || args[0] === "compile-manifest" || args[0] === "rederive" || args[0] === "feature-prd" || args[0] === "feature-increment" || args[0] === "feature-increment-continue") {
    let repo: string | undefined;
    let featurePrompt: string | undefined;
    let runIncrement = false;
    let dryRun = false;
    let rederiveFrom: RederiveStepId | undefined;
    const rest = args.slice(1);
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a === "--repo") {
        repo = rest[++i];
        if (!repo || repo.startsWith("--")) throw new Error("--repo requires a path.");
      }
      else if (a === "--prompt") {
        featurePrompt = rest[++i];
        if (!featurePrompt || featurePrompt.startsWith("--")) throw new Error("--prompt requires text.");
      }
      else if (a === "--from") {
        const value = rest[++i];
        if (!value || !REDERIVE_STEPS.includes(value as RederiveStepId)) {
          throw new Error(`--from must be one of: ${REDERIVE_STEPS.join(", ")}.`);
        }
        rederiveFrom = value as RederiveStepId;
      }
      else if (a === "--run") runIncrement = true;
      else if (a === "--dry-run") dryRun = true;
      else if (a === "--non-interactive") { /* Authoring subcommands are already headless. */ }
      else if (a === "-h" || a === "--help") { process.stdout.write(USAGE); return 0; }
      else {
        fail(`Unknown option: ${a}`);
        process.stdout.write("\n" + USAGE);
        return 1;
      }
    }
    const repoDir = repo ? path.resolve(repo) : detectRepoRoot();
    const options = { ...authoringOptions, dryRun };
    if (args[0] === "draft-prd") return runDraftPrd(repoDir, options);
    if (args[0] === "draft-existing-prd") return runDraftExistingPrd(repoDir, options);
    if (args[0] === "draft-team") return runDraftTeam(repoDir, false, options);
    if (args[0] === "draft-skills") return runDraftSkills(repoDir, options);
    if (args[0] === "rederive") return runRederive(repoDir, rederiveFrom, options);
    if (args[0] === "feature-prd") return runFeaturePrd(repoDir, featurePrompt, options);
    if (args[0] === "feature-increment") return (await import("./launcher.ts")).runFeatureIncrement(repoDir, featurePrompt, runIncrement, options);
    if (args[0] === "feature-increment-continue") return continueFeatureIncrement(repoDir, options);
    return runCompileManifest(repoDir, options);
  }
  if (args[0] === "next") {
    let repo: string | undefined;
    let json = false;
    const rest = args.slice(1);
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a === "--repo") {
        const value = rest[++i];
        if (!value || value.startsWith("--")) throw new Error("--repo requires a path.");
        repo = value;
      } else if (a === "--json") json = true;
      else if (a === "-h" || a === "--help") { process.stdout.write(USAGE); return 0; }
      else { fail(`Unknown option: ${a}`); process.stdout.write("\n" + USAGE); return 1; }
    }
    return runNext({ repo, json });
  }
  if (args[0] === "go") {
    const opts = { repo: undefined as string | undefined, nonInteractive: false, dryRun: false, grill: false, harness: undefined as "agents" | "github" | "claude" | "opencode" | undefined, engineHarness: undefined as string | undefined };
    const rest = args.slice(1);
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a === "--repo") {
        const value = rest[++i];
        if (!value || value.startsWith("--")) throw new Error("--repo requires a path.");
        opts.repo = value;
      } else if (a === "--non-interactive") {
        opts.nonInteractive = true;
      } else if (a === "--dry-run") {
        opts.dryRun = true;
      } else if (a === "--grill") {
        opts.grill = true;
      } else if (a === "--harness") {
        const value = rest[++i];
        // 'freehand' selects the generic `.agents` root Freehand reads and makes
        // Freehand the engine executor for this project.
        if (value === "freehand") { opts.harness = "agents"; opts.engineHarness = "freehand"; }
        else if (!value || !["agents", "github", "claude", "opencode"].includes(value)) {
          throw new Error("--harness must be one of: agents, freehand, github, claude, opencode.");
        }
        else opts.harness = value as typeof opts.harness;
      } else if (a === "-h" || a === "--help") {
        process.stdout.write(USAGE);
        return 0;
      } else {
        fail(`Unknown option: ${a}`);
        process.stdout.write("\n" + USAGE);
        return 1;
      }
    }
    return runGo({ ...opts, auto: true, ...authoringOptions });
  }
  if (args[0] === "resume") {
    const opts = { repo: undefined as string | undefined, nonInteractive: false, dryRun: false };
    const rest = args.slice(1);
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a === "--repo") opts.repo = rest[++i];
      else if (a === "--non-interactive") opts.nonInteractive = true;
      else if (a === "--dry-run") opts.dryRun = true;
      else if (a === "-h" || a === "--help") { process.stdout.write(USAGE); return 0; }
      else {
        fail(`Unknown option: ${a}`);
        process.stdout.write("\n" + USAGE);
        return 1;
      }
    }
    return runResume({ ...opts, ...authoringOptions });
  }
  if (args[0] === "help" || args[0] === "-h" || args[0] === "--help") {
    process.stdout.write(USAGE);
    return 0;
  }

  const opts = { nonInteractive: false, headless: false, draft: false, dryRun: false, noUpdateCheck: false };
  for (const a of args) {
    switch (a) {
      case "--non-interactive": opts.nonInteractive = true; break;
      case "--headless":
      case "--run": opts.headless = true; break;
      case "--draft": opts.draft = true; break;
      case "--dry-run": opts.dryRun = true; break;
      case "--debug": process.env.FORGE_LAUNCHER_DEBUG = "1"; break;
      case "--no-update-check": opts.noUpdateCheck = true; break;
      default:
        fail(`Unknown option: ${a}`);
        process.stdout.write("\n" + USAGE);
        return 1;
    }
  }

  prompts.nonInteractive = opts.nonInteractive;
  const update = await checkForUpdate({ skip: opts.noUpdateCheck });
  if (update) printUpdateNotice(update);
  return runLauncher({ ...opts, ...authoringOptions });
}

main().then((code) => {
  process.exitCode = code;
}).catch((err: unknown) => {
  if (err instanceof PromptCancelled) {
    process.stdout.write("\nCancelled.\n");
    process.exitCode = 130;
    return;
  }
  fail((err as Error).message);
  process.exitCode = 1;
});
