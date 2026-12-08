import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { basename, join, resolve } from "node:path";

import { extractModelFlags, runCommand } from "./run.ts";
import { harnessInvocationContext } from "./invocation-log.ts";
import type { HarnessAdapter, HarnessRunContext, SessionResumeStrategy, TaskAttemptRequest, TaskFailureKind, TaskResult, TaskUsage } from "../types.ts";
import { inlinePersona } from "../request.ts";
import { executionPrompt } from "../task-execution.ts";

/**
 * One JSON event line from `freehand -p --json`. Only the fields the adapter
 * reads are typed; Freehand may add event types at any time and unknown events
 * are ignored.
 */
export interface FreehandEvent {
  type?: string;
  /** Session directory name on the opening `session` event. */
  id?: string;
  /** Full session directory path on the closing `result` event. */
  session?: string;
  status?: string;
  summary?: string;
  model?: string;
  usage?: {
    model_calls?: number;
    tool_calls?: number;
    input_tokens?: number;
    cached_tokens?: number;
    cache_write_tokens?: number;
    output_tokens?: number;
    cost_usd?: number;
  };
}

const STDOUT_PREVIEW_CHARS = 500;
const UNTRUSTED_WARNING = /This folder is not trusted/i;

/**
 * Freehand CLI harness adapter.
 *
 * Invokes `freehand -p <prompt> --json` per task. Freehand writes its activity
 * to stderr and one JSON event per line to stdout: a `session` event carrying
 * the new session's directory name, then text/tool events, then a `result`
 * event with the final status, summary, model, and token/cost usage.
 *
 * Session reuse: the engine captures the session name from the first result and
 * resumes it with `--resume <name>`. Session scope `task` (the default) gives
 * every task a fresh, isolated conversation; `phase` reuses one across a phase.
 *
 * Agent selection is not native: Freehand reads `AGENTS.md` and project skills
 * from `.agents/skills/`, but it does not load `.agents/agents/` persona files.
 * The specialist persona is therefore always inlined into the execution file,
 * exactly as the other adapters do for non-native harness roots.
 *
 * The project must be trusted. In a headless run Freehand cannot ask, so an
 * untrusted folder has its `AGENTS.md` and project skills left out; the adapter
 * treats the warning as a configuration failure instead of silently running
 * without the project contract. To trust a repository, open it once with
 * `freehand` and accept the prompt (Freehand records the decision in
 * `~/.freehand/config.json`).
 *
 * Set FREEHAND_BIN to override the binary. Set FREEHAND_EXTRA_FLAGS to inject
 * extra flags (for example `--provider anthropic` or `--effort high`).
 */
export class FreehandAdapter implements HarnessAdapter {
  readonly name = "freehand";
  readonly supportsConcurrency = true;
  readonly supportsSubAgents = false;
  readonly capabilities = ["text", "repository-tools"] as const;
  readonly defaultModel?: string;
  readonly sessionStrategy: SessionResumeStrategy = {
    kind: "capture",
    // `freehand --resume <session>` matches a session directory name (or a
    // unique prefix), so the captured `id` is the right value, not the path.
    resumeFlags: (sessionId) => ["--resume", sessionId],
    captureSessionId: (result) => result.sessionId,
  };

  private readonly bin: string;
  private readonly extraFlags: string[];

  constructor() {
    this.bin = process.env["FREEHAND_BIN"] ?? "freehand";
    const extra = (process.env["FREEHAND_EXTRA_FLAGS"] ?? "").split(/\s+/).filter(Boolean);
    const parsed = extractModelFlags(extra);
    // Provider/effort/API overrides are first-class environment knobs; extra
    // flags remain available for anything else.
    const providerFlags: string[] = [];
    for (const [name, flag] of [
      ["FREEHAND_PROVIDER", "--provider"],
      ["FREEHAND_EFFORT", "--effort"],
      ["FREEHAND_API_BASE", "--api-base"],
      ["FREEHAND_API_KEY_ENV", "--api-key-env"],
    ] as const) {
      const value = process.env[name]?.trim();
      if (value) providerFlags.push(flag, value);
    }
    this.extraFlags = [...providerFlags, ...parsed.flags];
    this.defaultModel = parsed.model;
  }

  /**
   * Fail fast before the first task: Freehand cannot ask for trust in a
   * headless run, so a repository it does not trust would silently omit
   * AGENTS.md and project skills. `freehand doctor` additionally catches a
   * missing credential or broken environment.
   */
  async prepare(context: HarnessRunContext): Promise<void> {
    const home = process.env["FREEHAND_HOME"]?.trim() || join(os.homedir(), ".freehand");
    const configPath = join(home, "config.json");
    let trust: string | undefined;
    if (existsSync(configPath)) {
      try {
        const config = JSON.parse(readFileSync(configPath, "utf8")) as { projects?: Record<string, unknown> };
        const key = freehandProjectKey(context.repoRoot);
        const value = config.projects?.[key];
        trust = value === "trusted" ? "trusted" : value === "untrusted" ? "untrusted" : undefined;
      } catch {
        trust = undefined;
      }
    }
    if (trust !== "trusted") {
      throw new Error(
        "Freehand does not trust this repository, so AGENTS.md and project skills would be omitted. " +
        "Open it once with `freehand` and accept the trust prompt, then retry.",
      );
    }
    const doctor = await runCommand(this.bin, ["doctor"], {
      cwd: context.repoRoot,
      timeoutMs: 20_000,
      maxBufferBytes: 1024 * 1024,
    });
    if (doctor.error || doctor.status !== 0) {
      const detail = (doctor.stderr || doctor.stdout).trim();
      throw new Error(`freehand doctor failed${detail ? `: ${detail}` : ""}`);
    }
  }

  async invoke(request: TaskAttemptRequest): Promise<TaskResult> {
    const start = Date.now();
    const { task, repoRoot } = request;

    // Freehand model IDs are session-model names (see `freehand models`); pass
    // the override through unchanged rather than inventing a provider split.
    const modelFlag = request.effectiveModel ? ["--model", request.effectiveModel] : [];
    // `--session-scope phase` hands the engine a session to reuse.
    const sessionFlag = request.sessionId ? this.sessionStrategy.resumeFlags(request.sessionId) : [];
    const prompt = executionPrompt(request, inlinePersona(request));
    const args = ["-p", prompt, "--json", ...modelFlag, ...sessionFlag, ...this.extraFlags];

    const result = await runCommand(this.bin, args, {
      cwd: repoRoot,
      timeoutMs: request.budget.timeoutMs,
      signal: request.signal,
      maxBufferBytes: 16 * 1024 * 1024,
      invocation: harnessInvocationContext(this.name, request),
      activity: request.logHarnessActivity === true,
    });

    const rawStdout = result.stdout;
    const stderr = result.stderr;
    const events = parseFreehandEvents(rawStdout);
    const sessionEvent = events.find((event) => event.type === "session");
    const resultEvent = [...events].reverse().find((event) => event.type === "result");
    const sessionId = sessionEvent?.id ?? (resultEvent?.session ? basename(resultEvent.session) : undefined);
    const usage = freehandUsage(resultEvent);
    const summary = resultEvent?.summary?.trim();
    // The model's final reply is what other adapters return as stdout and what
    // the no-op / handoff checks read. Fall back to the raw event stream only
    // when the result carried no summary.
    const stdout = summary || rawStdout;

    const failure = (errorMessage: string, failureKind: TaskFailureKind | undefined): TaskResult => ({
      success: false,
      outputFiles: [],
      stdout,
      stderr,
      durationMs: Date.now() - start,
      errorMessage,
      failureKind,
      sessionId,
      usage,
    });

    if (result.error) return failure(result.error, result.failureKind);

    if (UNTRUSTED_WARNING.test(stderr)) {
      return failure(
        "Freehand does not trust this repository, so its AGENTS.md and project skills were left out. " +
        "Open the repository once with `freehand` and accept the trust prompt (or mark the project " +
        "\"trusted\" in ~/.freehand/config.json), then retry.",
        "configuration",
      );
    }

    if (resultEvent && (resultEvent.status === "error" || resultEvent.status === "stopped_usage_limit" ||
        resultEvent.status === "interrupted")) {
      const detail = summary || `${this.bin} reported status ${resultEvent.status}`;
      const kind: TaskFailureKind = resultEvent.status === "stopped_usage_limit" || result.status === 2
        ? "configuration"
        : "retryable";
      return failure(detail, kind);
    }

    if (result.status !== 0) {
      const detail = summary || stderr.trim() || `${this.bin} exited with status ${result.status}`;
      return failure(detail, result.status === 2 ? "configuration" : "retryable");
    }

    if (!resultEvent) {
      // Nonzero exit is handled above, so an exit-0 run without a result event
      // is only suspicious, not failed; the output gate still decides whether
      // the task actually delivered anything.
      const preview = rawStdout.trim().slice(0, STDOUT_PREVIEW_CHARS);
      if (preview && !summary) {
        console.log(`[engine] freehand returned no result event for task ${task.id}; stdout preview: ${preview}`);
      }
    }

    const outputFiles = task.expectedOutputs.filter((path) =>
      existsSync(resolve(repoRoot, path)),
    );

    return {
      success: true,
      outputFiles,
      stdout,
      stderr: "",
      durationMs: Date.now() - start,
      sessionId,
      usage,
    };
  }
}

/** Parses one JSON event per line; non-JSON or malformed lines are ignored. */
export function parseFreehandEvents(stdout: string): FreehandEvent[] {
  const events: FreehandEvent[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const text = line.trim();
    if (!text.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        events.push(parsed as FreehandEvent);
      }
    } catch {
      // A truncated or interleaved line is not a result; keep scanning.
    }
  }
  return events;
}

/** Maps Freehand's result-event usage, or reports "unavailable" when absent. */
export function freehandUsage(resultEvent: FreehandEvent | undefined): TaskUsage {
  const usage = resultEvent?.usage;
  if (!usage) return { source: "unavailable", note: "freehand returned no result usage" };
  const hasTokens = typeof usage.input_tokens === "number" || typeof usage.output_tokens === "number";
  if (!hasTokens && typeof usage.cost_usd !== "number") {
    return { source: "unavailable", note: "freehand reported no token usage" };
  }
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: usage.cached_tokens,
    cacheWriteTokens: usage.cache_write_tokens,
    costUsd: typeof usage.cost_usd === "number" ? usage.cost_usd : undefined,
    source: "harness",
  };
}

/** Freehand's trust key: the git root, else the resolved folder. */
function freehandProjectKey(repoRoot: string): string {
  const resolved = resolve(repoRoot);
  let current = resolved;
  while (true) {
    if (existsSync(resolve(current, ".git"))) return current;
    const parent = resolve(current, "..");
    if (parent === current) return resolved;
    current = parent;
  }
}
