---
name: forge-execution-adapter
description: "Discover an MyForge repository, compile its PRD and generated agents into a structured execution manifest, and keep runtime checkpoints synchronized with docs/PROGRESS.md for native Forge execution."
disable-model-invocation: true
---

# Skill: Build a Forge Execution Adapter

You are bridging an **MyForge-authored repository** to an **execution backend**. Your job is to discover the repo's generated artifacts, compile them into a structured execution contract, and keep that contract synchronized with runtime progress so an external runner can execute the build reliably.

This skill does **not** replace MyForge. It starts **after** the forge has already produced:

- `docs/PRD.md`
- `docs/PROGRESS.md` (optional on first run)
- `.agents/agents/*.md` (or the harness-specific equivalent — see `forge-build-agent-team/references/detect-harness.md`)
- `.agents/skills/*/SKILL.md` (or harness-specific equivalent)

## Embedded Tooling (Portable Install)

This skill package is self-contained. If this directory is installed as `.agents/skills/forge-execution-adapter/`, the helper scripts are available at:

- `./scripts/adapter.ts`
- `./scripts/discovery.ts`
- `./scripts/compiler.ts`
- `./scripts/progress.ts`
- `./scripts/types.ts`

When the user asks for a contract-driven execution bridge, run commands from this skill directory:

```bash
npm install
npm run forge-execution-adapter -- inspect
npm run forge-execution-adapter -- compile
npm run forge-execution-adapter -- inspect --harness-root .github
npm run forge-execution-adapter -- compile --harness-root .github
npm run forge-execution-adapter -- status
```

The CLI auto-detects the repository root, so it can be run from inside the skill folder.

### Task granularity

Before team generation, run `npm run validate-prd -- /absolute/path/to/project`
from this skill directory. This read-only authoring gate validates decomposition,
planned task contracts, concrete outputs, references and dependencies without
requiring generated agents or running implementation commands. For additive
features append `--feature docs/features/<name>.md`. Compilation still validates
actual generated owners. See the shared contract for task-size and test reviews.

New plans use fenced `forge-task` JSON objects inside phase headings. Follow
[the shared authoring contract](../forge-build-prd/references/task-contract.md).
Compilation preserves these tasks without heuristic splitting, requires explicit
generated specialist owners, rejects unresolved task dependencies and cycles,
and wires prerequisite task/phase artifacts into inputs. Human-review contracts
have no agent owner and are excluded from unassigned-agent warnings.

Legacy checkbox plans remain supported with per-task migration warnings.
`compile` decomposes legacy PRD phases at a configurable granularity:

```bash
npm run forge-execution-adapter -- compile                       # fine (default)
npm run forge-execution-adapter -- compile --granularity fine    # explicit
npm run forge-execution-adapter -- compile --granularity coarse  # legacy 1-bullet-per-task
```

- **`fine` (default)** produces smaller, chained tasks for better progress
  visibility and fewer long-running tasks:
  - an indented sub-bullet under a bullet becomes its own task (the parent
    bullet acts as a container and its text is prefixed as context);
  - an oversized bullet (multi-sentence / roughly >160 chars) is split at
    sentence/segment boundaries into chained tasks;
  - every emitted task keeps owner matching, the linear `dependencies` chain,
    and artifact `inputs`/`produces` wiring.
  - Split tasks are reported as compile warnings so the result can be reviewed.
- **`coarse`** reproduces the legacy behavior exactly: every bullet line (any
  indentation) becomes one task in source order.

The chosen granularity is recorded on the manifest as `granularity: "coarse" |
"fine"`, so a run's decomposition is traceable. Recompiling a manifest at a
different granularity produces a new task set — start a fresh engine run
(`rm docs/WORKFLOW-STATE.json`) rather than mixing with an in-progress run.

### Compile Source: Canonical Features

`compile` requires `docs/PRD.md` + `docs/features/*.md` for every
solution. Historical source documents never contribute tasks or commands.
Missing canonical files require authoring or conversion before compilation.

- **Features** - `docs/PRD.md` + `docs/features/*.md`.
  The compiler reads the vision's `## 14. Features` dependency table, orders the
  features topologically (dependencies first), and compiles each feature's
  `## 5. Implementation Tasks` / `### Phase N:` blocks into manifest phases.
  Phase ids are feature-tagged (e.g. `BUDGETS-2`) so task ids stay globally
  unique across features; the manifest records `sourceLayout: "features"` and
  `featureOrder`. If a feature has no phase headings, a single phase is
  synthesized from its `## 3. Functional Requirements` bullets (warned). If the
  vision has no dependency table, features compile in lexical order (warned).

### Team validation + responsibility matrix (always at compile)

Every `compile` run performs a deterministic **team-validation gate** (mirroring
`forge-build-agent-team` Step 7) and writes
`docs/agent-responsibility-matrix.md`:

- **Unassigned tasks** — any task without an `ownerAgent` (flagged as a warning).
- **Duplicate file owners** — an expected output file claimed by more than one
  agent (flagged as a warning).
- **Orphan agents** — generated agents that own no task (flagged as a warning).

The matrix records the validation results plus an ownership table
(agent × phase × task × outputs) and the phase execution order. Its path is
recorded on the manifest as `responsibilityMatrixPath` and surfaced in the
workflow engine's pre-run summary.

```bash
npm run forge-execution-adapter -- compile
# → docs/EXECUTION-MANIFEST.json
# → docs/agent-responsibility-matrix.md
```

## Process

### Step 1: Discover the Forge Repo

Resolve the repository root and detect which harness directory is active:

- `.agents/`
- `.github/`
- `.claude/`
- `.opencode/`

Load:

- the PRD
- the current `docs/PROGRESS.md` state if it exists
- all generated agent files
- all installed skill files

Without `--harness-root`, selection prefers roots with actual generated agent
Markdown, then agent directories, then skills directories, and emits ambiguity
warnings. Pass `--harness-root <.github|.agents|.opencode|.claude>` to pin the
root; the selected root is preserved through `inspect`, `compile`, and launcher
recompilation.

### Step 2: Compile a Neutral Execution Manifest

Convert the forge outputs into a structured manifest containing:

- phases
- tasks
- owning agent
- sequential dependencies
- expected output files
- validation commands
- approval gates
- compile warnings for anything ambiguous
- **`inputs`** — artifact types consumed as context by the task (optional, used by forge-workflow-engine for context projection)
- **`produces`** — artifact type the task must create on completion (optional)

The manifest is a **contract**, not a prompt. Preserve uncertainty as warnings instead of inventing certainty.

### Step 3: Synchronize Runtime Progress

Keep runtime checkpoints aligned with `docs/PROGRESS.md`:

- mark completed tasks
- set the next current task
- preserve blockers and notes
- append an immutable audit event for each checkpoint mutation

The checkpoint flow should make "resume from last checkpoint" possible even when execution moves to another machine or backend.

### Step 4: Hand Off to the Runner

Once the manifest exists and progress is synchronized, hand the structured contract to the execution backend. Execution is phase-ordered by default. Parallel dispatch is supported via `--concurrency <n>`, but only for harness backends that declare `supportsConcurrency` (see ADR-021), and it requires a clean working tree: the engine runs each concurrent task in its own `git worktree` and refuses to start if uncommitted work would be invisible to a task (ADR-056). Declaring disjoint `expectedOutputs` for independent tasks is what lets them overlap.

---

## Artifact Directory Convention

When `forge-workflow-engine` runs a build against the compiled manifest, it stores task output artifacts in:

```
docs/artifacts/
  architecture/     ← decision artifacts (solution.architecture)
  implementation/   ← work artifacts (implementation.result)
  testing/          ← evidence artifacts (test.result)
  review/           ← work artifacts (code.review)
```

Each file is a compact JSON document — not the full agent output, but a structured summary with a `payload` field containing details for downstream agents that need them. Downstream agents receive only the projected summary, which is the source of token savings.

The adapter does not create this directory — it is created on demand by the workflow engine. However, if the adapter detects that `inputs`/`produces` fields are absent from manifest tasks, it should emit a warning encouraging the user to annotate the manifest for optimal context projection.

---

## Output Files

By default the embedded tooling writes:

- `docs/EXECUTION-MANIFEST.json` -compiled neutral execution contract
- `docs/EXECUTION-AUDIT.jsonl` -append-only audit trail for checkpoint mutations
- `docs/PROGRESS.md` -synchronized execution status in the existing forge format

---

## Gotchas

- **Do not re-author the PRD.** If the PRD is ambiguous, preserve that ambiguity as manifest warnings. The adapter compiles; it does not redesign.
- **Do not assume `.agents/` only.** Normalize `.github/` and `.claude/` roots the same way bootstrap does.
- **Do not invent ownership when the match is weak.** Leave `ownerAgent` empty and emit a warning rather than assigning the wrong specialist.
- **Use canonical sources only.** The adapter compiles vision + features. If a feature doc has no
  compilable phases or the vision lacks a dependency table, surface a warning.
- **Keep checkpoints append-only in the audit log.** `docs/PROGRESS.md` is mutable state; the audit log is the immutable record.

---

## Validation

Before reporting success:

- [ ] Harness root was detected and reported
- [ ] At least one agent file and one skill file were discovered
- [ ] Canonical feature documents were parsed into at least one phase
- [ ] `docs/EXECUTION-MANIFEST.json` was written with warnings for ambiguities
- [ ] `docs/agent-responsibility-matrix.md` was written with the team-validation results
- [ ] `docs/PROGRESS.md` stayed consistent with the manifest checkpoint state
- [ ] `docs/EXECUTION-AUDIT.jsonl` contains the latest checkpoint mutation
