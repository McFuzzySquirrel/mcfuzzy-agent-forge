# Testing guide

> For product-level smoke tests of the different run paths (engine vs in-session,
> stub, Console, headless), see [run-path-test-guide.md](run-path-test-guide.md).

This guide captures the current testing workflow for MyForge. It is intentionally focused on the commands and entry points that exist in the repository today.

## 1. Fastest validation path

For day-to-day verification, run the launcher package tests and type checks from the package directory:

```bash
cd scripts/forge-launcher
npm install
npm test
npm run typecheck
```

These commands cover the current launcher implementation, including bootstrap, draft flow, resume flow, engine-run forwarding, and the console path.

## 2. What the automated suite covers

The current package-level test suite exercises the main launcher behaviors:

- bootstrap behavior and path rewriting,
- launcher flow generation and dry-run behavior,
- engine-run argument handling and persistence,
- resume flow behavior,
- console entry-point behavior.

The workflow-engine package uses an explicit recursive Node-based test
discovery entry point. It includes root and nested `.test.ts` files and fails
when no tests are discovered, rather than relying on shell-specific glob
expansion. Each test file has a default 120-second timeout, so a stuck worker
fails before the GitHub job's 15-minute deadline. From the engine package
directory, use `npm test -- --test-timeout=300000` to override this for debugging.
OpenCode lifecycle tests also have 15-second individual deadlines and verify
the actual server PID is gone, not just its Windows command wrapper.

### Console browser acceptance

The Console screenshot tool also provides browser-driven acceptance against the
actual Console server and deterministic fixture Projects. From the repository
root, install the launcher and tool dependencies once, then run:

```bash
npm ci --prefix scripts/forge-launcher
npm ci --prefix tools/console-screenshots
npm run acceptance --prefix tools/console-screenshots
```

Acceptance builds the launcher and exercises user-visible authoring, review,
Project switching and lifecycle destinations, Project files links, and
confirmed Stop behavior. It does not regenerate screenshots. It requires
Chrome (`google-chrome` on `PATH` or `CHROME_PATH`); `ffmpeg` is only needed for
capture generation.

The completed Linux Node 22.22.2 baseline is engine 138/138 (including the
latest process-cleanup and replay-cancellation regressions), launcher 110/110,
and execution adapter 22/22 after `npm ci`; earlier 130/130 and targeted
baselines remain historical. A repository workflow now configures a Node 22
matrix for Linux and
Windows across the launcher, execution adapter, workflow engine, and skill
review packages. It also runs the team validation gate plus launcher build and
version checks. In run
[34192337962](https://github.com/McFuzzySquirrel/mcfuzzy-agent-forge/actions/runs/34192337962),
all seven other matrix jobs passed, but the Windows engine job stopped reporting
after test 133 and reached its 15-minute deadline. Linux completed 199 tests
(198 passed, one skipped). The v3.66 shutdown fix addresses the Windows owned
server cleanup wait; that historical run is not evidence of the fix passing CI.

To run the same package checks locally from the repository root:

```bash
npm ci --prefix templates/skills/forge-execution-adapter
npm ci --prefix scripts/forge-launcher
npm ci --prefix templates/skills/forge-workflow-engine
npm ci --prefix templates/skills/forge-skill-review

npm run typecheck --prefix scripts/forge-launcher
npm test --prefix scripts/forge-launcher
npm run typecheck --prefix templates/skills/forge-execution-adapter
npm test --prefix templates/skills/forge-execution-adapter
npm run typecheck --prefix templates/skills/forge-workflow-engine
npm test --prefix templates/skills/forge-workflow-engine
npm run typecheck --prefix templates/skills/forge-skill-review
npm test --prefix templates/skills/forge-skill-review
node --test templates/skills/forge-build-agent-team/scripts/validate-team.test.mjs
npm run build --prefix scripts/forge-launcher
npm run check:version --prefix scripts/forge-launcher
```

The package also has a dedicated smoke-test script for terminal-launch support under [scripts/smoke-test-launcher-terminal-support.sh](../scripts/smoke-test-launcher-terminal-support.sh).

## 3. Manual smoke test for a full local run

Use this flow when you want to verify the whole experience end to end.

### Prerequisites

- Node.js 18+
- Git
- A compatible harness such as GitHub Copilot, Claude Code, or opencode

### Step 1: Install the launcher from source

```bash
git clone https://github.com/McFuzzySquirrel/mcfuzzy-agent-forge.git
cd mcfuzzy-agent-forge/scripts/forge-launcher
npm install                               # install package deps from the fresh clone
npm pack
npm install -g ./forge-launcher-1.0.0-beta.6.tgz
```

### Step 2: Create a fresh project

```bash
mkdir -p /tmp/myforge-smoke
cd /tmp/myforge-smoke
forge-launcher --non-interactive
```

Use environment variables if you want to drive the setup without interactive input:

```bash
export FORGE_HARNESS_CHOICE="2"
export FORGE_REPO_NAME="my-smoke-app"
export FORGE_REPO_PARENT_DIR="/tmp/myforge-smoke"
export FORGE_IDEA="A simple todo app"
export FORGE_YN_DEFAULT="y"
forge-launcher --non-interactive
```

This bootstraps the repository and then stops with the command to author the PRD.
Requirements are always interactive (ADR-060), so a non-interactive run never
drafts one. Continue the flow by authoring the PRD in a harness session, then
running `forge-launcher resume` — the team, project-skill, manifest, and build
stages then run unattended.

### Step 3: Verify the bootstrapped repository

Confirm that the new project contains the expected structure:

```bash
ls my-smoke-app
```

You should see the harness bootstrap files, docs directory, and initial project files.

### Step 4: Try the console locally

From the generated repo or from anywhere with the installed launcher:

```bash
forge-launcher console --repo /tmp/myforge-smoke/my-smoke-app --no-open
```

This checks that the console can start and serve the local web UI.

## 4. Engine-run smoke test

For a lightweight engine check, run the launcher in dry-run or stub mode where possible:

```bash
forge-launcher engine-run --repo /tmp/myforge-smoke/my-smoke-app --harness stub --yes --dry-run
```

This verifies that the engine-run path resolves the repo, selects the workflow engine package, and builds the command correctly without launching the full workflow.

## 5. Helpful checks when debugging

If a flow fails, confirm the following before digging deeper:

- the repo contains the expected harness folder such as `.agents/`, `.github/`, `.claude/`, or `.opencode/`,
- the launcher package is installed or built locally,
- the workflow-engine and execution-adapter packages exist under the chosen harness root,
- the repo has the expected docs files such as `docs/IDEA.md`, `docs/PRD.md`, or `docs/engine-run.log` depending on the stage reached.

## 6. Recommended validation checklist

Before shipping a change, verify:

- [ ] launcher tests pass,
- [ ] type checks pass,
- [ ] a fresh non-interactive bootstrap works,
- [ ] the console launches locally,
- [ ] any changed docs still match the actual CLI behavior.

> [!WARNING]
> The committed Console screenshots and older walkthrough imagery are historical
> and may predate current controls. Do not use them as evidence that the current
> browser UI, layout, or accessibility behavior has been verified; refresh the
> screenshots before making current-browser claims.
