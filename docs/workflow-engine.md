# Workflow Engine

> The autonomous execution layer for MyForge. Reads a compiled `docs/EXECUTION-MANIFEST.json` and drives every task to completion through a pluggable harness - no human prompting between tasks.

---

## Overview

`forge-workflow-engine` is the "dark orchestration" half of MyForge. Where `project-orchestrator` runs *inside* a chat harness as a prompt-driven orchestrator, this engine runs **outside** the chat session as a standalone Node process:

1. Reads `docs/EXECUTION-MANIFEST.json` (the compiled build contract).
2. Builds a task DAG and walks it phase-by-phase, task-by-task.
3. Dispatches each task to a **native harness adapter** (`opencode`, `copilot`, `claude`, `openai`, or `stub`).
4. Persists state after every transition, so a run can be resumed, replayed, or audited at any time.

It can now run in two execution modes:

- **Auto** - execute the full ready workflow.
- **Manual** - execute only a selected task set (plus any transitive
  dependencies the selected tasks require), while leaving the rest of the
  manifest untouched for later runs.

It is the execution alternative to the prompt-driven flows: start it from the terminal with `forge-launcher engine-run`, drive it in-harness with `@workflow-orchestrator`, or select it inside the `forge-auto-build` terminal fast-path with `GO --workflow-engine`.

---

## Prerequisites

- A compiled manifest at `docs/EXECUTION-MANIFEST.json` (produced by `forge-execution-adapter`).
- Agent `.md` files under the harness agents directory (`.opencode/agents/`, `.claude/agents/`, `.github/agents/`, or `.agents/agents/`).
- A configured harness - the `opencode` CLI in `$PATH` (default), `copilot`, the `claude` CLI, an `OPENAI_API_KEY`, or the `stub` adapter for local checks.
- `node >= 18` and `npm` at *build time* (the engine's `node_modules/` is installed on first run, not committed).

If the manifest does not exist yet, compile it first:

```bash
cd <harness-dir>/skills/forge-execution-adapter
npm install
npm run forge-execution-adapter -- compile
```

`compile` requires `docs/PRD.md` + `docs/features/*.md` for every
solution, including a single feature. It
compiles the features in dependency-graph order into feature-tagged phases
(e.g. `BUDGETS-2`). It also runs a team-validation gate (unassigned tasks,
duplicate file owners, orphan agents) and writes
`docs/agent-responsibility-matrix.md` - the engine's pre-run summary prints the
source layout, feature order, and matrix path.

The adapter and engine share one selected harness root. An explicit CLI
selection wins; otherwise `engine-run` prefers the `harnessRoot` recorded in
the compiled manifest before falling back to discovery. Automatic discovery
prefers generated agent files, then Forge tooling agents, then agent
directories, then skills directories. Frontmatter is parsed structurally, and
the selected root is propagated instead of mixing duplicate agent identities
across harnesses.

If the manifest's `harnessRoot` is stale, moved, or no longer contains the
declared owners, update the harness selection and recompile the manifest
explicitly. The engine fails rather than silently switching roots.

---

## Getting started

### Directly (inside the repo)

```bash
cd <harness-dir>/skills/forge-workflow-engine
npm install
npm run workflow-engine -- run --harness opencode --yes
```

### Standalone runner (any terminal, CI, or `nohup`)

```bash
forge-launcher engine-run --repo <repo-dir> --harness opencode --yes
# or the legacy wrapper: ./scripts/forge-engine-run.sh --repo <repo-dir> --harness opencode --yes
```

This installs the adapter and engine dependencies, compiles the manifest if missing, then runs the engine in the foreground. Add `--dry-run` to print the command sequence without executing it.

> **Prefer a browser?** Run monitoring and control from the **Forge Console**
> (`forge-launcher console`) - a local web UI that reads the same `docs/*`
> artifacts and embeds the Forge Board. See
> [docs/forge-console.md](forge-console.md).

### Via `forge-auto-build` (terminal/headless fast-path)

At `forge-auto-build`'s pre-flight gate, type `GO --workflow-engine`. The team is generated, the manifest is compiled, and the engine starts **detached** (log: `docs/engine-run.log`) while `forge-auto-build` polls `docs/WORKFLOW-STATE.json` to completion. To pick up a run later from any terminal, use `forge-launcher resume` or `forge-launcher engine-run`.

For incremental work, add a Feature PRD with `forge-build-feature-prd`, update
the affected team in Feature Increment Mode, and recompile the canonical
manifest. Stable task IDs retain their completed state; new feature tasks are
pending and can be selected for execution. On Linux, `xdg-open` from the
`xdg-utils` package is optional for opening the dashboard automatically; the
engine remains usable without desktop integration.

---

## Output verification gate

A harness call that exits 0 is **not** proof a task did anything. The engine
verifies every successful call before marking the task complete:

- **Expected outputs** - every `task.expectedOutputs` must exist after the call.
  Missing → the attempt fails, retries, then the task is marked `failed`.
- **No-op detection** - tasks with no `expectedOutputs` must show file changes in
  the git working tree (diffed before/after the call) or a substantive response.
  A task that changed nothing and replied only "Ready for the task." is a failed
  attempt, never a completion.
- **Relax** with `--allow-noop` / `FORGE_ENGINE_ALLOW_NOOP=1` (expected-output
  check stays).
- **Validation commands** - `--run-validation` / `FORGE_ENGINE_RUN_VALIDATION=1`
  enables legacy task validation. Structured implementation contracts always
  execute `validationCommands` (cwd = repo root) and require exit 0, regardless
  of these flags. They also require a valid `forge-result` outcome report with
  no unresolved items. See [task contracts](task-contracts.md) for authoring,
  reference limits, migration, and operator-only human-review gates.

For the operator's step-by-step review procedure, evidence checklist, and
approval notes template, see the [Human Review Guide](human-review-guide.md).

The final run summary and `workflow-engine status` flag tasks completed with no
recorded output files, so a hollow "complete" run is visible. The opencode,
copilot and claude harnesses select forge agents with `--agent <name>`
natively when their files live under the harness's agents directory;
`FORGE_ENGINE_NATIVE_AGENT=0` forces the persona fallback on any of them.
For repository tasks, that persona is in the execution file rather than argv.

---

## Auto-commit

After each task completes, the engine commits the working tree — one commit per
task, sequenced on the engine's single writer queue after the task's work is
integrated, so it is safe at any `--concurrency`. This
produces a git history aligned with the manifest's task decomposition: review,
bisect, or roll back any single task's work.

- **Default on.** The engine commits by default. Disable with
  `--no-auto-commit` / `FORGE_ENGINE_AUTO_COMMIT=0` (e.g. when you are
  mid-rebase, or the working tree already has changes you don't want mixed with
  agent output).
- **What is committed.** `git add -A` scoped to the repo root, so the task's
  work and the engine-owned files (`docs/WORKFLOW-STATE.json`,
  `docs/EXECUTION-AUDIT.jsonl`, `docs/PROGRESS.md`) land in the same commit.
- **Commit message.** Default
  `feat(forge-engine): complete task {taskId} - {taskTitle}`; override with
  `--commit-message-template` / `FORGE_ENGINE_COMMIT_MESSAGE_TEMPLATE` using
  `{taskId}` and `{taskTitle}` placeholders.
- **Non-fatal.** No `.git`, an empty diff ("nothing to commit"), or a failed
  commit (e.g. no git identity) is skipped/logged — it never fails the task or
  the run. A `task.committed` audit event records the SHA of each successful
  commit (visible in `docs/EXECUTION-AUDIT.jsonl` and the console Timeline).
- **See also** [ADR-035](adr/035-auto-commit-after-task.md) for the design
  rationale and the deviation from the research plan (default on).

---

## Upgrading the engine in an existing project

The gate (and this fix) lives entirely in the forge skill code - the PRD,
feature documents, generated agent team, and `docs/EXECUTION-MANIFEST.json` do
**not** need to change. To upgrade a project that was bootstrapped with an older
forge, refresh the skills and reset the run state:

```bash
# 1. Get the fixed forge code (e.g. the release/main branch once merged).
git clone -b <branch> https://github.com/McFuzzySquirrel/mcfuzzy-agent-forge.git ~/forge-fixed

# 2. Refresh the forge skills in the existing project. --force overwrites only
#    the forge *template* agents and skills (including this engine); generated
#    agents, PRD, features, and the manifest are untouched.
cd ~/forge-fixed/scripts/forge-launcher
npm install && npm run build
node dist/cli.js bootstrap ~/path/to/project --harness <copilot|opencode|claude|agents> --force

# 3. Reset the old run: a completed WORKFLOW-STATE.json makes the engine a no-op.
cd ~/path/to/project
rm -f docs/WORKFLOW-STATE.json
rm -rf docs/artifacts && rm -f docs/EXECUTION-AUDIT.jsonl   # optional cleanup

# 4. Re-run with the strict output gate (default on).
cd ~/forge-fixed/scripts/forge-launcher
node dist/cli.js engine-run --repo ~/path/to/project --harness <copilot|opencode|claude> --yes
```

A hollow task (no expected outputs produced, no file changes, only trivial
output) is now retried then marked `failed` with a reason instead of being
reported complete. Use `--allow-noop` only if the old lenient behavior is
wanted (the expected-output check still applies).

---

## Harness adapters

The engine is harness-agnostic. Select the backend with `--harness`:

| Adapter | Flag | How it invokes agents |
|---|---|---|
| **OpenCode CLI** (default) | `--harness opencode` | `opencode run --auto [--agent <name>] "<short execution-file instruction>"`, spawned with `cwd` set to the task root |
| **GitHub Copilot CLI** | `--harness copilot` | `copilot -p "<short execution-file instruction>" [--agent <name>] --yolo` |
| **Copilot SDK (experimental)** | `--harness copilot-sdk` | A spawned Copilot runtime session for each task, with the specialist persona in the execution file |
| **Claude Code CLI** | `--harness claude` | `claude -p "<short execution-file instruction>" --output-format json [--agent <name>] --permission-mode bypassPermissions` |
| **OpenAI API** | `--harness openai` | `POST /v1/chat/completions` with the agent `rawBody` as the system prompt |
| **Stub** | `--harness stub` | Returns synthetic success; no real calls (for testing) |

All three CLI adapters select native agents with `--agent`: Copilot from
`.github/agents/`, OpenCode from `.opencode/agents/`, and Claude from
`.claude/agents/`. Other harness roots use the
persona fallback. Repository tasks launch with a short single-line instruction
pointing to `docs/artifacts/<task-id>.md` containing current task details,
prerequisite context and the fallback persona. Reference documents are read on
demand. This avoids Windows command-line limits and multiline batch truncation.
Use a Copilot version supporting `--agent`, or disable native selection with
`FORGE_ENGINE_NATIVE_AGENT=0`.

Execution files are retained local diagnostics, not deliverables. They are
excluded from work attribution and auto-commit; pre-staged execution files stop
auto-commit without discarding the staged work. An attached server needs access
to the same repository files. Explicit text-only requests still carry inline
content; prefer the API for large text requests. See
[execution files and reference reading](task-contracts.md#execution-files-and-reference-reading)
for retention, safety and compatibility limits. All three adapters remain asynchronous
so the engine's heartbeat stays responsive.

Claude retains JSON-envelope failure classification and permission-denial handling.
On success, the envelope's `result` text supplies the `forge-result` report to the
same engine completion gates, attempt archives, and retry feedback as the other
adapters. A successful CLI envelope alone does not mark a structured task complete.

### Experimental Copilot SDK

Select `forge-launcher engine-run --repo <repo> --harness copilot-sdk --yes`
only after reviewing the PRD and manifest. This path automatically approves
tool requests, including commands and file writes. Use only in a repository
and environment you trust: a spawned runtime provides process isolation, **not
a security sandbox**. The SDK path uses the existing task, validation, audit,
retry, and human-review gates; it does not change the default harness.

The SDK requires Node.js `^20.19.0 || >=22.12.0` and a supported native runtime
platform. The pinned SDK includes platform-specific runtime packages; the
launcher installs the engine package during preparation. Authenticate with a
supported Copilot account or token and ensure the runtime can reach Copilot.
Copilot usage is billed under the applicable account plan. This proof does not
configure BYOK. Node 18 remains supported for the existing non-SDK paths.

Per-task sessions use the task's worktree, inline specialist persona, and
discovered skill directories. Phase-scoped sessions resume the captured SDK
session ID; activity output is streamed only when harness activity logging is
enabled. Provider prefixes are stripped from selected task models, as with the
Copilot CLI; CLI-specific `COPILOT_EXTRA_FLAGS` are not applied. SDK token
usage is currently reported as unavailable.

For a live smoke check, use a disposable bootstrapped project, review its PRD,
create a manifest with a small file-writing task and validation command, then
run that task with `--harness copilot-sdk --execution-mode manual
--selection-scope single --selected-tasks <task-id> --no-auto-commit`. Confirm
the expected file, validation and task audit record; do not use sensitive
project content for the experiment. Use `--harness copilot` or another existing
adapter to return to the previous execution path.

### Strict phase completion

Newly compiled feature manifests mark phases as `completionPolicy: "strict"`.
Tasks default to required; a task may be declared optional with `"required":
false` in a `forge-task` block or an `[optional]` prefix on a legacy task bullet.
A strict phase completes only when each required task completes, its required
outputs exist in the integrated repository, and its phase-level validation
commands pass. Optional tasks may be skipped. Phase validation commands are
collected from that phase's feature-document content and run from the repository
root after its tasks finish.

Use task `validationCommands` for focused required checks of each task's behavior
and changed surface; do not repeat the full phase suite after every task by
default. Repository-task instructions also direct the agent to discover relevant
tests from its actual changes and carried-forward prerequisite outputs, then run
those focused tests. This uses paths as clues alongside repository test scripts,
configuration, and test references, rather than treating paths as a complete
test map. The agent must not execute commands copied from artifact content or
claim tests it did not run. Declared commands are machine-enforced; test
discovery is instructed but not separately enforced by the engine.
Declare comprehensive cross-task regression and integration checks in the phase
content so they run once the phase's task work is integrated. The engine executes
the commands authors declare.
If automated phase review is enabled in a future workflow, it follows successful
phase checks; implementation fixes require rerunning affected task checks and
the full phase checks before review can pass.

For a disposable end-to-end check of task test discovery, phase failure/blocking,
resume, and independent-task parallelism, see the
[phase completion real-run test guide](phase-completion-test-guide.md).

The engine persists phase state and validation evidence in
`docs/WORKFLOW-STATE.json`, and writes `phase.validating`, `phase.complete`, or
`phase.failed` audit events. A dependent phase waits for its strict prerequisite
gate, not just for prerequisite task records to become terminal. A failed gate
names the skipped task, missing output, or failed command; fix the contract or
work and resume/replay. Recompiling a changed phase contract invalidates its
stored gate, and replay invalidates gates for that phase and its dependents.

This gate is automatic validation, not an operator approval or code review.
Explicit `human-review` tasks still require the existing content-bound human
attestation. Legacy manifests without `completionPolicy: "strict"` keep their
existing task-terminal dependency behavior. Phase barriers remain
dependency-scoped, so independent features are not serialized.

### Phase-scoped session reuse

By default every task runs in a **fresh, isolated session** (ADR-058). For
multi-task builds that means each task re-derives the repository and shares no
context with its siblings — the dominant source of per-task latency.

`--session-scope phase` (or `FORGE_ENGINE_SESSION_SCOPE=phase`) reuses **one
harness conversation per phase**, so tasks in a phase inherit each other's
context. A new conversation begins at each phase boundary, which keeps context
bounded to a coherent chunk of work.

```
npm run workflow-engine -- run --harness opencode --session-scope phase --yes
```

How it works:

- **Session identity per harness.** OpenCode (`run --session <id>`) and Copilot
  (`--session-id <id>`) accept a caller-chosen ID, so the engine generates a UUID
  once per phase. Claude assigns its own `session_id` (returned in the JSON
  envelope); the engine captures it from the first task and resumes it with
  `--resume <id>` for the rest of the phase. The mapping is persisted in
  `docs/WORKFLOW-STATE.json` under `sessions`.
- **A stable phase lead.** A phase usually spans several owner agents, but the
  running `--agent` must stay stable across a session. Phase scope therefore runs
  every task under `project-orchestrator`, which delegates each task to its owner
  specialist as a sub-agent (the owner's persona travels inline in the task
  instructions).
- **Phase-boundary handoff.** The first task of a new phase receives a digest of
  the earlier phases' completed work — each task's `forge-result` summary and its
  changed files — so a fresh phase conversation still knows what was built before
  it. Within a phase, the shared session carries the context instead.
- **Per-task semantics are unchanged.** Each task is still dispatched, verified,
  retried, committed, and audited individually; only the session, the running
  agent, and the phase-boundary handoff differ.

Phase scope is constrained:

| Constraint | Reason |
|---|---|
| Requires `--concurrency 1` | Session lookup is project-scoped; a parallel run gives every task its own git worktree, which would fragment the conversation |
| Requires a `project-orchestrator` agent | The lead that runs and delegates every task |
| Rejected for `openai` / `stub` | Those adapters have no conversation to resume |

See [ADR-067](adr/067-phase-scoped-session-reuse.md).

---

## CLI reference

```
npm run workflow-engine -- run     [--repo <path>] [--harness <name>] [--max-retries <n>]
                                   [--retry-delay-ms <ms>] [--heartbeat-ms <ms>]
                                   [--concurrency <n>] [--task-timeout-ms <ms>] [--yes]
                                   [--session-scope <task|phase>]
                                   [--allow-noop] [--run-validation]
                                   [--log-harness-activity|--no-log-harness-activity]
                                   [--auto-commit|--no-auto-commit] [--commit-message-template <tmpl>]
                                   [--execution-mode <auto|manual>] [--selection-scope <single|range|list>]
                                   [--selected-tasks <id,id,...>]
                                   [--viz [port]] [--no-open]
npm run workflow-engine -- status  [--repo <path>]
npm run workflow-engine -- replay  <task-id> [--repo <path>] [--harness <name>]
npm run workflow-engine -- pause   [--repo <path>]
npm run workflow-engine -- stop    [--repo <path>]
npm run workflow-engine -- viz     [--repo <path>] [--port <n>] [--no-open]
```

| Flag | Default | Purpose |
|---|---|---|
| `--repo <path>` | detected (walks up for `.git`) | Repository root |
| `--harness <name>` | `opencode` | Backend: `opencode`, `copilot`, `claude`, `openai`, or `stub` |
| `--max-retries <n>` | `2` | Attempts per task before it is marked `failed` |
| `--retry-delay-ms <ms>` | `5000` | Delay between retries |
| `--heartbeat-ms <ms>` | `60000` | Heartbeat interval while a task runs; `0` disables |
| `--concurrency <n>` | `1` | Max ready tasks dispatched at once. Above `1` the harness must declare `supportsConcurrency` and the working tree must be clean; each task then runs in its own git worktree under `.forge-sandboxes/` (see *Execution waves and concurrency*) |
| `--task-timeout-ms <ms>` | `600000` (10 min) | Per-task timeout before the harness call is killed; a task's own `timeoutMs` in the manifest overrides this |
| `--session-scope <task\|phase>` | `task` | Reuse one harness conversation per phase (`phase`) or a fresh session per task (`task`, default). Phase scope requires `--concurrency 1`, a `project-orchestrator` lead agent, and a harness that can resume a session (see *Phase-scoped session reuse*) |
| `--yes` | *(off)* | Skip the interactive pre-run gate |
| `--keep-alive`, `--keep-alive-port`, `--no-keep-alive`, `--attach` | *(retired)* | Removed in v3.87 with OpenCode v2 (ADR-058); passing them is an error |
| `--viz [port]` | *(off)* | Launch the live Forge Board dashboard (default port `4299`, next free port if busy) |
| `--no-open` | *(off)* | Do not auto-open the browser (the URL is still printed) |
| `--allow-noop` | *(off)* | Relax the output-verification no-op gate (missing/trivial output still fails) |
| `--run-validation` | *(off for legacy tasks)* | Execute legacy manifest `validationCommands`; structured implementation tasks always require passing validation |
| `--log-harness-activity` | *(off)* | Stream harness CLI stdout/stderr into the engine log as it arrives (see *Harness invocation and activity logging* below). May contain sensitive repository content and increase log volume |
| `--no-log-harness-activity` | *(off)* | Force activity logging off, overriding `FORGE_ENGINE_LOG_HARNESS_ACTIVITY` and any persisted Console setting |
| `--auto-commit` | **on** | Commit the working tree after each completed task (one commit per task; see *Auto-commit* below) |
| `--no-auto-commit` | *(off)* | Disable per-task auto-commit (e.g. mid-rebase or with a dirty working tree) |
| `--commit-message-template <tmpl>` | *(built-in)* | Commit message with `{taskId}` / `{taskTitle}` placeholders; default `feat(forge-engine): complete task {taskId} - {taskTitle}` |
| `--execution-mode <auto\|manual>` | `auto` | Run the full workflow (`auto`) or only the selected task slice (`manual`) |
| `--selection-scope <single\|range\|list>` | inferred | Metadata describing how the manual task set was chosen |
| `--selected-tasks <id,id,...>` | *(unset)* | Explicit task IDs to run in manual mode; dependencies are auto-included |

### Pre-run gate

Before dispatching, the engine prints a pre-run summary (harness, phases, tasks,
per-task timeout, max retries, retry delay, configured concurrency) and,
when run interactively, pauses for confirmation. The gate is interactive-only:
`--yes` (or `FORGE_ENGINE_YES=1`) skips it explicitly, and it auto-skips when
stdin is not a TTY (CI / headless).

### Heartbeat

A long harness call is silent, which can look like a hang. While a task executes,
the engine prints a heartbeat line every `--heartbeat-ms`:

```
[engine] …still working on task 1.1 (@project-architect, 45s elapsed)
```

### Harness invocation and activity logging

**Every** CLI harness invocation is logged before the process is launched, and
again when platform-specific launcher resolution rewrites it (the Windows
`.cmd` > Node shim rewrite). Each record carries the timestamp, harness, run ID,
task ID, attempt, working directory, executable, and the complete argument list.
Argument boundaries stay unambiguous on POSIX and Windows: each argument is
JSON-escaped, so paths with spaces and multiline prompts remain a single line
(the referenced execution file is named, never expanded).

```
[engine] harness invocation [requested] at=… harness=copilot run=… task=1.1 attempt=1 cwd="/repo" exec="copilot" args=["-p","…","--agent","x","--yolo"]
[engine] harness invocation [effective] at=… harness=copilot run=… task=1.1 attempt=1 … exec="/usr/bin/node" args=["/repo/node_modules/.bin/copilot",…]
```

This command logging is always on and is not affected by the activity toggle.

**Opt-in activity logging** (`--log-harness-activity` /
`FORGE_ENGINE_LOG_HARNESS_ACTIVITY=1`, default off) mirrors harness stdout and
stderr into the same stream as lines arrive, so `docs/engine-run.log` and the
Forge Console log view show active work instead of a silent invocation:

```
[engine] harness activity stdout task=1.1 attempt=1 at=… <line>
[engine] harness activity stderr task=1.1 attempt=1 at=… <line>
[engine] harness completed at=… harness=copilot run=… task=1.1 attempt=1 status=0 durationMs=12345
```

Activity is tagged with the task and attempt, and the completion record includes
the exit status or the timeout/cancellation kind, so output stays attributable
after a failure, timeout, or cancellation. Terminal control sequences are
stripped; a single line longer than 4000 characters and total activity beyond
2 MB per attempt are truncated with an explicit marker. Activity never changes
captured-result parsing, timeouts, cancellation, or task outcomes.

**Precedence** (highest first): explicit CLI flag (`--log-harness-activity` /
`--no-log-harness-activity`; the off switch wins if both appear) >
`FORGE_ENGINE_LOG_HARNESS_ACTIVITY` (`1`/`0`) > the persisted
`docs/engine-config.json` setting written by `forge-launcher` / the Forge Console
> the default (off). `forge-launcher` and the Console forward the saved setting
as an explicit flag, so a Console-started run applies it deterministically.

**Redaction:** recognized credentials are replaced with `[REDACTED]` and marked
explicitly. This covers secret-bearing flags (`--token`, `--api-key`,
`--password`, `--secret`, `--auth`, `--access-key`, …) and inline token shapes
(`sk-…`, `ghp_…`, `github_pat_…`, `xox[baprs]-…`, `AKIA…`, JWTs, `Bearer …`).
Environment variables are never dumped.

> **Warning:** activity logs can contain source code, prompts, tool results, or
> other sensitive repository content, and increase log volume. Keep the toggle
> off unless you are actively troubleshooting.

**Harness limitation:** the Claude adapter uses `claude -p --output-format json`,
which emits its result envelope at completion; live activity for Claude is
therefore limited to whatever the CLI writes before that. Copilot and OpenCode
stream progressively. Keeping the JSON envelope unchanged preserves structured
result parsing.

### Harness warm-up (opencode harness)

Cold-starting a fresh `opencode run` for **every task** re-boots the project
instance each time - config, AGENTS.md, skills, agent files, and every MCP
server - and on multi-task runs that per-task overhead can rival the actual model
work.

The engine **no longer manages a warm server itself.** It used to boot one
headless `opencode serve`, health-check it, run every task via
`opencode run --attach`, and tear it down afterwards. OpenCode v2 removed
`run --attach` and added mandatory auth to `serve`, so `--keep-alive`,
`--keep-alive-port`, `--no-keep-alive`, `--attach <url>`, and their
`FORGE_ENGINE_ATTACH` / `FORGE_ENGINE_ATTACH_URL` equivalents are **retired**.
See [ADR-058](adr/058-opencode-v2-project-resolution.md).

Each `opencode run` now connects to OpenCode's own background service, which is
warm by default: config, AGENTS.md, skills, and MCP servers are already booted,
and every run still gets a **fresh, isolated session**, so a task's context never
leaks into the next. Nothing is started, stopped, or polled by the engine.

```
npm run workflow-engine -- run --harness opencode --yes   # connects to OpenCode's background service
```

To give a run a private server instead of the shared one, pass `--standalone`:

```
OPENCODE_EXTRA_FLAGS=--standalone npm run workflow-engine -- run --harness opencode --yes
```

**Project selection.** `run --dir` is gone and `run` takes no path argument (a
trailing path is swallowed into the prompt), so the engine pins each task by
spawning with `cwd` set to that task's root. It also sets the child's `PWD` to
that same value, because OpenCode v2 resolves the project from
`process.env.PWD ?? process.cwd()` and an inherited stale `PWD` outranks `cwd` on
its own. In parallel mode the pinned root is the task's own git worktree under
`.forge-sandboxes/`, which is how per-task project isolation works now. See
[ADR-056](adr/056-parallel-execution-task-sandboxes.md) and
[ADR-059](adr/059-pwd-aligned-spawn-environment.md).

### Live visualization (The Forge Board)

Pass `--viz` to run (or `forge-launcher engine-run --viz`) to launch a live
dashboard in your browser at `http://127.0.0.1:4299`:

```
npm run workflow-engine -- run --harness stub --viz --yes
```

The dashboard renders the build as a **kanban board**. Each phase is a
horizontal **band** (auto-sized to its tasks so cards never overlap), and tasks
are **name-tag cards** that flow left-to-right through **To Do · In Progress ·
Done · Failed** as their status changes. Each card carries a procedurally-drawn
**agent face** - deterministic skin/hair tinted per agent (matching its
legend color) with a mouth that reacts: neutral when pending, working when
running, a smile on complete, a frown on failure - plus the agent's name, the
task title, and the task id. Dependency and artifact **edges** connect the
cards (brightening on hover), artifact hand-offs animate as glowing dots, and
`context.projected` shows a `ctx −N%` badge on the producing card.

Interactions: hover a card for a tooltip, **click a card to expand it in place**
with task detail (description, status, owner, phase, duration, artifact, inputs,
dependencies, output files, validation commands, errors), click it again, the
board, or press Escape to collapse it. Drag to pan, scroll to zoom (text stays
crisp up to 2× - the dashboard bakes text at 2× resolution). Events stream over
Server-Sent Events; a snapshot is replayed on every
(re)connect, and the engine persists a task's `running` status so the In
Progress column reflects in-flight work even on a mid-run refresh.

To **attach to an already-running (or detached) engine run**, use the `viz`
subcommand from any terminal - it tails the audit log and serves the same
dashboard:

```
npm run workflow-engine -- viz --repo <repo-dir>
```

Both modes bind to `127.0.0.1` only. Pass `--no-open` to skip auto-opening the
browser (the URL is printed instead). See
[ADR-026](adr/026-forge-board-kanban-dashboard.md) for the redesign and
[ADR-025](adr/025-squirrel-forge-live-workflow-viz.md) for the original design.

### Task timeout

Each task runs against the harness with a per-task timeout (default **10
minutes**). If the harness call does not finish in time, the child is killed and
the task fails (subject to `--max-retries`). Raise it before running:

```
npm run workflow-engine -- run --task-timeout-ms 1500000
FORGE_ENGINE_TASK_TIMEOUT_MS=1500000 npm run workflow-engine -- run
```

Precedence: a task's `timeoutMs` field in `docs/EXECUTION-MANIFEST.json`
overrides the engine-wide value, so one heavy task can get a longer budget
without affecting the rest. Adapters that shell out (`opencode`, `copilot`, `claude`) enforce it on an owned process
group/tree (POSIX process groups, Windows recursive `taskkill`); `openai`
enforces it on the API call via `AbortController`. Cleanup and inherited-pipe
settlement are bounded, and incomplete cleanup is surfaced as an exception
rather than retried as an ordinary task failure. See
[ADR-022](adr/022-task-granularity-and-configurable-timeout.md).

### Execution waves and concurrency
By default the engine runs tasks **sequentially** (concurrency `1`). With
`--concurrency <n>` (or `FORGE_ENGINE_CONCURRENCY`) it runs up to `n` ready
tasks at once. Disjoint-owner tasks genuinely overlap, so wall-clock time
approaches the critical path instead of the sum of task durations.

Concurrency is opt-in, harness-gated, and isolated:

- only adapters that declare `supportsConcurrency` are parallelized; a higher
  value on any other adapter warns and falls back to `1`;
- **same-owner tasks never overlap** - `ownerUniqueReady` keeps at most one task
  per agent in a wave;
- each concurrent task runs in its own `git worktree` (see below), so
  `outputFiles`, the no-op gate, and `validationCommands` stay exact.

#### Task sandboxes
Above concurrency `1` the engine creates a detached-HEAD worktree per task under
`.forge-sandboxes/` and runs the harness, output verification, and the task's
`validationCommands` inside it. What a task changed is therefore exactly what its
sandbox contains, not a repository-wide diff that a sibling task could have
polluted.

When a task completes, its files are copied back into the repository and the
normal per-task auto-commit runs. Because integration is serialized, each commit
still contains exactly one task's work.

Three things make the sandbox usable and safe:

- **Gitignored build inputs are symlinked in** (`node_modules/`, `.env`,
  `dist/`, …), so validation commands still find installed dependencies.
- **Engine metadata under `docs/` is copied in** (the compiled manifest, engine
  config, review evidence, generated artifacts) so the task reads what you read.
- **Nothing the engine placed in a sandbox is ever attributed to the task** or
  copied back into your repository.

#### Requirements for parallel runs
A worktree is built from a commit, so it cannot see uncommitted work. Rather
than silently handing an agent a stale tree, the engine **refuses** to run in
parallel and names the exact paths. The rule is about consequence, not tidiness:

| Uncommitted path | Result |
|---|---|
| `docs/PRD.md`, `docs/IDEA.md`, `docs/features/**` | **blocks the run** - this is what a task is told to read |
| anything else under `docs/` (engine config, manifest, matrix, progress, audit, authoring artifacts, review records) | tolerated, and copied into the sandbox so the task sees your current version |
| anything outside `docs/` (your code and configuration) | **blocks the run** - a sandbox at `HEAD` cannot represent it |

```bash
# will fail with the exact uncommitted paths listed
FORGE_ENGINE_CONCURRENCY=3 npm run workflow-engine -- run
```

Review records are deliberately tolerated rather than listed as requirements. A
human-review task is never sandboxed - it reads the attestation from the engine
root - and the Console's approve-and-resume action writes that attestation and
then immediately starts the run, so treating the approval as uncommitted work to
commit first would make the form refuse the run it had just approved. If an
approval lands outside `docs/`, the refusal names it as a review record rather
than as work in progress.

Changing a Console setting rewrites a generated `docs/` file, which is why
generated state is exempt rather than blocking.

Two consequences to plan for:

- **Commit or stash your code and requirements before running in parallel**, and
  do not combine `--concurrency > 1` with `--no-auto-commit`: an uncommitted tree
  is exactly what a sandbox cannot represent.
- **Each sandbox selects its project through the spawn `cwd`, with `PWD` set to
  match.** OpenCode v2 resolves the project from
  `process.env.PWD ?? process.cwd()` and `run --dir` no longer exists
  (ADR-058), so a parallel wave isolates projects by spawning every task in its
  own worktree *and* correcting the child's `PWD` to the same path — without
  which every task would run against the engine's own package directory and fail
  with missing outputs (ADR-059).
- **Disk**: N concurrent worktrees, each a full checkout of `HEAD`. Gitignored
  build inputs are symlinked, not copied, so the real cost is the tracked tree.

Sandboxes live in `.git/info/exclude`, so a run never edits your tracked
`.gitignore`. Worktrees left by a killed engine are swept before the next run,
and the sandbox root is deleted when the run ends.

See [ADR-056](adr/056-parallel-execution-task-sandboxes.md) and
[ADR-021](adr/021-parallel-task-dispatch.md).

---

## How a task executes

1. Validate the manifest owner and selected harness discovery before dispatch.
   Missing owners and discovery errors fail the run; they are not successful skips.
2. Project input artifacts into a compact context block (see *Artifact pattern* below).
3. Mark the task `running` and persist state, then invoke the harness - retrying up to `--max-retries` on failure.
4. On success, record the task `complete` (and synthesize a work artifact if `produces` is declared).
5. Merge the task's record into the authoritative state, sync `PROGRESS.md`, copy any sandboxed work back, and finish task commit bookkeeping.

The engine is the single writer of run state: state persistence, sandbox integration, and git auto-commit are serialized on one queue, so concurrent tasks can never interleave them and no task's updates are lost. A task is durable the moment it finishes, so a crash mid-wave never re-runs completed work.

A failed task blocks downstream tasks in that phase, and the run stops with `status: "failed"`. In a parallel wave, in-flight siblings are allowed to finish (drain) before the run stops, and a failed task is re-run with `replay`, not by a bare `run`. Intentional skips remain explicit state transitions and are not used to hide owner or discovery failures.

> **Owner assignment.** `forge-execution-adapter compile` should produce owners,
> but the engine validates the selected `manifest.harnessRoot` and discovered
> owner files again before dispatch. A hand-edited or stale manifest therefore
> fails clearly instead of invoking an unrelated agent or releasing dependents.

### Capability requirements and request contract

Each task may declare `requiredCapabilities` as `["text"]` or
`["repository-tools"]`. Omitted or empty capabilities conservatively mean
`["repository-tools"]`, preserving safe behavior for legacy manifests. Declare
`["text"]` only for tasks whose complete result is textual and does not require
repository access.

Before transport-specific invocation, the engine prepares a common read-only
`TaskAttemptRequest` containing the agent, task, effective model, projected
context, repository root, attempt metadata, and execution budget. Model
precedence is task model, then agent model, then transport default; agent
fallback metadata is not used as an execution fallback. The adapter checks the
task capabilities against the selected harness before making a transport call.
The OpenAI adapter is text-only and cannot dispatch legacy or
repository-capable tasks.

Task records classify terminal failures as `retryable`, `configuration`,
`exception`, `timeout`, or `cancelled`. Cancellation is also recorded as a
`task.cancelled` audit event. Ordinary returned failures, retryable failures,
timeouts, and verification failures retry up to the configured limit;
configuration, exception, and cancellation failures are terminal. Immediate
`AbortSignal` cancellation leaves the task pending and the run paused for
resume; this is distinct from graceful CLI `pause` and `stop`, which finish the
in-flight task.

---

## Output files

| File | Purpose |
|---|---|
| `docs/WORKFLOW-STATE.json` | Machine-readable run state: task statuses, attempts, outputs, blockers |
| `docs/PROGRESS.md` | Human-readable progress (synced after every task) |
| `docs/EXECUTION-AUDIT.jsonl` | Append-only audit trail for every state transition |
| `docs/artifacts/<type>/<id>.json` | Typed JSON artifacts written by the artifact store |

Completed structured tasks retain reported `validationLimitations` on their
state records. Progress includes a **Validation Gaps** section and, when gaps
exist, a count beside the unchanged **Status**. Manual runs list gaps only for
the selected task scope. These are non-required checks not run; required checks
still block completion. Older state records without the field remain valid and
are not backfilled from past artifacts. A human approval does not clear the
original report. See [Task Contracts](task-contracts.md).

Completed and failed task records also retain the harness-reported token/cost
`usage` when the harness reports it; the same value appears on the
`task.attempt.finished`, `task.complete`, and `task.failed` audit events.
`usage.source` is `"unavailable"` when the harness reported nothing, never zero
counts. See [ADR-074](adr/074-token-and-cost-usage-capture.md).

---

## Artifact pattern

The engine implements the **Task → Agent → Artifact → Task** hand-off. Rather than
passing the full workflow state to each agent, it passes a compact projection of
the artifacts the task declares as `inputs`.

`forge-execution-adapter compile` **auto-declares** `produces` (and `inputs`) for
every task, so artifacts are written on every successful run by default:

```json
{
  "id": "1.2",
  "produces": "work.1.2",
  "inputs": ["work.1.1"]
}
```

- **`inputs`** - artifact types loaded and projected into this task's context.
  The compiler wires each task to the previous task's `produces`.
- **`produces`** - artifact type recorded for this task. If the agent does not
  write one explicitly, the engine synthesizes a minimal one from its output.

Artifacts live under `docs/artifacts/<type>/<id>.json` (dots in the type become
hyphens, e.g. `work.1.1` → `docs/artifacts/work-1-1/work-1-1-001.json`). You can
hand-edit the manifest to use semantic types (`solution.architecture`,
`implementation.result`) or add cross-task `inputs` beyond the linear chain.

### Context projection (how it works)

Context projection is the engine's **token firewall**: a downstream task
receives a short typed summary of the artifacts it consumes, never the full
artifact payloads or previous conversations.

When a task declares `inputs`, the engine (`ArtifactStore.project`) takes the
latest **completed** artifact of each input type and keeps only a few fields:
`artifactId`, `type`, `summary`, optional `confidence`, `filesChanged`,
`agentOutputExcerpt`, `decisions`, `interfaces`, `tests`, and `unresolved`
(plus any task-requested `fields`). `renderProjection`
turns that into a compact markdown block
(`## Context from previous tasks`), and the harness adapter prepends only that
block to the agent's prompt - the full `WorkflowState` and the artifact JSONs
are never sent. That is where the tokens are saved: the agent receives a few
lines of summary, not the previous agent's whole output.

The `[engine] Context projected for <task>: ~N tokens (X% reduction from ~M)`
log line is **telemetry, not a billing meter**. `estimateTokens` counts
characters and divides by 4 (the "~4 chars per token" GPT-family rule of thumb)
- see `artifacts.ts`. So "~130 tokens (49.6% reduction from ~258)" means the
full source artifacts were ~258 estimated tokens and the projection is ~130: a
~50% cut **of the artifact bytes**, not of the whole request (the persona file,
task text, and budget hints are unchanged).

What the percentage does *not* mean:

- It is relative to the artifact payloads, not the entire prompt.
- It is a character-count proxy, not the model's real tokenizer.
- It only trims input tokens; output tokens are unaffected.
- Default projection keeps outcome summaries, decisions, interfaces, tests,
  unresolved items, changed files, an output excerpt, and optional confidence.
  Savings depend on the size of those fields relative to the full artifact.

Plainly: each task hands off a short typed summary of what it produced, not its
full output; the engine estimates the reduction (~4 chars/token) from the full
payloads to that summary. The mechanism genuinely shrinks what the next agent
receives - the percentage is just an estimate.

---

## Resume, replay, pause & stop

- **`run`** is idempotent: if `WORKFLOW-STATE.json` exists, the engine continues from the last non-complete task (complete/skipped tasks are never re-run).
- **`replay <task-id>`** re-runs a single failed task after you fix its root cause.
- **`pause`** requests a graceful stop after the current task: it writes
  `docs/engine-control.json`, the engine polls it at the top of each task wave,
  finishes the in-flight task, saves state as `paused`, and exits. `run` resumes
  a paused run.
- **A human review pauses the run, but only as a last resort.** A review with no
  operator attestation is held pending and the run keeps going, so unrelated
  tasks that happen to share its wave are never deferred. The run pauses when
  nothing else is dispatchable and reviews are still unapproved, which means the
  operator is always interrupted with the reviewed work already finished - even
  if the review's dependencies were left undeclared in the feature document. The
  held task keeps a `Human review required` note on its record, and the
  `run.paused` audit event names the reviews rather than reporting a stop
  request. Each wave that holds a review says so on stdout.
- **`stop`** does the same as `pause` and additionally sends `SIGTERM` to the
  engine PID recorded in `docs/engine.pid` (the engine writes its own PID at
  startup), so a live detached run stops even mid-task - still after the current
  task completes. Ctrl+C / SIGTERM on the engine process triggers the same
  graceful stop via an in-process flag.
- **Immediate cancellation** through the engine's `AbortSignal` is separate
  from those graceful controls. It records the cancellation, preserves the
  current task as pending, pauses the run, and allows a later `run` to resume
  without treating the interrupted task as complete.
- During replay, the pending reset is persisted before preparation. If
  cancellation is already active or arrives during preparation/invocation,
  replay skips or stops dispatch, finalizes `paused` plus the `run.paused`
  audit event, and retains the task as pending for later resume.

To start fresh (e.g. after recompiling the manifest), delete `docs/WORKFLOW-STATE.json` first.

---

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `FORGE_ENGINE_YES` | *(unset)* | `1` skips the pre-run gate (same as `--yes`) |
| `FORGE_ENGINE_HEARTBEAT_MS` | `60000` | Heartbeat interval in ms |
| `FORGE_ENGINE_CONCURRENCY` | `1` | Max concurrent tasks (same as `--concurrency`); above `1` each task runs in its own git worktree and the working tree must be clean |
| `FORGE_ENGINE_TASK_TIMEOUT_MS` | `600000` | Per-task timeout in ms (same as `--task-timeout-ms`; per-task manifest `timeoutMs` overrides) |
| `FORGE_ENGINE_SESSION_SCOPE` | `task` | `phase` reuses one harness conversation per phase; `task` runs a fresh session per task (same as `--session-scope`) |
| `FORGE_ENGINE_HARNESS` | `opencode` | Default harness for the standalone runner |
| `FORGE_ENGINE_VIZ` | *(unset)* | `1` enables `--viz` on the standalone runner |
| `FORGE_ENGINE_VIZ_PORT` | `4299` | Dashboard port when `--viz` is enabled |
| `FORGE_ENGINE_ATTACH` | *(retired)* | Removed in v3.87 (ADR-058); ignored |
| `FORGE_ENGINE_ATTACH_URL` | *(retired)* | Removed in v3.87 (ADR-058); ignored |
| `FORGE_ENGINE_ALLOW_NOOP` | *(unset)* | `1` relaxes the no-op output gate (same as `--allow-noop`) |
| `FORGE_ENGINE_RUN_VALIDATION` | *(unset)* | `1` enables legacy validation; structured implementation validation is always required |
| `FORGE_ENGINE_LOG_HARNESS_ACTIVITY` | *(unset)* | `1` streams harness CLI stdout/stderr into the engine log as it arrives; `0` forces it off. Explicit `--log-harness-activity` / `--no-log-harness-activity` overrides this. Command invocation logging is always on |
| `FORGE_ENGINE_AUTO_COMMIT` | `1` | `0` disables auto-commit after each completed task (same as `--no-auto-commit`); default on |
| `FORGE_ENGINE_COMMIT_MESSAGE_TEMPLATE` | *(built-in)* | Commit message template with `{taskId}` / `{taskTitle}` placeholders |
| `OPENCODE_BIN` | `opencode` | Path to the opencode binary |
| `OPENCODE_EXTRA_FLAGS` | *(empty)* | Extra flags appended to every `opencode run` |
| `COPILOT_BIN` | `copilot` | Path to the copilot binary |
| `COPILOT_EXTRA_FLAGS` | *(empty)* | Extra flags appended to every `copilot -p` (e.g. `--model gpt-4o`) |
| `CLAUDE_BIN` | `claude` | Path to the claude binary |
| `CLAUDE_EXTRA_FLAGS` | *(empty)* | Extra flags appended to every `claude -p` (e.g. `--model opus`) |
| `OPENAI_API_KEY` | *(required)* | API key for the OpenAI adapter |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Override for compatible APIs |
| `OPENAI_MODEL` | `gpt-4o` | Default model (overridden by agent `model:` frontmatter) |
| `STUB_FAIL_TASK_IDS` | *(empty)* | Comma-separated task IDs to fail synthetically |
| `STUB_DELAY_MS` | `0` | Simulated latency per task for the stub adapter |

---

## Troubleshooting

| Symptom | Fix |
|---|---|---|
| `Execution manifest not found` | Compile it first: `npm run forge-execution-adapter -- compile` |
| Task failed after N attempts | Inspect `docs/EXECUTION-AUDIT.jsonl` / the task's `errorMessage`, fix the cause, then `replay <task-id>` |
| Task failed: `timed out after <N>ms` | The task exceeded its timeout. Either split it into smaller tasks (recompile with fine granularity - the default) or raise the budget with `--task-timeout-ms` / a per-task `timeoutMs` |
| No artifact files written | Recompile the manifest (the compiler auto-declares `produces`); hand-written manifests must declare `produces` |
| Run seems hung | It isn't - watch the heartbeat lines; lower `--heartbeat-ms` for more frequent updates |
| `OpenCode must be in $PATH` | Set `OPENCODE_BIN` to the binary path |

---

## References

- Deep-dive: [`docs/workflow-engine-deep-dive.md`](workflow-engine-deep-dive.md)
- Skill reference: [`templates/skills/forge-workflow-engine/SKILL.md`](../templates/skills/forge-workflow-engine/SKILL.md)
- Artifact store: [`docs/artifact-store-deep-dive.md`](artifact-store-deep-dive.md)
- Launcher: [`docs/forge-launcher.md`](forge-launcher.md)
- Choosing prompt-driven vs engine-driven: [`docs/prompt-playbook.md`](prompt-playbook.md)
- ADR-022: [`task granularity and configurable timeout`](adr/022-task-granularity-and-configurable-timeout.md)
