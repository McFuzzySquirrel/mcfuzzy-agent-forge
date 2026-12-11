# Forge Launcher

> One command from zero to auto-build. Guides you through creating a repo, bootstrapping MyForge, capturing your idea, and launching the full pipeline.

---

> **Two paths.** `forge-launcher` is the terminal path. The [Forge Console](forge-console.md)
> fronts the same launcher and engine through a local web UI; see the
> [Console user guide](forge-console-user-guide.md) for that path.

## Overview

`forge-launcher` is an interactive terminal script that orchestrates the complete MyForge onboarding flow in a single session:

1. **Pre-flight** -checks that `git` and optional tools (`gh`, `copilot`, `opencode`, `claude`) are installed.
2. **Harness selection** -choose GitHub Copilot, opencode, Claude Code, or generic `.agents`.
3. **Repo creation** -creates a GitHub repository (via `gh`) or initialises a local `git init`.
4. **Bootstrap** -runs the bundled bootstrap into the new repo.
5. **Idea capture** -prompts for your project idea and saves it to `docs/IDEA.md`.
6. **PRD & research** *(optional, recommended)* -add an existing PRD (`docs/PRD.md`) and/or research / seed documents (`docs/research/`). If skipped, the pipeline queues `forge-build-prd` to build a reviewed PRD from the idea first.
7. **Commit + push** -commits the bootstrapped forge, idea file, PRD, and any research docs.
8. **Auto-build launch** - offers the optional **auto-draft** flow: generate the
   PRD, agent team, and project skills as separate reviewable stages, compile
   the manifest, then run the workflow engine now (detached), print its command
   to run later, or build manually. Opens Copilot CLI, opencode, or Claude Code
   in a separate terminal when available, with clear fallback commands if not.
9. **Summary** -prints the repo path, harness, and next steps.

---

## Harness-root and metadata discovery

The launcher resolves one harness root for an invocation and passes that
selection through authoring, team validation, manifest compilation, and Console
team/report/model-override views. For engine-run and Console operations, a
`harnessRoot` recorded in the compiled manifest takes precedence over automatic
detection. An explicit authoring CLI root override remains higher priority.
Discovery uses the structured frontmatter parser and follows this order when no
explicit or manifest-selected root applies:

1. An explicitly selected harness root, when supplied.
2. A root containing generated project agent files.
3. A root containing Forge tooling agents.
4. An agents directory.
5. A skills directory.

The first matching fallback is selected deterministically. The Console does not
merge duplicate agent identities from different roots: team, report, and model
override operations target only the selected harness. This keeps a skills-only
directory from masking a generated team elsewhere and prevents cross-harness
edits.

If a manifest points at a stale or moved harness root, update the selection and
recompile the manifest explicitly. The launcher and Console do not silently
switch to another root, because doing so could edit the wrong team or model
configuration.

---

## Prerequisites

| Tool | Required | Purpose |
|------|----------|---------|
| `node` (18+) | For the npm package | Runs the `forge-launcher` package (canonical implementation) |
| `git` | **Yes** | All harnesses |
| `xdg-open` | Linux desktop optional | Opens the Console, workflow board, and documents automatically |
| `gh` (GitHub CLI) | For GitHub harness | Creates and clones the GitHub repo |
| `opencode` | For opencode harness auto-launch | Spawns the opencode session |
| `claude` | For Claude Code harness auto-launch | Spawns the Claude Code session |
| Bash 4+ | For legacy `forge-launcher.sh` | Linux / macOS |
| PowerShell 5.1+ | For legacy `forge-launcher.ps1` | Windows |

> The launcher is implemented as the cross-platform **`forge-launcher` npm
> package** (see [ADR-023](adr/023-forge-launcher-npm-package.md)). The
> `.sh` / `.ps1` scripts in `scripts/` are thin delegating wrappers kept for
> compatibility and are scheduled for removal.

On Linux, install `xdg-open` from the `xdg-utils` package for automatic browser
and document opening:

```bash
# Debian/Ubuntu
sudo apt install xdg-utils
# Fedora
sudo dnf install xdg-utils
# Arch
sudo pacman -S xdg-utils
```

It is optional. If it is unavailable, MyForge prints the URL or file path for
manual opening. Headless and CI workflows do not require it.

---

## Usage

### npm package (recommended, cross-platform)

> The npm package is a **pre-release** (`forge-launcher@beta`, v1.0.0-beta.6).
> Until it is published, install it locally from the clone (see the README
> "Try the npm launcher locally" section) or use the legacy wrappers below.

```bash
npx forge-launcher@beta [--non-interactive] [--headless] [--draft] [--dry-run] [--debug]
                              [--runner <copilot|opencode|claude|freehand|inherit>]
npx forge-launcher@beta go [--repo <path>] [--harness agents|freehand|github|claude|opencode]
                              [--non-interactive] [--dry-run] [--grill]
npx forge-launcher@beta bootstrap [TARGET_DIR] [--harness agents|freehand|github|claude|opencode] [--force]
npx forge-launcher@beta bootstrap [TARGET_DIR] ... [--init-git]
                              [--runner <copilot|opencode|claude|freehand|inherit>]
npx forge-launcher@beta engine-run [--repo <path>] [--harness <h>] [--concurrency <n>]
                              [--task-timeout-ms <ms>] [--yes] [--dry-run]
                              [--session-scope <task|phase>]
                               [--allow-noop] [--run-validation]
                              [--log-harness-activity|--no-log-harness-activity]
                              [--auto-commit|--no-auto-commit] [--commit-message-template <tmpl>]
npx forge-launcher@beta resume [--repo <path>] [--non-interactive] [--dry-run]
npx forge-launcher@beta next [--repo <path>] [--json]
npx forge-launcher@beta console [--repo <path>] [--port <n>] [--external-origin <https-origin>] [--no-open]
npx forge-launcher@beta draft-prd --repo <path> [model flags]
npx forge-launcher@beta draft-existing-prd --repo <path> [model flags]
npx forge-launcher@beta draft-team --repo <path> [model flags]
npx forge-launcher@beta feature-prd --repo <path> --prompt "Describe the feature"
npx forge-launcher@beta feature-increment --repo <path> --prompt "Describe the increment"
npx forge-launcher@beta feature-increment-continue --repo <path>
npx forge-launcher@beta compile-manifest --repo <path>
npx forge-launcher@beta retire [--repo <path>] [--apply] [--archive] [--keep <glob>]...
                              [--allow-dirty] [--commit] [--run-checks]
npx forge-launcher@beta draft-skills [--repo <path>] [--prd-model <id|inherit>]
                              [--team-model <id|inherit>] [--skills-model <id|inherit>]
npx forge-launcher@beta authoring-config [--repo <path>] [--prd-model <id|inherit>]
                              [--team-model <id|inherit>] [--skills-model <id|inherit>]
                              [--runner <copilot|opencode|claude|freehand|inherit>]
npx forge-launcher@beta authoring-models --repo <path>
                              --runner <copilot|opencode|claude|freehand> [--refresh]
```

When installed globally (`npm install -g forge-launcher@beta`), drop the `npx`.

`bootstrap` takes these options:

- `--harness agents|freehand|github|claude|opencode` - which harness root receives the
  copied agents and skills. Defaults to `agents`; `freehand` is an alias for the
  generic `.agents` root Freehand reads.
- `--force` - overwrite existing Forge files instead of prompting.
- `--init-git` - run `git init` when the target is not a repository yet.
- `--runner copilot|opencode|claude|freehand|inherit` - the authoring runner the
  repository should use. The choice is saved into the new repository's
  `docs/authoring-config.json`, so later authoring runs pick it up without the
  flag. `inherit` means the same as omitting the flag: the repository keeps
  taking its runner from the harness. A repository whose existing
  `docs/authoring-config.json` cannot be read is still bootstrapped; the run
  warns that the runner was not saved.

#### Install locally before publishing

From the clone, install the packed tarball as a global command, or symlink for
development:

```bash
cd scripts/forge-launcher
npm install                               # install package deps from the fresh clone
npm pack                                  # build + stage templates → forge-launcher-1.0.0-beta.6.tgz
npm install -g ./forge-launcher-1.0.0-beta.6.tgz   # global `forge-launcher`

# dev alternative (once dist/ is built): global symlink
npm run build && npm link
```

If npm 11 reports unapproved install scripts, rerun the global install with
explicit approval for the launcher's `node-pty` and `esbuild` scripts:

```bash
npm install -g --allow-scripts=node-pty,esbuild ./forge-launcher-1.0.0-beta.6.tgz
```

This one-time flag approves only these packages for this command; the package's
`allowScripts` field cannot approve scripts for npm's global installation. To
persist the approval for future global installs, run
`npm config set allow-scripts=node-pty,esbuild --location=user` once; this
user-level setting applies to future global installs. `esbuild` installs the
platform binary used by `tsx`, and `node-pty` prepares the Console's native
terminal backend.

Remove either install with:

```bash
npm uninstall -g forge-launcher            # removes a tarball install (or link)
cd scripts/forge-launcher && npm unlink    # drops the `npm link` symlink
```

**Update check.** On startup, `forge-launcher` checks the npm registry (honoring
your configured registry, e.g. a local Verdaccio) once a day and prints a notice
when a newer version is available - prereleases check the `beta` tag, releases
check `latest`. Disable it with `--no-update-check` or
`FORGE_SKIP_UPDATE_CHECK=1` (also skipped in CI).

### Linux / macOS (legacy script)

```bash
./scripts/forge-launcher.sh
```

### Windows (PowerShell, legacy script)

```powershell
.\scripts\forge-launcher.ps1
```

### One-command driver (`go`)

`forge-launcher go` is the single command to remember for an existing project.
It detects the current stage from the repository and advances to the next
checkpoint:

```bash
forge-launcher go --repo /path/to/project            # advance to the next gate
forge-launcher go --repo /path/to/project --dry-run  # print what would happen
forge-launcher go --repo /path/to/project --non-interactive   # print the exact next commands
```

- A non-git directory delegates to the full new-project launcher.
- An existing repository is bootstrapped when it has no harness root yet
  (`--harness agents|freehand|github|claude|opencode`, or it asks; `freehand` is
  an alias for `.agents`).
- The PRD step remains an interactive handoff (ADR-060); `go` stops there and
  prints the exact command. After the PRD is committed, re-run the same
  `forge-launcher go` and it continues through agent team → project skills →
  manifest and starts (or resumes) the detached workflow engine.
- With `--non-interactive` it never executes; it prints state and the exact
  next commands, so it is safe for CI.
- `--grill` hands off to `/forge-grill-idea` before the PRD, and interactive
  `go` recommends grilling when `docs/IDEA.md` is short and there is no
  substantial research or source. Grilling is optional; it is never forced.

Inside an agent harness, the equivalent single entry point is the `/forge`
dispatcher skill, which reads the same repository state and reports or runs one
next action at a time.

### Next action (`next`)

`forge-launcher next` is a read-only report of the single next action:

```bash
forge-launcher next --repo /path/to/project
forge-launcher next --repo /path/to/project --json
```

It prints the detected stage, whether the idea is thin (grilling recommended),
and the exact command to run. `/forge` uses the `--json` form so the dispatcher
and the terminal driver cannot disagree. It never modifies the repository.

### Draft (auto-author) mode

The optional **auto-draft** flow generates the agent team and project skills
non-interactively, then compiles the native manifest. Interactive runs stop at
review boundaries before build execution. `--headless` additionally starts the
native engine after preparation. A supplied PRD skips requirements authoring.
Use `--draft` to pre-answer "yes" to the interactive auto-draft prompts:

```bash
forge-launcher --draft
```

**Requirements are never auto-drafted** (see
[ADR-060](adr/060-interactive-requirements-authoring.md)). The PRD, feature
documents, and converted legacy documents are always authored in an interactive
session, because the team, execution manifest, and workflow engine are all
derived mechanically from them. The rule is: **authoring requirements is
interactive; deriving from a reviewed PRD is headless.**

A `forge-launcher` run with no PRD therefore opens a session rather than
drafting one. In non-interactive and `--headless` runs it stops with the exact
command to run and exits without authoring:

```bash
forge-launcher --non-interactive   # bootstraps, then stops with a PRD handoff
forge-launcher resume              # continue once the PRD is committed
```

CI that needs unattended operation should supply a reviewed `docs/PRD.md` plus
`docs/features/*.md` and resume from there; the team, skills, manifest, and
build stages still run unattended.

### Independent authoring models

The authoring pipeline has three model-selectable stages: `prd`, `team`, and
`skills`. Project settings are stored in `docs/authoring-config.json`:

```json
{
  "version": 1,
  "runner": "claude",
  "models": {
    "prd": "provider/model-id",
    "team": "provider/model-id",
    "skills": "provider/model-id"
  }
}
```

The top-level `runner` is optional and pins the authoring runner for the
project: `copilot`, `opencode`, or `claude`. Omit it, or set it to
`"inherit"`, to keep the harness rule: `copilot` for a GitHub harness and
`opencode` otherwise, including for the Claude harness. `version` stays `1`,
so older readers simply ignore the key.

Each model is optional. Omit a key, or set it to `"inherit"`, to use the
runner's default without inventing a model ID. Saving validates this schema but
does not probe live runner availability; unavailable saved choices are
preserved until a stage is invoked. Environment overrides are
`FORGE_PRD_MODEL`, `FORGE_TEAM_MODEL`, and `FORGE_SKILLS_MODEL`. The precedence
is invocation override, stage environment variable, saved project setting, then
runner inheritance. Explicit unavailable or incompatible selections fail
clearly; they are not silently substituted.

The runner follows the same ladder, first match wins: the `--runner` flag on
the main `forge-launcher` invocation, then `FORGE_RUN_WITH` in the
environment, then the saved project `runner`, then harness inheritance.
Invocation provenance in `docs/authoring-state.json` records which of those
sources decided it. Only `FORGE_RUN_WITH` may name the offline `stub` runner;
`stub` is never a persisted or flag-selectable choice. `FORGE_RUN_WITH=stub` is
also an offline lock rather than a preference: it wins over every other source,
including `--runner`, so an offline run never spawns a real runner.

The separate project-skill stage consumes `docs/SKILL-CANDIDATES.json` and
records its result in `docs/authoring-state.json`. Each stage records status,
input fingerprints, outputs, timestamps, errors, and invocation provenance
(runner, requested/effective model, source, and the invocation argv/skill).
A valid
`no-skills-required` outcome is successful; a missing or failed stage is not.
The team-to-skills candidate handoff is immutable for the receiving stage:
missing required handoff data fails closed, while an empty or all-`omit`
candidate set is a valid explicit no-skills result. Authoring cannot write or
replace compiler- or engine-owned artifacts such as the execution manifest and
workflow progress.
Authoring readiness is an active-stage transaction gate: legacy projects with
no authoring markers remain eligible, but readiness must still be combined with
the real PRD, team, and manifest prerequisites. Harness-root selection uses the
manifest pin before the shared fallback selector.

Only `create` and `extend` candidates are authored outputs. They are the entries
that must produce a non-empty `<harness-root>/skills/<name>/SKILL.md` and are
passed to the structural and quality checkers. `omit` and `reuse` are not: a
`reuse` candidate names a package that already resolves outside this repository
(a global install or an upstream package), so the stage neither requires nor
authors a project-local copy, and vendoring one would reintroduce the version
drift `reuse` exists to prevent. Reuse targets are therefore **not verified** —
the launcher cannot enumerate every harness's global skill roots, so a name that
resolves nowhere passes silently. Treat `reuse` as a team-owned assertion, and
prefer `extend` when a project-local package must actually be checked.

An all-`reuse` handoff is **not** a no-skills result. The stage still runs,
because its reconciliation mode adopts and checks existing packages; it
completes with `status: "complete"`, `outputs: []`, `noSkillsRequired: false`,
and the reused names in `reusedSkills`. `no-skills-required` is true only for an
empty candidate list or an all-`omit` list, matching the no-model fast path and
the `forge-build-project-skills` contract.

All authoring entry points accept the three stage model overrides:
`--prd-model`, `--team-model`, and `--skills-model`. Use `inherit` to clear an
override and resume runner inheritance. `authoring-models` refreshes or reads
the runner inventory; explicit selections are checked against that inventory
and fail clearly when unavailable or incompatible.
The main `forge-launcher` invocation accepts
`--runner <copilot|opencode|claude|freehand|inherit>` for that run, and
`forge-launcher authoring-config --runner <copilot|opencode|claude|freehand|inherit>`
saves the choice, where `inherit` removes the key. `authoring-models --runner`
is unchanged and per-invocation: it names the runner whose inventory to read
or refresh for that call only.
Copilot refresh submits `copilot -p "/model list names only"` and extracts the
model names from the response. Output is collected from both stdout and stderr
because CLI versions differ in which stream they use. If the installed Copilot
version does not return model names, refresh reports an explicit discovery
error, while inherited runner defaults remain usable.
Claude refresh uses the CLI's non-generative `/model` command
(`claude -p "/model" --bare --output-format json`) and records exactly the
aliases that command lists: `sonnet`, `opus`, `haiku`, `fable`, `sonnet[1m]`,
`opus[1m]`, `fable[1m]`, and `opusplan`. The account-relative `default` and
`best` entries are dropped, and an `anthropic/`-qualified request is accepted
with the prefix stripped. A pinned full model ID such as `claude-opus-5` is not
in that inventory and fails closed: set it as the `model` in your Claude Code
settings and leave the stage on `inherit`, so the CLI's own default carries it.

In non-interactive runs, set `FORGE_AUTO_DRAFT=1` instead:

```bash
export FORGE_AUTO_DRAFT="1"
forge-launcher --non-interactive
```

This covers the team and project-skill stages only. It does not author
requirements; a run with no PRD stops with a handoff.

See the [Auto-draft (optional)](#auto-draft-optional-interactive-prd--team--project-skills-with-review-boundaries)
section below for the full flow.

### Non-interactive mode (CI / automation)

```bash
export FORGE_HARNESS_CHOICE="2"                   # 1=GitHub Copilot, 2=opencode, 3=Claude Code, 4=agents
export FORGE_REPO_NAME="my-app"
export FORGE_REPO_PARENT_DIR="/home/user/projects"
export FORGE_IDEA="A task management web app with a React frontend and a Node.js API"
export FORGE_PRD_FILE="/path/to/my-prd.md"          # optional
export FORGE_RESEARCH_FILES="/path/to/research.md,/path/to/notes.md"  # optional
export FORGE_AUTO_DRAFT="1"                        # optional: team + project skills headlessly (never the PRD)
export FORGE_YN_DEFAULT="y"
forge-launcher --non-interactive
```

A run with no `docs/PRD.md` bootstraps the repository, prints the interactive
requirements command, and stops. Author the PRD in a session, then re-run
`forge-launcher resume`.

```powershell
$env:FORGE_IDEA = "A task management web app with a React frontend and a Node.js API"
$env:FORGE_PRD_FILE = "C:\path\to\my-prd.md"                              # optional
$env:FORGE_RESEARCH_FILES = "C:\path\to\research.md,C:\path\to\notes.md"  # optional
$env:FORGE_YN_DEFAULT = "y"
.\scripts\forge-launcher.ps1 -NonInteractive
```

### Headless mode (terminal-driven, no interactive CLI)

By default Step 8 opens an interactive CLI (`opencode`, `claude`, `copilot`) in a
separate terminal and prints the skill command to run there. With `--headless`
the launcher instead drives the queued skill directly from the terminal via
`opencode run --auto`, `copilot -p --yolo`, or `claude -p`, so you never enter a
chat session.
After the authoring stages, headless auto-draft compiles the native manifest and
advances the detached engine build. Engine startup failures are reported
through the launcher instead of being mistaken for a successful handoff.

The workflow engine executes **outside** any CLI session: the auto-build
engine path starts it **detached** (`child_process.spawn`, log:
`docs/engine-run.log`) and polls `docs/WORKFLOW-STATE.json` to completion, so
the build survives the session and resumes with `run`. Once the manifest exists
you can also run the engine directly as a standalone process:

```bash
forge-launcher engine-run --harness opencode --yes   # per-task: opencode run --auto
forge-launcher engine-run --harness copilot --yes    # per-task: copilot -p --yolo
forge-launcher engine-run --harness claude --yes     # per-task: claude -p --output-format json
```

A `--headless` launcher run can therefore go from a reviewed PRD to a finished
build without opening any interactive CLI. It cannot author the PRD: with no
`docs/PRD.md` it stops and prints the interactive requirements command.

```bash
# Drive the queued skill now (prints and runs the command)
forge-launcher --headless

# Print the exact command without running it (CI / testing)
forge-launcher --headless --dry-run

# PowerShell
.\scripts\forge-launcher.ps1 -Headless
.\scripts\forge-launcher.ps1 -Headless -DryRun
```

What gets queued:

| Repo state | Queued command |
|---|---|
| PRD captured in Step 6 (or a decomposed PRD exists) | `opencode run --auto (cwd=<repo>) "/forge-auto-build Use docs/PRD.md and docs/features/*.md as canonical requirements. GO [--workflow-engine]"` |
| No PRD captured | Nothing is queued. The run stops with the interactive requirements command, because `--headless` cannot author the PRD. |

The embedded `GO` satisfies `forge-auto-build`'s pre-flight gate. That skill never
authors requirements either; it requires a validated `docs/PRD.md` plus
`docs/features/*.md` and stops if they are missing. `FORGE_RUN_WITH` selects the
authoring runner and its command shape: `opencode` emits `opencode run --auto`,
`copilot` emits `copilot -p "<message>" --yolo`, and `claude` emits
`claude -p "<message>" --permission-mode bypassPermissions [--model <alias>]`.
It outranks the `runner` saved in `docs/authoring-config.json`, and is itself
outranked only by the `--runner` flag, except at `FORGE_RUN_WITH=stub`, which
is an offline lock no source overrides. With none of the three set, the default
is `copilot` for the GitHub Copilot harness and `opencode` otherwise,
including for the Claude harness; `claude` is selected with
`FORGE_RUN_WITH=claude`, a saved `runner`, or `--runner claude`. Selecting it
requires stage models from the
`claude_cli` inventory or `inherit`, since an OpenCode-shaped ID like
`anthropic/claude-sonnet-4` fails closed, and a logged-in `claude` binary. When
nothing selects a runner and the inherited runner's CLI is not installed while
the harness's own CLI is, the harness's CLI is used instead, so a Claude
repository on a machine with Claude Code but no OpenCode authors through
`claude`; explicit selections are never substituted and still fail when their
CLI is missing. A repository that falls back this way comes under the same
stage-model constraint, so a saved OpenCode-shaped ID fails closed at model
resolution with an actionable message rather than at spawn. Note that
`bypassPermissions` can be disabled by a managed Claude Code policy, in which
case the runner exits non-zero before authoring starts.

The *interactive* handoffs — the ones that open a session for you to answer the
requirements interview in — use a different shape, because they must stay
interactive (ADR-060) and must carry the stage model:

| Runner | Interactive handoff |
|---|---|
| `opencode` | `opencode mini --prompt "<message>" [--model provider/model]` |
| `copilot` | `copilot -i "<message>" --yolo [--model <model>]` |
| `claude` | `claude [--model <model>] "<message>"` |

OpenCode's root command accepts `--prompt` but has no `--model` — the flag only
exists on `run` — so a pinned stage model used to abort the whole session with
`Unrecognized flag: --model in command opencode`. `opencode mini` is the one
interactive surface that takes both, and it has no auto-approve flag, so OpenCode
prompts you for each tool call. `forge-launcher resume`'s "open the CLI" step
additionally queues the prompt for `opencode`; `copilot` and `claude` still open
a bare session there and print the command to paste, so their behaviour is
unchanged. See [ADR-065](adr/065-opencode-mini-interactive-authoring.md).

Set
`FORGE_WORKFLOW_ENGINE=1` to append
`GO --workflow-engine` so the build executes through the workflow engine. On that path the engine runs **detached** (not as a
blocking child of the session) and the per-task harness is selected with
`FORGE_ENGINE_HARNESS=claude|opencode|copilot|freehand|openai|stub`.

> **Headless + engine:** the engine's own pre-run gate is interactive-only. It
> auto-skips when stdin is not a TTY, and `--yes` (or `FORGE_ENGINE_YES=1`)
> skips it explicitly for CI/headless runs.

> **Headless skill runs set `FORGE_HEADLESS=1`** for the spawned harness CLI, so
> the forge skills' headless gate fires deterministically (they also detect the
> embedded "headless / auto-proceed" text). Headless `opencode run` calls carry
> no path argument — OpenCode v2 removed `--dir` and `run` takes no path — and
> instead rely on the spawn `cwd`, which `runLoggedStep` pins to the repository,
> with the child's `PWD` set to match (v2 resolves the project from
> `process.env.PWD ?? process.cwd()`, so `PWD` outranks `cwd` on its own — see
> [ADR-059](adr/059-pwd-aligned-spawn-environment.md)). Without that the skill
> would run in the launcher's own directory, where `docs/IDEA.md` does not exist,
> and its input would be reported missing. If an auto-draft stage finishes
> without its expected artifact (`docs/PRD.md` / the decomposed layout, or
> generated agents), the launcher prints the run-log tail, the repo's `git
> status`, and whether the skill file resolved, then offers (interactive) to
> open the harness CLI to run the skill manually. Use `--debug` /
> `FORGE_LAUNCHER_DEBUG=1` to always see the log tail.

### Resume (pick up where you left off)

Reviews take time. `forge-launcher resume` re-enters an existing project at its
current stage (idea → PRD → team → project skills → manifest → build) as a full interactive wizard, so you
can walk away at any review boundary and come back later:

```bash
forge-launcher resume [--repo <path>]     # interactive wizard
forge-launcher resume --repo <path> --non-interactive   # print state + next commands
```

It detects what's already drafted, prints where you are (with clickable review
links to `docs/IDEA.md`, `docs/PRD.md`, the agent/skills dirs, and
`docs/WORKFLOW-STATE.json` when a run exists), then offers the right next action:

- Nothing captured yet → capture the idea / open the harness for `forge-build-prd`.
- Idea, no PRD → open an interactive session for `forge-build-prd` (or grill the idea first). A non-interactive resume prints that command and stops.
- PRD, no team → auto-draft the agent team headlessly, or open the harness for `forge-build-agent-team`.
- Team, skills incomplete → run `draft-skills` or open the harness for `forge-build-project-skills`.
- Skills ready, no manifest → compile the manifest with `forge-execution-adapter`.
- Manifest ready → start the engine (`engine-run`), print the command, or open the harness for the orchestrator.
- Manifest + engine state → report the run status (running / paused / complete / failed, task counts, failed tasks, blockers) and offer to **resume the engine run**, tail the logs, or open the harness CLI. A `running` run warns against starting a second one and offers **"Stop the engine after the current task"** (writes `docs/engine-control.json` and SIGTERMs the PID in `docs/engine.pid` - the engine finishes the in-flight task, saves state as `paused`, and exits; resume with `engine-run`). A `complete` run points you at monitoring rather than resuming.

The same "where am I / what's next" checks make each queued handoff conditional
on the current authoring stage. A project with a valid PRD, team, skills, and
compiled manifest is sent to the native engine path; incomplete stages resume
at their specific authoring command rather than through a monolithic auto-build
prompt.

### Retire a completed project

When the build is finished, `forge-launcher retire` removes the Forge lifecycle
and leaves a maintainable repository. Without `--apply` it is a read-only
inventory:

```bash
forge-launcher retire --repo <path>                 # plan only
forge-launcher retire --repo <path> --apply         # delete, rewrite, verify
forge-launcher retire --repo <path> --apply --archive
```

The command removes `docs/PRD.md`, `docs/features/`, authoring state, execution
manifests, engine files, Forge skills, and the Forge template agents. It keeps
source, tests, CI, project documentation, project skills named in
`docs/SKILL-CANDIDATES.json`, and every generated specialist agent. The
specialists are rewritten against the repository's real source areas; the build
orchestrator becomes `support-lead`, and `docs/SUPPORT.md` records the roster,
ownership map, triage flow, release checklist, and escalation path.

Safety gates:

- The engine must be stopped (`docs/engine.pid` not live and workflow state not
  `running`/`paused`).
- The working tree must be clean unless `--allow-dirty` is passed.
- Only classified paths are deleted; unknown files are reported, never touched.
- `--keep <glob>` preserves a path. `--archive` moves removals to
  `.forge-archive/<timestamp>/` and writes a retirement manifest.
- The retirement skill removes itself last, only after its verification gate
  passes.
- `--commit` is opt-in. `--run-checks` runs the repository's `typecheck`,
  `lint`, `test`, and `build` scripts when present.

If the target repository predates the skill, the launcher installs
`forge-retire-project` from its bundled resources for the run. In a chat
harness, invoke `/forge-retire-project` directly.

### Forge Console (local web UI)

The **Forge Console** is a self-contained, loopback-only web UI that fronts the
launcher and the workflow engine from one browser app:

```bash
forge-launcher console [--repo <path>] [--port <n>] [--external-origin <https-origin>] [--no-open]
```

From it you can pick or create a project, advance the pipeline one stage at a
time (draft the PRD → generate the agent team → create the manifest or start the
build), and
monitor/control a run (board, tasks, logs, artifacts, timeline; pause/stop/
resume/replay). It is a projection over the same `docs/*` files the terminal
tools write, so the CLI paths stay first-class and interchangeable.

Full reference (views, the Continue pipeline, the project registry, the
`draft-team`/`draft-skills`/`compile-manifest` headless subcommands, interactive
authoring sessions, and security):
**[docs/forge-console.md](forge-console.md)**.

### Stop here and resume later

After each launcher checkpoint - idea captured, PRD added/drafted, team
generated, project skills generated, manifest compiled, build configured - the interactive flow asks
**"Stop here and resume later?"** and, when you say yes, prints the resume
command and stops at the "where to pick up" summary:

```
  Stopped. Resume later from anywhere with:
    forge-launcher resume --repo "/home/user/projects/my-cool-app"
```

The repo keeps everything it has so far (committed per stage), so coming back is
just re-running that command. Non-interactive runs skip the prompts.

### Native compile step

After the PRD, team, and project-skill stages are complete, the launcher runs
the native execution adapter to compile and validate
`docs/EXECUTION-MANIFEST.json`. The workflow engine owns runtime progress,
verification, retries, and durable `docs/PROGRESS.md` synchronization; an LLM
does not author the engine progress file as a separate plan-and-validate step.
Compilation failure blocks the engine decision and reports the adapter
diagnostics for correction or retry.

### Auto-draft (optional): interactive PRD → team → project skills, with review boundaries

The **auto-draft** option runs the derivation stages non-interactively and
still keeps human review between stages. It never authors requirements.

1. **Idea → PRD (always interactive).** With no PRD yet, Step 8 offers to open a
   session for `forge-build-prd`, or to run `forge-grill-idea` first to
   sharpen the idea. The skill interviews you and then produces
   `docs/PRD.md` + `docs/features/*.md`. There is no headless alternative: see
   [ADR-060](adr/060-interactive-requirements-authoring.md). Non-interactive and
   `--headless` runs print the command and stop instead.
2. **PRD → team (headless).** With a PRD present, Step 8 asks *"Generate the agent team
   from the PRD automatically now?"*. Answering yes runs `forge-build-agent-team`
   headless, producing the agent files and ownership metadata, committed as
   `feat: generate auto-drafted agent team`. The team is always built from the
   PRD and canonical feature graph. Review them, then:
3. **Team → project skills (headless).** Generate or review project-specific
   skills in a separate invocation. A failed or missing skills result is
   reported as a blocked stage, not silently treated as a successful empty set.
4. **Skills → manifest → build (headless).** Compile the manifest with
   `forge-execution-adapter`, review it, then run the workflow engine now
   (detached), print its command to run later, or launch the CLI for a manual
   build.

Choosing *run now* or *print the command* opens the **engine configuration**
step - a set of defaults you can press Enter through:

- **Per-task harness** - `claude`, `opencode`, `copilot`, `openai`, `stub`
  (offline testing). The default follows the repository's harness: `claude` for
  repos bootstrapped with `--harness claude`, `copilot` for `--harness github`,
  `opencode` otherwise.
- **Task granularity** - `fine` (default: sub-bullets + oversized-bullet
  splits) or `coarse` (one task per PRD bullet). Choosing a granularity
  recompiles `docs/EXECUTION-MANIFEST.json` at that granularity.
- **Concurrency preference** - `1` (default) or higher to persist the operator
  preference shown in engine summaries and reused by resume/console flows. The
  current engine still executes one repo task at a time while output attribution
  relies on repository-wide worktree snapshots.
- **Per-task timeout (ms)** - default `600000`.
- **Max retries per task** - default `2`.
- **Execution mode** - persisted in `docs/engine-config.json` so browser-driven
  runs can switch between the full workflow (**auto**) and a saved manual task
  selection (**manual**).
- **Live Forge Board dashboard** - launch the visualization during the run
  (default on). A port prompt follows (blank = `4299`). The dashboard starts
  when the engine starts - after the manifest is prepared - and its URL is
  printed in `docs/engine-run.log`.
- **Harness activity logging** - stream harness CLI stdout/stderr into
  `docs/engine-run.log` (default **off**). Off by default because activity logs
  can contain sensitive repository content and increase log volume; command
  invocation logging is always on regardless. The choice is persisted and
  applied to subsequently started runs.

Esc/Ctrl+C keeps the current defaults. The configured values are written into
both the detached run and the printed command, and persisted to
`docs/engine-config.json` so `forge-launcher resume` and monitor commands reuse
them (env vars still win over the persisted file). All options also have
env-var equivalents (`FORGE_ENGINE_HARNESS`, `FORGE_ENGINE_GRANULARITY`,
`FORGE_ENGINE_CONCURRENCY`, `FORGE_ENGINE_TASK_TIMEOUT_MS`,
`FORGE_ENGINE_MAX_RETRIES`, `FORGE_ENGINE_RETRY_DELAY_MS`,
`FORGE_ENGINE_HEARTBEAT_MS`, `FORGE_ENGINE_VIZ`, `FORGE_ENGINE_VIZ_PORT`,
`FORGE_ENGINE_LOG_HARNESS_ACTIVITY`). The
same config file now also stores the console's manual-run selection
(`executionMode`, `selectionScope`, `selectedTaskIds`) so **Run selected** and
**Resume selected** use the same scoped task set later.

Use `--draft` to pre-answer "yes" to both auto-draft prompts (interactive), or
set `FORGE_AUTO_DRAFT=1` in non-interactive runs. The workflow-engine run later:

```bash
forge-launcher engine-run --repo "<repo-dir>" --harness opencode --yes
forge-launcher engine-run --repo "<repo-dir>" --harness opencode --yes --viz  # live dashboard
forge-launcher engine-run --repo "<repo-dir>" --harness opencode --yes   # default (OpenCode's warm background service)
```

Pass `--viz` (or `--viz-port <n>`) to `forge-launcher engine-run` to launch the
**live Forge Board dashboard** (a kanban of agent name-tag cards flowing through
To Do / In Progress / Done / Failed) alongside the engine run. Add `--no-open`
to skip auto-opening the browser. `FORGE_ENGINE_VIZ=1` and
`FORGE_ENGINE_VIZ_PORT` set the same defaults. To attach the dashboard to an
already-running or detached engine run instead, use
`npm run workflow-engine -- viz --repo "<repo-dir>"`
inside the repo's engine package.

**Per-task cold boots are handled by OpenCode, not the engine.** Each
`opencode run` would otherwise cold-start its own project instance (config,
AGENTS.md, skills, and every MCP server). The engine used to manage a warm
`opencode serve` itself via `--keep-alive` / `--attach`; OpenCode v2 removed
`run --attach` and added mandatory auth to `serve`, so those flags and their
`FORGE_ENGINE_ATTACH` / `FORGE_ENGINE_ATTACH_URL` env variables are **retired**
in v3.87. Each task now connects to OpenCode's background service, which is warm
by default, and still gets a fresh, isolated session. Set
`OPENCODE_EXTRA_FLAGS=--standalone` to give a run a private server. See the
workflow-engine
[harness warm-up](workflow-engine.md#harness-warm-up-opencode-harness) section
and [ADR-058](adr/058-opencode-v2-project-resolution.md).

The launcher passes `--concurrency <n>` through to the engine and persists it to
`docs/engine-config.json`. Above `1` the engine runs up to `n` ready tasks at
once, each in its own `git worktree` under `.forge-sandboxes/`, so output
attribution, validation, and per-task commits stay exact. Two operator
consequences: **commit or stash before running in parallel** (the engine refuses
and lists any uncommitted path otherwise, and `--no-auto-commit` cannot be
combined with concurrency), and **keep-alive is downgraded to a cold start per
task** when a run is parallel. See
[ADR-056](adr/056-parallel-execution-task-sandboxes.md) and
[ADR-021](adr/021-parallel-task-dispatch.md).

The launcher also passes `--session-scope <task|phase>` through to the engine
(`FORGE_ENGINE_SESSION_SCOPE` works too). `phase` reuses one harness conversation
across each phase and requires `--concurrency 1`, a `project-orchestrator` lead
agent, and a resume-capable harness (opencode, copilot, or claude). See
[phase-scoped session reuse](workflow-engine.md#phase-scoped-session-reuse) and
[ADR-067](adr/067-phase-scoped-session-reuse.md).

**Auto-commit is on by default.** Each completed task is committed to git (one
commit per task, including the engine-owned `docs/*` files). Disable with
`--no-auto-commit` / `FORGE_ENGINE_AUTO_COMMIT=0`, and customise the message
with `--commit-message-template "<tmpl>"` (`{taskId}` / `{taskTitle}`
placeholders). The same setting persists in `docs/engine-config.json`
(`autoCommit`) — the interactive launcher asks about it, the console exposes it
as a checkbox on the Overview, and `resume`/monitor commands honour it. See
[ADR-035](adr/035-auto-commit-after-task.md).

> Auto-draft drives the harness CLI directly, so it needs `opencode` (or
> `copilot` or `claude` via `--runner`, `FORGE_RUN_WITH`, or the saved
> `runner`). It commits each generated
> artifact so your repo stays reviewable at every boundary.
>
> Long-running steps (bootstrap, headless/auto-draft skill runs, GitHub repo
> creation, push) show a spinner in a terminal, so you can tell the launcher is
> working rather than hung. Their output is tee'd to a per-run log
> (`/tmp/forge-launcher-<pid>.log`) and the log tail is printed on failure.
> The spinner is skipped for piped/CI output. The elapsed message honours
> `FORGE_HEARTBEAT_INTERVAL` (default `15` seconds).
>
> Want a quick way to try it? The [testing guide](testing-guide.md#3-manual-smoke-test-for-a-full-local-run)
> ships a copy-paste test idea (a small expense-tracker CLI) that exercises the
> whole interactive PRD → team → engine flow.

---

## Step-by-step walkthrough

### Step 1 -Pre-flight check

The launcher checks each required and optional tool and reports its version or a warning. If `git` is missing the script exits immediately. Missing optional tools (`gh`, `opencode`, `claude`) only disable the features that depend on them.

```
▶ Step 1 of 9: Pre-flight check
  ✔  git 2.43.0
  ✔  gh 2.47.0
  ⚠  opencode not found -opencode harness auto-launch will be unavailable.
  ✔  claude (installed)
```

The launcher bundles its own bootstrap logic (the `forge-launcher bootstrap`
module), so there is no separate bootstrap script to check.

### Step 2 -Select harness

In a terminal the harness choice renders as an interactive **menu** (clack
`select`); the layout below shows the options in plain form:

```
▶ Step 2 of 9: Select agent harness

  Which agent harness will this project use?

    1) GitHub Copilot   (harness: github,    dir: .github/)
    2) opencode         (harness: opencode,  dir: .opencode/)
    3) Claude Code      (harness: claude,    dir: .claude/)
    4) Generic .agents  (harness: agents,    dir: .agents/)  [default]
       (also Freehand: use --harness freehand, an alias for agents)
```

Your choice determines:
- The `--harness` flag passed to the bundled bootstrap.
- The directory where agent and skill templates are placed.
- How the auto-build launch is handled (CLI spawn vs. printed instructions).

### Step 3 -Create repository

For the **GitHub Copilot** harness (when `gh` is available):

```
▶ Step 3 of 9: Create repository
Repository name (no spaces): my-cool-app
Short description (optional): My cool app description
Visibility -public or private [private]:
Parent directory for the new repo [/home/user/projects]:
```

Path prompts use a clack autocomplete **path picker** (Tab-complete to
existing file/directory locations), so you can navigate rather than hand-typing
paths. Typed paths also accept shell-style shorthand: `~`/`~/...` and
`$VAR`/`${VAR}` (e.g. `$HOME/projects`) are expanded before the path is
checked.

```
  Creating GitHub repository 'my-cool-app' (private) …
  ✔  GitHub repo created and cloned to: /home/user/projects/my-cool-app
```

For all other harnesses (or when `gh` is not installed):

```
  Initialising local Git repository at: /home/user/projects/my-cool-app
  ✔  Local git repository initialised: /home/user/projects/my-cool-app
Add a Git remote for this repository now? [y/N]: y
Remote URL (e.g. https://github.com/user/repo.git): https://github.com/user/my-cool-app.git
  ✔  Remote 'origin' added
```

### Step 4 -Bootstrap MyForge

Runs the bundled bootstrap with `--force` into the new repository, copying all
agent and skill templates into the harness directory (shown here with a
spinner in a terminal; output is also tee'd to a per-run log).

Bootstrap also ensures the target `.gitignore` includes `node_modules/`,
`docs/engine-run.log`, and `docs/artifacts/`. Existing rules are
preserved and repeated runs do not duplicate entries. This does not untrack
files already committed to Git.

```
▶ Step 4 of 9: Bootstrap MyForge
  Running bootstrap → /home/user/projects/my-cool-app (--harness github) …
  ✔  MyForge templates bootstrapped.
```

### Step 5 -Capture your idea

Enter your project idea in the terminal (interactive TUI: press **Enter twice**
on a blank line to finish; piped/CI input uses a blank line). The text is saved
to `docs/IDEA.md` (with a compatibility copy at repo root `IDEA.md`).

```
▶ Step 5 of 9: Capture your project idea

  Enter your idea (press Ctrl+D on an empty line when finished):
  ──────────────────────────────────────────────────────────────
  A task management web app. Users can create projects, add tasks with
  due dates and priorities, and track completion. React frontend, Node.js
  API, PostgreSQL database. Authentication via GitHub OAuth.
  ^D
  ✔  Idea saved to: /home/user/projects/my-cool-app/docs/IDEA.md
```

If the idea is still loose, run the optional `forge-grill-idea` skill before
PRD authoring. It interviews you in rounds to sharpen `docs/IDEA.md`, then
rewrites and commits it. The Forge Console exposes the same session on the
**Overview** page as **Grill the idea first (interactive)**.

### Step 6 -Add PRD and research / seed documents *(optional -recommended)*

This step is optional but strongly recommended. Starting the pipeline with a well-defined PRD produces significantly better results than starting from an idea alone. Research and seed documents (design specs, market research, technical notes, etc.) give every downstream stage additional context.

```
▶ Step 6 of 9: Add PRD and research / seed documents (optional -recommended)

  Why this step matters:
  Starting with a well-defined PRD produces a far more accurate and
  complete build than starting from an idea alone.  Research / seed
  documents (design specs, market research, technical notes, etc.) give
  the pipeline additional context that improves every downstream stage.

  Do you have an existing PRD to add?

    1) Yes -provide a file path to copy in as docs/PRD.md
    2) Yes -paste the PRD content directly
    3) No  -skip (the pipeline will build a PRD from docs/IDEA.md first)

Select [1-3] [3]: 1
Path to your PRD file: /home/user/documents/my-app-prd.md
  ✔  PRD copied → docs/PRD.md

Do you have research or seed documents to add (design specs, market research, technical notes…)? [y/N]: y

  Enter file paths one per line (Tab to complete existing paths).
  Press Ctrl+D on an empty line when done:
  ──────────────────────────────────────────────────────────────
  /home/user/documents/market-research.md
  /home/user/documents/technical-notes.md
  ^D
  ✔  Research doc copied: market-research.md → docs/research/
  ✔  Research doc copied: technical-notes.md → docs/research/
```

The PRD path and the research/seed paths accept **Tab completion** to existing
files and folders (a clack autocomplete path picker when interactive, with a
readline fallback for piped input), plus `~`/`~/...` and `$VAR`/`${VAR}`
(e.g. `$HOME/...`) expansion - so you can point at external PRD or seed
documents with their usual shorthand instead of typing a full absolute path.

If you skip this step, the pipeline queues `forge-build-prd`, which builds a reviewed PRD from `docs/IDEA.md` (including the automatic decomposition check) before the build pipeline runs. For the best results, spend extra time on the PRD or spec first: you can run `/forge-build-prd` as a separate skill, then feed that PRD into the launcher or into `/forge-auto-build` as the initial spec. Adding research or seed documents in `docs/research/` also improves downstream quality.

### Step 7 -Commit bootstrapped forge and idea

```
▶ Step 7 of 9: Commit bootstrapped forge and idea
  ✔  Committed: 'chore: bootstrap MyForge'
  Pushing to remote …
  ✔  Pushed to remote.
```

### Step 8 -Launch auto-build

Step 8 first offers the optional **auto-draft** stages. When no PRD was captured it
offers to open an interactive authoring session, because requirements are never
auto-drafted. After you review the PRD, it generates the agent team and then
project skills as separate headless stages (from the vision + features). Each
stage commits its artifacts and stops for review before the next step. The
manifest is then compiled and the launcher asks how to run the workflow engine -
now (detached), later (prints the command), or manually:

```
  The PRD is the one artifact a human must judge, so it is always authored
  in an interactive session. Everything after it - team, skills, manifest,
  build - runs headless from what you approve.
Open a session to author the PRD interactively now? (requirements are never auto-drafted) [y/N]: y
  ✔  opencode launched in a separate terminal.
    Then run only this stage: /forge-build-prd Use docs/IDEA.md as the project idea
    Continue with forge-launcher resume to select the next stage's model independently.
  ... author docs/PRD.md + docs/features/*.md in that terminal, then commit ...
$ forge-launcher resume
Generate the agent team from the PRD automatically now (headless)? [y/N]: y
  Auto-drafting the agent team from the PRD (headless) …
    opencode run --auto "/forge-build-agent-team Use docs/PRD.md to build the agent team. Auto-proceed with default assumptions and no questions."
  ✔  Committed: 'feat: generate auto-drafted agent team'
  ✔  Agent team generated.
  Review the generated team before building:
    - Agents : /home/user/projects/my-cool-app/.agents/agents/
    - Candidates : /home/user/projects/my-cool-app/docs/SKILL-CANDIDATES.json
Generate project skills from the reviewed team automatically now (headless)? [y/N]: y
  ✔  Project skills generated.
Compile the execution manifest now? [Y/n]: y
  ✔  Execution manifest compiled.
  The project is ready to run through the workflow engine, run it later, or build manually.
    1) Run the workflow-engine build now (detached)
    2) Print the engine command to run later
    3) Skip - I will launch the CLI / build manually
Select [1-3] [2]: 2
    npx forge-launcher@beta engine-run --repo "/home/user/projects/my-cool-app" --harness opencode --yes
```

Choosing **1) Run the workflow-engine build now (detached)** starts the engine in the
background and skips the rest of the interactive launch prompt - the build is
already running, so the launcher no longer offers to open a CLI or re-run
`forge-auto-build`:

```
    1) Run the workflow-engine build now (detached)
    2) Print the engine command to run later
    3) Skip - I will launch the CLI / build manually
Select [1-3] [2]: 1
  ✔  Engine started detached. Log: /home/user/projects/my-cool-app/docs/engine-run.log

  The engine runs in the background, even after this launcher exits.
  Monitor progress from another terminal with:
    tail -f /home/user/projects/my-cool-app/docs/engine-run.log
    tail -f /home/user/projects/my-cool-app/docs/PROGRESS.md

  The workflow engine is already running this build in the background.
  Skipping the interactive CLI launch prompt - no need to run forge-auto-build.
```

Then, for harnesses with a spawnable CLI (`copilot`, `opencode`, `claude`):

```
▶ Step 8 of 9: Launch auto-build

  The repository is bootstrapped. The queued command depends on whether a PRD
  was captured in Step 6.

Launch claude in the new repository now? [y/N]: y
  Launching claude in: /home/user/projects/my-cool-app
  ✔  claude launched. Use /forge-build-prd in the Claude Code chat to build
     the reviewed PRD, then the launcher/team step for the agent team and build.
```

For GitHub Copilot, the launcher now tries to open the GitHub Copilot CLI in a separate terminal if `copilot` is installed. If that is not available, it falls back to the manual chat instructions below:

```
  Open the repository in GitHub Copilot Chat and run:

    @workspace /forge-build-prd Use docs/IDEA.md as the project idea

  The skill will build a reviewed PRD from your idea (with automatic
  decomposition when it qualifies), then direct you to team generation and
  build execution.
```

When a PRD **was** captured in Step 6, the queued command is **conditional on
whether the agent team exists**:

```
  # team already generated (auto-draft):
  @workspace /forge-orchestrate-build Use docs/PRD.md as the project PRD
  # no team yet:
  @workspace /forge-auto-build Use docs/PRD.md as the project PRD
```

`/forge-orchestrate-build` (project-orchestrator) drives the interactive build
with per-phase approval. `/forge-auto-build` is the **terminal/headless
fast-path**: it requires the PRD to already exist, generates the agent team,
optionally assigns models, then executes the build - type `GO` at its
pre-flight gate, or `GO --workflow-engine` to run the build through the
workflow engine instead of the prompt-driven orchestrator. On the engine path
the engine starts detached (`docs/engine-run.log`), `forge-auto-build` polls
`docs/WORKFLOW-STATE.json` until the run is `complete` or `failed`, and you can
run or resume it standalone with `forge-launcher engine-run`.

### Step 9 -Summary

```
▶ Step 9 of 9: Summary

════════════════════════════════════════════════════════
  forge-launcher: Complete
════════════════════════════════════════════════════════

  Repository  : /home/user/projects/my-cool-app
  Harness     : Claude Code (--harness claude)
  Remote      : yes
  Idea file   : /home/user/projects/my-cool-app/docs/IDEA.md
  PRD         : /home/user/projects/my-cool-app/docs/PRD.md
  Research    : /home/user/projects/my-cool-app/docs/research/

  Next steps:

  1. Open the project in your agent harness.
  2. Run the queued command (conditional on the agent team):

      @workspace /forge-orchestrate-build Use docs/PRD.md as the project PRD
      # (or, if no team exists yet: /forge-auto-build Use docs/PRD.md as the
      #  project PRD - it generates the team in-chat)

  3. Drive the build interactively (project-orchestrator), or run it
     autonomously with forge-launcher engine-run.
```

When the engine was started in Step 8, the summary's **Next steps** instead
reflect the running build (monitor + resume) rather than the manual
`@workspace /forge-orchestrate-build` path:

```
  Next steps:

  1. The workflow engine is building the project in the background
     (it keeps running after this launcher exits).
  2. Monitor progress from another terminal:

      tail -f /home/user/projects/my-cool-app/docs/engine-run.log
      tail -f /home/user/projects/my-cool-app/docs/PROGRESS.md

  3. Re-run or resume the engine later if needed:

      npx forge-launcher@beta engine-run --repo "/home/user/projects/my-cool-app" --harness opencode --yes
```

---

## Harness support matrix

| Harness | Repo create | Bootstrap flag | Auto-build launch |
|---------|------------|----------------|-------------------|
| GitHub Copilot | `gh repo create` | `--harness github` | Printed instructions (manual) |
| opencode | `git init` + optional remote | `--harness opencode` | `opencode .` spawn (optional) |
| Claude Code | `git init` + optional remote | `--harness claude` | `claude .` spawn (optional) |
| Generic `.agents` | `git init` + optional remote | `--harness agents` | Printed instructions |
| Freehand | `git init` + optional remote | `--harness freehand` (alias for `agents`) | `engine-run --harness freehand` (`freehand -p`) |

---

## Non-interactive environment variables

| Variable | Used in step | Description |
|----------|-------------|-------------|
| `FORGE_HARNESS_CHOICE` | 2 | Harness selection: `1`=GitHub Copilot, `2`=opencode, `3`=Claude Code, `4`=generic `.agents` (default: `4`) |
| `FORGE_REPO_NAME` | 3 | Repository name (required in non-interactive mode) |
| `FORGE_REPO_DESCRIPTION` | 3 | Short repository description (optional) |
| `FORGE_REPO_VISIBILITY` | 3 | `public` or `private` (default: `private`) |
| `FORGE_REPO_PARENT_DIR` | 3 | Parent directory in which the repo directory is created (default: current working directory). Accepts `~`/`~/...` and `$VAR` expansion |
| `FORGE_IDEA` | 5 | Project idea text written to `docs/IDEA.md` (and mirrored to `IDEA.md`) |
| `FORGE_PRD_FILE` | 6 | Path to a source document to copy in as `docs/requirements-source.md` for canonical feature authoring. Accepts relative, `~`/`~/...`, and `$VAR`/`${VAR}` paths (e.g. `~/docs/prd.md`) |
| `FORGE_RESEARCH_FILES` | 6 | Comma-separated list of paths to research/seed documents copied to `docs/research/`. Each path accepts relative, `~`/`~/...`, and `$VAR`/`${VAR}` forms |
| `FORGE_YN_DEFAULT` | 3, 7 | Default answer for yes/no prompts (`y` or `n`) |
| `FORGE_AUTO_DRAFT` | 8 | `1` to run team → project skills → native manifest compilation non-interactively. Never authors the PRD. |
| `FORGE_RUN_WITH` | 8 | Authoring runner: `opencode`, `copilot`, `claude`, `freehand`, or `stub`. Outranks the `runner` saved in `docs/authoring-config.json`; only the `--runner` flag outranks it. With none of those set, the default is `copilot` for the GitHub harness, `opencode` otherwise, including for the Claude harness, except that when the inherited runner's CLI is not installed and the harness's own CLI is, the harness's CLI is used; explicit selections are never substituted. `stub` is environment-only and runs offline fixtures - it is an offline lock that even `--runner` cannot override; combine with `FORGE_STUB_NOOP=1` to test failure diagnostics |
| `FORGE_STUB_NOOP` | 8 | `1` makes the stub skill runner (`FORGE_RUN_WITH=stub`) write nothing, exercising the auto-draft failure diagnostics |
| `FORGE_LAUNCHER_DEBUG` | 8 | `1` (or the `--debug` flag) prints the skill-run log tail after every headless skill run; also passes `--print-logs` to `opencode` |
 | `FORGE_ENGINE_CONCURRENCY` | 8 | Max concurrent engine tasks (default `1` = sequential); above `1` the engine needs a clean working tree and runs each task in its own git worktree, and keep-alive falls back to a cold start per task |
 | `FORGE_ENGINE_TASK_TIMEOUT_MS` | 8 | Per-task timeout for the workflow engine in ms (default `600000` / 10 min; a task's manifest `timeoutMs` overrides it, see ADR-022) |
 | `FORGE_ENGINE_GRANULARITY` | 8 | Task granularity for the adapter compile: `fine` (default) or `coarse`. Setting it recompiles the manifest at that granularity |
 | `FORGE_ENGINE_MAX_RETRIES` | 8 | Max retries per engine task (default `2`) |
 | `FORGE_ENGINE_RETRY_DELAY_MS` | 8 | Delay between task retries in ms (default `5000`) |
 | `FORGE_ENGINE_HEARTBEAT_MS` | 8 | Engine heartbeat interval in ms while a task runs (default `60000`; `0` disables) |
 | `FORGE_WORKFLOW_ENGINE` | 8 | `1` to append `GO --workflow-engine` to the queued headless command (build executes via the workflow engine) |
  | `FORGE_ENGINE_HARNESS` | 8 | Per-task harness for the workflow engine: `claude`, `opencode`, `copilot`, `freehand`, `openai`, or `stub`. Default follows the repository harness: `claude` for `--harness claude`, `copilot` for `--harness github`, `opencode` otherwise |
  | `FORGE_ENGINE_VIZ` | 8 | `1` to launch the live Forge Board dashboard with the engine run |
  | `FORGE_ENGINE_VIZ_PORT` | 8 | Dashboard port when `FORGE_ENGINE_VIZ=1` (default `4299`) |
  | `FORGE_ENGINE_ALLOW_NOOP` | 8 | `1` to relax the engine's output-verification no-op heuristic (`engine-run --allow-noop`) |
  | `FORGE_ENGINE_RUN_VALIDATION` | 8 | `1` to run each task's manifest `validationCommands` before marking it complete (`engine-run --run-validation`) |
  | `FORGE_ENGINE_LOG_HARNESS_ACTIVITY` | 8 | `1` to stream harness CLI stdout/stderr into `docs/engine-run.log` as it arrives (`engine-run --log-harness-activity`; `--no-log-harness-activity` overrides). Default off; may contain sensitive content |

All other step inputs (repo name, description, visibility, parent directory) use their defaults in non-interactive mode. Override them by setting the variables before running:

```bash
export REPO_NAME="my-app"           # Step 3: set via prompt default or pre-set env var
```

> **Note:** In non-interactive mode `FORGE_IDEA` is required. The script exits with an error if it is not set.

---

## docs/IDEA.md format

The launcher creates `docs/IDEA.md` (and mirrors it to `IDEA.md`) with the following structure:

```markdown
# Project Idea

<your idea text>

---

> Generated by forge-launcher on 2026-08-05T19:00:00Z
> Use this file as input for: `@workspace /forge-build-prd Use docs/IDEA.md as the project idea`
```

Pass this file to `forge-build-prd` by referencing it in the chat:

```
@workspace /forge-build-prd Use docs/IDEA.md as the project idea
```

`forge-build-prd` builds a reviewed PRD from the idea (with automatic decomposition when it qualifies) and stops there. Once `docs/PRD.md` exists, generate the team and build - from the terminal, re-enter at the right stage:

```
forge-launcher resume [--repo <path>]     # picks up at the team/build stage
```

Or in the harness, generate the team first, then drive the build interactively
or autonomously:

```
@workspace /forge-build-agent-team Use docs/PRD.md to build the agent team
@workspace @project-orchestrator Execute the full build      # interactive
@workspace @workflow-orchestrator Run the workflow           # autonomous
```

`forge-auto-build` remains available as the **terminal/headless fast-path** -
the launcher's `--headless` / auto-draft drives it via `opencode run --auto`,
`copilot -p`, or `claude -p` (queued as `/forge-auto-build Use docs/PRD.md as
the project PRD. GO [--workflow-engine]`). It requires a PRD representation to
exist and never generates one.

---

## Troubleshooting

### "bootstrap.sh not found or not executable"

The launcher no longer shells out to a `bootstrap.sh` - bootstrap logic is
bundled in the package (`forge-launcher bootstrap`), so this error should not
occur. If you are running the package from a source checkout, make sure the
package dependencies are installed first (`npm install` in
`scripts/forge-launcher/`).

### "gh not found" on GitHub harness

Install the GitHub CLI: <https://cli.github.com/>. Authenticate with `gh auth login` before running the launcher.

### The launcher created the repo but bootstrap failed

The repository directory was created before bootstrap ran. You can re-run bootstrap manually:

```bash
forge-launcher bootstrap /path/to/your/repo --harness <harness>
# or the legacy wrapper:
./scripts/bootstrap.sh /path/to/your/repo --harness <harness>
```

Then continue from Step 5 (create `docs/IDEA.md` manually and commit).

### CLI did not launch

Check that the relevant CLI is on your `PATH` and executable. For GitHub Copilot CLI, install the CLI and make sure `copilot` resolves from your shell. For Claude Code: <https://claude.ai/code>. For opencode: follow the opencode installation guide.

If the launcher cannot open a terminal automatically, run the fallback command manually:

```bash
cd /path/to/your/repo && copilot
# or
cd /path/to/your/repo && opencode .
# or
cd /path/to/your/repo && claude .
```

Then in the chat or terminal, run `/forge-build-prd <your idea>` to build the reviewed PRD first, or `/forge-auto-build docs/PRD.md` once a PRD exists.

---

## Design decisions

See [ADR-010: Forge Launcher](adr/010-forge-launcher.md) for the original
rationale (now **superseded** for the implementation layer by
[ADR-023](adr/023-forge-launcher-npm-package.md): the launcher is a Node npm
package with a clack TUI rather than dual shell scripts). The flow-level
decisions still stand - harness selection is step 2, `IDEA.md` is the hand-off
artifact, and bootstrap is delegated rather than reimplemented.
### Existing-repository and feature increment authoring

### PRD readiness gate

Every solution requires `docs/PRD.md` and `docs/features/*.md`, even a
single-feature project. Authoring writes these directly. Imported documents land
in `docs/requirements-source.md` as source material, not build-ready plans.
Existing domain documents are inputs, not a substitute for canonical features.

The launcher runs its bundled read-only task validator before recording PRD
completion, and revalidates before draft reuse, resume and team generation.
Malformed contracts, reference/output overlap, missing commands or references,
directory outputs, empty phases and invalid dependency graphs stop the stage.
The recorded output fingerprint covers canonical vision and feature files, not
historical source documents. Exit zero from the model alone does not mean success.

Repair errors in an interactive session for `forge-build-prd` (or
`forge-build-prd` for an existing repository); use `forge-build-feature-prd` for
an additive feature retry. The `draft-prd`, `draft-existing-prd` and
`feature-prd` subcommands report the handoff instead of authoring. Existing small
legacy checkbox plans remain readable,
but new authoring uses structured contracts. Nothing silently rewrites completed
tasks or target-project files. See [Task Contracts](task-contracts.md) for the
standalone validator, migration rules and semantic review limits.

Launcher authoring prompts also require a composition root in some task's
outputs for each new component and a dependent live check for every
external-service integration. These are semantic authoring requirements, not
claims that the structural validator proves reachability or tests real services.
See the [authoring contract](../templates/skills/forge-build-prd/references/task-contract.md#reachability-and-live-integration).

For an existing repository, author the PRD in an interactive harness session
with `/forge-build-prd`; `docs/IDEA.md` is optional because the skill inspects
the repository context. The `forge-launcher draft-prd --repo <path>` command
reports this handoff for real runners; it does not author the PRD. For additive
work, author the Feature PRD in an interactive harness session, then continue
its mechanical derivation:

```bash
forge-launcher feature-increment-continue --repo <path>
```

This expects a reviewed feature document in `docs/features/`; it updates affected
agents in Feature Increment Mode, refreshes `docs/EXECUTION-MANIFEST.json` and
`docs/agent-responsibility-matrix.md`, and reports
preserved/new/removed/changed task IDs. Existing task definitions must stay
additive-only; the launcher rejects manifest rewrites that alter or remove
pre-existing tasks. Use the Overview task controls to select and run the new
tasks after review. The `feature-increment --prompt ...` command remains available
for the offline stub runner, which can author requirements without a human session.
