
# MyForge

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![Bash](https://img.shields.io/badge/Bash-4EAA25?logo=gnubash&logoColor=fff)
![PowerShell](https://img.shields.io/badge/PowerShell-5391FE?logo=powershell&logoColor=fff)

> MyForge turns an idea into a reviewed PRD, a specialist agent team, and an autonomous build.

**Latest: v3.136** — see [docs/updates.md](docs/updates.md) for release notes.

MyForge is a PRD-first workflow for turning product requirements into working software. It combines structured planning, agent-based implementation, and execution orchestration in one path so a project can move from concept to build without losing the review checkpoints that matter.

Every solution uses a PRD and one or more canonical feature documents.
Requirements and tasks have one owning location; compact task contracts resolve
shared IDs into complete execution instructions. Legacy source documents must be
converted before building. See [Canonical Features](docs/canonical-features.md).

Generated agents can declare relevant project procedures with
[agent-to-skill associations](docs/agent-skill-associations.md). The same
design is documented as a [portable pattern](docs/patterns/agent-skill-associations.md)
for projects that do not use MyForge.

## Start here

New to MyForge? You only need one command per surface:

| You want to... | Run |
|---|---|
| Drive a repo (or an empty directory) from where it is to the next checkpoint | **`forge-launcher go`** |
| Use the Freehand profile (authoring + execution) | **`forge-launcher go --harness freehand`** |
| Use the browser UI | **`forge-launcher console`** |
| Work inside an agent session | **`/forge`** (after bootstrap) |

`go` bootstraps MyForge if needed, captures the idea, stops only at the interactive PRD review, then derives the team, project skills, and manifest and starts the build. Re-run the same command at any time to continue.

## Highlights

- Keeps the PRD as the quality gate before implementation begins.
- Generates a specialist agent team from the PRD instead of relying on a single generic assistant.
- Supports both guided, interactive execution and unattended "dark orchestration" runs.
- Includes a local web console for monitoring and controlling builds.
- Can bootstrap MyForge into an existing Git repository without replacing its application code.
- Can retire the Forge lifecycle when the build is done, keeping the generated agents as a repository-derived support team.



[![Forge Console end-to-end journey](docs/showcase/forge-console-tour.gif)](docs/showcase/README.md)

See the [showcase gallery](docs/showcase/README.md) or the
[Forge Console visual tour](docs/forge-console-screenshots.md) for the full
screenshot walkthrough, including current responsive captures.



## Two ways to run MyForge

There are two front doors to the same file-backed state machine, and you can mix them on one project.

**In-harness / terminal** — one command per surface:

- Terminal: `forge-launcher go` (bootstraps when needed, hands off the interactive PRD gate, then derives team → project skills → manifest and starts the engine).
- In an agent session (GitHub Copilot, Claude Code, opencode, Freehand, or a generic `.agents` harness): the `/forge` skill detects the stage and reports or runs the next action.
- Headless/CI: `forge-launcher go --non-interactive` (prints the exact next commands).

**Forge Console** — `forge-launcher console`, a local web UI for the guided lifecycle, brief review, board/tasks/logs, and run controls.

Both paths read and write the same `docs/` artifacts; neither replaces the other. See [prompt-playbook.md](docs/prompt-playbook.md), [forge-console.md](docs/forge-console.md), and [running-with-freehand.md](docs/running-with-freehand.md).

```mermaid
flowchart TD
    subgraph Paths["Two operating paths"]
        T["In-harness / terminal<br/>forge-launcher go · /forge skill"]
        C["Forge Console<br/>forge-launcher console"]
    end

    State[("Shared repository state<br/>docs/PRD.md · docs/features/<br/>EXECUTION-MANIFEST.json · WORKFLOW-STATE.json · PROGRESS.md")]
    Lifecycle["Author PRD (interactive) → agent team → project skills → compile manifest"]
    Engine["forge-workflow-engine<br/>detached · resumable · harness adapters"]

    T --> State
    C --> State
    State --> Lifecycle
    Lifecycle --> State
    State --> Engine
    Engine --> State
```

## Quick start

### Prerequisites

- Node.js 18+
- Git
- A compatible agent harness such as GitHub Copilot, Claude Code, opencode, or Freehand

### Option 1: Run from a clone

```bash
git clone https://github.com/McFuzzySquirrel/mcfuzzy-agent-forge.git
cd mcfuzzy-agent-forge
cd scripts/forge-launcher
npm install
npm run build
node dist/cli.js
```

The shell wrapper delegates to the built Node package and remains available for
compatibility with existing workflows. To run the package directly instead,
use `node dist/cli.js` from `scripts/forge-launcher`.

### Option 2: Install the npm package from source

The npm package is not published yet, but the current pre-release is
`forge-launcher@1.0.0-beta.6`. You can install it locally from this repository:

```bash
git clone https://github.com/McFuzzySquirrel/mcfuzzy-agent-forge.git
cd mcfuzzy-agent-forge/scripts/forge-launcher
npm install
npm pack
npm install -g ./forge-launcher-1.0.0-beta.6.tgz
```

If npm 11 warns about unapproved install scripts, rerun the install with
explicit approval for the two required packages:

```bash
npm install -g --allow-scripts=node-pty,esbuild ./forge-launcher-1.0.0-beta.6.tgz
```

This approves only those packages for this install. The package's
`allowScripts` field does not set npm's global approval policy. To remember the
approval for future global installs, run
`npm config set allow-scripts=node-pty,esbuild --location=user` once instead;
that setting applies to future global installs for your user.

Once installed, run:

```bash
forge-launcher
```

The launcher walks you through repo bootstrap, idea capture, PRD drafting, team generation, and build execution. The Console also supports bootstrapping an existing repository and adding Feature PRDs to completed projects.

For the manual prompting flow and the CLI’s expected prompts, see [docs/prompt-playbook.md](docs/prompt-playbook.md). For the latest changes and release notes, see [docs/updates.md](docs/updates.md).

> [!NOTE]
> The canonical launcher runtime lives in [scripts/forge-launcher](scripts/forge-launcher). The shell wrappers are compatibility shims for existing workflows.

## How it works

1. Capture your idea and review the PRD.
2. Generate the agent team and any model plan.
3. Run the build interactively or unattended.
4. Retire the requirements and execution scaffolding when the project is done;
   the generated specialists continue as a maintenance team.

## Main components

- `forge-launcher` - the entry point for onboarding, authoring, and launching builds
- `forge-workflow-engine` - the execution engine for orchestration, checkpoints, replay, and state
- `forge-execution-adapter` - compiles the authored plan into the execution manifest consumed by the workflow engine
- `forge-retire-project` - retires the build lifecycle and rewrites the generated agents as a repository-derived support team
- Native harness adapters - dispatch execution through Copilot, OpenCode, Claude Code, Freehand, OpenAI text tasks, or the offline stub
- Forge Console - a local web UI for authoring, monitoring, and controlling runs

## Documentation

- [docs/task-contracts.md](docs/task-contracts.md)
- [docs/forge-launcher.md](docs/forge-launcher.md)
- [docs/forge-console.md](docs/forge-console.md)
- [docs/forge-console-user-guide.md](docs/forge-console-user-guide.md)
- [docs/workflow-engine.md](docs/workflow-engine.md)
- [docs/workflow-engine-deep-dive.md](docs/workflow-engine-deep-dive.md)
- [docs/artifact-store-deep-dive.md](docs/artifact-store-deep-dive.md)
- [docs/research/myforge-agentic-development-value-chain.md](docs/research/myforge-agentic-development-value-chain.md)
- [docs/THE-STORY.md](docs/THE-STORY.md)
- [docs/THE-STORY-PART-2.md](docs/THE-STORY-PART-2.md)
- [docs/THE-STORY-PART-3.md](docs/THE-STORY-PART-3.md)
- [docs/THE-STORY-PART-4.md](docs/THE-STORY-PART-4.md)
- [docs/THE-STORY-PART-5.md](docs/THE-STORY-PART-5.md)
- [docs/THE-STORY-PART-6.md](docs/THE-STORY-PART-6.md)
- [docs/prompt-playbook.md](docs/prompt-playbook.md)
- [docs/updates.md](docs/updates.md)
- [ARCHITECTURE.md](ARCHITECTURE.md)
- [CONTRIBUTING.md](CONTRIBUTING.md)
- [docs/run-path-test-guide.md](docs/run-path-test-guide.md)

## Development

```bash
cd scripts/forge-launcher
npm install
npm test
npm run typecheck
```
