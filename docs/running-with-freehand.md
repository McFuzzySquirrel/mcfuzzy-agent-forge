# Running MyForge with Freehand

Freehand is an agent harness that is deliberately different from Copilot, Claude
Code, and opencode: it is a single agent loop with no sub-agent dispatch and no
required slash-command surface, and it reads project skills and `AGENTS.md` only
when it trusts the repository. This guide explains which parts of MyForge suit it
and how to run the whole pipeline.

> **Short version:** authoring and planning fit Freehand naturally; execution
> runs through the `freehand` engine adapter (one headless `freehand -p` per task)
> rather than through a fleet of sub-agents.

### What the Freehand profile writes

Choosing Freehand is additive and opt-in. It records:

- `docs/authoring-config.json` → `"runner": "freehand"`, so team and project-skill
  derivation runs through `freehand -p` rather than falling back to opencode.
- `docs/engine-config.json` → `"harness": "freehand"`, so the build executes
  through the Freehand adapter.
- A managed `AGENTS.md` block between `<!-- forge:begin -->` and
  `<!-- forge:end -->` with the entry point, artifact paths, and task-scope
  rules. Existing content is preserved; if only `CLAUDE.md` exists, the block
  goes there so it is not shadowed.
- `disable-model-invocation: true` on the stage skills, so Freehand's model sees
  only `/forge` in its always-on skill list. The stage skills remain available to
  the person as commands and are listed by `/forge`.

The Forge Console, the classic harnesses, and their authoring runners are
unchanged.

---

```mermaid
flowchart TD
    Trust["Trust the repository<br/>(run `freehand` once; records ~/.freehand/config.json)"] --> Profile["Freehand profile<br/>runner + engine harness + managed AGENTS.md"]
    Profile --> Author["Author PRD interactively<br/>/forge → forge-build-prd"]
    Author --> Derive["Derive team + project skills<br/>freehand -p (authoring runner)"]
    Derive --> Manifest["Compile docs/EXECUTION-MANIFEST.json"]
    Manifest --> Build["forge-launcher engine-run --harness freehand"]
    Build --> Loop["One `freehand -p <task> --json` per task<br/>fresh session by default"]
    Loop --> State[("WORKFLOW-STATE.json · PROGRESS.md · audit")]
    State -. "read-only" .-> Mcp["Forge MCP<br/>forge_status · forge_next_task · forge_task · forge_manifest"]
```

## What Freehand supports

| Capability | Freehand behavior | MyForge uses it for |
|---|---|---|
| Project skills | Reads `<repo>/.agents/skills/*/SKILL.md` (and `.freehand/skills`) when the repo is trusted | All Forge stage skills, including `/forge` |
| Project instructions | Reads `AGENTS.md`/`CLAUDE.md` from the repo root down to cwd | Conventions and repository context |
| Headless run | `freehand -p "<task>"` (activity on stderr, final summary on stdout) | Per-task execution by the workflow engine |
| JSON events | `freehand -p "<task>" --json` (one event per line, then `result`) | Session id, status, usage/cost capture |
| Session reuse | `--resume <session>` or `-c` | Phase-scoped execution (`--session-scope phase`) |
| Model/provider | `--model`, `--effort`, `--provider`, `--api-base`, `--api-key-env` | `FREEHAND_PROVIDER`, `FREEHAND_EFFORT`, `FREEHAND_API_BASE`, `FREEHAND_API_KEY_ENV`, or the engine model override |
| Sub-agents | **No** native dispatch to named agent personas | The generated team is inlined as specialist instructions |
| Slash-command API | Skills are instructions the agent reads; not a fixed `/command` table | `/forge` is a readable dispatcher, driven by the session |
| Model-visible skills | `disable-model-invocation: true` hides a skill from the model but keeps it for the person | Only `/forge` is model-visible; stage skills are listed by path |

Freehand's own `freehand skills` command lists skills from
`~/.freehand/skills`; a repository's `.agents/skills/` are included only after the
folder is trusted. Bootstrap targets `.agents/` for exactly this reason.

---

## 1. Bootstrap (once)

```bash
forge-launcher bootstrap . --harness freehand
# same as --harness agents: Freehand reads .agents/
```

or let `go` bootstrap it:

```bash
forge-launcher go --harness freehand
```

`--harness freehand` is an alias for the generic `.agents` root. When passed to
`go` (or `bootstrap`), it also records `freehand` as the authoring runner, records
it as the engine harness in `docs/engine-config.json`, and writes the managed
`AGENTS.md` orientation block. Commit the result so the harness and your
teammates see the same skills:

```bash
git add .agents && git commit -m "chore: bootstrap MyForge"
```

### Trust the repository

Freehand asks whether it trusts a folder the first time you open it
interactively, and records the answer in `~/.freehand/config.json`. **Project
skills and `AGENTS.md` are left out of an untrusted folder.** For a headless run
there is nobody to ask, so the `freehand` adapter reports a configuration
failure with this guidance instead of silently running without the project
contract.

To trust a repository, open it once with `freehand` and accept the prompt (or
set the repository's entry to `"trusted"` in `~/.freehand/config.json`).

The launcher and engine check this **before** spending a stage: `go` and
`engine-run --harness freehand` run a preflight (binary, `freehand doctor`, and
the trust decision) and stop with this guidance instead of failing mid-task. The
adapter's `prepare()` repeats the check for direct `workflow-engine` runs.

---

## 2. Author in the session

Because Freehand has no required slash-command table, the in-session entry point
is the dispatcher skill file:

```
Ask the agent: "Run the forge driver."   # reads .agents/skills/forge/SKILL.md
```

or run the terminal equivalent from a Freehand shell:

```bash
forge-launcher go
```

The `/forge` skill detects the current stage and gives exactly one next action.
You can ask for the same answer directly with `forge-launcher next --json --repo .`;
it reports whether the idea is thin and whether grilling is recommended. The only
step that must be interactive is PRD authoring (ADR-060), which is a normal
conversation in Freehand.

Because the profile records `runner: "freehand"`, the derivation stages also run
on Freehand rather than opencode:

```bash
forge-launcher go                       # team → skills → manifest all via freehand -p
forge-launcher draft-team --repo .      # or one stage at a time
forge-launcher draft-skills --repo .
```

Freehand's `disable-model-invocation` stage skills stay user-invocable; `/forge`
lists their paths for the model.

---

## 3. Execute

### Recommended: the `freehand` engine adapter

```bash
forge-launcher engine-run --repo . --harness freehand --yes
# or, inside the engine package:
npm run workflow-engine -- run --harness freehand
```

The adapter invokes one headless process per task:

```
freehand -p "<short execution-file instruction>" --json [--model <id>] [--resume <session>]
```

- Default `--session-scope task` gives every task a **fresh, isolated session**,
  which matches Freehand's single-loop model and keeps context small.
- `--session-scope phase` reuses one conversation per phase with `--resume`.
- The engine still owns ordering, retries, worktree isolation, output
  verification, auto-commit, and run state. Freehand only supplies the model
  turn per task.
- Token/cost usage comes from the `result` event and is recorded in the run
  state and Console like the other adapters.

Environment overrides:

| Variable | Purpose |
|---|---|
| `FREEHAND_BIN` | Binary to invoke (default `freehand`) |
| `FREEHAND_EXTRA_FLAGS` | Extra flags, e.g. `--provider anthropic --effort high` |
| `FORGE_ENGINE_HARNESS=freehand` | Make Freehand the default engine harness for a project |

The engine model override (`--model` / per-agent `model:`) is passed to
Freehand's `--model`. Use an id that `freehand models` reports, or leave the
override unset to inherit Freehand's session default.

### Alternative: drive it entirely in-session

If you do not want the detached engine, the Freehand session can execute tasks
itself from the compiled manifest and the per-task execution files. This is the
"single loop" profile:

- read `docs/EXECUTION-MANIFEST.json` for order and dependencies;
- execute one task at a time using its execution snapshot;
- verify the task's `outputFiles` and `validationCommands`;
- commit per task;
- start a fresh session (or prune the transcript) between tasks to keep context
  isolated.

This trades the engine's durability and automatic retries for maximum control,
and it is the only path that needs no external CLI at all.

---

## MCP tools for an in-session loop

Freehand supports MCP servers. The engine package ships a **read-only** Forge MCP
server, so a single loop can ask the plan directly instead of parsing JSON or
shelling out:

```bash
# register once (from the repository root)
freehand mcp add forge -- npm --prefix .agents/skills/forge-workflow-engine run forge-mcp -- --repo .
# or, from the engine package:
npm run forge-mcp -- --repo .
```

Tools: `forge_status`, `forge_next_task`, `forge_task`, `forge_manifest`. They
read `docs/EXECUTION-MANIFEST.json` and `docs/WORKFLOW-STATE.json`; they never
mutate a task, so completion, verification, retries, and commits stay with the
engine.

---

## What does not map cleanly

- **Specialist teams.** MyForge generates named agent personas; Freehand has one
  loop. The `freehand` adapter inlines the owning persona into each task's
  execution file instead of dispatching to a sub-agent. The team still shapes
  the work, but it is context, not concurrency.
- **Slash commands.** `/forge-build-prd` and friends are instructions the agent
  reads, not a guaranteed command palette. Stage skills carry
  `disable-model-invocation: true`, so Freehand's model sees only `/forge`; the
  dispatcher names the stage paths and handles the sequencing.
- **Phase-scoped sub-agent delegation.** `--session-scope phase` reuses one
  conversation. For Freehand the engine skips the `project-orchestrator` lead and
  runs each task directly under its owner persona, because Freehand cannot
  delegate to named sub-agents. Task scope remains the default.
- **Parallel runs.** The adapter declares concurrency support, so
  `--concurrency` above 1 starts independent Freehand processes in separate
  worktrees. It works, but each process is a separate session with independent
  provider rate limits; start sequential.

---

## Quick reference

For a checklist across every entry point, see
[run-path-test-guide.md](run-path-test-guide.md).

```bash
# bootstrap + trust
forge-launcher bootstrap . --harness freehand
git add .agents && git commit -m "chore: bootstrap MyForge"

# drive authoring
forge-launcher go                       # or: ask the session to run the forge driver

# compile and execute
forge-launcher compile-manifest --repo .
forge-launcher engine-run --repo . --harness freehand --yes

# optional MCP plan tools for an in-session loop
freehand mcp add forge -- npm --prefix .agents/skills/forge-workflow-engine run forge-mcp -- --repo .

# monitor
tail -f docs/PROGRESS.md
tail -f docs/engine-run.log
forge-launcher engine-run --pause        # after the current task
```
