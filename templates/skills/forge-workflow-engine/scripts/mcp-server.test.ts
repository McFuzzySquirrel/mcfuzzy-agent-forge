import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { handleRpc, repoRootFromArgs, type RpcResponse } from "./mcp-server.ts";
import { tempDir } from "./test-support.ts";

function fixture(t: TestContext): string {
  const repo = tempDir(t, "forge-mcp-");
  mkdirSync(join(repo, "docs"), { recursive: true });
  const manifest = {
    version: "1.0",
    generatedAt: "2026-12-08T00:00:00Z",
    sourceLayout: "features",
    repoRoot: repo,
    harnessRoot: ".agents",
    prdPath: "docs/PRD.md",
    progressPath: "docs/PROGRESS.md",
    auditPath: "docs/EXECUTION-AUDIT.jsonl",
    validationCommands: [],
    approvalGates: { preflight: true, betweenPhases: false },
    warnings: [],
    phases: [
      {
        id: "phase-1",
        dependencies: [],
        completionPolicy: "auto",
        tasks: [
          { id: "t1", title: "One", description: "Do one", dependencies: [], expectedOutputs: ["a.ts"], validationCommands: [], approvalRequired: false, ownerAgent: "agent-a" },
          { id: "t2", title: "Two", description: "Do two", dependencies: ["t1"], expectedOutputs: ["b.ts"], validationCommands: [], approvalRequired: false, ownerAgent: "agent-b" },
        ],
      },
    ],
  };
  writeFileSync(join(repo, "docs", "EXECUTION-MANIFEST.json"), JSON.stringify(manifest));
  const state = {
    runId: "run-1",
    startedAt: "2026-12-08T00:00:00Z",
    lastUpdatedAt: "2026-12-08T00:01:00Z",
    manifestPath: "docs/EXECUTION-MANIFEST.json",
    manifestVersion: "1.0",
    harness: "freehand",
    status: "running",
    currentPhase: "phase-1",
    tasks: {
      t1: { taskId: "t1", status: "complete", attempt: 1, outputFiles: ["a.ts"] },
      t2: { taskId: "t2", status: "pending", attempt: 0, outputFiles: [] },
    },
    phases: {},
    blockers: [],
    auditLog: [],
  };
  writeFileSync(join(repo, "docs", "WORKFLOW-STATE.json"), JSON.stringify(state));
  return repo;
}

function rpc(repo: string, method: string, params?: Record<string, unknown>, id: unknown = 1): RpcResponse {
  return handleRpc({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }, repo)!;
}

test("initialize echoes the client protocol version and advertises tools", (t) => {
  const repo = fixture(t);
  const response = rpc(repo, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test" } });
  const result = response.result as { protocolVersion: string; capabilities: { tools: unknown }; serverInfo: { name: string } };
  assert.equal(result.protocolVersion, "2025-06-18");
  assert.deepEqual(result.capabilities.tools, { listChanged: false });
  assert.equal(result.serverInfo.name, "forge");
});

test("tools/list exposes the read-only forge tools", (t) => {
  const repo = fixture(t);
  const response = rpc(repo, "tools/list");
  const tools = (response.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
  assert.deepEqual(tools, ["forge_status", "forge_next_task", "forge_task", "forge_manifest"]);
});

test("forge_status summarizes state and names the next ready task", (t) => {
  const repo = fixture(t);
  const response = rpc(repo, "tools/call", { name: "forge_status", arguments: {} });
  const payload = response.result as { content: Array<{ text: string }>; isError?: boolean };
  const status = JSON.parse(payload.content[0]!.text) as { status: string; nextTask: string; tasks: Record<string, number> };
  assert.equal(status.status, "running");
  assert.equal(status.nextTask, "t2");
  assert.equal(status.tasks.complete, 1);
  assert.equal(status.tasks.pending, 1);
});

test("forge_next_task returns the dependent task once its prerequisite is complete", (t) => {
  const repo = fixture(t);
  const payload = rpc(repo, "tools/call", { name: "forge_next_task", arguments: {} }).result as { content: Array<{ text: string }> };
  const next = JSON.parse(payload.content[0]!.text) as { id: string; owner: string; phase: string };
  assert.equal(next.id, "t2");
  assert.equal(next.owner, "agent-b");
  assert.equal(next.phase, "phase-1");
});

test("forge_task returns the full contract and errors clearly for unknown IDs", (t) => {
  const repo = fixture(t);
  const found = rpc(repo, "tools/call", { name: "forge_task", arguments: { taskId: "t1" } }).result as { content: Array<{ text: string }> };
  const task = JSON.parse(found.content[0]!.text) as { title: string; description: string };
  assert.equal(task.title, "One");
  assert.equal(task.description, "Do one");

  const missing = rpc(repo, "tools/call", { name: "forge_task", arguments: { taskId: "nope" } }).result as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(missing.isError, true);
  assert.match(missing.content[0]!.text, /Unknown task 'nope'/);
});

test("unknown methods and notifications follow JSON-RPC", (t) => {
  const repo = fixture(t);
  const unknown = rpc(repo, "does/not/exist");
  assert.equal(unknown.error?.code, -32601);
  assert.equal(handleRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, repo), null);
});

test("repoRootFromArgs honors --repo and FORGE_REPO", () => {
  assert.equal(repoRootFromArgs(["--repo", "/tmp/example"]), resolve("/tmp/example"));
  assert.equal(repoRootFromArgs([], { FORGE_REPO: "/tmp/other" }), resolve("/tmp/other"));
  assert.throws(() => repoRootFromArgs(["--repo", "--bad"]), /requires a path/);
});
