# Architecture

This document gives a high-level view of how MyForge is structured and how the main subsystems fit together.

For a detailed, codebase-grounded reference covering package boundaries, runtime data flow, implementation patterns, testing, and extension guidance, see [Project Architecture Blueprint](Project_Architecture_Blueprint.md).

## Two ways to run MyForge

MyForge is deliberately **two front doors over one file-backed state machine**. Both paths produce the same artifacts and can be mixed on the same project.

| Path | Entry point | Where review happens | Best for |
|---|---|---|---|
| **In-harness / terminal** | `forge-launcher go` (terminal) or the `/forge` skill in an agent session (Copilot, Claude Code, opencode, Freehand, or generic `.agents`) | The harness conversation and the terminal | A single guided command; headless/CI; users who live in an agent session |
| **Forge Console** | `forge-launcher console` (local web UI) | The browser: guided lifecycle, brief review, board/tasks/logs, and run controls | Visual monitoring/control and a browser-first workflow |

The Console is a projection over the same files the CLI and skills write; it is optional, not a second engine. See [forge-console.md](docs/forge-console.md), [prompt-playbook.md](docs/prompt-playbook.md), and [running-with-freehand.md](docs/running-with-freehand.md).

```mermaid
flowchart TD
    Person["Project owner / operator"]

    subgraph Entry["Two front doors"]
        Go["forge-launcher go"]
        Forge["/forge skill"]
        Console["forge-launcher console"]
    end

    Author["Authoring: idea → reviewed PRD + features<br/>(interactive gate, ADR-060)"]
    Derive["Derivation: agent team → project skills"]
    Compile["forge-execution-adapter → docs/EXECUTION-MANIFEST.json"]
    Engine["forge-workflow-engine<br/>scheduler · retries · verification · state"]
    Adapters["Harness adapters<br/>opencode · copilot · claude · freehand · openai · stub"]
    State[("docs/<br/>PRD · features · manifest · WORKFLOW-STATE.json · PROGRESS.md · audit · artifacts")]
    View["Console projection · Forge MCP (read-only)"]

    Person --> Go
    Person --> Forge
    Person --> Console
    Go --> Author
    Forge --> Author
    Console --> Author
    Author --> Derive
    Derive --> Compile
    Compile --> Engine
    Engine --> Adapters
    Adapters --> State
    Engine --> State
    State --> View
    Console --> View
```

## Overview

MyForge is a PRD-first orchestration system for turning an idea into an implemented project. The flow is intentionally split into layers:

1. **Authoring and intake** - the launcher and driver collect the idea, create or update the repository, and gather the PRD and supporting context.
2. **Planning and agent generation** - the system turns the PRD into a team of specialist agents and, in a separate authoring stage, supporting skills.
3. **Execution orchestration** - the workflow engine runs the tasks, tracks state, and handles replay and resumption.
4. **Observation and control** - the Console exposes runs, logs, artifacts, and task controls through a local web UI; the read-only Forge MCP server exposes the same plan to a single agent loop.

## Core components

### Launcher and Forge driver

The launcher is the user-facing entry point. It is responsible for:

- creating or selecting a repository,
- bootstrapping the MyForge templates into the target harness,
- collecting the idea and optional PRD context,
- launching the build path or handing off to the execution engine.

It lives in [scripts/forge-launcher](scripts/forge-launcher). In addition to the original guided wizard, it provides:

- `forge-launcher go` - a self-driving driver that advances an existing project to its next checkpoint (bootstrap if needed, idea capture, interactive PRD handoff, then team -> skills -> manifest -> detached engine), and delegates to the new-project wizard when the directory has no repository yet;
- `forge-launcher resume`, `--headless`, `--draft`, and `--non-interactive` for stage-based and CI operation.

The `/forge` dispatcher skill (`templates/skills/forge/`) is the in-session counterpart of `go`: it reads repository state and reports or runs exactly one next action, delegating to the stage skills rather than reimplementing them.

### Workflow engine

The workflow engine is the execution core. It reads the compiled manifest, schedules tasks, tracks their state, and persists progress so runs can pause and resume.

Key responsibilities:

- dependency-aware task execution,
- concurrency management,
- replay and resume behavior,
- state persistence in the repository's `docs/` files.

The main reference is [docs/workflow-engine.md](docs/workflow-engine.md).

### Execution adapter

The execution adapter compiles the authored project and team definitions into
`docs/EXECUTION-MANIFEST.json`. It is a compile-time boundary, not the runtime
retry or task scheduler. It is responsible for:

- mapping requirements and ownership into stable task definitions,
- producing and validating the execution manifest,
- preserving the source layout and task metadata needed by the engine.

### Harness adapters

The engine dispatches each task through a pluggable harness adapter: OpenCode,
Copilot, Claude Code, Freehand, OpenAI API, or the offline stub. The **Freehand
adapter** is a single-loop adapter: it invokes `freehand -p <task> --json`,
inlines the owning agent persona, captures session/status/usage, and fails fast
in its `prepare()` step when the repository is not trusted or `freehand doctor`
fails. It also marks `supportsSubAgents = false`, so phase-scoped runs execute
tasks directly under their owner persona instead of through the
`project-orchestrator` lead.

Freehand is also an **authoring runner** (`freehand -p` for headless stages,
`freehand <message>` for interactive sessions), so team and project-skill
derivation can run on Freehand rather than falling back to opencode.

### Freehand profile

Choosing Freehand (`--harness freehand`, an alias for `.agents`) records an
opt-in profile in the repository:

- `docs/authoring-config.json` -> `runner: freehand`,
- `docs/engine-config.json` -> `harness: freehand`,
- a managed `AGENTS.md` orientation block (`<!-- forge:begin -->` /
  `<!-- forge:end -->`), preserving existing content,
- `disable-model-invocation: true` on the stage skills, leaving `/forge` as the
  single model-visible skill.

Preflight checks (binary, `freehand doctor`, trust) fail fast before authoring
or execution spends work on an unusable environment.

### Forge MCP server

The engine package ships a **read-only** MCP server (`forge_status`,
`forge_next_task`, `forge_task`, `forge_manifest`) so a single-loop harness can
query the plan without parsing state files. It never mutates a task; completion,
verification, retries, and commits stay with the engine.

### Forge Console

The Forge Console is a local web UI over the same artifacts produced by the launcher and engine. It does not replace the CLI; instead, it provides a browser-based view for:

- project selection,
- run overview,
- board and task views,
- logs and artifacts,
- pause, stop, resume, and replay controls.

The main reference is [docs/forge-console.md](docs/forge-console.md).

## Runtime data flow

A typical run follows this path:

1. The launcher, `go` driver, or `/forge` skill creates or opens a project and bootstraps the harness files.
2. The PRD and supporting docs are captured or generated interactively (ADR-060).
3. The agent team and independently authored skills are assembled; the execution adapter compiles the manifest.
4. The workflow engine executes the manifest through a native harness adapter and owns retries and verification.
5. The Console reads the generated state and artifacts to present progress; the MCP server exposes the same plan read-only to an in-session loop.

## Repository layout

- [templates](templates) - reusable agent and skill templates bootstrapped into target repos, including the `/forge` dispatcher, stage skills, engine package, and MCP server.
- [scripts](scripts) - launcher wrappers, the launcher package, and the Freehand profile module.
- [docs](docs) - user guidance, deep dives, ADRs, release notes, and generated artifacts.
- [README.md](README.md) - project landing page and quick-start entry point.

## Design principles

- **PRD-first** - implementation should not begin until the quality gate is reviewed.
- **Automation with review boundaries** - mechanical work can be automated, but important decisions should remain visible and reviewable.
- **Stateful execution** - runs should be resumable and inspectable.
- **Cross-harness portability** - the same workflow should work across supported agent runtimes, including single-loop harnesses such as Freehand.
- **One state, many projections** - the Console, CLI, skills, and MCP server all read and write the same repository artifacts.
