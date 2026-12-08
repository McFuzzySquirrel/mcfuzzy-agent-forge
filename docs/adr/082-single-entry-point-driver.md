# ADR-082: Single entry point driver for MyForge (`forge-launcher go` and `/forge`)

**Date:** 2026-12-08
**Status:** Accepted
**Relates to:** ADR-060 (Requirements authoring is always interactive), ADR-069 (Skill consolidation and namespacing)

## Context

Driving a MyForge project requires the user to remember several entry points in
the right order: `forge-launcher` (or `bootstrap`), `resume`, `/forge-build-prd`,
`/forge-build-agent-team`, `/forge-build-project-skills`, manifest compilation,
and finally an execution path. The pipeline is already a durable state machine
(`docs/authoring-state.json`, `docs/WORKFLOW-STATE.json`,
`docs/SKILL-CANDIDATES.json`), so the next stage can always be discovered from
the repository. Users instead have to recall it, which is the main source of
friction and forgotten steps.

## Decision

- Add a single **`forge-launcher go`** command that advances a project from its
  current state to the next checkpoint:
  - a non-git directory delegates to the full new-project launcher;
  - an existing repository is bootstrapped when it has no harness root;
  - the idea step prompts only when an idea must be captured;
  - the PRD step remains an interactive handoff (ADR-060) and is the only
    mandatory human gate;
  - team → project skills → manifest are re-derived headlessly via the existing
    re-derive chain;
  - the engine is started detached (or resumed) without a yes/no prompt.
- Add a single in-session **`/forge`** skill that reads the repository state and
  either runs or reports exactly one next action, delegating to the existing
  stage skills rather than reimplementing them.
- Have `/forge` maintain a short **`docs/NEXT-ACTIONS.md`** pointer so the next
  step survives a session boundary and never has to be remembered.
- Do **not** remove or duplicate the existing stage skills or the Console. The
  driver is a sequencing layer over the same state files the stage tools already
  write.

## Consequences

Users need remember only one thing per surface: `forge-launcher go` in a
terminal, or `/forge` in a harness session. Stage names and ordering become
discoverable from repository state. The PRD remains the one deliberate
interactive checkpoint, so "easy" does not silently bypass requirements review.
The new dispatcher adds no new execution semantics; failures still surface
through the owning stage skill or the engine.

## Alternatives considered

- **A single all-in-one prompt that generates the PRD headlessly.** Rejected:
  ADR-060 forbids authoring requirements without a human session.
- **Route everything through the Forge Console.** Rejected: the Console is
  optional, and the terminal/agent-session path must stay first-class for CI and
  headless use.
- **Fold the whole pipeline into one new skill that reimplements every stage.**
  Rejected: it would duplicate logic and drift from the owning skills; a
  dispatcher that delegates keeps one source of truth per stage.
- **No `/forge` skill, only the CLI.** Rejected: in-harness users want a single
  slash command equivalent, and the skill can write the persistent next-step
  pointer for both surfaces.
