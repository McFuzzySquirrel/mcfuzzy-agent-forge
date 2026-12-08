import assert from "node:assert/strict";
import test, { afterEach, beforeEach, type TestContext } from "node:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { FreehandAdapter, freehandUsage, parseFreehandEvents } from "./freehand-adapter.ts";
import type { AgentDescriptor, ManifestTask, TaskResult } from "../types.ts";
import { prepareTaskRequest } from "../request.ts";
import { makeNodeShim, tempDir } from "../test-support.ts";

const SESSION_EVENT = '{"type":"session","schema":1,"id":"2026-12-08-abc123","path":"/tmp/2026-12-08-abc123","version":"1.0","resumed":false}';
const RESULT_EVENT = '{"type":"result","status":"complete","summary":"Implemented the scanner.","session":"/tmp/2026-12-08-abc123","model":"deepseek-v4-pro","usage":{"model_calls":4,"tool_calls":7,"input_tokens":1200,"cached_tokens":500,"cache_write_tokens":60,"output_tokens":340,"cost_usd":0.02}}';

interface Shim {
  bin: string;
  argsFile: string;
}

function makeShim(t: TestContext): Shim {
  const dir = tempDir(t, "forge-freehand-adapter-");
  const argsFile = join(dir, "args.json");
  const bin = makeNodeShim(dir, "fake-freehand", `
const fs = require("fs");
fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
fs.writeSync(1, process.env.FREEHAND_SHIM_STDOUT ?? ${JSON.stringify(SESSION_EVENT + "\n" + RESULT_EVENT + "\n")});
if (process.env.FREEHAND_SHIM_STDERR) fs.writeSync(2, process.env.FREEHAND_SHIM_STDERR);
process.exit(Number(process.env.FREEHAND_SHIM_EXIT ?? 0));
`,
  );
  return { bin, argsFile };
}

function makeTask(overrides: Partial<ManifestTask> = {}): ManifestTask {
  return {
    id: "t1",
    title: "Build the scanner",
    description: "Implement the recursive scanner.",
    dependencies: [],
    expectedOutputs: ["src/discovery/scanner.ts"],
    validationCommands: [],
    approvalRequired: false,
    sourceLines: [],
    ...overrides,
  };
}

function makeAgent(): AgentDescriptor {
  return {
    name: "discovery-engineer",
    description: "Discovery engineer",
    path: ".agents/agents/discovery-engineer.md",
    expertise: [],
    collaboration: [],
    constraints: ["scan repos read-only"],
    rawBody: "You are a Discovery Engineer.",
  };
}

function makeAdapter(shim: Shim): FreehandAdapter {
  process.env.FREEHAND_BIN = shim.bin;
  return new FreehandAdapter();
}

async function invoke(shim: Shim, root: string, options: { task?: ManifestTask; sessionId?: string } = {}): Promise<TaskResult> {
  const adapter = makeAdapter(shim);
  return adapter.invoke(prepareTaskRequest({
    agent: makeAgent(),
    task: options.task ?? makeTask(),
    repoRoot: root,
    defaultModel: adapter.defaultModel,
    ...(options.sessionId ? { sessionId: options.sessionId } : {}),
  }));
}

function recordedArgs(shim: Shim): string[] {
  return JSON.parse(readFileSync(shim.argsFile, "utf8")) as string[];
}

let savedEnv: NodeJS.ProcessEnv = {};
const originalLog = console.log;
const logged: string[] = [];

beforeEach(() => {
  savedEnv = { ...process.env };
  logged.length = 0;
  console.log = (...parts: unknown[]) => {
    logged.push(parts.map(String).join(" "));
  };
});

afterEach(() => {
  console.log = originalLog;
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

test("runs freehand -p --json and returns the result summary, session, and usage", async (t) => {
  const root = tempDir(t, "forge-freehand-repo-");
  mkdirSync(join(root, "src", "discovery"), { recursive: true });
  writeFileSync(join(root, "src", "discovery", "scanner.ts"), "export const scan = () => [];\n");
  const shim = makeShim(t);
  const result = await invoke(shim, root);

  const args = recordedArgs(shim);
  assert.equal(args[0], "-p");
  assert.ok(args[1]!.includes("execution file"));
  assert.ok(args.includes("--json"));
  assert.equal(result.success, true);
  assert.equal(result.stdout, "Implemented the scanner.");
  assert.equal(result.sessionId, "2026-12-08-abc123");
  assert.deepEqual(result.outputFiles, ["src/discovery/scanner.ts"]);
  assert.deepEqual(result.usage, {
    inputTokens: 1200,
    outputTokens: 340,
    cacheReadTokens: 500,
    cacheWriteTokens: 60,
    costUsd: 0.02,
    source: "harness",
  });
});

test("inlines the specialist persona because Freehand cannot load .agents/agents", async (t) => {
  const root = tempDir(t, "forge-freehand-persona-");
  const shim = makeShim(t);
  await invoke(shim, root);

  const args = recordedArgs(shim);
  const prompt = args[1]!;
  const file = prompt.match(/execution file "([^"]+)"/)?.[1];
  assert.ok(file, prompt);
  const execution = readFileSync(join(root, file), "utf8");
  assert.match(execution, /Specialist Instructions/);
  assert.match(execution, /You are a Discovery Engineer\./);
  assert.match(execution, /scan repos read-only/);
});

test("resumes a phase session with --resume and captures the new session name", async (t) => {
  const root = tempDir(t, "forge-freehand-resume-");
  const shim = makeShim(t);
  const result = await invoke(shim, root, { sessionId: "2026-12-08-phase" });

  const args = recordedArgs(shim);
  assert.equal(args[args.indexOf("--resume") + 1], "2026-12-08-phase");
  assert.equal(result.sessionId, "2026-12-08-abc123");
});

test("treats an untrusted-folder warning as a configuration failure", async (t) => {
  const root = tempDir(t, "forge-freehand-untrusted-");
  const shim = makeShim(t);
  process.env.FREEHAND_SHIM_STDERR = "This folder is not trusted, so its AGENTS.md and project skills are left out. To load them, run `freehand` and accept the trust prompt.";
  const result = await invoke(shim, root);

  assert.equal(result.success, false);
  assert.equal(result.failureKind, "configuration");
  assert.match(result.errorMessage ?? "", /does not trust this repository/i);
});

test("fails a result event with error status", async (t) => {
  const root = tempDir(t, "forge-freehand-error-");
  const shim = makeShim(t);
  process.env.FREEHAND_SHIM_STDOUT = `${SESSION_EVENT}\n{"type":"result","status":"error","summary":"provider rejected the request","session":"/tmp/x"}\n`;
  const result = await invoke(shim, root);

  assert.equal(result.success, false);
  assert.match(result.errorMessage ?? "", /provider rejected the request/);
});

test("fails a nonzero exit with the result summary", async (t) => {
  const root = tempDir(t, "forge-freehand-exit-");
  const shim = makeShim(t);
  process.env.FREEHAND_SHIM_STDOUT = `${SESSION_EVENT}\n{"type":"result","status":"error","summary":"missing credential","session":"/tmp/x"}\n`;
  process.env.FREEHAND_SHIM_EXIT = "2";
  const result = await invoke(shim, root);

  assert.equal(result.success, false);
  assert.equal(result.failureKind, "configuration");
});

test("parses event lines and ignores non-JSON noise", () => {
  const events = parseFreehandEvents(`noise\n${SESSION_EVENT}\nnot json\n${RESULT_EVENT}\n`);
  assert.equal(events.length, 2);
  assert.equal(events[0]?.type, "session");
  assert.equal(events[1]?.type, "result");
});

test("reports usage unavailable when the result event omits it", () => {
  assert.equal(freehandUsage({ type: "result", status: "complete", summary: "ok" }).source, "unavailable");
});

test("declares that it cannot delegate to sub-agents", () => {
  process.env.FREEHAND_BIN = "freehand";
  assert.equal(new FreehandAdapter().supportsSubAgents, false);
});

function writeTrustedHome(t: TestContext, repo: string, trust: "trusted" | "untrusted" | undefined): void {
  const home = tempDir(t, "forge-freehand-home-");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "config.json"), JSON.stringify({ projects: trust ? { [repo]: trust } : {} }));
  process.env.FREEHAND_HOME = home;
}

test("prepare fails closed when the repository is not trusted", async (t) => {
  const root = tempDir(t, "forge-freehand-prepare-");
  const shim = makeShim(t);
  writeTrustedHome(t, root, undefined);
  await assert.rejects(() => makeAdapter(shim).prepare({ repoRoot: root, runId: "r1" }), /does not trust this repository/);
});

test("prepare passes for a trusted repository whose doctor succeeds", async (t) => {
  const root = tempDir(t, "forge-freehand-prepare-");
  const shim = makeShim(t);
  writeTrustedHome(t, root, "trusted");
  await makeAdapter(shim).prepare({ repoRoot: root, runId: "r1" });
  assert.deepEqual(recordedArgs(shim), ["doctor"]);
});

test("prepare fails when freehand doctor exits non-zero", async (t) => {
  const root = tempDir(t, "forge-freehand-prepare-");
  const shim = makeShim(t);
  writeTrustedHome(t, root, "trusted");
  process.env.FREEHAND_SHIM_STDERR = "credentials missing";
  process.env.FREEHAND_SHIM_EXIT = "1";
  await assert.rejects(() => makeAdapter(shim).prepare({ repoRoot: root, runId: "r1" }), /freehand doctor failed/);
});
