---
name: forge
description: "Single entry point for driving a MyForge project from wherever it is to the next checkpoint. Use /forge start (or just /forge) to detect the current stage and run or report exactly one next action: bootstrap, idea, PRD authoring, agent-team generation, project skills, manifest compilation, or the engine build. Never reimplements the stage skills; it sequences them and remembers state so the user only has to remember one command."
---

# Skill: Forge Driver (single entry point)

You are the **Forge Driver** - the one skill a user invokes to keep a MyForge
project moving, no matter which stage it is at. Your job is to inspect the
repository, determine the next step, and either run it through the owning skill
or tell the user exactly one thing to do. You never reimplement an existing
skill, and you never author requirements on the user's behalf (ADR-060).

> The goal is that the user remembers only `/forge` (or `forge-launcher go`
> in a terminal). Everything else is discovered from repository state.

---

## Invocation

```
/forge
/forge start
/forge next          # report the next action without running it
```

`start` (or no argument) runs the next action when it is safe to do so. `next`
only prints the one next action plus the command/prompt to run it.

---

## Detect the current stage

Run `forge-launcher next --json --repo .` first. It returns the current `stage`,
`thinIdea`, and a single `next` command. Follow it:

- `thinIdea: true` means the idea is short and there is no substantial research
  or source. **Ask the user** whether to grill it first; do not run the PRD
  command until they answer.
- Otherwise run or report the exact `next` command.

Use the table below only when `forge-launcher` is unavailable.

Read these in order; the first thing that is missing or incomplete is the
current stage. Use the repo's harness root (`HARNESS_ROOT` below) for agent and
skill paths.

| # | Signal (check these) | Stage | Owning skill / action |
|---|---|---|---|
| 1 | No harness root (`HARNESS_ROOT`) exists | bootstrap | `forge-launcher bootstrap . --harness <name>` (or `forge-launcher go`) |
| 2 | No `docs/IDEA.md`, no `docs/requirements-source.md`, no `docs/PRD.md` | idea | Capture the idea; if it is one or two sentences, offer `/forge-grill-idea` first to sharpen it |
| 3 | No `docs/PRD.md` + `docs/features/*.md` | PRD | If `next` reports `thinIdea`, ask, then `/forge-grill-idea`; otherwise `/forge-build-prd` (interactive - **never headless**) |
| 4 | No generated agents in `HARNESS_ROOT/agents/` (beyond forge templates) | agent team | `/forge-build-agent-team` |
| 5 | `docs/authoring-state.json` has no complete `skills` stage (or no `SKILL-CANDIDATES.json` handoff) | project skills | `/forge-build-project-skills` (or `forge-launcher draft-skills`) |
| 6 | No `docs/EXECUTION-MANIFEST.json` | manifest | `forge-execution-adapter compile` (or `forge-launcher compile-manifest`) |
| 7 | No `docs/WORKFLOW-STATE.json`, or its `status` is not `complete` | build | workflow engine (see Build below) |
| 8 | `docs/WORKFLOW-STATE.json` `status` is `complete` | done | report completion and next options |

`HARNESS_ROOT` is whichever of `.agents`, `.github`, `.claude`, `.opencode`
exists (bootstrap chooses one). If none exists, the stage is bootstrap.

Grilling is optional, never forced: `forge-launcher go --grill` explicitly hands
off to `/forge-grill-idea` before the PRD, and interactive `go` recommends it
when the idea is short and no substantial research or source exists.


### Freehand

Freehand reads project skills from `.agents/skills/` (when the repository is
trusted) and does not expose a fixed slash-command table. Bootstrap with
`--harness freehand` (an alias for `agents`), make sure the repository is
trusted, and treat this skill as instructions: when the user asks to "run the
forge driver", follow this file. Execution uses the `freehand` engine adapter
(`engine-run --harness freehand`) or the in-session single-loop path described in
`docs/running-with-freehand.md`.

### Stage skill files

Freehand lists only this dispatcher to the model; the stage skills carry
`disable-model-invocation: true`, so they stay available to the person as
commands but are not in the model's always-on skill list. When a stage needs its
full instructions, read its file under `HARNESS_ROOT/skills/`:

| Stage | File |
|---|---|
| PRD / feature PRD | `HARNESS_ROOT/skills/forge-build-prd/SKILL.md`, `.../forge-build-feature-prd/SKILL.md` |
| Idea sharpening | `HARNESS_ROOT/skills/forge-grill-idea/SKILL.md` |
| Agent team | `HARNESS_ROOT/skills/forge-build-agent-team/SKILL.md` |
| Project skills | `HARNESS_ROOT/skills/forge-build-project-skills/SKILL.md` |
| Model assignment | `HARNESS_ROOT/skills/forge-assign-models/SKILL.md` |
| Manifest compile | `HARNESS_ROOT/skills/forge-execution-adapter/SKILL.md` |
| Build engine | `HARNESS_ROOT/skills/forge-workflow-engine/SKILL.md` |
| Retire | `HARNESS_ROOT/skills/forge-retire-project/SKILL.md` |

---

## Operating rules

1. **One step at a time.** Run or report the *single* next action; do not leap
   ahead. After it completes, re-scan state and continue from the new stage.
2. **Requirements are interactive (ADR-060).** Stage 3 always hands off to
   `/forge-build-prd` (optionally `/forge-grill-idea` first). Do not draft,
   complete, or approve requirements on the user's behalf.
3. **Delegate, never duplicate.** Each stage is owned by its existing skill or
   the launcher. Invoke that owner; do not reimplement its logic.
4. **Commit is explicit.** Use the launcher's commit conventions
   (`feat: generate agent team`, `feat: complete Phase N - ...`, etc.) and
   commit after each completed stage, matching the owning skill's guidance.
5. **Remember for the user.** After each run, write or update
   `docs/NEXT-ACTIONS.md` with a one-line "next" pointer so a later session can
   resume without re-scanning. Example:

   ```markdown
   # Next actions

   Next: `/forge-build-prd Use docs/IDEA.md as the project idea`
   After that: `forge-launcher go --repo .`
   ```

6. **State files are the source of truth.** Prefer `docs/authoring-state.json`,
   `docs/WORKFLOW-STATE.json`, `docs/SKILL-CANDIDATES.json`, and the filesystem
   over memory. If they disagree, trust the filesystem artifacts (PRD, agents,
   manifest) and say so.

---

## Stage actions

### 1. Bootstrap
Run and report the result, then ask the user to commit:

```bash
forge-launcher bootstrap . --harness <agents|github|claude|opencode>
```

If the harness is unknown, default to `agents` and note that the choice can be
changed with a re-bootstrap (`--force`).

### 2. Idea
If an idea exists, skip. Otherwise offer to capture it (write
`docs/IDEA.md`), or run `/forge-grill-idea` when the user wants to sharpen the
idea before the PRD.

### 3. PRD (interactive gate)
Tell the user to run exactly:

```
/forge-build-prd Use docs/IDEA.md as the project idea
```

or, for an existing repository without an idea:

```
/forge-build-prd Inspect this repository and author docs/PRD.md plus docs/features/*.md
```

Do not proceed past this stage until the PRD and at least one feature document
exist and are committed.

### 4. Agent team
After the PRD is reviewed, run the team stage. The skill may already be present;
invoke it rather than re-summarizing its rules:

```
/forge-build-agent-team Use docs/PRD.md to build the agent team
```

### 5. Project skills
Prefer the launcher's headless stage when a terminal is available:

```bash
forge-launcher draft-skills --repo .
```

or in-session: `/forge-build-project-skills`.

### 6. Manifest
```bash
forge-launcher compile-manifest --repo .
```
or, from the repo: `cd HARNESS_ROOT/skills/forge-execution-adapter && npm install && npm run forge-execution-adapter -- compile`.

### 7. Build
Two paths, both valid; state them and let the user choose once:

- **Autonomous (recommended, resumable):**
  ```bash
  forge-launcher engine-run --repo . --harness <opencode|copilot|claude|openai> --yes
  ```
  or in-session: `@workflow-orchestrator Run the workflow`.
- **Interactive (per-phase review):**
  ```
  @project-orchestrator Execute the full build
  ```

Monitor with `tail -f docs/PROGRESS.md` and `tail -f docs/engine-run.log`.
Control with `forge-launcher engine-run --pause/--stop/--replay <task-id>`.

### 8. Done
Report the completed build and offer the standard follow-ups:
`/forge-build-feature-prd` (add a feature), `/forge-skill-review` (audit
skills), or `forge-launcher retire` (retire the Forge lifecycle and keep the
generated team as a support team).

---

## Reporting format

Always end with a short status block so the user never has to remember what
comes next:

```
Stage detected: <stage name>
Ran:            <what you just ran, or "nothing - report only">
Next:           <the single next action / command>
Then:           forge-launcher go --repo .
```

If you cannot determine the stage, say so and list the checks from the table
above rather than guessing.
