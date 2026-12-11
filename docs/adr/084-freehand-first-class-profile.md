# ADR-084: Freehand as a first-class authoring runner and single-loop profile

**Date:** 2026-12-08
**Status:** Accepted
**Relates to:** ADR-060 (Requirements authoring is always interactive), ADR-083 (Freehand harness support)

## Context

ADR-083 added a `freehand` engine adapter, so a Freehand user could execute a
compiled manifest. Two gaps remained. First, `--harness freehand` bootstrapped
the generic `.agents` root but the derivation stages (agent team, project skills,
manifest) still selected the `opencode` authoring runner, so a Freehand-only user
needed opencode installed and the stages ran in the wrong harness. Second,
Freehand's single-loop model differs enough that the defaults, always-on
context, trust gate, and extension surface needed explicit treatment rather than
being left to the generic path.

## Decision

- Make **`freehand` a first-class authoring runner**: add it to the runner union,
  build `freehand -p <message>` for headless stages and `freehand <message>` for
  interactive sessions, and expose `freehand models` through
  `authoring-models --runner freehand`.
- When a project explicitly chooses Freehand, persist a **profile**:
  `docs/authoring-config.json` `runner: freehand`, `docs/engine-config.json`
  `harness: freehand`, and a managed `AGENTS.md` block. The block is delimited by
  `<!-- forge:begin -->` / `<!-- forge:end -->`, preserves existing content, and
  is written to `CLAUDE.md` when that is the file the project already uses, so it
  never shadows the project's own instructions.
- **Fail fast on trust and environment**: `go`, `engine-run`, and the adapter's
  `prepare()` check the binary, `freehand doctor`, and the repository trust
  decision before a stage or task runs. A headless run cannot ask for trust, and
  silently omitting `AGENTS.md`/project skills would violate the project
  contract.
- **Trim the model-visible skill list**: stage skills carry
  `disable-model-invocation: true`; only `/forge` is always-on for the model. The
  dispatcher lists the stage skill paths so the model can still read them when
  needed, and people retain command access.
- **Phase scope without sub-agents**: `HarnessAdapter.supportsSubAgents` defaults
  to true. Freehand sets it false; phase scope then runs each task directly under
  its owner persona instead of requiring and delegating through the
  `project-orchestrator` lead.
- Add a **read-only Forge MCP server** (`forge_status`, `forge_next_task`,
  `forge_task`, `forge_manifest`) so a single loop can query the plan without
  duplicating engine completion logic.
- Expose Freehand's provider knobs as first-class environment variables:
  `FREEHAND_PROVIDER`, `FREEHAND_EFFORT`, `FREEHAND_API_BASE`,
  `FREEHAND_API_KEY_ENV`.

All of this is opt-in. The Forge Console, the classic bootstrap harnesses, and
their authoring runners are unchanged.

## Consequences

A Freehand user can bootstrap, author, derive, compile, and build without another
harness installed. The one deliberate human gate remains the interactive PRD
(ADR-060). The generated specialist team is context rather than concurrent
agents, which is accurate for a single loop and is documented rather than
hidden. The Console still works and can open a Freehand authoring session through
its generic PTY backend; the classic flows are untouched.

## Alternatives considered

- **Keep Freehand as an engine-only adapter.** Rejected: it leaves the
  derivation stages on opencode and breaks the single-harness promise.
- **Auto-trust repositories or edit `~/.freehand/config.json` silently.**
  Rejected: trust is a security decision the person owns.
- **Force coarse granularity for Freehand.** Rejected: fine and coarse trade
  process overhead against per-task context size; the user should choose.
- **Build a mutating MCP surface.** Rejected for now: completion, verification,
  commits, and retries already live in the engine and must not be duplicated.
