# How the `forge-workflow-engine` Works - A Deep-Dive Learning Guide

## What we're exploring

MyForge lets you describe a software project as a Product Requirements Document (PRD), decompose it into agents and tasks, and then build it. The *workflow engine* is the piece that takes over once all the planning is done and actually **runs** the build - autonomously, without a human prompting each step. This guide walks through exactly how it does that.

---

## The Big Picture: Three Layers, One Loop

The engine is organised into three cleanly separated layers:

```
┌───────────────────────────────────────────────────────────────────────┐
│  Layer 3 - DAG Engine  (scripts/engine.ts)                            │
│   • Reads the manifest                                                │
│   • Decides what to run next (dependency ordering)                    │
│   • Drives the main while-loop                                        │
├───────────────────────────────────────────────────────────────────────┤
│  Layer 2 - Harness Adapters  (scripts/harness/*.ts)                   │
│   • Translates "invoke this task" into a real call                    │
│   • opencode CLI | copilot CLI | claude CLI | OpenAI API | Stub (dry) │
├───────────────────────────────────────────────────────────────────────┤
│  Layer 1 - State Manager  (scripts/state.ts)                          │
│   • Reads/writes docs/WORKFLOW-STATE.json                             │
│   • Syncs docs/PROGRESS.md (human-readable view)                      │
│   • Appends docs/EXECUTION-AUDIT.jsonl                                │
└───────────────────────────────────────────────────────────────────────┘
```

Each layer has a single job. The DAG engine never touches the filesystem directly - it calls state functions. The harness adapters never mutate state - they return a `TaskResult`. This is a classic *separation of concerns* pattern and it's worth internalising because it's what makes the system replaceable and testable.

---

## Where It Starts: The Execution Manifest

Before the engine can run, `forge-execution-adapter` compiles a file called `docs/EXECUTION-MANIFEST.json`. Think of this as the **build contract**: every phase, every task, every owning agent, every expected output file, and every validation command - structured as machine-readable JSON.

```
EXECUTION-MANIFEST.json (produced by forge-execution-adapter)
│
│  phases: [
│    { id: "1", title: "Setup", dependencies: [], tasks: [
│        { id: "1.1", ownerAgent: "api-engineer", dependencies: [], expectedOutputs: ["src/api.ts"] },
│        { id: "1.2", ownerAgent: "db-engineer",  dependencies: ["1.1"], ... }
│    ]},
│    { id: "2", title: "Tests",  dependencies: ["1"], tasks: [...] }
│  ]
```

Key insight: **the engine never re-reads the PRD**. It only ever looks at the compiled manifest. This is a deliberate firewall - if the PRD changes mid-run, you must re-compile and start a fresh run. This prevents partial builds from running against a stale plan.

Task decomposition is decided at compile time by `forge-execution-adapter`. With the default **fine** granularity, an indented sub-bullet becomes its own task and an oversized bullet is split at sentence boundaries - so the manifest carries many small, chained tasks rather than a few big ones. This is what makes per-task progress visible in `PROGRESS.md`/`WORKFLOW-STATE.json` and keeps individual harness calls short. Recompile with `--granularity coarse` for the legacy one-bullet-per-task behavior (see ADR-022).

---

## Booting Up: `initState`

When you run `npm run workflow-engine -- run` for the first time, the CLI (`cli.ts`) detects the repo root by walking up from `cwd` looking for `.git`, loads the manifest, resolves the harness, and calls `runEngine(opts)`.

Inside `runEngine`, the very first thing that happens is:

```typescript
let state = loadState(opts.statePath)
  ?? initState(manifest, opts.manifestPath, opts.harness.name);
```

`loadState` returns `null` on first run (no state file yet), so `initState` is called. It:
1. Generates a UUID as the `runId`.
2. Iterates every phase and every task in the manifest.
3. Creates a `TaskRecord` entry for each, all set to `status: "pending"`.
4. Writes this to `docs/WORKFLOW-STATE.json`.

Now the engine has a live snapshot of the entire planned build. Every subsequent decision is made by reading that snapshot - not by re-parsing the manifest each time.

---

## The Core Loop: What Runs Next?

The engine's main loop is a `while` that runs until either the workflow is complete, a pause is requested, or a failure stops execution:

```
while (!isComplete && !stopRequested) {
    ready = ownerUniqueReady(nextReadyTasks(manifest, state))
    // A human review with no attestation is held, not dispatched: it stays
    // pending so the wave's other work still runs.
    waiting  = ready.filter(isUnapprovedHumanReview)
    runnable = ready - waiting
    if (runnable is empty && waiting is not empty): pause, naming the reviews
    for each runnable task in the current wave:
        executeTask(task)
    merge task results back into authoritative state
    saveState()
    syncProgressMd()
}
```

That `waiting` split is the non-obvious part. The obvious implementation -
dispatch the review, see it needs approval, pause - is a trap when the review's
dependencies were under-declared in the feature document: the run stops before
the work it reviews exists, and the operator is asked to approve nothing. Because
the compiler only warns about that case, the engine has to be correct without
trusting the manifest, which is why an unapproved review is a *wait* and the run
pauses only once nothing else can proceed. `executeTask` therefore does not
request a pause for an unapproved review at all; the loop owns that decision.

The interesting function here is `nextReadyTasks`. It has to answer: *"given everything that's already finished, what can run right now?"* This is the **DAG resolution** step.

### How `nextReadyTasks` works

```typescript
function nextReadyTasks(manifest, state): FlatTask[] {
  const flat = flattenManifest(manifest);  // all tasks in order
  const ready = [];

  for (const entry of flat) {
    const record = state.tasks[entry.task.id];
    if (!record || record.status !== "pending") continue;  // skip non-pending

    // 1. Check that all phases this task's phase depends on are complete
    const phaseDepsOk = manifest.phases[entry.phaseIndex]?.dependencies.every(
      depPhaseId => depPhase.tasks.every(t => state.tasks[t.id]?.status === "complete")
    );
    if (!phaseDepsOk) continue;

    // 2. Check that all task-level dependencies are complete
    if (!allDepsComplete(entry.task.id, entry.task.dependencies, state)) continue;

    ready.push(entry);
  }
  return ready;
}
```

Three filters determine readiness:

- **Manual scope**: when the run is in manual mode, unselected tasks are ignored entirely.
- **Phase-level**: Phase 2 can't start until every task in Phase 1 (which Phase 2 declares as a dependency) is done (`complete` or `skipped`).
- **Task-level**: Within a phase, task `1.2` won't become ready until `1.1` (its dependency) is done.

This is a simplified but correct DAG walk. Because tasks always move from `pending → running → complete/failed/skipped` and never backwards (except on explicit `replay`), `nextReadyTasks` can be called repeatedly as the loop iterates and will always produce the correct frontier.

> **How are tasks dispatched?** The engine drains its ready frontier in bounded
> **waves**. Each wave computes the ready set, keeps at most one task per owning
> agent (`ownerUniqueReady`), and runs the survivors through a bounded worker pool
> up to `--concurrency`. With the default `--concurrency 1` that pool is
> sequential and the engine behaves exactly as it always has.
>
> Above concurrency `1` each task runs in its own `git worktree` under
> `.forge-sandboxes/`. The harness, the output-verification snapshot, and the
> task's `validationCommands` all operate inside that worktree, so "which files
> did this task change" is answered by the sandbox contents rather than by a
> repository-wide diff that a sibling could have polluted. When the task
> finishes, its files are copied back into the repository and the normal
> per-task auto-commit runs. A parallel run requires a clean working tree and a
> harness that declares `supportsConcurrency`; the engine refuses with the exact
> offending paths otherwise. See [ADR-056](adr/056-parallel-execution-task-sandboxes.md).

---

## Executing a Task

Once a task is ready, `executeTask` takes over:

```
1. Validate the selected `manifest.harnessRoot`, discover the owning agent, and
   fail on missing owners or discovery errors before spawning a process.

2. markTaskStarted() → saves state with status:"running", increments attempt counter

3. for attempt in range(0, maxRetries+1):
  request = prepareTaskRequest(agent, task, projectedContext, budget, attempt,
           previousFailure, previousResultPath)
       result = harness.invoke(request)
       if result.success:
      check outputs and structured report (including blocking unresolved)
      run required manifest validation commands if earlier gates pass
  persist result + gate outcomes; link attemptHistory and audit event
  if all applicable gates pass:
           markTaskComplete(state, outputFiles, stdout)
           saveState() + syncProgressMd() + finish commit bookkeeping
           write audit event: task.complete
           return
      if last attempt or terminal failure kind:
           markTaskFailed(state, errorMessage)
           write audit event: task.failed
           return
       else:
           sleep(retryDelayMs)
           write audit event: task.retrying
```

Structured reports keep blocking `unresolved` requirements separate from optional
`warnings` and `validationLimitations`. An unverified required acceptance check
remains blocking; engine-owned commit work and optional hosted checks do not
belong in `unresolved`. Legacy reports without caveat fields remain compatible.
The engine does not semantically classify notes or prove natural-language criteria.
Only `summary` and `unresolved` are required; a summary list is normalized to a
string. Optional detail fields no longer require boilerplate. Report errors name
the actual invalid field or format instead of always reporting a missing handoff.

Each repository CLI attempt refreshes `docs/artifacts/<task-id>.md` with
current instructions rather than creating a new randomly named request file.
Each settled attempt updates `<task-id>.result.json` and archives a
`<task-id>.<timestamp>.attempt-<number>.result.json` with the
full harness result, parsed handoff when valid and the five gate outcomes. State
retains lightweight `attemptHistory` links to the immutable archives, and audit records
`task.attempt.finished` before another invocation starts. Failed attempts pass
their reason (bounded to 4000 characters) and evidence path to the next request.
Skipped gates are not successful checks. These sensitive local diagnostics share
the execution directory's protections and manual retention policy. See
[Task Contracts](task-contracts.md#completion-and-retry-diagnostics).

The retry loop is the engine's resilience mechanism. If a model call fails transiently - network timeout, rate limit, model error - the task is retried up to `--max-retries` times (default: 2) with a configurable delay (default 5 seconds). Only if all attempts fail does the task enter the `failed` state, which halts the phase.

`TaskResult.failureKind` and persisted `TaskRecord.failureKind` classify failure
outcomes as `retryable`, `configuration`, `exception`, `timeout`, or
`cancelled`. Ordinary returned failures, explicit retryable failures,
timeouts, and verification failures retry up to the configured limit.
Configuration, exception, and cancellation failures are terminal; unexpected
thrown adapter promises are persisted as terminal failures without blind
retries. Cancellation appends a `task.cancelled` audit event. An `AbortSignal`
is an immediate cancellation boundary: the interrupted task remains pending and
the run is persisted as paused for resume. This differs from the graceful CLI
pause/stop path, which allows the in-flight task to finish before persisting
`paused`.

### Owned OpenCode server cleanup

Keep-alive mode owns an `opencode serve` process for the run. Shutdown, startup
failure, and startup cancellation all use the same idempotent cleanup promise.
On Windows, cleanup uses `taskkill /PID <pid> /T /F` before killing any command
wrapper separately, so the server cannot retain an inherited stderr pipe after
its wrapper exits. On POSIX, the server has a dedicated process group; cleanup
sends SIGTERM and escalates to SIGKILL after one second.

Cleanup waits for both termination work and process/stdio closure, with a
five-second deadline. Failure rejects explicitly and releases inherited stderr
handles; it does not claim the process was successfully removed. A startup error
and a cleanup error are preserved together.

*This section described the engine-managed `opencode serve` keep-alive, which
OpenCode v2 retired along with `run --attach`; the engine no longer spawns or
owns a server. See
[ADR-058](adr/058-opencode-v2-project-resolution.md).*

### Heartbeat

A long harness call (e.g. a multi-minute `opencode run`, `copilot -p`, or `claude -p`) is silent, which can look like a hang. While `harness.invoke` is in flight, the engine prints a heartbeat line at a fixed interval:

```
[engine] …still working on task 1.1 (@project-architect, 45s elapsed)
```

The interval defaults to 60 seconds and is controlled with `--heartbeat-ms <ms>` (or `FORGE_ENGINE_HEARTBEAT_MS`); `0` disables it. This only works because the CLI adapters (`opencode`, `copilot`, `claude`) spawn their child process **asynchronously** (`spawn`, not the blocking `spawnSync`) - the event loop stays free for the heartbeat timer to fire. The OpenAI adapter is already async, so it benefits automatically.

### Per-task timeout

Every harness call also runs under a per-task timeout (default **10 minutes**, configurable via `--task-timeout-ms` / `FORGE_ENGINE_TASK_TIMEOUT_MS`). If the call exceeds it, the adapter terminates the owned process tree: POSIX uses a dedicated process group, while Windows uses recursive `taskkill`; the HTTP adapter aborts its request. Cleanup and pipe settlement are bounded, and incomplete cleanup is surfaced as an exception so it cannot be blindly retried. A task can declare its own longer budget with a `timeoutMs` field in the manifest, which overrides the engine-wide default. Because `runCommand` is async, the timeout does not block the heartbeat. See ADR-022.

`runCommand` returns `status: null` whenever it initiates termination for a
timeout, cancellation, or output overflow. This does not depend on whether
Windows `taskkill` completes before or after the child's `close` event; successful
cleanup still waits for both. Failure reasons and classifications remain intact,
and processes that exit without runner-initiated termination retain their real
exit codes, including nonzero codes.

### Harness invocation and activity logging

`runCommand` is the single process-execution seam, so all CLI adapters share one
logging path (`harness/invocation-log.ts`). Before spawning, it emits a
single-line invocation record (timestamp, harness, run ID, task ID, attempt,
working directory, executable, and JSON-escaped argv). It emits a second
"effective" record only when the Windows `.cmd` > Node shim rewrite changes the
executable or argv, so the resolved command is auditable without duplicating
unchanged records.

Activity logging is a separate, opt-in concern. When
`logHarnessActivity` is set on the attempt request (from
`--log-harness-activity` / `FORGE_ENGINE_LOG_HARNESS_ACTIVITY=1`, or the persisted
Console setting), the data handlers feed each stdout/stderr chunk through an
`ActivityLineBuffer` that sanitises control sequences, splits complete lines,
bounds line length and total volume with explicit truncation markers, and redacts
recognized credentials. It is purely additive: the captured buffers used for
structured-result parsing and verification are untouched, and the completion
record reports the same exit status / timeout / cancellation classification the
adapter sees. See ADR-052.

### State is always saved before the next loop iteration

The engine persists state at three important boundaries:

- **Before a harness call** it saves the task as `running`, so dashboards and reconnects see live in-flight work.
- **After each task wave** it saves the merged authoritative state and regenerates `PROGRESS.md`.
- **At the end of the run** it writes the terminal `paused`, `failed`, or `complete` state and syncs progress again.

This means a crash or restart will reset any leftover `running` task back to `pending` and safely pick it up again, while the operator-facing views stay aligned with the last durable checkpoint.

### Auto-commit after each task

Immediately after `saveState` + `syncProgressMd`, the engine runs `git add -A`
and commits the working tree **once per completed task** (see ADR-035). The
commit step stays outside `executeTask`, so the task execution path only proves
work and updates state; git history is written afterwards from the authoritative
merged snapshot. Each commit includes the task's work **and** the engine-owned
files (`docs/WORKFLOW-STATE.json`, `docs/EXECUTION-AUDIT.jsonl`,
`docs/PROGRESS.md`), and records a `task.committed` audit event with the SHA.
Default message: `feat(forge-engine): complete task {taskId} - {taskTitle}`.

Staging excludes `docs/artifacts/` and legacy `docs/task-executions/`, whether
ignored or unignored. The exclusion pathspecs use bracket patterns with explicit
glob descendants (`:(exclude,glob)docs/[a]rtifacts/**` and
`:(exclude,glob)docs/[t]ask-executions/**`). The brackets prevent Git from treating
the ignored directory itself as an explicitly named literal prefix; plain
directory exclusions, even with `/**`, can cause `git add` to exit with code 1.
Pre-staged generated artifacts block auto-commit without being unstaged or
discarded. Staging failures log the last ten lines of captured Git output and
process errors, then skip the commit; Git may already have staged other files
before reporting an error.

Auto-commit is **on by default**; `--no-auto-commit` / `FORGE_ENGINE_AUTO_COMMIT=0`
disables it. A missing `.git`, an empty diff, or a failed commit is skipped or
logged — it never fails a task that already succeeded.

---

## The Harness Abstraction

The `HarnessAdapter` interface is the plugin point of the whole system. Adapters
receive a read-only request rather than mutable workflow state:

```typescript
interface HarnessAdapter {
  readonly name: string;
  readonly supportsConcurrency: boolean;
  capabilities: readonly TaskCapability[];
  readonly defaultModel?: string;
  prepare?(context: HarnessRunContext): Promise<void>;
  invoke(request: TaskAttemptRequest): Promise<TaskResult>;
  cleanup?(context: HarnessRunContext): Promise<void>;
}
```

`supportsConcurrency` describes transport capability. It gates whether the engine
will dispatch more than one task at a time, but it is not sufficient on its own:
repository-level isolation comes from the engine's per-task worktree sandbox, not
from the adapter. `prepare` and `cleanup` are run-scoped hooks. Cleanup runs
in `finally` around both normal runs and replay, including preparation failure,
and must be safe when preparation did not complete or cleanup already ran.

Each adapter translates a `(agent, task)` pair into a real execution call:

### `OpenCodeAdapter`

Shells out to the `opencode` CLI per task:

```
opencode run --model <agent.model> [--agent <name>] "<short execution-file instruction>"

# spawned with cwd set to the task root and PWD set to match, which together
# are how v2 selects the project (it reads `process.env.PWD ?? process.cwd()`)
```

When the owning agent's file lives under the project's `.opencode/agents/`
directory, the adapter passes `--agent <name>` so opencode loads the persona
itself - the session runs under the forge agent rather than the default build
agent - and the persona is not inlined. `opencode run` has no `--system-prompt`
flag, so for other harness roots (`.agents`, `.claude`, `.github`) it falls back
to including the agent body in the repository task's execution file.
Provider-qualified model IDs are passed through unchanged on this path. A short
single-line prompt directs the agent to the execution file, which contains the
validated task instructions and reference paths. Supporting documents are read
on demand. Outputs are verified and then enriched with worktree-diff
attribution so in-place edits are preserved in task state and artifacts.

### `CopilotAdapter`

Shells out to the GitHub Copilot CLI per task:

```
copilot -p "<short execution-file instruction>" [--agent <name>] --yolo
```

When the owning agent's file lives under `.github/agents/`, the adapter can use
the `--agent <name>` flag so Copilot loads the persona natively;
otherwise it includes the persona in the repository task's execution file.
Unlike the old multiline `/agent` directive, the single-line prompt survives
Windows BAT wrappers. The task-ID execution file is refreshed per invocation and
its SHA-256 digest is logged for diagnosis, outside work attribution and
auto-commits. It is not a new source specification or authenticated evidence.
Explicit text-only requests retain inline content. See
[Task Contracts](task-contracts.md#execution-files-and-reference-reading).
`--yolo` auto-approves tool permissions, mirroring the opencode adapter's
`--auto`, and provider prefixes are stripped from model IDs before they are
passed to the Copilot CLI. Select it with `--harness copilot` (or
`FORGE_ENGINE_HARNESS=copilot`).

### `CopilotSdkAdapter` (experimental)

The opt-in `copilot-sdk` adapter starts a spawned Copilot runtime for each
invocation, opens or resumes a session in the task's worktree, and inlines the
specialist into the shared execution file. It supplies skill directories and
automatically approves tool requests. The adapter returns the SDK's final
assistant message to the same engine verification and audit gates as the CLI
adapters. Timeout and cancellation stop the runtime; failed cleanup is
reported as an exception rather than a successful task. Phase-scoped runs
capture and reuse the session ID. SDK usage is currently unavailable.
See [SDK operation and prerequisites](workflow-engine.md#experimental-copilot-sdk).

### `ClaudeAdapter`

Shells out to the Claude Code CLI per task:

```
claude -p "<short execution-file instruction>" --output-format json [--agent <name>] --permission-mode bypassPermissions
```

When the owning agent's file lives under `.claude/agents/`, the adapter passes
`--agent <name>` so the CLI loads the persona natively; for every other harness
root it includes the persona in `docs/artifacts/<task-id>.md` using the shared
execution-file writer. Explicit text-only tasks remain inline. `--permission-mode
bypassPermissions` auto-approves tool calls for the non-interactive run, and
provider prefixes are stripped from model IDs as they are for Copilot. The
`--output-format json` result envelope drives failure classification: a
not-logged-in result, a 4xx API status, an exhausted turn or budget limit, and a
tool denial under bypassPermissions are `configuration` failures the operator
must fix, while 429s, 5xx statuses, and everything else are `retryable`. Select
it with `--harness claude` (or `FORGE_ENGINE_HARNESS=claude`).

Successful envelope `result` text enters the same structured-report and validation
gates as other harnesses. Retry feedback, latest results and immutable attempt
archives use the shared engine paths; envelope success does not bypass the gates.

### `OpenAIAdapter`

The OpenAI adapter is text-only. It rejects legacy tasks and any task requiring
repository tools before making a request. A valid text task sends a
`POST /v1/chat/completions` with:

- System message: the agent's `rawBody` (the content of the `.agent.md` file) plus injected constraints
- User message: the task title, description, expected outputs, and validation commands; contract tasks also carry requirements, acceptance criteria, constraints, bounded source-reference contents, and the required outcome-report format

This enables fully API-driven builds without any local tooling installed, but
only for tasks explicitly requiring `text`.

### Common task request and capabilities

The engine prepares a read-only `TaskAttemptRequest` before each adapter call.
Structured implementation contracts require repository tooling, passing validation,
and an outcome report; human-review contracts never reach a harness and are held
pending by the core loop until the operator attests. See
[task contracts](task-contracts.md).
It contains the agent and task descriptors, effective model, projected context,
repository root, attempt metadata, and budget. Effective model precedence is:

```text
task.model → agent.model → transport default
```

`modelFallback` is metadata only and does not trigger execution fallback.
`ManifestTask.requiredCapabilities` accepts `text` and `repository-tools`.
Omitted or empty values conservatively default to `repository-tools`; declare
`requiredCapabilities: ["text"]` only for genuinely text-only tasks.
Capabilities are checked before transport invocation, so incompatible tasks
make no model or process call.

The OpenCode adapter owns its run-scoped server lifecycle. The engine invokes
`prepare` and `cleanup` with `finally` semantics for run and replay paths:
owned servers are stopped during cleanup, reused owned servers are handled
without duplicate launches, and externally attached servers are never stopped
by the engine.

### `StubAdapter`

Returns a synthetic success for every task without making any real call. The environment variable `STUB_FAIL_TASK_IDS` can be set to a comma-separated list of task IDs that should fail - useful for testing the retry and failure handling logic without a real backend.

### Session reuse across a phase

By default each adapter spawns a **fresh session per task** (ADR-058), so every
task re-derives the repository from scratch. `--session-scope phase` reuses one
conversation per phase instead. The adapter expresses how it resumes a session
via a `SessionResumeStrategy`:

- **deterministic** (OpenCode `--session <id>`, Copilot `--session-id <id>`) — the
  engine generates a UUID once per phase and the adapter threads it into argv.
- **capture** (Claude `--resume <id>`) — the adapter returns the harness-assigned
  `session_id` on the `TaskResult`, and the engine stores it in state for the
  rest of the phase.

Phase scope runs every task under a stable `project-orchestrator` lead (the
`--agent` cannot change mid-session), which delegates to the task's owner as a
sub-agent. It requires `--concurrency 1` because session lookup is project-scoped
and parallel sandboxes are distinct projects. The first task of a new phase also
receives a **phase-boundary handoff** — a digest of the earlier phases' completed
work (per-task `forge-result` summaries and changed files) — so the fresh
conversation at a phase boundary does not lose cross-phase context. See
[ADR-067](adr/067-phase-scoped-session-reuse.md).

The engine is intentionally native to the supported harness adapters. The
execution adapter compiles the manifest before the run; the workflow engine
then owns dispatch, output verification, retries, timeouts, and durable state.
Adding a supported backend requires implementing the `HarnessAdapter` interface
and registering it in `cli.ts`.

---

## Keeping Everything in Sync: State + Progress + Audit

The engine maintains three output files and keeps them in sync across running, wave-complete, and terminal-state checkpoints:

### `docs/WORKFLOW-STATE.json` - the machine's source of truth

Every task has a full record: status, attempt count, start/end timestamps, output files, agent output text, and error message. The engine reads this file to decide what to run next. It also carries the `runId` (a UUID) which ties together all audit events for a single run.

The `blockers` list describes the current run, not historical failures. It is
cleared when a new run starts; manifest reconciliation notices detected by that
run remain visible in the list.

Successful structured completion copies `forge-result.validationLimitations`
onto the task record. A subsequent successful attempt replaces that list or
clears it when no limitations are reported. The field is optional for older
state files; no historical backfill is performed.

### `docs/PROGRESS.md` - the human's source of truth

Regenerated at durable checkpoints during the run. It mirrors what a human operator would want to see: what's done, what's running, what's remaining, any blockers. It also happens to be the same format used by `forge-orchestrate-build`, so both execution modes produce compatible progress files.

The **Validation Gaps** section lists limitations from completed tasks in the
current selection scope, or `None reported`. A nonzero count also appears in
**Current State**, without changing the status vocabulary or completion gates.
The Console separately walks task and prerequisite-phase dependencies to show
each upstream task's limitations once in a dependent human-review dialog.
These reports are not automatically cleared when a reviewer approves the work.

### `docs/EXECUTION-AUDIT.jsonl` - the append-only record

Every state transition is appended as a newline-delimited JSON event. This file is never overwritten - only appended to. It's the full history: `run.started`, `phase.started`, `task.started`, `task.retrying`, `task.complete`, `task.failed`, `task.skipped`, `task.committed`, `context.projected`, `artifact.created`, `run.paused`, `run.failed`, `run.complete`, and reconciliation notes when a new manifest version is adopted. You can replay the entire history of a build from this file.

The sync pattern is:

```
resolve selection / ready frontier
  → markTaskStarted(...) + saveState(...)     persists "running"
  → execute harness call
  → markTaskComplete/Failed/Skipped(...)
  → writeAuditEvent(...)                      appends to EXECUTION-AUDIT.jsonl
  → merge task result into authoritative state
  → saveState(...) + syncProgressMd(...)      durable wave checkpoint
```

Note that state is **immutable**: every `markTask*` function in `state.ts` returns a *new* state object using spread (`{ ...state, tasks: { ...state.tasks, [id]: updated } }`) rather than mutating in place. This means the engine always has a clean snapshot and bugs from accidental mutation are impossible.

---

## Resuming Runs

Because all state lives in files, resumability is essentially free. When `run` is called on a repository that already has `WORKFLOW-STATE.json`:

```typescript
let state = loadState(opts.statePath)    // loads existing state
  ?? initState(manifest, ...);            // only called on first run
```

`nextReadyTasks` will skip over tasks already marked `complete` or `skipped` because they don't have `status === "pending"`. The engine picks up exactly where it left off.

Two extra behaviors matter in the current engine:

- any task left in `running` from a crash or kill is normalized back to `pending` before the loop starts, so the run cannot deadlock on stale in-flight state; and
- manual mode rehydrates the saved task selection from state/config, expands the selection to include transitive dependencies, and treats only that scoped slice as the workflow for completeness and failure checks.

### `replay` for targeted recovery

When a task fails and you've fixed the root cause (maybe the agent prompt needed tweaking, or an external dependency was down), you don't need to restart the whole workflow:

```bash
npm run workflow-engine -- replay P1-T3 --harness opencode
```

`replayTask` persists the reset-to-`pending` intent before preparation. If the
run is already aborted, replay skips preparation and dispatch, finalizes the
paused state and `run.paused` audit event, and retains the pending task for a
later resume. This is surgical recovery without side effects on the rest of
the build.

---

## Failure Propagation

When a task fails after exhausting retries:

1. It's marked `status: "failed"` in state.
2. On the next loop iteration, `hasFailed(state)` returns `true`.
3. The loop logs an error and breaks.
4. The run status becomes `"failed"`.
5. All downstream tasks remain `"pending"` - they are not explicitly failed, they are simply never reached.

This means a `replay` after fixing the root cause will naturally resume by re-running the failed task and then continuing forward through its dependents.

---

## Flow Diagram: Full Lifecycle

```
forge-execution-adapter compile
        │
        ▼
docs/EXECUTION-MANIFEST.json
        │
        ▼
workflow-engine run --harness opencode
        │
        ├─ loadState() / initState()
        ├─ normalize stale running → pending
        ├─ resolve manual selection (optional)
        └─ MAIN LOOP ───────────────────────────────────────────────────────────┐
              │                                                                 │
              ├─ ownerUniqueReady(nextReadyTasks())                             │
              │     check phase deps, task deps, manual scope                   │
              │                                                                 │
              ├─ for each ready task in the wave                                │
              │     markTaskStarted() → save running snapshot                   │
              │     capture worktree baseline                                   │
              │     prepare readonly TaskAttemptRequest                         │
              │     harness.invoke(request)                                     │
              │       ↳ opencode run / copilot -p / claude -p / API             │
              │     verify outputs + enrich changed files                       │
              │     markTaskComplete/Failed/Skipped                             │
              │                                                                 │
              ├─ merge task result(s) back into state                           │
              ├─ saveState() + syncProgressMd()                                 │
              ├─ auto-commit completed task work                                │
              │                                                                 │
              └─────────────────────────────────────────────────────────────────┘
                         │
             ┌───────────┴─────────────────┐
        stop requested?                complete / failed?
             │                                 │
        set "paused"                     write terminal audit
        clear control                    save final state + progress
```

---

## What Makes This Pattern Powerful

Let's step back and name the design decisions that make this interesting as a pattern, not just as a feature:

### 1. Compile once, run anywhere

The manifest is the contract. Once compiled, the engine can run on any machine, in any CI environment, picked up by any process. The execution is completely decoupled from the authoring tool.

### 2. State in files = free resilience

Storing all run state in a JSON file on disk costs almost nothing but gives you crash recovery, cross-machine portability, and auditability for free. No database, no daemon, no network.

### 3. Plugin adapters at the execution boundary

The `HarnessAdapter` interface is placed at exactly the right point - the moment when "intent" becomes "action". Everything before that point (DAG resolution, state management, retry logic) is completely harness-agnostic. This is the [Ports and Adapters (Hexagonal Architecture)](https://en.wikipedia.org/wiki/Hexagonal_architecture_(software)) pattern applied to AI agent orchestration.

### 4. Idempotent operations

`nextReadyTasks` is pure - given the same manifest and state, it always returns the same answer. `saveState` overwrites (not appends) so re-running it is safe. The audit log *does* append, but that's intentional - you want a full history, not deduplication.

### 5. Immutable state objects

Every state transition returns a new object. This makes the flow of state through the engine traceable and eliminates mutation bugs.

---

## Next Possible Steps

### For this system specifically

- **Phase review and approval**: Strict phase completion now verifies required tasks, outputs, and phase validation before dependent work starts. A separate opt-in review could inspect the integrated phase diff and acceptance criteria; human approval must continue to use content-bound evidence rather than an agent verdict.

- **Richer validation loops**: `validationCommands` already exist and can be enforced. The next step would be feeding the failing command output back into a localized repair loop instead of just marking the task failed.

- **Deeper reconciliation-aware execution**: stable task IDs and manifest reconciliation already preserve work across feature increments. The next layer would let the engine reason explicitly about changed-task contracts and recommend reset/replay actions automatically.

- **Console-initiated review workflows**: because the Console, launcher, and engine all now share the same state files, review and recovery actions can become first-class UI workflows without changing the engine contract.

- **Phase branches and pull requests**: isolate a phase on an optional branch and define recovery/merge-conflict behavior before considering automatic PR creation or merging.

### As a pattern for other things

The engine is essentially a **file-backed, resumable task scheduler with pluggable execution backends**. That pattern applies surprisingly broadly:

- **Data pipeline orchestration**: Replace `ManifestTask` with a data transformation step, replace `HarnessAdapter` with a compute backend (local Python, Spark, a cloud function). The DAG engine, state management, and retry logic are reusable as-is.

- **Multi-step deployment workflows**: Model each deployment step (provision infra, deploy service A, run smoke test, deploy service B) as a manifest task with dependencies. The engine gives you resumable deployments with automatic retry and an audit log.

- **Batch job management**: Any scenario where you have N units of work with dependencies, a fallible execution backend, and a need for crash recovery maps onto this architecture.

- **AI agent chains (general)**: The pattern of *manifest → DAG engine → harness adapter → agent* is a reusable template for any multi-agent workflow. The key insight is that the "what to run" (DAG) and "how to run it" (adapter) are independently replaceable - so you can swap in a different model, a different runtime, or a different dependency structure without touching the others.

---

## Key Files at a Glance

| File | Role |
|---|---|
| `templates/skills/forge-workflow-engine/scripts/engine.ts` | Main loop, DAG resolution, retry logic |
| `templates/skills/forge-workflow-engine/scripts/state.ts` | State read/write, PROGRESS.md sync, audit events |
| `templates/skills/forge-workflow-engine/scripts/cli.ts` | CLI entry point: `run`, `status`, `replay`, `pause` |
| `templates/skills/forge-workflow-engine/scripts/harness/opencode-adapter.ts` | Shells out to `opencode run` |
| `templates/skills/forge-workflow-engine/scripts/harness/copilot-adapter.ts` | Shells out to `copilot -p --yolo` |
| `templates/skills/forge-workflow-engine/scripts/harness/copilot-sdk-adapter.ts` | Experimental SDK-backed task sessions |
| `templates/skills/forge-workflow-engine/scripts/harness/claude-adapter.ts` | Shells out to `claude -p --output-format json` |
| `templates/skills/forge-workflow-engine/scripts/harness/openai-adapter.ts` | Calls OpenAI (or compatible) API directly |
| `templates/skills/forge-workflow-engine/scripts/harness/stub-adapter.ts` | Synthetic results for testing |
| `docs/EXECUTION-MANIFEST.json` | Compiled build contract (produced by `forge-execution-adapter`) |
| `docs/WORKFLOW-STATE.json` | Machine-readable live run state |
| `docs/PROGRESS.md` | Human-readable progress (synced after every task) |
| `docs/EXECUTION-AUDIT.jsonl` | Append-only audit trail |

---

## A Mental Model to Remember

> The workflow engine is a **state machine whose states live on disk**. It reads a contract (the manifest), builds a plan (the task graph), and drives each step through a swappable execution backend - persisting every transition so it can always be resumed, replayed, or audited.

The three layers - state, adapter, engine - map directly to three concerns that should always be separated in any similar system: *what happened*, *how to act*, and *what to do next*. Get those three things cleanly separated and the whole system becomes easy to reason about, test, and extend.

---

## Related Reading

- [`templates/skills/forge-workflow-engine/SKILL.md`](../templates/skills/forge-workflow-engine/SKILL.md) - reference documentation and CLI usage
- [`docs/adr/014-dynamic-workflow-orchestration.md`](adr/014-dynamic-workflow-orchestration.md) - the architectural decision that introduced this system
- [`docs/adr/011-forge-execution-adapter.md`](adr/011-forge-execution-adapter.md) - the upstream adapter that produces the manifest
- [`docs/prompt-playbook.md`](prompt-playbook.md) - how to choose between prompt-driven and engine-driven execution modes
