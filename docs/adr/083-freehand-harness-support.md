# ADR-083: Freehand harness support and the single-loop execution profile

**Date:** 2026-12-08
**Status:** Accepted
**Relates to:** ADR-060 (Requirements authoring is always interactive), ADR-082 (Single entry point driver)

## Context

Freehand is an agent harness with a very different shape from GitHub Copilot,
Claude Code, and opencode. It is a single agent loop with no native sub-agent
dispatch and no fixed slash-command table. It reads project instructions
(`AGENTS.md`) and project skills from `<repo>/.agents/skills/` only when the
repository is trusted, and it offers a headless interface, `freehand -p TASK`,
that runs one task and writes activity to stderr, a final summary to stdout, and
with `--json` a stream of session/result events including token and cost usage.

MyForge's execution layer assumed a harness with named-agent dispatch and a
per-task CLI adapter. Without a Freehand adapter, a Freehand user could drive
authoring but not execute the compiled manifest.

## Decision

- Add a native **`freehand` engine adapter** to `forge-workflow-engine` that
  invokes `freehand -p <execution instruction> --json` per task, parses the
  `session`/`result` events, captures the session name for `--resume` phase
  reuse, and maps the reported usage/cost into the engine's run state.
- Always **inline the owning agent persona** into the task execution file. Freehand
  does not load `.agents/agents/` persona files, so native agent selection is not
  available; the generated team remains context rather than dispatch targets.
- Treat an **untrusted repository** as a configuration failure. A headless run
  cannot ask for trust, and silently omitting `AGENTS.md` and project skills
  would run tasks without the project contract.
- Treat **`--harness freehand`** as an alias for the generic `.agents` bootstrap
  root, because that is where Freehand looks for project skills.
- Document the **single-loop profile** in `docs/running-with-freehand.md`:
  default `--session-scope task` for a fresh, isolated conversation per task;
  phase scope via `--resume`; the in-session alternative that executes tasks
  directly from the manifest; and the honest limits (no sub-agents, no fixed
  slash-command table, independent sessions under parallel runs).

## Consequences

A Freehand user can bootstrap, author, compile, and execute the full pipeline
without another harness installed. Execution is sequential per task by default,
which matches Freehand's context model and MyForge's compact task contracts.
The engine keeps ownership of ordering, retries, worktrees, output verification,
commits, and durable state, so Freehand supplies only the per-task model turn.
The specialist team no longer implies concurrent agents, which is accurate for
Freehand and is documented rather than hidden.

## Alternatives considered

- **No adapter; document manual in-session execution only.** Rejected: it gives
  up durable state, retries, worktree isolation, and usage capture that the
  engine already provides.
- **A stub-like adapter that pretends to succeed.** Rejected: it would mark
  tasks complete without execution.
- **Run Freehand's interactive session under an engine-managed terminal.** Rejected
  as fragile and unnecessary; `freehand -p` is the supported headless contract.
- **Map Freehand to an existing adapter (opencode/claude).** Rejected: their
  invocation, output envelopes, trust model, and session semantics differ.
