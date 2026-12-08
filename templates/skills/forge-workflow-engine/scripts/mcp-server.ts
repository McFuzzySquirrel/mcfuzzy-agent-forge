import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { loadState, statePath } from "./state.ts";
import type { ExecutionManifest, ManifestTask, WorkflowState } from "./types.ts";

/**
 * Read-only MCP tools over the compiled manifest and durable run state. The
 * server never mutates a task: completion, verification, commits, and retries
 * stay with `workflow-engine`, so a single-loop harness can ask "what is next?"
 * and "what does this task require?" without duplicating engine logic.
 */

export const MCP_SERVER_NAME = "forge";
export const MCP_SERVER_VERSION = "1.0.0";
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

interface RpcRequest {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
}

export interface RpcResponse {
  jsonrpc: "2.0";
  id: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpTool[] = [
  {
    name: "forge_status",
    description: "Summarize the current workflow run: status, current phase, task counts, and blockers.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "forge_next_task",
    description: "Return the next ready task (id, title, owner, phase, dependencies, expected outputs).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "forge_task",
    description: "Return one task's full contract from docs/EXECUTION-MANIFEST.json.",
    inputSchema: {
      type: "object",
      properties: { taskId: { type: "string", description: "Task ID from the manifest" } },
      required: ["taskId"],
      additionalProperties: false,
    },
  },
  {
    name: "forge_manifest",
    description: "Summarize the manifest's phases, tasks, and ownership map.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

interface FlatTask {
  phaseId: string;
  phaseIndex: number;
  task: ManifestTask;
}

function readManifest(repoRoot: string): ExecutionManifest {
  const file = join(repoRoot, "docs", "EXECUTION-MANIFEST.json");
  if (!existsSync(file)) throw new Error(`Execution manifest not found at ${file}`);
  return JSON.parse(readFileSync(file, "utf8")) as ExecutionManifest;
}

function flatten(manifest: ExecutionManifest): FlatTask[] {
  return manifest.phases.flatMap((phase, phaseIndex) =>
    (phase.tasks ?? []).map((task) => ({ phaseId: phase.id, phaseIndex, task })));
}

function readState(repoRoot: string): WorkflowState | null {
  return loadState(statePath(repoRoot));
}

function isDone(status: string | undefined): boolean {
  return status === "complete" || status === "skipped";
}

function nextReadyTask(manifest: ExecutionManifest, state: WorkflowState | null): FlatTask | null {
  const done = (taskId: string): boolean => isDone(state?.tasks?.[taskId]?.status);
  const phaseDone = (phaseId: string): boolean => state?.phases?.[phaseId]?.status === "complete";
  for (const entry of flatten(manifest)) {
    const { task, phaseIndex } = entry;
    if (done(task.id)) continue;
    if (task.contract?.kind === "human-review") continue;
    const depsOk = (task.dependencies ?? []).every(done);
    const phaseDepsOk = (manifest.phases[phaseIndex]?.dependencies ?? []).every(phaseDone);
    if (depsOk && phaseDepsOk) return entry;
  }
  return null;
}

function statusSummary(manifest: ExecutionManifest, state: WorkflowState | null): Record<string, unknown> {
  const tasks = state?.tasks ?? {};
  const counts: Record<string, number> = {};
  for (const { task } of flatten(manifest)) {
    const status = tasks[task.id]?.status ?? "pending";
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return {
    runId: state?.runId ?? null,
    status: state?.status ?? "not-started",
    currentPhase: state?.currentPhase ?? null,
    tasks: counts,
    blockers: state?.blockers ?? [],
    nextTask: nextReadyTask(manifest, state)?.task.id ?? null,
  };
}

function taskSummary(entry: FlatTask): Record<string, unknown> {
  const { task, phaseId } = entry;
  return {
    id: task.id,
    title: task.title,
    phase: phaseId,
    owner: task.ownerAgent ?? null,
    dependencies: task.dependencies ?? [],
    expectedOutputs: task.expectedOutputs ?? [],
    validationCommands: task.validationCommands ?? [],
    approvalRequired: task.approvalRequired ?? false,
    contractKind: task.contract?.kind ?? null,
  };
}

function manifestSummary(manifest: ExecutionManifest): Record<string, unknown> {
  return {
    sourceLayout: manifest.sourceLayout ?? null,
    harnessRoot: manifest.harnessRoot ?? null,
    phases: manifest.phases.map((phase, index) => ({
      id: phase.id,
      index,
      dependencies: phase.dependencies ?? [],
      completionPolicy: phase.completionPolicy ?? "auto",
      tasks: (phase.tasks ?? []).map((task) => ({ id: task.id, title: task.title, owner: task.ownerAgent ?? null })),
    })),
    taskCount: flatten(manifest).length,
  };
}

/** Runs one tool and returns its text payload, or throws with a readable message. */
export function callTool(name: string, args: Record<string, unknown>, repoRoot: string): string {
  const manifest = readManifest(repoRoot);
  switch (name) {
    case "forge_status":
      return JSON.stringify(statusSummary(manifest, readState(repoRoot)), null, 2);
    case "forge_next_task": {
      const entry = nextReadyTask(manifest, readState(repoRoot));
      return entry ? JSON.stringify(taskSummary(entry), null, 2) : JSON.stringify({ nextTask: null, message: "No ready task; the run is complete or blocked." }, null, 2);
    }
    case "forge_task": {
      const taskId = typeof args.taskId === "string" ? args.taskId.trim() : "";
      if (!taskId) throw new Error("forge_task requires a taskId.");
      const entry = flatten(manifest).find((candidate) => candidate.task.id === taskId);
      if (!entry) throw new Error(`Unknown task '${taskId}'.`);
      return JSON.stringify({ ...taskSummary(entry), description: entry.task.description, contract: entry.task.contract ?? null }, null, 2);
    }
    case "forge_manifest":
      return JSON.stringify(manifestSummary(manifest), null, 2);
    default:
      throw new Error(`Unknown tool '${name}'. Available: ${MCP_TOOLS.map((tool) => tool.name).join(", ")}.`);
  }
}

function ok(id: unknown, result: unknown): RpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function error(id: unknown, code: number, message: string): RpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** Handles one JSON-RPC request. Notifications (no id) return null and produce no response. */
export function handleRpc(request: RpcRequest, repoRoot: string): RpcResponse | null {
  if (request.id === undefined || request.id === null) return null;
  const id = request.id;
  if (request.jsonrpc !== undefined && request.jsonrpc !== "2.0") return error(id, -32600, "Invalid Request");
  switch (request.method) {
    case "initialize": {
      const requested = typeof request.params?.protocolVersion === "string"
        ? request.params.protocolVersion
        : DEFAULT_PROTOCOL_VERSION;
      return ok(id, {
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: MCP_TOOLS });
    case "tools/call": {
      const name = typeof request.params?.name === "string" ? request.params.name : "";
      const args = request.params?.arguments && typeof request.params.arguments === "object"
        ? request.params.arguments as Record<string, unknown>
        : {};
      try {
        return ok(id, { content: [{ type: "text", text: callTool(name, args, repoRoot) }] });
      } catch (cause) {
        return ok(id, {
          content: [{ type: "text", text: cause instanceof Error ? cause.message : String(cause) }],
          isError: true,
        });
      }
    }
    default:
      return error(id, -32601, `Method not found: ${request.method}`);
  }
}

/** Resolves the repository from `--repo`, `FORGE_REPO`, or the process cwd. */
export function repoRootFromArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): string {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--repo") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new Error("--repo requires a path.");
      return resolve(value);
    }
  }
  return env.FORGE_REPO ? resolve(env.FORGE_REPO) : process.cwd();
}
