# Run-path test guide

This guide covers **product-level smoke tests** for the different ways MyForge
can be driven: which entry point, which execution path, and whether real model
calls happen. Use blank repositories so a test never touches a real project.

For the developer/package test suite (unit and integration tests), see
[testing-guide.md](testing-guide.md).

## The matrix

| # | What you are testing | Entry point | Execution | Model calls |
|---|---|---|---|---|
| 1 | Bootstrap + Freehand profile artifacts | `forge-launcher go --harness freehand` | none (stops at PRD) | none |
| 2 | In-session, no engine | `/forge` in the harness | the agent runs tasks itself | yes (session) |
| 3 | Engine dry-run | `engine-run --harness stub` | detached engine | none |
| 4 | Engine with a real harness | `engine-run --harness freehand\|opencode\|claude\|copilot` | detached engine | yes (per task) |
| 5 | Headless / CI | `go --non-interactive` / `--grill` | handoffs printed, not run | none |
| 6 | Forge Console | `forge-launcher console` | browser-guided | depends on actions |

Recommended order: **1 → 3 → 4** for the engine path, then **2** for the
no-engine path, then **5** and **6**.

## Prerequisites

- A built/installed `forge-launcher` (see the README).
- `git` on PATH.
- The harness CLI you intend to test (for a real run), or nothing extra for the
  stub/no-model paths.
- For Freehand: trust each test repository once with `freehand`, or every
  headless Freehand run will fail fast with the trust instructions.

---

## Test 1 - Bootstrap and profile artifacts (zero model)

```bash
mkdir /tmp/forge-test-bootstrap && cd /tmp/forge-test-bootstrap && git init
forge-launcher go --harness freehand --non-interactive
```

Verify:

- `.agents/skills/forge/SKILL.md` exists (the dispatcher was bootstrapped),
- `docs/authoring-config.json` has `"runner": "freehand"`,
- `docs/engine-config.json` has `"harness": "freehand"`,
- `AGENTS.md` contains the managed `<!-- forge:begin -->` block,
- the run stops with an interactive PRD handoff (requirements are never
  auto-drafted).

This validates bootstrap, harness selection, and profile persistence without
spending a model call.

## Test 2 - In-session, no engine

Bootstrap and author the PRD in a session, then compile the manifest **without**
starting the engine:

```bash
forge-launcher compile-manifest --repo .
# optional read-only plan tools for the session:
freehand mcp add forge -- npm --prefix .agents/skills/forge-workflow-engine run forge-mcp -- --repo .
```

In the harness, ask it to execute directly:

> Run the forge driver. Execute the next task from
> `docs/EXECUTION-MANIFEST.json` yourself, one task at a time. Read the
> execution file, do the work, run its validation commands, verify its expected
> outputs, and commit. Stop after each task for review.

Verify: `/forge` detects the stage, task selection follows dependencies, each
task's outputs and validation are honored, and commits happen per task. No
engine process should be running.

## Test 3 - Engine dry-run (stub, no model calls)

```bash
forge-launcher compile-manifest --repo .
forge-launcher engine-run --repo . --harness stub --yes
```

Verify: the pre-run summary lists phases/tasks, the engine reaches a `complete`
state, `docs/WORKFLOW-STATE.json` is written, and `docs/PROGRESS.md` is synced.
No real model calls are made.

## Test 4 - Engine with a real harness

```bash
forge-launcher engine-run --repo . --harness freehand --yes
# or opencode / claude / copilot:
forge-launcher engine-run --repo . --harness opencode --yes
```

Then monitor:

```bash
tail -f docs/PROGRESS.md
tail -f docs/engine-run.log
forge-launcher engine-run --repo . --pause        # after the current task
forge-launcher engine-run --repo . --replay <task-id>
```

Verify: per-task harness invocations appear in the log, tasks auto-commit,
failed tasks are retried, and a paused/failed run resumes from
`docs/WORKFLOW-STATE.json`.

## Test 5 - Headless / CI

```bash
forge-launcher go --non-interactive        # prints the exact next commands
forge-launcher go --non-interactive --grill  # hands off grilling before the PRD
FORGE_RUN_WITH=stub forge-launcher go --non-interactive  # offline authoring fixtures
```

Verify: it never executes; it prints state plus the one next action, so it is
safe in CI.

## Test 6 - Forge Console

```bash
forge-launcher console --repo /tmp/forge-test-bootstrap
```

Verify: the browser opens the project, shows the guided lifecycle, and the
**Board / Tasks / Logs** views track the same state the terminal wrote. Pause,
stop, resume, and replay from the Console act on the running engine.

---

## Per-path checklist

- [ ] The PRD gate stays interactive (no auto-drafted requirements).
- [ ] The same `docs/` artifacts are used by the CLI, session, and Console.
- [ ] A stopped/failed run resumes rather than restarting.
- [ ] `docs/PROGRESS.md` reflects `docs/WORKFLOW-STATE.json`.
- [ ] No `node_modules/` or `dist/` gets committed.
- [ ] For Freehand, an untrusted repository fails with trust guidance before any
      task runs.
