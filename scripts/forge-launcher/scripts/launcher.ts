import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bootstrap, repositoryLogFile } from "./bootstrap.ts";
import { resolveCliPath } from "./cli-resolve.ts";
import { upsertProject } from "./console/paths.ts";
import { engineHarnessForHarness, harnessCliForHarness } from "./console/dashboard/harness-rules.ts";
import { command, fail, header, info, link, ok, out, printLogTail, runCommand, runLogged, runWithHeartbeat, spawnDetached, step, warn } from "./format.ts";
import { detectRepoRoot, expandPath, resolveInputFile } from "./paths.ts";
import { prompt as defaultPrompt, promptMultiline as defaultPromptMultiline, promptPath as defaultPromptPath, promptPathLoop as defaultPromptPathLoop, promptSelect as defaultPromptSelect, promptYesNo as defaultPromptYesNo, prompts, withPromptSession } from "./prompts.ts";
import { launchCliInTerminal } from "./terminal.ts";
import { assertEngineHarnessAvailable, loadEngineConfig, saveEngineConfig } from "./engine-config.ts";
import { engineRunCli } from "./engine-run.ts";
import { createSessionScope } from "./launcher-session.ts";
import { type AuthoringOptions, type AuthoringRunnerChoice, type AuthoringRunnerSelection, type AuthoringStage, isRunnerChoice, loadAuthoringConfig, saveAuthoringConfig, selectAuthoringModel, selectAuthoringRunner } from "./authoring-config.ts";
import { authoringArgv, interactiveAuthoringArgv, inventoryForRunner, readAuthoringInventory, refreshAuthoringInventory, resolveAuthoringModel, type AuthoringInvocation, type AuthoringRunner, type InventoryProbe } from "./authoring-inventory.ts";
import { authoringReadiness, authoringStageIsCurrent, clearFeatureIncrementHandoff, featureIncrementHandoffHasChange, fingerprintFiles, readAuthoringState, readSkillCandidates, recordAuthoringStageSuccess, recordFeatureIncrementHandoff, saveAuthoringStage, stageInputFingerprint, type AuthoringStageState } from "./authoring-state.ts";
import {
  REDERIVE_STEPS,
  completeRederiveStep,
  failRederiveStep,
  readRederiveState,
  startRederive,
  startRederiveStep,
  type RederiveStepId,
} from "./rederive-state.ts";
import { selectHarnessRoot, selectProjectHarnessRoot, type HarnessRoot } from "./repo-metadata.ts";
import { resolveResources } from "./resources.ts";
import { validateAuthoredPrd } from "./prd-validation.ts";
import { freehandPreflight, persistFreehandProfile } from "./freehand.ts";

const nodeRequire = createRequire(import.meta.url);

/**
 * Entry point for re-invoking the CLI (detached engine start). Resolves to the
 * compiled `cli.js` when running from `dist/` and the TypeScript source when
 * running via tsx, so the detached child always starts.
 */
const IS_SOURCE = import.meta.url.endsWith(".ts");
const CLI_ENTRY = fileURLToPath(new URL(IS_SOURCE ? "./cli.ts" : "./cli.js", import.meta.url));

/** Node preload args that bootstrap the tsx loader for a TypeScript CLI entry. */
function cliNodePrefix(): string[] {
  return IS_SOURCE ? ["--import", nodeRequire.resolve("tsx")] : [];
}

/** Builds the detached `forge-launcher engine-run` invocation for the given engine args. */
export function engineDetachedCommand(engineArgs: string[]): { cmd: string; args: string[] } {
  for (let index = 0; index < engineArgs.length; index++) {
    if (engineArgs[index] === "--harness") assertEngineHarnessAvailable(engineArgs[index + 1] ?? "");
    else if (engineArgs[index]?.startsWith("--harness=")) assertEngineHarnessAvailable(engineArgs[index]!.slice("--harness=".length));
  }
  return { cmd: process.execPath, args: [...cliNodePrefix(), CLI_ENTRY, ...engineArgs] };
}

export interface LauncherOptions extends AuthoringOptions {
  env?: NodeJS.ProcessEnv;
  /** Preselected bootstrap harness (used by `go --harness freehand` for new projects). */
  harness?: HarnessName;
  nonInteractive?: boolean;
  headless?: boolean;
  draft?: boolean;
  dryRun?: boolean;
  dependencies?: {
    runLogged?: typeof runLogged;
    spawnDetached?: typeof spawnDetached;
    inventoryProbe?: InventoryProbe;
    allowNonInteractiveRequirements?: (runner: AuthoringRunner) => boolean;
    prompt?: typeof defaultPrompt;
    promptSelect?: typeof defaultPromptSelect;
    promptYesNo?: typeof defaultPromptYesNo;
    promptMultiline?: typeof defaultPromptMultiline;
    promptPath?: typeof defaultPromptPath;
    promptPathLoop?: typeof defaultPromptPathLoop;
  };
}

type HarnessName = "github" | "opencode" | "claude" | "agents";

export function defaultEngineHarness(harness: HarnessName): string {
  return engineHarnessForHarness(harness);
}

interface LauncherState {
  env: NodeJS.ProcessEnv;
  options: LauncherOptions;
  stopped: boolean;
  harnessResolved: boolean;
  harness: HarnessName;
  harnessLabel: string;
  repoDir: string;
  remoteCreated: boolean;
  ghAvailable: boolean;
  copilotAvailable: boolean;
  opencodeAvailable: boolean;
  claudeAvailable: boolean;
  prdAdded: boolean;
  researchAdded: boolean;
  engineStarted: boolean;
  engineConfig: {
    harness: string;
    granularity: string;
    concurrency: string;
    taskTimeoutMs: string;
    maxRetries: string;
    viz: boolean;
    vizPort: string;
    autoCommit: boolean;
    logHarnessActivity: boolean;
    executionMode: "auto" | "manual";
    selectionScope?: "single" | "range" | "list";
    selectedTaskIds: string[];
  };
}

function createLauncherState(options: LauncherOptions = {}): LauncherState {
  const env = { ...process.env, ...options.env };
  return {
    env,
    options: {},
    stopped: false,
    harnessResolved: false,
    harness: "agents",
    harnessLabel: "Generic .agents",
    repoDir: "",
    remoteCreated: false,
    ghAvailable: false,
    copilotAvailable: false,
    opencodeAvailable: false,
    claudeAvailable: false,
    prdAdded: false,
    researchAdded: false,
    engineStarted: false,
    engineConfig: {
      harness: env.FORGE_ENGINE_HARNESS ?? "opencode",
      granularity: env.FORGE_ENGINE_GRANULARITY ?? "",
      concurrency: env.FORGE_ENGINE_CONCURRENCY ?? "",
      taskTimeoutMs: env.FORGE_ENGINE_TASK_TIMEOUT_MS ?? "",
      maxRetries: env.FORGE_ENGINE_MAX_RETRIES ?? "",
      viz: env.FORGE_ENGINE_VIZ === "1",
      vizPort: env.FORGE_ENGINE_VIZ_PORT ?? "",
      autoCommit: env.FORGE_ENGINE_AUTO_COMMIT !== "0",
      logHarnessActivity: env.FORGE_ENGINE_LOG_HARNESS_ACTIVITY === "1",
      executionMode: "auto",
      selectionScope: undefined,
      selectedTaskIds: [],
    },
  };
}

const sessions = createSessionScope(createLauncherState);
const state = sessions.state;
const prompt: typeof defaultPrompt = (...args) => (state.options.dependencies?.prompt ?? defaultPrompt)(...args);
const promptSelect: typeof defaultPromptSelect = (...args) => (state.options.dependencies?.promptSelect ?? defaultPromptSelect)(...args);
const promptYesNo: typeof defaultPromptYesNo = (...args) => (state.options.dependencies?.promptYesNo ?? defaultPromptYesNo)(...args);
const promptMultiline: typeof defaultPromptMultiline = (...args) => (state.options.dependencies?.promptMultiline ?? defaultPromptMultiline)(...args);
const promptPath: typeof defaultPromptPath = (...args) => (state.options.dependencies?.promptPath ?? defaultPromptPath)(...args);
const promptPathLoop: typeof defaultPromptPathLoop = (...args) => (state.options.dependencies?.promptPathLoop ?? defaultPromptPathLoop)(...args);

function withLauncherSession<T>(options: LauncherOptions, operation: () => Promise<T>): Promise<T> {
  return sessions.run(() => {
    state.options = { ...options, models: options.models ? { ...options.models } : undefined };
    return withPromptSession(Boolean(options.nonInteractive), operation);
  }, createLauncherState(options));
}

/** Single tee-log for all long-running step output during this launcher run. */
function runLogFile(repoDir = state.repoDir): string {
  return repositoryLogFile(repoDir);
}

/** Append a machine-readable authoring lifecycle record to the same stream as
 * process output. Consumers must ignore ordinary lines, preserving plain log
 * streaming for terminals and older Console clients. */
function authoringEvent(type: string, data: Record<string, unknown> = {}): void {
  const record = { type, timestamp: new Date().toISOString(), ...data };
  fs.mkdirSync(path.dirname(runLogFile()), { recursive: true });
  const encoded = `${JSON.stringify(record)}\n`;
  // Keep the human/process log and its FORGE_EVENT compatibility prefix, while
  // giving consumers a lossless structured stream that does not need log parsing.
  fs.appendFileSync(runLogFile(), `FORGE_EVENT ${encoded}`, "utf8");
  fs.appendFileSync(path.join(path.dirname(runLogFile()), "AUTHORING-EVENTS.jsonl"), encoded, "utf8");
}

function runLoggedStep(
  label: string,
  cmd: string,
  args: string[],
  opts: { cwd?: string; dryRun?: boolean; env?: NodeJS.ProcessEnv } = {},
): Promise<number> {
  const logFile = runLogFile();
  return runWithHeartbeat(
    label,
    async () => {
      const res = await (state.options.dependencies?.runLogged ?? runLogged)(cmd, args, { cwd: opts.cwd, logFile, env: { ...state.env, ...opts.env } });
      if (res.code !== 0) printLogTail(logFile);
      return res.code;
    },
    { dryRun: opts.dryRun },
  );
}

function envFlag(name: string, env: NodeJS.ProcessEnv = state.env): boolean {
  return env[name] === "1";
}

/** Returns the env flag when the variable is set, else undefined (unset). */
function envFlagOrUndefined(name: string): boolean | undefined {
  return state.env[name] !== undefined ? state.env[name] === "1" : undefined;
}

function hasPrd(): boolean {
  const features = path.join(state.repoDir, "docs", "features");
  return fs.existsSync(path.join(state.repoDir, "docs", "PRD.md")) &&
    fs.existsSync(features) && fs.statSync(features).isDirectory() &&
    fs.readdirSync(features).some((file) => file.endsWith(".md"));
}

function harnessAgentsDir(): string {
  return path.join(state.repoDir, harnessRootDir(), "agents");
}

function harnessSkillsDir(): string {
  return path.join(state.repoDir, harnessRootDir(), "skills");
}

function harnessRootDir(): HarnessRoot {
  switch (state.harness) {
    case "github": return ".github";
    case "claude": return ".claude";
    case "opencode": return ".opencode";
    default: return ".agents";
  }
}

function skillPathFor(skillName: string): string {
  return path.join(state.repoDir, harnessRootDir(), "skills", skillName, "SKILL.md");
}

/** Locates the bootstrapped forge-workflow-engine package dir (any harness root). */
function findEngineDir(repoDir: string): string | null {
  for (const root of new Set([harnessRootDir(), ".agents", ".opencode", ".claude", ".github"])) {
    const candidate = path.join(repoDir, root, "skills", "forge-workflow-engine");
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function findAdapterDir(repoDir: string): string | null {
  for (const root of new Set([harnessRootDir(), ".agents", ".opencode", ".claude", ".github"])) {
    const candidate = path.join(repoDir, root, "skills", "forge-execution-adapter");
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function debugMode(): boolean {
  return state.env.FORGE_LAUNCHER_DEBUG === "1";
}

/** Extra author arguments appended only under FORGE_LAUNCHER_DEBUG=1. */
const RUNNER_DEBUG_ARGS: Partial<Record<AuthoringRunner, string[]>> = {
  opencode: ["--print-logs"],
  claude: ["--debug"],
};

function hasGeneratedTeam(): boolean {
  const agentsDir = harnessAgentsDir();
  if (!fs.existsSync(agentsDir)) return false;
  const excluded = new Set(["forge-team-builder.md", "project-orchestrator.md", "workflow-orchestrator.md"]);
  return fs
    .readdirSync(agentsDir)
    .filter((f) => f.endsWith(".md") && !excluded.has(f)).length > 0;
}

const FORGE_TEMPLATE_AGENTS = new Set(["forge-team-builder.md", "project-orchestrator.md", "workflow-orchestrator.md"]);
const FEATURE_INCREMENT_ALLOWED_OUTPUTS = new Set([
  "docs/EXECUTION-MANIFEST.json",
  "docs/agent-responsibility-matrix.md",
  "docs/SKILL-CANDIDATES.json",
  "docs/authoring-state.json",
]);

/**
 * Filesystem snapshot used by feature-increment team generation.  This is
 * deliberately a snapshot of the repository rather than git state: a caller
 * may have uncommitted work, and the guard must not mistake that work for the
 * result of the skill. Skill mutations are checked separately by the authoring
 * stage gate, while template agents are bootstrap-owned.
 */
export type FeatureIncrementSnapshot = Map<string, string>;

function walkSnapshotFiles(dir: string, root: string, out: FeatureIncrementSnapshot, harnessRoot: string): void {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return;
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    const relative = path.relative(root, full);
    if (relative === ".git" || relative.startsWith(`.git${path.sep}`)) continue;
    const relativePosix = relative.split(path.sep).join("/");
    // The launcher appends its own diagnostic stream while the skill runs; it
    // is not a project change and must not make a valid team update fail.
    if (relativePosix === "docs/engine-run.log" || relativePosix === "docs/AUTHORING-EVENTS.jsonl" ||
        relativePosix.startsWith("docs/.forge-logs/")) continue;
    const forgeSkillsPrefix = `${harnessRoot}/skills/`;
    const projectAgentsPrefix = `${harnessRoot}/agents/`;
    // Only the selected harness's Forge skills are excluded. A project's own
    // src/skills (or another harness root) remains visible to the guard.
    if (relativePosix.startsWith(forgeSkillsPrefix)) continue;
    if (relativePosix.startsWith(projectAgentsPrefix) && FORGE_TEMPLATE_AGENTS.has(entry)) continue;
    const stat = fs.statSync(full);
    if (stat.isDirectory()) walkSnapshotFiles(full, root, out, harnessRoot);
    else if (stat.isFile()) out.set(relativePosix, fs.readFileSync(full, "utf8"));
  }
}

/** Snapshot all non-Forge-owned files before a feature team update. */
export function snapshotFeatureIncrementFiles(repoDir: string, harnessRoot = selectHarnessRoot(repoDir).root ?? ".agents"): FeatureIncrementSnapshot {
  const snapshot: FeatureIncrementSnapshot = new Map();
  walkSnapshotFiles(repoDir, repoDir, snapshot, harnessRoot);
  return snapshot;
}

export interface FeatureIncrementFileChanges {
  addedAgents: string[];
  modifiedAgents: string[];
  deletedAgents: string[];
  updatedOutputs: string[];
  unrelatedFiles: string[];
}

type FeatureIncrementManifest = {
  phases?: Array<{
    tasks?: Array<Record<string, unknown> & { id?: string }>;
  }>;
};

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableSerialize(item)).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableSerialize(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function additiveManifestUpdateOnly(beforeText: string, afterText: string): boolean {
  try {
    const before = JSON.parse(beforeText) as FeatureIncrementManifest;
    const after = JSON.parse(afterText) as FeatureIncrementManifest;
    const beforeTasks = new Map(
      (before.phases ?? []).flatMap((phase) => (phase.tasks ?? []).flatMap((task) => task.id ? [[task.id, stableSerialize(task)] as const] : [])),
    );
    const afterTasks = new Map(
      (after.phases ?? []).flatMap((phase) => (phase.tasks ?? []).flatMap((task) => task.id ? [[task.id, stableSerialize(task)] as const] : [])),
    );
    for (const [id, task] of beforeTasks) {
      if (!afterTasks.has(id)) return false;
      if (afterTasks.get(id) !== task) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function isManifestJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Compare a feature-increment snapshot, allowing only project-agent changes. */
export function compareFeatureIncrementFiles(
  before: FeatureIncrementSnapshot,
  repoDir: string,
  harnessRoot = selectHarnessRoot(repoDir).root ?? ".agents",
): FeatureIncrementFileChanges {
  const after = snapshotFeatureIncrementFiles(repoDir, harnessRoot);
  const changed = new Set([...before.keys(), ...after.keys()]);
  const result: FeatureIncrementFileChanges = { addedAgents: [], modifiedAgents: [], deletedAgents: [], updatedOutputs: [], unrelatedFiles: [] };
  for (const file of [...changed].sort()) {
    const oldValue = before.get(file);
    const newValue = after.get(file);
    if (oldValue === newValue) continue;
    const isAgent = file.startsWith(`${harnessRoot}/agents/`) && file.endsWith(".md");
    if (isAgent && oldValue === undefined) {
      result.addedAgents.push(file);
      continue;
    }
    if (isAgent && newValue === undefined) {
      // Feature increments must preserve untouched agents; deletion is never
      // an intended update, even though the file is project-owned.
      result.deletedAgents.push(file);
      continue;
    }
    if (isAgent) {
      result.modifiedAgents.push(file);
      continue;
    }
    if (!FEATURE_INCREMENT_ALLOWED_OUTPUTS.has(file)) {
      result.unrelatedFiles.push(file);
      continue;
    }
    if (newValue === undefined) {
      result.unrelatedFiles.push(file);
      continue;
    }
    if (file === "docs/EXECUTION-MANIFEST.json") {
      if (oldValue === undefined ? isManifestJson(newValue) : additiveManifestUpdateOnly(oldValue, newValue)) {
        result.updatedOutputs.push(file);
      } else {
        result.unrelatedFiles.push(file);
      }
      continue;
    }
    result.updatedOutputs.push(file);
  }
  return result;
}

function validateFeatureIncrementFiles(before: FeatureIncrementSnapshot): boolean {
  const changes = compareFeatureIncrementFiles(before, state.repoDir, harnessRootDir());
  const unexpected = [...changes.deletedAgents, ...changes.unrelatedFiles];
  if (unexpected.length === 0) {
    if (changes.addedAgents.length || changes.modifiedAgents.length || changes.updatedOutputs.length) {
      info(`Feature increment preserved project agents; changed ${changes.addedAgents.length + changes.modifiedAgents.length} agent file(s) and refreshed ${changes.updatedOutputs.length} generated output(s).`);
    }
    return true;
  }
  fail("Feature increment changed files outside its intended project-agent update:");
  for (const file of unexpected) out(`    - ${file}`);
  warn("No team-update commit was created. Review and revert the unexpected changes before retrying.");
  return false;
}

function prdSourceForTeam(): string {
  return "docs/PRD.md + docs/features/*.md";
}

export function buildTeamPrompt(prdSource: string, harness: HarnessName): string {
  const harnessRoot = harness === "github"
    ? ".github"
    : harness === "claude"
      ? ".claude"
      : harness === "opencode"
        ? ".opencode"
        : ".agents";
  return `/forge-build-agent-team Use ${prdSource} to build the agent team. ` +
    `Write agent files under ${harnessRoot}/agents/. Write docs/SKILL-CANDIDATES.json as ` +
    `{version:1,candidates:[]}, with each candidate containing name, description, consumers (agent-name strings), action (reuse, extend, create, or omit), and reason. ` +
    `Every agent description must be a single-line, double-quoted YAML value; never use description: >, description: |, or a multiline description. ` +
    `Analyze the PRD for reusable, repeated, or fragile project-specific processes. ` +
    `Add a candidate with action create when a needed process has no suitable package, extend when an existing package needs additive guidance, reuse when an existing package satisfies it, or omit when the responsibility is not justified. ` +
    `Keep candidates empty only when no project skills are required. ` +
    `Plan references under ${harnessRoot}/skills/ but do not create or modify skill packages; forge-build-project-skills owns them. ` +
    `Do not write a manifest, compiled responsibility matrix, engine state, or progress file, and do not start the build.`;
}

// --- auto-build command selection ------------------------------------------

/** Requirements stages are always interactive (ADR-060). The team and
 * project-skill stages remain headless because they are mechanical derivations
 * of a human-reviewed PRD. */

/** Requirements authoring is interactive: a session, not a headless run. Both
 * handoffs use the same skill so an existing repository gets the repo-inspection
 * interview rather than a fabricated one. */
const PRD_INTERACTIVE_MSG =
  "Interview me to fill the gaps, then author docs/PRD.md plus docs/features/*.md directly, including for a one-feature project. " +
  "Keep shared requirements in the vision and feature requirements and executable tasks in their owning feature only. " +
  "Use canonical IDs and compact version-2 task contracts; do not duplicate requirements in traceability tables. " +
  "Do not create a monolithic PRD or a second task catalogue. Validate coverage, acceptance criteria, technology stack, " +
  "security, privacy, accessibility and feature dependencies before approval, then run validate-prd. " +
  "Do not generate agents or project skills, compile a manifest, or start execution.";

const EXISTING_PROJECT_PRD_MSG =
  "Author the project's requirements using forge-build-prd. Inspect existing code, documentation, tests, configuration and git history as source material, " +
  "then interview me about what the code cannot tell you (intended product, scope, priorities, acceptance criteria) before drafting. " +
  "Produce docs/PRD.md plus docs/features/*.md directly, even for one feature. Feature-based authoring is mandatory for every solution; " +
  "there is no size threshold or monolithic execution path. Preserve accepted requirement meanings and stable task IDs, but keep each definition and " +
  "task in one canonical document. Use compact version-2 contracts and ID-only traceability. Supplied legacy documents are historical source " +
  "material, never active task catalogues. Do not implement code, generate agents or skills, compile a manifest, or start the workflow engine.";

const TASK_AUTHORING_CHECK = " Author bounded executable tasks inside Phase N headings, not one task per roadmap increment. Separate independently testable behaviors and ownership boundaries; retain atomic safety invariants together. Name concrete output files and validation commands covering every touched surface, including UI and infrastructure. Separate human rubric scores and sign-off into dependent human-review tasks. Name the composition root that mounts each new component in some task's outputs, and give every external-service integration a dependent live integration check. References and outputs must not overlap. Review each task against forge-build-prd/references/task-contract.md.";

/**
 * In-harness command to queue when the launcher opens the CLI (or prints
 * next steps). Conditional on the team so the harness entry honours the
 * "in the harness = project-orchestrator" rule when possible:
 *   - team exists    → /forge-orchestrate-build (project-orchestrator)
 *   - PRD, no team   → /forge-build-agent-team (team and candidate handoff only)
 *   - no PRD         → /forge-build-prd (idea → PRD)
 */
function autobuildCommand(): string {
  if (!hasPrd()) return `/forge-build-prd Use docs/IDEA.md as the project idea. ${PRD_INTERACTIVE_MSG} Author the PRD only; continue separate team and skills stages with forge-launcher resume.`;
  if (hasGeneratedTeam()) {
    const readiness = authoringReadiness(state.repoDir, harnessRootDir());
    if (readiness.nextStage === "skills") return buildSkillsPrompt();
    if (readiness.nextStage === "team") return buildTeamPrompt(prdSourceForTeam(), state.harness);
    if (readiness.nextStage === "prd") return "/forge-build-prd Retry PRD authoring only; do not continue into team or skills.";
    return "/forge-orchestrate-build Use docs/PRD.md and docs/features/*.md as canonical requirements";
  }
  return buildTeamPrompt(prdSourceForTeam(), state.harness);
}

function buildSkillsPrompt(): string {
  return `/forge-build-project-skills Consume docs/SKILL-CANDIDATES.json. Use ${harnessRootDir()}/skills/ and ${harnessRootDir()}/agents/. ` +
    "Create or extend only planned skills, reuse unchanged packages, honor omit decisions, and run structural and per-axis review gates. " +
    "Do not regenerate the team, modify its ownership or handoff, compile a manifest, or start the build. Headless: proceed with authorized defaults.";
}

/** Headless (terminal-driven) skill invocation - no chat session, so it keeps
 *  using forge-auto-build as the launcher-driven fast-path rather than the
 *  in-harness orchestrators. */
export function headlessSkillMsg(): string {
  return sessions.run(headlessSkillMsgForSession);
}

function headlessSkillMsgForSession(): string {
  if (hasPrd()) {
    if (envFlag("FORGE_WORKFLOW_ENGINE")) {
      return "/forge-auto-build Use docs/PRD.md and docs/features/*.md as canonical requirements. GO --workflow-engine";
    }
    return "/forge-auto-build Use docs/PRD.md and docs/features/*.md as canonical requirements. GO";
  }
  // No PRD: a headless session cannot author requirements (ADR-060). The team
  // prompt is still correct, and authoring the PRD is a separate interactive step.
  return `/forge-build-prd Use docs/IDEA.md as the project idea. ${PRD_INTERACTIVE_MSG}`;
}

function headlessRunnerSelection(): AuthoringRunnerSelection {
  return selectAuthoringRunner(state.repoDir, state.harness, state.options, state.env);
}

function headlessRunner(): AuthoringRunner {
  return headlessRunnerSelection().runner;
}

async function headlessCmdFor(msg: string): Promise<string> {
  const { runner, source: runnerSource } = headlessRunnerSelection();
  const stage = authoringStageForSkill(skillNameFromMsg(msg));
  const invocation: AuthoringInvocation = stage
    ? { ...await resolveAuthoringModel(state.repoDir, stage, runner, state.options.models, state.env, state.options.dependencies?.inventoryProbe), runnerSource }
    : { runner, source: "inherit" as const, runnerSource };
  return `${runner} ${authoringArgv(invocation, state.repoDir, msg).map((arg) => /^[a-zA-Z0-9_-]+$/.test(arg) ? arg : JSON.stringify(arg)).join(" ")}`;
}

async function authoringHandoffCmdFor(msg: string): Promise<string> {
  const runner = headlessRunner();
  if (runner === "stub" || authoringStageForSkill(skillNameFromMsg(msg)) !== "prd") {
    return headlessCmdFor(msg);
  }
  const invocation = await resolveAuthoringModel(state.repoDir, "prd", runner, state.options.models, state.env, state.options.dependencies?.inventoryProbe);
  return formatRunnerCommand(runner, interactiveAuthoringArgv(runner, msg, invocation.effectiveModel));
}

/** Shell-quoted one-line form of a runner invocation, for printed handoffs. */
function formatRunnerCommand(runner: string, args: string[]): string {
  return `${runner} ${args.map((arg) => JSON.stringify(arg)).join(" ")}`;
}

/** Extracts the skill name from a skill invocation message ("/name rest…"). */
function skillNameFromMsg(msg: string): string {
  const first = msg.trim().split(/\s+/)[0] ?? "";
  return first.replace(/^\/+/, "");
}

function authoringStageForSkill(skill: string): AuthoringStage | undefined {
  if (["forge-build-prd", "forge-build-feature-prd"].includes(skill)) return "prd";
  if (skill === "forge-build-agent-team") return "team";
  if (skill === "forge-build-project-skills") return "skills";
  return undefined;
}

async function validateAuthoringOutputs(stage: AuthoringStage, skill: string, beforeFeatures: Set<string>, opts: { dryRun?: boolean; runner?: string } = {}): Promise<string[]> {
  if (stage === "prd") {
    if (skill === "forge-build-feature-prd") {
      const dir = path.join(state.repoDir, "docs", "features");
      const added = fs.existsSync(dir) ? fs.readdirSync(dir).filter((file) => file.endsWith(".md") && !beforeFeatures.has(file)) : [];
      if (!added.length || added.some((file) => !fs.readFileSync(path.join(dir, file), "utf8").trim())) {
        throw new Error("Feature PRD authoring exited without creating a new non-empty docs/features/*.md file.");
      }
      return validateAuthoredPrd(state.repoDir, { featureFiles: added.map((file) => `docs/features/${file}`) });
    }
    return validateAuthoredPrd(state.repoDir);
  }
  if (stage === "team") {
    if (!hasGeneratedTeam()) throw new Error("Team authoring exited without generated agents.");
    if (!readSkillCandidates(state.repoDir)) throw new Error("Team authoring must write docs/SKILL-CANDIDATES.json, including an empty candidates list when no skills are required.");
    if (opts.dryRun || opts.runner === "stub") return [path.join(harnessRootDir(), "agents"), "docs/SKILL-CANDIDATES.json"];
    const checker = path.join(resolveResources().templatesDir, "skills", "forge-build-agent-team", "scripts", "validate-frontmatter.mjs");
    const frontmatterCode = await runLoggedStep("Checking generated agent frontmatter", process.execPath,
      [checker, "--repo", state.repoDir, "--harness-root", path.join(state.repoDir, harnessRootDir()), "--agents-only"], { cwd: state.repoDir });
    if (frontmatterCode !== 0) throw new Error("Generated agent frontmatter validation failed; descriptions must be single-line and double-quoted.");
    return [path.join(harnessRootDir(), "agents"), "docs/SKILL-CANDIDATES.json"];
  }
  const candidates = readSkillCandidates(state.repoDir);
  if (!candidates) throw new Error("Missing docs/SKILL-CANDIDATES.json; run draft-team first.");
  // Only `create`/`extend` produce a project package. A `reuse` candidate names a
  // package that already resolves elsewhere (global install or upstream), so this
  // stage must neither require nor author it; the offline stub skips it too.
  const authored = candidates.candidates.filter((candidate) => candidate.action === "create" || candidate.action === "extend");
  const outputs = authored.map((candidate) => path.join(harnessRootDir(), "skills", candidate.name, "SKILL.md"));
  for (const output of outputs) {
    if (!fs.existsSync(path.join(state.repoDir, output)) || !fs.readFileSync(path.join(state.repoDir, output), "utf8").trim()) {
      throw new Error(`Planned project skill is missing or empty: ${output}`);
    }
  }
  if (outputs.length) {
    const checker = path.join(resolveResources().templatesDir, "skills", "forge-build-agent-team", "scripts", "validate-frontmatter.mjs");
    const qualityChecker = path.join(resolveResources().templatesDir, "skills", "forge-build-agent-team", "scripts", "validate-team.mjs");
    const frontmatterCode = await runLoggedStep("Checking generated skill structure", process.execPath,
      [checker, "--repo", state.repoDir, "--harness-root", path.join(state.repoDir, harnessRootDir()), "--skills-only", ...outputs.flatMap((output) => ["--skill-file", output])], { cwd: state.repoDir });
    if (frontmatterCode !== 0) throw new Error("Project skill structural validation failed.");
    const qualityCode = await runLoggedStep("Checking generated skill quality", process.execPath,
      [qualityChecker, "--repo", state.repoDir, "--harness-root", path.join(state.repoDir, harnessRootDir()), "--skills-only",
        "--fail-structural", "--min-axis", "2", "--fail-axis-below", ...outputs.flatMap((output) => ["--skill-file", output])], { cwd: state.repoDir });
    if (qualityCode !== 0) throw new Error("Project skill quality validation failed.");
  }
  return outputs;
}

/** ADR-060: requirements stages are never run non-interactively in production.
 * The offline stub runner, or an explicit test-only override, is the sole
 * exception so the automated suite can still exercise the pipeline. */
export function requirementsAuthoringAllowed(
  runner: AuthoringRunner,
  allowNonInteractiveRequirements?: (runner: AuthoringRunner) => boolean,
): boolean {
  return runner === "stub" || allowNonInteractiveRequirements?.(runner) === true;
}

function headlessEnvFor(stage: AuthoringStage | undefined, runner: AuthoringRunner, allowNonInteractiveRequirements?: (runner: AuthoringRunner) => boolean): NodeJS.ProcessEnv {
  if (stage === "prd" && !requirementsAuthoringAllowed(runner, allowNonInteractiveRequirements)) return {};
  return { FORGE_HEADLESS: "1" };
}

/**
 * Runs a skill invocation headlessly. Returns true when the skill was found and
 * executed (exit 0), false when the skill file is missing from the harness dir.
 * Sets FORGE_HEADLESS=1 for the child so the forge skills' headless gate fires
 * deterministically, except for requirements stages (ADR-060). Honors
 * FORGE_RUN_WITH=stub for offline testing.
 */
async function runSkillHeadless(msg: string, opts: LauncherOptions): Promise<boolean> {
  opts = { ...state.options, ...opts };
  const skillName = skillNameFromMsg(msg);
  const stage = authoringStageForSkill(skillName);
  if (stage === "prd" && !msg.includes(TASK_AUTHORING_CHECK)) msg += TASK_AUTHORING_CHECK;
  if (stage === "prd" && skillName !== "forge-build-feature-prd") msg += " Repair existing canonical feature documents in place. Preserve accepted requirements and completed task IDs. Convert legacy source documents into the vision and features without modifying the historical originals; never treat them as active execution sources.";
  if (stage === "team" && hasPrd() && !await existingPrdIsValid()) return false;
  const { runner, source: runnerSource } = headlessRunnerSelection();
  if (stage && !state.options.nonInteractive && !opts.dryRun && runner !== "stub") {
    const existing = selectAuthoringModel(state.repoDir, stage, state.options.models, state.env);
    let inventory = readAuthoringInventory(state.repoDir);
    if (!inventoryForRunner(inventory, runner).length) inventory = await refreshAuthoringInventory(state.repoDir, runner, state.options.dependencies?.inventoryProbe);
    const selection = await promptSelect(`${stage.toUpperCase()} authoring model (this invocation only)`, [
      { value: "inherit", label: `Inherit ${runner} runner default` },
      ...inventoryForRunner(inventory, runner).map((model) => ({ value: model.id, label: model.id })),
      ...(existing.requestedModel && !inventoryForRunner(inventory, runner).some((model) => model.id === existing.requestedModel)
        ? [{ value: existing.requestedModel, label: `${existing.requestedModel} (saved; unavailable until refreshed)` }] : []),
    ], { initial: existing.requestedModel ?? "inherit" });
    state.options.models = { ...state.options.models, [stage]: selection };
  }
  let invocation: AuthoringInvocation;
  try {
    invocation = stage
      ? { ...await resolveAuthoringModel(state.repoDir, stage, runner, state.options.models, state.env, state.options.dependencies?.inventoryProbe), runnerSource }
      : { runner, source: "inherit" as const, runnerSource };
  } catch (error) {
    if (stage && !opts.dryRun) saveAuthoringStage(state.repoDir, stage, {
      status: "failed", inputFingerprint: stageInputFingerprint(state.repoDir, stage, harnessRootDir()),
      outputs: [], completedAt: new Date().toISOString(), error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
  const args = authoringArgv(invocation, state.repoDir, msg, debugMode() ? RUNNER_DEBUG_ARGS[runner] ?? [] : []);
  invocation = { ...invocation, argv: args, skill: skillName };
  const cmdStr = `${runner} ${args.map((arg) => /^[a-zA-Z0-9_-]+$/.test(arg) ? arg : JSON.stringify(arg)).join(" ")}`;
  command(cmdStr);
  if (opts.dryRun) {
    warn("Dry-run: command printed, not executed.");
    return true;
  }

  // A headless Freehand run must fail before spawning if the repository is
  // untrusted: Freehand would silently omit AGENTS.md and project skills.
  if (runner === "freehand") {
    const preflight = await freehandPreflight(state.repoDir, state.env);
    if (!preflight.ok) {
      fail(preflight.message ?? "Freehand preflight failed.");
      if (stage) saveAuthoringStage(state.repoDir, stage, {
        status: "failed", inputFingerprint: stageInputFingerprint(state.repoDir, stage, harnessRootDir()),
        outputs: [], invocation, error: preflight.message ?? "Freehand preflight failed.",
      });
      return false;
    }
  }

  if (skillName && !fs.existsSync(skillPathFor(skillName))) {
    warn(`Skill not found: ${skillPathFor(skillName)}`);
    warn("The repo may not have been bootstrapped for this harness, or the skill was renamed.");
    out(`    Run it manually instead: ${cmdStr}`);
    if (stage) saveAuthoringStage(state.repoDir, stage, {
      status: "failed", inputFingerprint: stageInputFingerprint(state.repoDir, stage, harnessRootDir()),
      outputs: [], invocation, error: `Skill not found: ${skillPathFor(skillName)}`,
    });
    return false;
  }

  const features = path.join(state.repoDir, "docs", "features");
  const beforeFeatures = new Set(fs.existsSync(features) ? fs.readdirSync(features) : []);
  if (skillName === "forge-build-feature-prd") for (const file of failedFeatureOutputs()) beforeFeatures.delete(path.basename(file));
  const beforeSkills = stage === "team" ? fingerprintFiles(state.repoDir, [path.join(harnessRootDir(), "skills")]) : undefined;
  const compilerOutputs = ["docs/EXECUTION-MANIFEST.json", "docs/agent-responsibility-matrix.md", "docs/ENGINE-STATE.json", "docs/PROGRESS.md"];
  const beforeCompilerOutputs = stage ? fingerprintFiles(state.repoDir, compilerOutputs) : undefined;
  const outcome: AuthoringStageState | undefined = stage ? {
    status: "running", inputFingerprint: stageInputFingerprint(state.repoDir, stage, harnessRootDir()),
    outputs: [], startedAt: new Date().toISOString(), invocation,
  } : undefined;
  if (stage && outcome) saveAuthoringStage(state.repoDir, stage, outcome);
  authoringEvent("authoring.invocation", { stage, skill: skillName, ...invocation, argv: args });
  try {
    if (runner === "stub") await runStubSkill(msg, opts);
    else {
      const code = await runLoggedStep("Running the skill (may take a while)", runner, args, {
        cwd: state.repoDir, dryRun: opts.dryRun,
        env: { ...headlessEnvFor(stage, runner, state.options.dependencies?.allowNonInteractiveRequirements), FORGE_HARNESS: state.harness },
      });
      if (code !== 0) throw new Error(`Skill runner exited with code ${code}`);
    }
    if (stage && outcome) {
      if (beforeCompilerOutputs !== fingerprintFiles(state.repoDir, compilerOutputs)) {
        throw new Error("Authoring modified compiler- or engine-owned artifacts; use compile-manifest and the native engine after authoring.");
      }
      if (beforeSkills && beforeSkills !== fingerprintFiles(state.repoDir, [path.join(harnessRootDir(), "skills")])) {
        throw new Error("Team authoring modified skill packages; only the separate draft-skills stage may generate skills.");
      }
      outcome.outputs = await validateAuthoringOutputs(stage, skillName, beforeFeatures, { ...opts, runner });
      if (stage !== "prd" && outcome.inputFingerprint !== stageInputFingerprint(state.repoDir, stage, harnessRootDir())) {
        throw new Error(`${stage} authoring changed its protected inputs; restore the handoff or request a targeted team revision.`);
      }
      outcome.outputFingerprint = fingerprintFiles(state.repoDir, outcome.outputs);
      outcome.status = "complete";
      outcome.completedAt = new Date().toISOString();
      if (stage === "skills") {
        const skills = readSkillCandidates(state.repoDir)?.candidates ?? [];
        outcome.reusedSkills = skills.filter((candidate) => candidate.action === "reuse").map((candidate) => candidate.name);
        outcome.noSkillsRequired = skills.every((candidate) => candidate.action === "omit");
      }
      saveAuthoringStage(state.repoDir, stage, outcome);
      if (stage === "team") saveAuthoringStage(state.repoDir, "skills", {
        status: "pending", inputFingerprint: stageInputFingerprint(state.repoDir, "skills", harnessRootDir()), outputs: [],
      });
    }
    if (debugMode()) printLogTail(runLogFile(), 40);
    return true;
  } catch (error) {
    if (outcome && skillName === "forge-build-feature-prd" && fs.existsSync(features)) {
      outcome.outputs = fs.readdirSync(features).filter((file) => file.endsWith(".md") && !beforeFeatures.has(file)).map((file) => `docs/features/${file}`);
    }
    if (stage && outcome) saveAuthoringStage(state.repoDir, stage, {
      ...outcome, status: "failed", completedAt: new Date().toISOString(), error: error instanceof Error ? error.message : String(error),
    });
    printLogTail(runLogFile());
    if (stage) {
      const subcommand = skillName === "forge-build-feature-prd" ? "feature-prd" : `draft-${stage}`;
      info(`Retry this stage without regenerating completed prerequisites:`);
      command(`forge-launcher ${subcommand} --repo ${JSON.stringify(state.repoDir)}`);
    }
    throw error;
  }
}

/**
 * Offline skill runner used by tests (FORGE_RUN_WITH=stub). Writes the artifact
 * a real skill would produce so the auto-draft success/failure paths are
 * testable without a model. FORGE_STUB_NOOP=1 writes nothing (failure path).
 */
async function runStubSkill(msg: string, opts: LauncherOptions): Promise<boolean> {
  if (opts.dryRun) {
    warn("Dry-run: stub would write its canned artifact.");
    return true;
  }
  const logFile = runLogFile();
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const noop = state.env.FORGE_STUB_NOOP === "1";
  const skillName = skillNameFromMsg(msg);

  fs.appendFileSync(logFile, `[stub] invoking ${skillName}${noop ? " (noop)" : ""}\n`);

  if (noop) return true;

  const stubTask = (id: string, reference = "docs/PRD.md") => ["```forge-task", JSON.stringify({ id, title: `Implement ${id} behavior`, description: `Write a ${id} result for the test harness`, ownerAgent: "stub-project-agent", dependencies: [], expectedOutputs: ["src/stub.txt"], validationCommands: ['node -e "process.exit(0)"'], contract: { version: 1, kind: "implementation", requirements: ["FR-1: Stub behavior"], acceptanceCriteria: ["Stub result exists"], constraints: [], references: [reference] } }), "```"].join("\n");

  if (skillName.includes("forge-build-prd")) {
    const prd = path.join(state.repoDir, "docs", "features", "stub.md");
    fs.mkdirSync(path.dirname(prd), { recursive: true });
    fs.writeFileSync(path.join(state.repoDir, "docs", "PRD.md"), "# PRD\n\n## 14. Features\n| # | Feature | File | Dependencies |\n| 1 | Stub | features/stub.md | None |\n");
    fs.writeFileSync(prd, [
      "# PRD",
      "",
      "> Auto-drafted by the forge-launcher stub skill runner (FORGE_RUN_WITH=stub).",
      "",
      "## Overview",
      "Stub PRD for testing the auto-draft flow.",
      "",
      "## Functional Requirements",
      "- FR-1: stub requirement",
      "",
      "## Phase 1: Stub",
      stubTask("STUB-1"),
      "",
      "## Acceptance Criteria",
      "- AC-1: stub",
      "",
    ].join("\n"));
    fs.appendFileSync(logFile, "[stub] wrote docs/PRD.md + docs/features/stub.md\n");
    return true;
  }

  if (skillName.includes("forge-build-agent-team")) {
    const agentFile = path.join(harnessAgentsDir(), "stub-project-agent.md");
    fs.mkdirSync(path.dirname(agentFile), { recursive: true });
    fs.writeFileSync(agentFile, [
      "---",
      "name: stub-project-agent",
      'description: "Stub project agent generated by the forge-launcher stub skill runner."',
      "mode: all",
      "---",
      "# Stub Project Agent",
      "",
      "Generated for testing the auto-draft team flow.",
      "",
    ].join("\n"));
    fs.appendFileSync(logFile, `[stub] wrote ${agentFile}\n`);
    fs.writeFileSync(path.join(state.repoDir, "docs", "SKILL-CANDIDATES.json"), JSON.stringify({ version: 1, candidates: [] }, null, 2));
    return true;
  }

  if (skillName === "forge-build-project-skills") {
    const candidates = readSkillCandidates(state.repoDir);
    if (!candidates) throw new Error("Stub skills stage requires SKILL-CANDIDATES.json.");
    for (const candidate of candidates.candidates) {
      if (candidate.action === "omit" || candidate.action === "reuse") continue;
      const file = path.join(harnessSkillsDir(), candidate.name, "SKILL.md");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.mkdirSync(path.join(path.dirname(file), "references"), { recursive: true });
      fs.writeFileSync(file, [
        "---",
        `name: ${candidate.name}`,
        `description: ${JSON.stringify(candidate.description)}`,
        "---",
        `# ${candidate.name}`,
        "",
        "## Process",
        "### Step 1: Inspect",
        "Inspect the project context and identify the applicable path.",
        "### Step 2: Apply",
        "Use the standard command by default, then apply the smallest change.",
        "If that doesn't work, use the fallback command instead.",
        "",
        "Load `references/details.md` when the task needs extended guidance.",
        "",
        "## Gotchas",
        "- Repository paths are relative to the project root.",
        "- Existing files are preserved unless the task explicitly selects them.",
        "- The fallback command is required when the standard command is unavailable.",
        "",
        "## Validation",
        "- [ ] Run the standard check.",
        "- [ ] Check the generated output.",
        "- [ ] Review the reference guidance.",
        "",
        "```bash",
        "npm test",
        "```",
        "",
      ].join("\n"));
      fs.writeFileSync(path.join(path.dirname(file), "references", "details.md"), `${candidate.reason}\n`);
    }
    return true;
  }
  if (skillName.includes("forge-build-feature-prd")) {
    const feature = path.join(state.repoDir, "docs", "features", "stub-feature.md");
    fs.mkdirSync(path.dirname(feature), { recursive: true });
    fs.writeFileSync(feature, "# Stub Feature\n\n## Phase 1: Stub feature\n" + stubTask("STUB-FEATURE-1", "docs/features/stub-feature.md") + "\n");
    const vision = path.join(state.repoDir, "docs/PRD.md");
    if (fs.existsSync(vision) && !fs.readFileSync(vision, "utf8").includes("features/stub-feature.md")) fs.appendFileSync(vision, "| 2 | Stub Feature | features/stub-feature.md | None |\n");
    fs.appendFileSync(logFile, `[stub] wrote ${feature}\n`);
    return true;
  }

  if (skillName.includes("forge-orchestrate-build")) {
    const progress = path.join(state.repoDir, "docs", "PROGRESS.md");
    fs.mkdirSync(path.dirname(progress), { recursive: true });
    fs.writeFileSync(progress, [
      "# Project Progress",
      "",
      "> Auto-drafted execution plan by the forge-launcher stub skill runner.",
      "",
      "## Phase 1: stub",
      "- [ ] Task 1: stub",
      "",
    ].join("\n"));
    fs.appendFileSync(logFile, "[stub] wrote docs/PROGRESS.md\n");
    return true;
  }

  fs.appendFileSync(logFile, `[stub] no canned artifact for ${skillName}\n`);
  return true;
}

// --- auto-draft flow -------------------------------------------------------

async function draftCommit(message: string): Promise<void> {
  await runCommand("git", ["-C", state.repoDir, "add", "."]);
  const diff = await runCommand("git", ["-C", state.repoDir, "diff", "--cached", "--quiet", "--", "."], { capture: true });
  if (diff.code === 0) {
    warn("No changes to commit after auto-draft.");
    return;
  }
  await runCommand("git", ["-C", state.repoDir, "commit", "-m", message]);
  ok(`Committed: '${message}'`);
}

// --- stop-here-and-resume-later checkpoints ---------------------------------

/**
 * Interactive "stop here and resume later" checkpoint. When the user chooses to
 * stop, prints the resume command so the run can be picked up later with
 * `forge-launcher resume`. No-op in non-interactive / dry-run mode.
 */
async function pauseForResume(opts: LauncherOptions, stage: string): Promise<void> {
  if (opts.nonInteractive || opts.dryRun) return;
  const answer = await promptYesNo(`Stop here and resume later (after ${stage})?`, "n");
  if (answer !== "y") return;
  state.stopped = true;
  out("");
  info("Stopped. Resume later from anywhere with:");
  command(`forge-launcher resume --repo "${state.repoDir}"`);
  out("");
}

/** Prints diagnostics when an auto-draft stage finishes without its artifact. */
async function diagnoseAutoDraftFail(skillName: string): Promise<void> {
  warn(`The auto-draft did not produce the expected artifact for '${skillName}'.`);
  out("");
  printLogTail(runLogFile(), 30);
  out("");
  info("What the repo contains right now:");
  const st = await runCommand("git", ["-C", state.repoDir, "status", "--short"], { capture: true });
  if (st.code === 0 && st.stdout.trim()) {
    out("  " + st.stdout.trim().replace(/\n/g, "\n  "));
  } else {
    out("  (no changes)");
  }
  const skillPath = skillPathFor(skillName);
  out("");
  if (fs.existsSync(skillPath)) {
    info(`Skill present: ${skillPath}`);
  } else {
    warn(`Skill NOT found: ${skillPath}`);
  }
}

/** Offers to open a session for a failed authoring stage (or prints it). */
async function offerManualRun(skillName: string, opts: LauncherOptions): Promise<void> {
  if (opts.nonInteractive) {
    out(`    Run it manually in the repo: /${skillName} Use docs/IDEA.md as the project idea`);
    return;
  }
  const answer = await promptYesNo(`Open the harness CLI now to run /${skillName}?`, "n");
  if (answer === "n") {
    info("To run it manually:");
    out(`    cd "${state.repoDir}"`);
    out(`    Then run: /${skillName} Use docs/IDEA.md as the project idea`);
    return;
  }
  await openCliFor(`/${skillName} Use docs/IDEA.md as the project idea. Run only this authoring stage.`);
}

/** Requirements authoring is always interactive (ADR-060). `opts.draft` and
 * FORGE_AUTO_DRAFT still decide whether the step runs at all, but the only
 * non-interactive implementation is the offline stub runner. */
async function interactivePrdStep(opts: LauncherOptions): Promise<void> {
  if (hasPrd()) return;
  if (opts.nonInteractive ? (!envFlag("FORGE_AUTO_DRAFT") && !opts.draft) : !(await confirmPrdStep(opts))) return;
  const invocation = prdAuthoringInvocation();
  // The offline stub runner is the single sanctioned non-interactive
  // requirements path, so the automated suite can still exercise this stage.
  if (requirementsAuthoringAllowed(headlessRunner(), state.options.dependencies?.allowNonInteractiveRequirements)) {
    out("");
    info("Auto-drafting the PRD (offline stub runner) …");
    if (await runSkillHeadless(invocation, opts)) await draftCommit("docs: add auto-drafted PRD");
    if (hasPrd()) {
      state.prdAdded = true;
      ok("PRD generated.");
      out("");
      out("  Review it before continuing:");
      out(`    - ${link(path.join(state.repoDir, "docs", "PRD.md"))}`);
      out("    - docs/features/*.md");
    } else {
      await diagnoseAutoDraftFail(skillNameFromMsg(invocation));
      await offerManualRun(skillNameFromMsg(invocation), opts);
    }
    return;
  }
  out("");
  info("The PRD is the one artifact a human must judge, so it is always authored");
  info("in an interactive session. Everything after it - team, skills, manifest,");
  info("build - runs headless from what you approve.");
  await openCliFor(invocation);
  await pauseForResume(opts, "the PRD session was opened");
}

/** Step 8 still asks before opening a session; there is simply no headless choice. */
async function confirmPrdStep(opts: LauncherOptions): Promise<boolean> {
  out("");
  const answer = await promptYesNo(
    "Open a session to author the PRD interactively now? (requirements are never auto-drafted)",
    opts.draft ? "y" : "n",
  );
  return answer === "y";
}

/** The skill to invoke for the current project's source material. Both branches
 * author vision + features; only the prompt differs. */
function prdAuthoringInvocation(): string {
  return hasIdeaOrSource()
    ? `/forge-build-prd Use docs/IDEA.md and any docs/requirements-source.md as source material. ${PRD_INTERACTIVE_MSG}`
    : EXISTING_PROJECT_PRD_INVOCATION;
}

const EXISTING_PROJECT_PRD_INVOCATION = `/forge-build-prd ${EXISTING_PROJECT_PRD_MSG}`;

function hasIdea(): boolean {
  return fs.existsSync(path.join(state.repoDir, "docs", "IDEA.md"));
}

/** An imported requirements source is authored from the same skill as an idea. */
function hasIdeaOrSource(): boolean {
  return hasIdea() || fs.existsSync(path.join(state.repoDir, "docs", "requirements-source.md"));
}

/** Retained name for the Step 8 call site; now always hands off to a session. */
async function autoDraftPrd(opts: LauncherOptions): Promise<void> {
  await interactivePrdStep(opts);
}

function engineRunArgs(): string[] {
  const args = ["engine-run", "--repo", state.repoDir];
  const cfg = state.engineConfig;
  assertEngineHarnessAvailable(cfg.harness);
  const readiness = authoringReadiness(state.repoDir, harnessRootDir());
  if (!readiness.ready) throw new Error(readiness.reason);
  if (cfg.harness) args.push("--harness", cfg.harness);
  if (cfg.granularity) args.push("--granularity", cfg.granularity);
  if (cfg.concurrency) args.push("--concurrency", cfg.concurrency);
  if (cfg.taskTimeoutMs) args.push("--task-timeout-ms", cfg.taskTimeoutMs);
  if (cfg.maxRetries) args.push("--max-retries", cfg.maxRetries);
  if (cfg.viz) {
    args.push("--viz");
    if (cfg.vizPort) args.push("--viz-port", cfg.vizPort);
  }
  if (cfg.autoCommit === false) args.push("--no-auto-commit");
  args.push(cfg.logHarnessActivity ? "--log-harness-activity" : "--no-log-harness-activity");
  if (cfg.executionMode === "manual") {
    args.push("--execution-mode", "manual");
    if (cfg.selectionScope) args.push("--selection-scope", cfg.selectionScope);
    if (cfg.selectedTaskIds.length > 0) args.push("--selected-tasks", cfg.selectedTaskIds.join(","));
  }
  args.push("--yes");
  return args;
}

function printEngineCommand(): void {
  command(`npx forge-launcher ${engineRunArgs().join(" ")}`);
  out("");
  info("Run it from anywhere later to execute the build through the workflow engine.");
}

/** Coerce a numeric prompt to a positive integer, falling back on garbage/empty. */
function cleanPositiveInt(value: string, fallback: string): string {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? String(n) : fallback;
}

/**
 * Interactive engine configuration (task granularity, parallelism, timeout,
 * retries, harness). Always shown after choosing run/print; Esc/Ctrl+C keeps
 * the current defaults. Non-interactive runs use env vars only.
 */
async function configureEngineOptions(opts: LauncherOptions): Promise<void> {
  if (opts.nonInteractive) return;
  out("");
  step("Configure the workflow engine");
  info("Press Enter to accept the default for each option (Esc/Ctrl+C keeps defaults).");
  const cfg = state.engineConfig;
  try {
    cfg.harness = await promptSelect(
      "Per-task harness",
      [
        { value: "opencode", label: "opencode", hint: "default" },
        { value: "freehand", label: "freehand", hint: "Freehand CLI (-p)" },
        { value: "copilot", label: "copilot" },
        { value: "openai", label: "openai" },
        { value: "stub", label: "stub (offline testing)" },
      ],
      { initial: cfg.harness || "opencode" },
    );

    cfg.granularity = await promptSelect(
      "Task granularity",
      [
        { value: "fine", label: "fine", hint: "default: sub-bullets + oversized-bullet splits" },
        { value: "coarse", label: "coarse: one task per PRD bullet" },
      ],
      { initial: cfg.granularity || "fine" },
    );

    cfg.concurrency = cleanPositiveInt(
      await prompt("Max agents to run in parallel (1 = sequential)", cfg.concurrency || "1"),
      cfg.concurrency || "1",
    );
    cfg.taskTimeoutMs = cleanPositiveInt(
      await prompt("Per-task timeout (ms)", cfg.taskTimeoutMs || "600000"),
      cfg.taskTimeoutMs || "600000",
    );
    cfg.maxRetries = cleanPositiveInt(
      await prompt("Max retries per task", cfg.maxRetries || "2"),
      cfg.maxRetries || "2",
    );

    const vizAnswer = await promptYesNo(
      "Launch the live Forge Board dashboard during the run?",
      cfg.viz ? "y" : "y",
    );
    cfg.viz = vizAnswer === "y";
    if (cfg.viz) {
      cfg.vizPort = cleanPositiveInt(
        await prompt("Dashboard port (blank = 4299)", cfg.vizPort || "4299"),
        cfg.vizPort || "",
      );
    }

    const autoCommitAnswer = await promptYesNo(
      "Auto-commit after each completed task?",
      cfg.autoCommit ? "y" : "y",
    );
    cfg.autoCommit = autoCommitAnswer === "y";

    const activityAnswer = await promptYesNo(
      "Stream harness CLI activity into docs/engine-run.log? (may contain sensitive content and grow the log)",
      cfg.logHarnessActivity ? "y" : "n",
    );
    cfg.logHarnessActivity = activityAnswer === "y";
  } catch {
    info("Engine options cancelled; using the current defaults.");
  }
  // Persist the chosen options so `forge-launcher resume` (and future runs) can
  // rebuild the engine command with the same settings instead of the minimal
  // `--harness`-only invocation.
  saveEngineConfig(state.repoDir, state.engineConfig);
}

async function stopEngine(_opts: LauncherOptions): Promise<void> {
  const engineDir = findEngineDir(state.repoDir);
  if (!engineDir) {
    warn("forge-workflow-engine not found under the repo; cannot stop the engine from here.");
    warn(`Stop it manually: write {"request":"stop"} to ${path.join(state.repoDir, "docs", "engine-control.json")} and SIGTERM the engine process.`);
    return;
  }
  info("Requesting a graceful stop after the current task …");
  const result = await runCommand("npm", ["run", "workflow-engine", "--", "stop", "--repo", state.repoDir], { cwd: engineDir });
  if (result.code !== 0) {
    warn("The engine stop command did not exit cleanly; the control file may still be honored on its next wave.");
  } else {
    info("Stop requested. The engine saves state as paused after the current task; resume with the command below.");
    command(`npx forge-launcher ${engineRunArgs().join(" ")}`);
  }
}

async function runEngineDetached(opts: LauncherOptions): Promise<void> {
  if (opts.dryRun) {
    warn("Dry-run: would start the engine detached:");
    printEngineCommand();
    return;
  }
  if (!hasPrd()) {
    warn("Canonical requirements are missing (docs/PRD.md + docs/features/*.md).");
    warn("The engine compiles the manifest from the PRD, so the detached run will");
    warn("fail at the compile step until a PRD exists.");
    warn("Requirements are always authored interactively (ADR-060):");
    command(`    /forge-build-prd Use docs/IDEA.md as the project idea. ${PRD_INTERACTIVE_MSG}`);
    out("");
    return;
  }
  if (state.engineConfig.harness === "freehand") {
    const preflight = await freehandPreflight(state.repoDir, state.env);
    if (!preflight.ok) {
      fail(preflight.message ?? "Freehand preflight failed.");
      return;
    }
  }
  const logDir = path.join(state.repoDir, "docs");
  fs.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, "engine-run.log");
  const { cmd, args } = engineDetachedCommand(engineRunArgs());
  let startupError: Error | undefined;
  const child = (state.options.dependencies?.spawnDetached ?? spawnDetached)(cmd, args, {
    cwd: state.repoDir,
    env: state.env,
    logFile,
    outFile: logFile,
    onStartupError: (error) => { startupError = error; },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  if (startupError) throw startupError;
  if (!child.pid) throw new Error("Engine process did not start; inspect docs/engine-run.log.");
  state.engineStarted = true;
  ok(`Engine started detached. Log: ${logFile}`);
  out("");
  info("The engine runs in the background, even after this launcher exits.");
  info("Monitor progress from another terminal with:");
  command(`tail -f ${logFile}`);
  command(`tail -f ${path.join(state.repoDir, "docs", "PROGRESS.md")}`);
  if (state.engineConfig.viz) {
    out("");
    info("The Forge Board dashboard starts when the engine starts");
    info("(after the manifest is prepared). The URL is printed to the log above.");
  }
}

async function engineDecision(opts: LauncherOptions): Promise<void> {
  out("");
  out("  The agent team is ready. You can run the build now through the");
  out("  workflow engine, run it later, or build manually.");
  out("");
  if (opts.nonInteractive) {
    if (!envFlag("FORGE_AUTO_DRAFT") && !opts.draft) return;
    printEngineCommand();
    return;
  }
  out("");
  const choice = await promptSelect(
    "How do you want to run the build?",
    [
      { value: "1", label: "Run the workflow-engine build now (detached)" },
      { value: "2", label: "Print the engine command to run later", hint: "default" },
      { value: "3", label: "Skip - I will launch the CLI / build manually" },
    ],
    { initial: "2", nonInteractiveValue: "2" },
  );
  switch (choice) {
    case "1": await configureEngineOptions(opts); await runEngineDetached(opts); break;
    case "2": await configureEngineOptions(opts); printEngineCommand(); await pauseForResume(opts, "build configured"); break;
    default:
      info("Skipping the engine for now. Run the build manually or use the printed command later.");
      await pauseForResume(opts, "build configured");
  }
}

async function autoDraftTeam(opts: LauncherOptions): Promise<void> {
  if (!hasPrd()) return;
  if (opts.nonInteractive) {
    if (!envFlag("FORGE_AUTO_DRAFT") && !opts.draft) return;
  } else {
    const def = opts.draft ? "y" : "n";
    const answer = await promptYesNo(
      "Generate the agent team from the PRD automatically now (headless)?",
      def,
    );
    if (answer === "n") return;
  }

  if (hasGeneratedTeam() && (!readAuthoringState(state.repoDir).stages.team ||
      authoringStageIsCurrent(state.repoDir, "team", harnessRootDir()))) {
    if (await runDraftSkillsInternal(state.repoDir) !== 0) return;
    if (await runCompileManifestInternal(state.repoDir) !== 0) throw new Error("Manifest compilation failed.");
    await engineDecision(opts);
    return;
  }

  out("");
  info("Auto-drafting the agent team from the PRD (headless) …");
  const prdSource = prdSourceForTeam();
  const skill = "forge-build-agent-team";
  const ran = await runSkillHeadless(
    `${buildTeamPrompt(prdSource, state.harness)} Auto-proceed with default assumptions and no questions.`,
    opts,
  );
  if (!ran) return;
  await draftCommit("feat: generate auto-drafted agent team");

  if (hasGeneratedTeam()) {
    ok("Agent team generated.");
    out("");
    out("  Review the generated team before building:");
    out(`    - Agents : ${link(harnessAgentsDir() + "/")}`);
    out(`    - Skills : ${link(harnessSkillsDir() + "/")}`);
    await pauseForResume(opts, "team generated");
    if (state.stopped) return;
    if (await runDraftSkillsInternal(state.repoDir) !== 0) return;
    if (await runCompileManifestInternal(state.repoDir) !== 0) throw new Error("Manifest compilation failed.");
    if (state.stopped) return;
  } else {
    await diagnoseAutoDraftFail(skill);
  }
  await engineDecision(opts);
}

async function autoDraftMenu(opts: LauncherOptions): Promise<void> {
  if (!hasPrd() && !fs.existsSync(path.join(state.repoDir, "docs", "IDEA.md"))) return;
  // PRD first: it is a handoff to an interactive session, and the team stage is a
  // derivation of an approved PRD, so it never runs against absent requirements.
  await autoDraftPrd(opts);
  if (state.stopped) return;
  if (!hasPrd()) return;
  await autoDraftTeam(opts);
}

// --- Step 1: Pre-flight ----------------------------------------------------

async function preflightCheck(): Promise<void> {
  step("Step 1 of 9: Pre-flight check");
  const missing: string[] = [];

  if (commandExists("git")) {
    const v = await runCommand("git", ["--version"], { capture: true });
    ok(`git ${v.stdout.trim()}`);
  } else {
    fail("git not found -install Git before running this launcher.");
    missing.push("git");
  }

  state.ghAvailable = commandExists("gh");
  if (state.ghAvailable) {
    const v = await runCommand("gh", ["--version"], { capture: true });
    ok(`gh ${v.stdout.split("\n")[0].replace(/^gh version /, "")}`);
  } else {
    warn("gh (GitHub CLI) not found -GitHub harness repo creation will be unavailable.");
  }

  state.copilotAvailable = commandExists("copilot");
  if (state.copilotAvailable) {
    ok("copilot (installed)");
  } else {
    warn("copilot not found -GitHub Copilot CLI auto-launch will be unavailable.");
  }

  state.opencodeAvailable = commandExists("opencode");
  if (state.opencodeAvailable) {
    ok("opencode (installed)");
  } else {
    warn("opencode not found -opencode harness auto-launch will be unavailable.");
  }

  state.claudeAvailable = commandExists("claude");
  if (state.claudeAvailable) {
    ok("claude (installed)");
  } else {
    warn("claude not found -Claude Code harness auto-launch will be unavailable.");
  }

  if (missing.length) {
    out("");
    fail(`Required tools are missing: ${missing.join(", ")}. Install them and re-run.`);
    process.exitCode = 1;
    throw new Error("pre-flight failed");
  }
}

function commandExists(cmd: string): boolean {
  return resolveCliPath(cmd, { env: state.env }) !== null;
}

// --- Step 2: Select harness ------------------------------------------------

async function selectHarness(opts: LauncherOptions): Promise<void> {
  state.harnessResolved = true;
  step("Step 2 of 9: Select agent harness");
  out("");

  if (opts.harness) {
    state.harness = opts.harness;
    state.harnessLabel = { github: "GitHub Copilot", opencode: "opencode", claude: "Claude Code", agents: "Generic .agents" }[opts.harness];
    if (!state.env.FORGE_ENGINE_HARNESS) {
      state.engineConfig.harness = opts.runner === "freehand" ? "freehand" : defaultEngineHarness(state.harness);
    }
    ok(`Harness: ${state.harnessLabel} (--harness ${state.harness})`);
    return;
  }

  const options = [
    { value: "1", label: "GitHub Copilot   (harness: github,    dir: .github/)" },
    { value: "2", label: "opencode         (harness: opencode,  dir: .opencode/)" },
    { value: "3", label: "Claude Code      (harness: claude,    dir: .claude/)" },
    { value: "4", label: "Generic .agents  (harness: agents,    dir: .agents/)", hint: "default" },
  ];

  const choice = await promptSelect("Which agent harness will this project use?", options, {
    initial: "4",
    nonInteractiveValue: state.env.FORGE_HARNESS_CHOICE ?? "4",
  });

  switch (choice) {
    case "1": state.harness = "github"; state.harnessLabel = "GitHub Copilot"; break;
    case "2": state.harness = "opencode"; state.harnessLabel = "opencode"; break;
    case "3": state.harness = "claude"; state.harnessLabel = "Claude Code"; break;
    case "4": state.harness = "agents"; state.harnessLabel = "Generic .agents"; break;
    default:
      warn(`Unrecognised choice '${choice}', defaulting to generic .agents`);
      state.harness = "agents"; state.harnessLabel = "Generic .agents";
  }
  if (!state.env.FORGE_ENGINE_HARNESS) {
    state.engineConfig.harness = opts.runner === "freehand" ? "freehand" : defaultEngineHarness(state.harness);
  }
  ok(`Harness: ${state.harnessLabel} (--harness ${state.harness})`);
}

// --- Step 3: Create repository ---------------------------------------------

async function createRepo(opts: LauncherOptions): Promise<void> {
  step("Step 3 of 9: Create repository");

  let repoName: string;
  let repoDescription: string;
  let repoVisibility: string;
  let parentDir: string;

  if (opts.nonInteractive) {
    repoName = state.env.FORGE_REPO_NAME ?? "";
    if (!repoName) {
      fail("Non-interactive mode: $FORGE_REPO_NAME is not set.");
      throw new Error("FORGE_REPO_NAME not set");
    }
    repoDescription = state.env.FORGE_REPO_DESCRIPTION ?? "";
    repoVisibility = state.env.FORGE_REPO_VISIBILITY ?? "private";
    parentDir = state.env.FORGE_REPO_PARENT_DIR ?? process.cwd();
  } else {
    repoName = await prompt("Repository name (no spaces)", "");
    if (!repoName) {
      fail("Repository name cannot be empty.");
      throw new Error("empty repo name");
    }
    repoDescription = await prompt("Short description (optional)", "");
    repoVisibility = await prompt("Visibility -public or private", "private");
    parentDir = await promptPath("Parent directory for the new repo", process.cwd(), { directory: true });
  }

  repoVisibility = repoVisibility.toLowerCase();
  if (repoVisibility !== "public" && repoVisibility !== "private") repoVisibility = "private";
  parentDir = path.resolve(expandPath(parentDir || process.cwd()));

  state.repoDir = path.join(parentDir, repoName);

  if (state.harness === "github" && state.ghAvailable) {
    info(`Creating GitHub repository '${repoName}' (${repoVisibility}) …`);
    const ghArgs = ["repo", "create", repoName, `--${repoVisibility}`, "--clone"];
    if (repoDescription) ghArgs.push("--description", repoDescription);
    await runLoggedStep("Creating GitHub repository…", "gh", ghArgs, {
      cwd: parentDir,
      dryRun: opts.dryRun,
    });
    state.repoDir = path.join(parentDir, repoName);
    ok(`GitHub repo created and cloned to: ${state.repoDir}`);
    state.remoteCreated = true;
  } else {
    info(`Initialising local Git repository at: ${state.repoDir}`);
    fs.mkdirSync(state.repoDir, { recursive: true });
    await runCommand("git", ["init"], { cwd: state.repoDir });
    if (repoDescription) {
      fs.writeFileSync(
        path.join(state.repoDir, "README.md"),
        `# ${repoName}\n\n${repoDescription}\n`,
      );
    }
    ok(`Local git repository initialised: ${state.repoDir}`);
    state.remoteCreated = false;

    if (state.harness === "github" && !state.ghAvailable) {
      warn("gh is not installed -skipped remote creation.");
      warn("Run 'gh repo create' or 'git remote add origin <url>' manually.");
    } else {
      const addRemote = await promptYesNo("Add a Git remote for this repository now?", "n");
      if (addRemote === "y") {
        const remoteUrl = await prompt("Remote URL (e.g. https://github.com/user/repo.git)", "");
        if (remoteUrl) {
          await runCommand("git", ["-C", state.repoDir, "remote", "add", "origin", remoteUrl]);
          ok(`Remote 'origin' added: ${remoteUrl}`);
          state.remoteCreated = true;
        }
      }
    }
  }

  upsertProject({ path: state.repoDir, name: repoName, harness: state.harness });
}

// --- Step 4: Bootstrap -----------------------------------------------------

async function bootstrapForge(opts: LauncherOptions): Promise<void> {
  step("Step 4 of 9: Bootstrap MyForge");
  info(`Running bootstrap → ${state.repoDir} (--harness ${state.harness}) …`);
  await runWithHeartbeat(
    "Bootstrapping MyForge (copying templates)…",
    () =>
      bootstrap({
        targetDir: state.repoDir,
        harness: state.harness,
        force: true,
        nonInteractive: opts.nonInteractive,
        ...(opts.runner && isRunnerChoice(opts.runner) ? { runner: opts.runner } : {}),
        logFile: runLogFile(),
      }).then((code) => {
        if (code !== 0) throw new Error("bootstrap failed");
        return 0;
      }),
    { dryRun: opts.dryRun },
  );
  saveEngineConfig(state.repoDir, state.engineConfig);
  ok("MyForge templates bootstrapped.");
}

// --- Step 5: Capture idea --------------------------------------------------

async function captureIdea(opts: LauncherOptions): Promise<void> {
  step("Step 5 of 9: Capture your project idea");
  const ideaFileDocs = path.join(state.repoDir, "docs", "IDEA.md");
  const ideaFileRoot = path.join(state.repoDir, "IDEA.md");

  out("");
  out("  Describe your project idea below.");
  out("  This will be saved to docs/IDEA.md (and mirrored to IDEA.md)");
  out("  and used as the starting prompt");
  out("  for forge-build-prd (which turns it into docs/PRD.md).");
  out("");

  let ideaText: string;
  if (opts.nonInteractive) {
    ideaText = state.env.FORGE_IDEA ?? "";
    if (!ideaText) {
      fail("Non-interactive mode: $FORGE_IDEA is not set.");
      throw new Error("FORGE_IDEA not set");
    }
  } else {
    ideaText = await promptMultiline("Describe your project idea");
  }

  if (!ideaText.trim()) {
    warn("No idea text entered. docs/IDEA.md will be created as a placeholder.");
    ideaText = "*(Replace this with your project idea before running forge-build-prd.)*";
  }

  fs.mkdirSync(path.join(state.repoDir, "docs"), { recursive: true });
  const content = [
    "# Project Idea",
    "",
    ideaText,
    "",
    "---",
    "",
    `> Generated by forge-launcher on ${new Date().toISOString().replace(/\.\d{3}Z$/, "Z")}`,
    "> Use this file as input for: `@workspace /forge-build-prd Use docs/IDEA.md as the project idea`",
    "",
  ].join("\n");
  fs.writeFileSync(ideaFileDocs, content);
  fs.copyFileSync(ideaFileDocs, ideaFileRoot);

  ok(`Idea saved to: ${ideaFileDocs}`);
  info(`Compatibility copy written to: ${ideaFileRoot}`);
}

// --- Step 6: PRD + research ------------------------------------------------

async function addPrdAndResearch(opts: LauncherOptions): Promise<void> {
  step("Step 6 of 9: Add PRD and research / seed documents (optional -recommended)");

  const docsDir = path.join(state.repoDir, "docs");
  const researchDir = path.join(docsDir, "research");
  state.prdAdded = false;
  state.researchAdded = false;

  out("");
  out("  Why this step matters:");
  out("  Starting with a well-defined PRD produces a far more accurate and");
  out("  complete build than starting from an idea alone.  Research / seed");
  out("  documents (design specs, market research, technical notes, etc.) give");
  out("  the pipeline additional context that improves every downstream stage.");
  out("");

  // --- PRD ---
  if (opts.nonInteractive) {
    const prdFile = state.env.FORGE_PRD_FILE;
    if (prdFile) {
      const resolved = resolveInputFile(prdFile);
      if (resolved.ok) {
        fs.mkdirSync(docsDir, { recursive: true });
        fs.copyFileSync(resolved.path, path.join(docsDir, "requirements-source.md"));
        ok("Requirements source imported; feature authoring is required before building.");
      } else {
        warn(`FORGE_PRD_FILE is set but ${resolved.reason} -skipping PRD.`);
      }
    }
  } else {
    out("  Do you have an existing PRD to add?");
    out("");
    const prdChoice = await promptSelect(
      "Do you have an existing PRD to add?",
      [
        { value: "1", label: "Yes - import a requirements source document for feature authoring" },
        { value: "2", label: "Yes - paste the PRD content directly" },
        { value: "3", label: "No  - skip (the pipeline will build a PRD from docs/IDEA.md first)", hint: "default" },
      ],
      { initial: "3", nonInteractiveValue: "3" },
    );

    if (prdChoice === "1") {
      const prdSrc = await promptPath("Path to your PRD file", "");
      const resolved = resolveInputFile(prdSrc);
      if (resolved.ok) {
        fs.mkdirSync(docsDir, { recursive: true });
        fs.copyFileSync(resolved.path, path.join(docsDir, "requirements-source.md"));
        ok("Requirements source imported; feature authoring is required before building.");
      } else {
        warn(`${resolved.reason} -skipping PRD.`);
      }
    } else if (prdChoice === "2") {
      out("");
      const prdText = await promptMultiline("Paste your PRD content");
      if (prdText.trim()) {
        fs.mkdirSync(docsDir, { recursive: true });
        fs.writeFileSync(path.join(docsDir, "requirements-source.md"), prdText + "\n");
        ok("Requirements source saved; feature authoring is required before building.");
      } else {
        warn("No content entered -skipping PRD.");
      }
    } else {
      info("Skipping PRD -the pipeline will build a PRD from docs/IDEA.md first (via forge-build-prd).");
    }
  }

  // --- Research / seed documents ---
  if (opts.nonInteractive) {
    const researchFiles = state.env.FORGE_RESEARCH_FILES;
    if (researchFiles) {
      fs.mkdirSync(researchDir, { recursive: true });
      for (const raw of researchFiles.split(",")) {
        const f = raw.trim();
        if (!f) continue;
        const resolved = resolveInputFile(f);
        if (resolved.ok) {
          fs.copyFileSync(resolved.path, path.join(researchDir, path.basename(resolved.path)));
          ok(`Research doc copied: ${path.basename(resolved.path)} → docs/research/`);
          state.researchAdded = true;
        } else {
          warn(`FORGE_RESEARCH_FILES: ${resolved.reason} -skipping.`);
        }
      }
    }
  } else {
    out("");
    const addResearch = await promptYesNo(
      "Do you have research or seed documents to add (design specs, market research, technical notes…)?",
      "n",
    );
    if (addResearch === "y") {
      fs.mkdirSync(researchDir, { recursive: true });
      out("");
      const paths = await promptPathLoop("  Enter a research/seed doc path (Enter on a blank line to finish)");
      for (const resPath of paths) {
        const resolved = resolveInputFile(resPath);
        if (resolved.ok) {
          fs.copyFileSync(resolved.path, path.join(researchDir, path.basename(resolved.path)));
          ok(`Research doc copied: ${path.basename(resolved.path)} → docs/research/`);
          state.researchAdded = true;
        } else {
          warn(`${resolved.reason} -skipping.`);
        }
      }
    } else {
      info("Skipping research documents.");
    }
  }
}

// --- Step 7: Commit + push -------------------------------------------------

async function commitBootstrap(): Promise<void> {
  step("Step 7 of 9: Commit bootstrapped forge and idea");

  await runCommand("git", ["-C", state.repoDir, "add", "."]);
  await runCommand("git", ["-C", state.repoDir, "commit", "-m", "chore: bootstrap MyForge"]);
  ok("Committed: 'chore: bootstrap MyForge'");

  if (state.remoteCreated) {
    info("Pushing to remote …");
    const branch = await runCommand("git", ["-C", state.repoDir, "rev-parse", "--abbrev-ref", "HEAD"], { capture: true });
    const push = await runLoggedStep("Pushing to remote…", "git", ["-C", state.repoDir, "push", "-u", "origin", "HEAD"]);
    if (push !== 0 && branch.stdout.trim()) {
      await runLoggedStep("Pushing to remote…", "git", ["-C", state.repoDir, "push", "-u", "origin", branch.stdout.trim()]);
    }
    ok("Pushed to remote.");
  } else {
    warn("No remote configured -skipping push. Add a remote and run 'git push -u origin HEAD' manually.");
  }
}

// --- Step 8: Launch auto-build ---------------------------------------------

async function launchAutobuild(opts: LauncherOptions): Promise<void> {
  step("Step 8 of 9: Launch auto-build");

  out("");
  if (hasPrd()) {
    if (hasGeneratedTeam()) {
      out("  The repository is bootstrapped, PRD in place, and the agent team");
      out("  is generated. In the harness, run /forge-orchestrate-build (project-");
      out("  orchestrator) for an interactive build, or forge-launcher engine-run");
      out("  for autonomous execution through the workflow engine.");
    } else {
      out("  The repository is bootstrapped and ready for team generation.");
      out("  Requirements are authored in an interactive session first; once your");
      out("  PRD is in place, forge-auto-build generates the agent team, then executes");
      out("  the build (add 'GO --workflow-engine' at its pre-flight gate to run via");
      out("  the workflow engine instead of the prompt-driven orchestrator).");
    }
  } else {
    out("  The repository is bootstrapped. Author the PRD next in an interactive");
    out("  session - requirements are always interviewed, never auto-drafted -");
    out("  then forge-auto-build generates the agent team and executes the build.");
  }
  out("");

  if (opts.headless) {
    info("Headless mode: driving the queued skill directly from the terminal");
    out("  (no interactive CLI session will be opened).");
    out("");
    if (!hasPrd()) {
      // ADR-060: requirements authoring is always interactive, so a headless run
      // stops with a handoff rather than authoring a PRD nobody reviewed.
      fail("No canonical requirements. A headless run cannot author the PRD (ADR-060).");
      info("Author the PRD in an interactive session first, then re-run:");
      command(`/forge-build-prd ${PRD_INTERACTIVE_MSG}`);
      out("");
      info("Then: forge-launcher resume   (or add --headless to run the rest unattended)");
      return;
    }
    if (await runDraftTeamInternal(state.repoDir) !== 0) throw new Error("Team authoring failed.");
    if (await runDraftSkillsInternal(state.repoDir) !== 0) throw new Error("Skill authoring failed.");
    if (await runCompileManifestInternal(state.repoDir) !== 0) throw new Error("Manifest compilation failed.");
    await runEngineDetached(opts);
    return;
  }

  await autoDraftMenu(opts);
  if (state.stopped) return;

  if (state.engineStarted) {
    out("");
    info("The workflow engine is already running this build in the background.");
    info("Skipping the interactive CLI launch prompt - monitor or resume it with forge-launcher resume.");
    return;
  }

  const launchPrompt = async (cli: string, extra: string[]): Promise<void> => {
    const answer = await promptYesNo(`Launch ${cli} in the new repository now?`, "n");
    if (answer === "n") {
      info("To launch manually:");
      if (authoringStageForSkill(skillNameFromMsg(autobuildCommand()))) command(await authoringHandoffCmdFor(autobuildCommand()));
      else {
        out(`    cd "${state.repoDir}" && ${cli} ${extra.join(" ")}`);
        out(`    Then: ${autobuildCommand()}`);
      }
      return;
    }
    if (authoringStageForSkill(skillNameFromMsg(autobuildCommand()))) {
      await openCliFor(autobuildCommand());
      return;
    }
    info(`Launching ${cli} in: ${state.repoDir}`);
    const launched = await launchCliInTerminal(cli, state.repoDir, extra);
    if (launched) {
      ok(`${cli} launched in a separate terminal.`);
      out(`    Then run: ${autobuildCommand()}`);
    } else {
      warn(`${cli} did not open automatically. Run:`);
      out(`    cd "${state.repoDir}" && ${cli} ${extra.join(" ")}`);
      out(`    Then: ${autobuildCommand()}`);
    }
  };

  switch (state.harness) {
    case "github":
      if (state.copilotAvailable) {
        await launchPrompt("copilot", []);
      } else {
        info("Open the repository in GitHub Copilot Chat and run:");
        out("");
        out(`    ${autobuildCommand()}`);
        out("");
        info("The skill will present a pre-flight summary. Type GO to start the pipeline (use GO --workflow-engine for the workflow-engine build path).");
      }
      break;
    case "claude":
      if (state.claudeAvailable) {
        await launchPrompt("claude", ["."]);
      } else {
        warn("claude CLI is not installed. Install it from https://claude.ai/code then run:");
        out(`    cd "${state.repoDir}" && claude .`);
        out(`    Then: ${autobuildCommand()}`);
      }
      break;
    case "agents":
      info("Open the repository in your agent harness and run:");
      out("");
      if (authoringStageForSkill(skillNameFromMsg(autobuildCommand()))) command(await authoringHandoffCmdFor(autobuildCommand()));
      else out(`    ${autobuildCommand()}`);
      out("");
      info("Agent templates are in:");
      out(`    ${path.join(state.repoDir, ".agents", "agents")}/`);
      break;
    case "opencode":
      if (state.opencodeAvailable) {
        await launchPrompt("opencode", ["."]);
      } else {
        warn("opencode CLI is not installed. Install it from https://opencode.ai then run:");
        out(`    cd "${state.repoDir}" && opencode .`);
        out(`    Then: ${autobuildCommand()}`);
      }
      break;
  }
}

// --- Resume: re-enter an existing project at the current stage --------------

export interface ResumeOptions extends LauncherOptions {
  repo?: string;
  nonInteractive?: boolean;
  dryRun?: boolean;
  /**
   * Auto-drive: proceed through team → skills → manifest → engine without
   * yes/no prompts, stopping only at the interactive requirements gate.
   */
  auto?: boolean;
  /** Explicit harness for the bootstrap step when a repo has no Forge root yet. */
  harness?: HarnessName;
  /**
   * Engine harness to persist for this run. `go --harness freehand` sets this
   * so the build actually executes through Freehand rather than the default.
   */
  engineHarness?: string;
  /** Hand off to `forge-grill-idea` before the PRD (go --grill). */
  grill?: boolean;
}

interface ResumeEngineState {
  runId?: string;
  status?: string;
  harness?: string;
  currentPhase?: string;
  tasks?: Record<string, { taskId?: string; status?: string; errorMessage?: string; outputFiles?: string[] }>;
  blockers?: string[];
}

/** Detects which harness root a repo was bootstrapped with. */
function detectHarnessForRepo(repoDir: string): { harness: HarnessName; label: string } {
  const roots: Array<[HarnessName, string]> = [
    ["opencode", ".opencode"],
    ["github", ".github"],
    ["claude", ".claude"],
    ["agents", ".agents"],
  ];
  const selected = selectProjectHarnessRoot(repoDir);
  for (const warning of selected.warnings) warn(warning);
  const bootstrapped = roots.find(([, root]) => root === selected.root);
  const [harness] = bootstrapped ?? (["agents", ".agents"] as [HarnessName, string]);
  const labels: Record<HarnessName, string> = {
    github: "GitHub Copilot",
    opencode: "opencode",
    claude: "Claude Code",
    agents: "Generic .agents",
  };
  return { harness, label: labels[harness] };
}

/** Populates the current invocation's state from an existing repository. */
function setupStateForRepo(repoDir: string): void {
  const { harness, label } = state.harnessResolved && state.repoDir === repoDir
    ? { harness: state.harness, label: state.harnessLabel }
    : detectHarnessForRepo(repoDir);
  state.harnessResolved = true;
  state.repoDir = repoDir;
  state.harness = harness;
  state.harnessLabel = label;
  state.remoteCreated = false;
  state.ghAvailable = commandExists("gh");
  state.copilotAvailable = commandExists("copilot");
  state.opencodeAvailable = commandExists("opencode");
  state.claudeAvailable = commandExists("claude");
  state.prdAdded = hasPrd();
  state.researchAdded = fs.existsSync(path.join(repoDir, "docs", "research"));
  state.engineStarted = false;
  // Start from any persisted engine config (docs/engine-config.json), then let
  // explicit environment variables win over it.
  const persisted = loadEngineConfig(repoDir);
  state.engineConfig.harness = state.env.FORGE_ENGINE_HARNESS ?? persisted?.harness ?? "opencode";
  assertEngineHarnessAvailable(state.engineConfig.harness);
  state.engineConfig.granularity = state.env.FORGE_ENGINE_GRANULARITY ?? persisted?.granularity ?? "";
  state.engineConfig.concurrency = state.env.FORGE_ENGINE_CONCURRENCY ?? persisted?.concurrency ?? "";
  state.engineConfig.taskTimeoutMs = state.env.FORGE_ENGINE_TASK_TIMEOUT_MS ?? persisted?.taskTimeoutMs ?? "";
  state.engineConfig.maxRetries = state.env.FORGE_ENGINE_MAX_RETRIES ?? persisted?.maxRetries ?? "";
  state.engineConfig.viz = envFlagOrUndefined("FORGE_ENGINE_VIZ") ?? persisted?.viz ?? false;
  state.engineConfig.vizPort = state.env.FORGE_ENGINE_VIZ_PORT ?? persisted?.vizPort ?? "";
  state.engineConfig.autoCommit = envFlagOrUndefined("FORGE_ENGINE_AUTO_COMMIT") ?? persisted?.autoCommit ?? true;
  state.engineConfig.logHarnessActivity = envFlagOrUndefined("FORGE_ENGINE_LOG_HARNESS_ACTIVITY") ?? persisted?.logHarnessActivity ?? false;
  state.engineConfig.executionMode = persisted?.executionMode === "manual" ? "manual" : "auto";
  state.engineConfig.selectionScope = persisted?.selectionScope === "single" || persisted?.selectionScope === "range" || persisted?.selectionScope === "list"
    ? persisted.selectionScope
    : undefined;
  state.engineConfig.selectedTaskIds = Array.isArray(persisted?.selectedTaskIds)
    ? persisted!.selectedTaskIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
}

function readEngineState(): ResumeEngineState | null {
  const sp = path.join(state.repoDir, "docs", "WORKFLOW-STATE.json");
  if (!fs.existsSync(sp)) return null;
  try {
    return JSON.parse(fs.readFileSync(sp, "utf8")) as ResumeEngineState;
  } catch {
    return null;
  }
}

function prdDocName(): string {
  return "PRD.md";
}

function printResumeWhere(): void {
  const ideaPath = path.join(state.repoDir, "docs", "IDEA.md");
  const idea = fs.existsSync(ideaPath);
  const prd = hasPrd();
  const team = hasGeneratedTeam();
  const manifest = fs.existsSync(path.join(state.repoDir, "docs", "EXECUTION-MANIFEST.json"));
  const engine = readEngineState();

  step("Resume project state");
  out("");
  out(`  Repository  : ${link(state.repoDir)}`);
  out(`  Harness     : ${state.harnessLabel} (${harnessRootDir()}/)`);
  out("");
  info("Where you are:");
  out(`    - Project idea       : ${idea ? `yes  ${link(ideaPath)}` : "no"}`);
  out(`    - PRD                : ${prd ? `yes  ${link(path.join(state.repoDir, "docs", prdDocName()))}` : "no"}`);
  out(`    - Agent team         : ${team ? `yes  ${link(harnessAgentsDir() + "/")}` : "no"}`);
  const stages = readAuthoringState(state.repoDir).stages;
  out(`    - Project skills     : ${stages.skills?.status ?? (team ? "legacy (no marker)" : "pending")}`);
  for (const stage of ["prd", "team", "skills"] as const) {
    const selection = selectAuthoringModel(state.repoDir, stage, state.options.models, state.env);
    out(`    - ${stage} model : ${selection.requestedModel ?? "inherit runner default"} (${selection.source})`);
  }
  out(`    - Execution manifest : ${manifest ? "yes" : "no"}`);
  if (engine) out(`    - Engine run         : ${engine.status ?? "unknown"}${engine.runId ? ` (run ${engine.runId})` : ""}`);
  out("");
}

/** Stage: capture a project idea (only when nothing at all exists yet). */
async function resumeIdeaStep(opts: ResumeOptions): Promise<boolean> {
  const ideaPath = path.join(state.repoDir, "docs", "IDEA.md");
  if (fs.existsSync(ideaPath) || fs.existsSync(path.join(state.repoDir, "docs", "requirements-source.md")) || hasPrd()) return true;
  if (opts.nonInteractive) {
    out("  No idea or PRD captured yet. Next: run the launcher to capture an idea:");
    command("forge-launcher");
    return false;
  }
  out("  No project idea or PRD captured yet in this repository.");
  out("");
  const choice = await promptSelect("What would you like to do?", [
    { value: "capture", label: "Capture your project idea now", hint: "writes docs/IDEA.md" },
    { value: "cli", label: "Open the harness CLI to run /forge-build-prd manually" },
    { value: "stop", label: "Stop here" },
  ], { initial: "capture" });
  if (choice === "stop") return false;
  if (choice === "cli") {
    await openCliFor("/forge-build-prd Use docs/IDEA.md as the project idea");
    return false;
  }
  if (opts.dryRun) {
    warn("Dry-run: would prompt for an idea and write docs/IDEA.md.");
    return false;
  }
  const ideaText = await promptMultiline("Describe your project idea");
  if (!ideaText.trim()) {
    warn("No idea text entered; stopping here.");
    return false;
  }
  fs.mkdirSync(path.join(state.repoDir, "docs"), { recursive: true });
  const content = [
    "# Project Idea",
    "",
    ideaText,
    "",
    "---",
    "",
    `> Generated by forge-launcher (resume) on ${new Date().toISOString().replace(/\.\d{3}Z$/, "Z")}`,
    "> Use this file as input for: `@workspace /forge-build-prd Use docs/IDEA.md as the project idea`",
    "",
  ].join("\n");
  fs.writeFileSync(ideaPath, content);
  fs.copyFileSync(ideaPath, path.join(state.repoDir, "IDEA.md"));
  ok(`Idea saved to: ${link(ideaPath)}`);
  return true;
}

const GRILL_IDEA_INVOCATION = "/forge-grill-idea Read docs/IDEA.md and any docs/research/*.md, then grill me in rounds to sharpen the idea. After I confirm shared understanding, rewrite docs/IDEA.md (and the root IDEA.md copy) and commit. Do not author the PRD, generate the team, or start a build.";

const THIN_IDEA_MAX_CHARS = 400;
const RESEARCH_MIN_CHARS = 200;

/**
 * True when the idea is short and there is no substantial imported source or
 * research yet. Such an idea benefits from `forge-grill-idea` before the PRD,
 * so `go` recommends (but never forces) that step.
 */
export function ideaLooksThin(repoDir: string): boolean {
  const source = path.join(repoDir, "docs", "requirements-source.md");
  if (fs.existsSync(source)) return false;
  const researchDir = path.join(repoDir, "docs", "research");
  if (fs.existsSync(researchDir)) {
    try {
      const substantial = fs.readdirSync(researchDir)
        .filter((file) => file.endsWith(".md"))
        .some((file) => fs.readFileSync(path.join(researchDir, file), "utf8").replace(/\s/g, "").length >= RESEARCH_MIN_CHARS);
      if (substantial) return false;
    } catch {
      // fall through to the idea-body check
    }
  }
  const ideaPath = path.join(repoDir, "docs", "IDEA.md");
  if (!fs.existsSync(ideaPath)) return false;
  try {
    const text = fs.readFileSync(ideaPath, "utf8");
    const body = text
      .replace(/> Generated by forge-launcher[\s\S]*$/, "")
      .replace(/^#.*$/gm, "")
      .replace(/^[>\-\s]+$/gm, "");
    return body.replace(/\s/g, "").length < THIN_IDEA_MAX_CHARS;
  } catch {
    return false;
  }
}

/** One-line interactive runner command for a handoff message (PRD or grilling). */
async function authoringInteractiveCmdFor(msg: string): Promise<string> {
  const runner = headlessRunner();
  if (runner === "stub") return headlessCmdFor(msg);
  const stage = authoringStageForSkill(skillNameFromMsg(msg));
  const model = stage
    ? (await resolveAuthoringModel(state.repoDir, stage, runner, state.options.models, state.env, state.options.dependencies?.inventoryProbe)).effectiveModel
    : undefined;
  return formatRunnerCommand(runner, interactiveAuthoringArgv(runner, msg, model));
}

/** Stage: turn the idea into a reviewed PRD. */
async function resumePrdStep(opts: ResumeOptions): Promise<boolean> {
  const prior = readAuthoringState(state.repoDir).stages.prd;
  if (hasPrd() && (!prior || prior.status === "complete")) return true;
  if (!fs.existsSync(path.join(state.repoDir, "docs", "IDEA.md")) && !fs.existsSync(path.join(state.repoDir, "docs", "requirements-source.md"))) return true;
  // ADR-060: there is no headless branch here. Requirements are authored in a
  // session, so both interactive and non-interactive callers get a handoff.
  const invocation = prdAuthoringInvocation();
  const thin = ideaLooksThin(state.repoDir);

  // `go --grill` explicitly sharpens the idea before PRD authoring. Grilling
  // is a conversation too, so it is a handoff in every mode, never headless.
  if (opts.grill) {
    if (opts.nonInteractive) {
      warn("Idea grilling is interactive; this run hands it off instead of running it headlessly.");
      command(await authoringInteractiveCmdFor(GRILL_IDEA_INVOCATION));
      out("");
      out("  Then re-run: forge-launcher go");
      return false;
    }
    out("  Sharpening the idea first (forge-grill-idea), then the PRD.");
    await openCliFor(GRILL_IDEA_INVOCATION);
    return false;
  }

  if (opts.nonInteractive) {
    warn("No PRD yet, and requirements authoring is always interactive (ADR-060).");
    warn("This run stops with a handoff instead of drafting requirements for you.");
    out("");
    out("  Author it in a harness session with the queued skill:");
    command(await authoringHandoffCmdFor(invocation));
    out("");
    out("  Then re-run: forge-launcher resume");
    return false;
  }
  out("  No PRD yet. The idea or imported source is ready for canonical feature authoring.");
  out("  This stage is always interactive: it interviews you so the requirements are");
  out("  right before the team, manifest and engine stages are derived from them.");
  if (thin) out("  Your idea looks short - consider grilling it first to sharpen it.");
  out("");
  const choice = await promptSelect("How do you want to create the PRD?", [
    { value: "grill", label: "First grill the idea to sharpen it", hint: "forge-grill-idea, then the PRD" },
    { value: "cli", label: "Open the harness CLI to author it interactively" },
    { value: "stop", label: "Stop here" },
  ], { initial: thin ? "grill" : "cli" });
  if (choice === "stop") return false;
  await openCliFor(choice === "grill" ? GRILL_IDEA_INVOCATION : invocation);
  return false;
}

/** Stage: generate the agent team from the PRD. */
async function resumeTeamStep(opts: ResumeOptions): Promise<boolean> {
  if (hasGeneratedTeam() && (!readAuthoringState(state.repoDir).stages.team ||
      authoringStageIsCurrent(state.repoDir, "team", harnessRootDir()))) return true;
  if (!hasPrd()) return true;
  if (opts.nonInteractive) {
    out("  No agent team yet. Next: generate the team from the PRD:");
    command(await headlessCmdFor(`${buildTeamPrompt(prdSourceForTeam(), state.harness)} Auto-proceed with default assumptions and no questions.`));
    return false;
  }
  out("  No agent team yet. docs/PRD.md is ready for team generation.");
  out("");
  const choice = await promptSelect("How do you want to generate the team?", [
    { value: "draft", label: "Auto-draft it now", hint: "headless forge-build-agent-team" },
    { value: "cli", label: "Open the harness CLI to build the team manually" },
    { value: "stop", label: "Stop here" },
  ], { initial: "draft" });
  if (choice === "stop") return false;
  if (choice === "cli") {
    await openCliFor(buildTeamPrompt(prdSourceForTeam(), state.harness));
    return false;
  }
  const prdSource = prdSourceForTeam();
  const ran = await runSkillHeadless(
    `${buildTeamPrompt(prdSource, state.harness)} Auto-proceed with default assumptions and no questions.`,
    opts,
  );
  if (!ran) return false;
  await draftCommit("feat: generate auto-drafted agent team");
  if (hasGeneratedTeam()) {
    ok("Agent team generated.");
    out("");
    out("  Review the generated team before building:");
    out(`    - Agents : ${link(harnessAgentsDir() + "/")}`);
    out(`    - Skills : ${link(harnessSkillsDir() + "/")}`);
  } else {
    await diagnoseAutoDraftFail("forge-build-agent-team");
    return false;
  }
  return true;
}

/**
 * Headless pipeline advancement for the Forge Console: draft the PRD from
 * docs/IDEA.md (when absent). Non-interactive by design — the console triggers
 * it, the user reviews the result (and comes back) in the UI.
 */
/**
 * ADR-060: the Console pipeline cannot author requirements. This reports why and
 * points at the interactive session instead; the caller (a headless job) then
 * fails rather than writing an unreviewed PRD.
 */
function interactivePrdHandoff(repoDir: string, skill: "forge-build-prd"): number {
  out("");
  fail("Requirements authoring is interactive (ADR-060); it is not run as a background job.");
  info("Open an interactive session and answer the interview:");
  command(`    ${skill} …`);
  out("");
  info("The Forge Console offers this directly as the primary action on the Overview card.");
  info("Then: forge-launcher resume");
  return 1;
}

/** ADR-060: `draft-prd` keeps the stub-runner path for offline use and otherwise
 * reports the interactive handoff. */
async function runDraftPrdInternal(repoDir: string): Promise<number> {
  setupStateForRepo(repoDir);
  const prior = readAuthoringState(repoDir).stages.prd;
  if (hasPrd() && (!prior || prior.status === "complete") && await existingPrdIsValid()) {
    out("PRD already exists.");
    return 0;
  }
  if (!requirementsAuthoringAllowed(headlessRunner(), state.options.dependencies?.allowNonInteractiveRequirements)) return interactivePrdHandoff(repoDir, "forge-build-prd");
  out("Auto-drafting the PRD (offline stub runner) …");
  if (!await runSkillHeadless(prdAuthoringInvocation(), { nonInteractive: true })) return 1;
  if (state.options.dryRun) return 0;
  await draftCommit("docs: add auto-drafted PRD");
  if (hasPrd()) {
    ok("PRD generated.");
    out(`    - ${link(path.join(repoDir, "docs", "PRD.md"))}`);
    return 0;
  }
  await diagnoseAutoDraftFail("forge-build-prd");
  return 1;
}

async function existingPrdIsValid(validateAllFeatures = false): Promise<boolean> {
  const prior = readAuthoringState(state.repoDir).stages.prd;
  const featureFiles = !validateAllFeatures && prior?.outputs.length && prior.outputs.every((file) => file.startsWith("docs/features/")) ? prior.outputs : undefined;
  try {
    const outputs = await validateAuthoredPrd(state.repoDir, { allowLegacy: !prior, featureFiles });
    recordAuthoringStageSuccess(state.repoDir, "prd", outputs, harnessRootDir());
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warn(message);
    saveAuthoringStage(state.repoDir, "prd", { ...prior, status: "failed", inputFingerprint: stageInputFingerprint(state.repoDir, "prd", harnessRootDir()), outputs: prior?.outputs ?? [], error: message });
    return false;
  }
}

/** ADR-060: existing-repository requirements are authored in a session. The stub
 * runner keeps the offline path; every other runner gets the handoff. */
async function runDraftExistingPrdInternal(repoDir: string): Promise<number> {
  setupStateForRepo(repoDir);
  const prior = readAuthoringState(repoDir).stages.prd;
  if (hasPrd() && (!prior || prior.status === "complete") && await existingPrdIsValid()) { out("PRD already exists."); return 0; }
  if (!requirementsAuthoringAllowed(headlessRunner(), state.options.dependencies?.allowNonInteractiveRequirements)) return interactivePrdHandoff(repoDir, "forge-build-prd");
  out("Authoring a project PRD from the existing repository (offline stub runner) …");
  if (!await runSkillHeadless(EXISTING_PROJECT_PRD_INVOCATION, { nonInteractive: true })) return 1;
  if (state.options.dryRun) return 0;
  await draftCommit("docs: add project PRD");
  if (hasPrd()) {
    ok("Project PRD generated.");
    out(`    - ${link(path.join(repoDir, "docs", "PRD.md"))}`);
    return 0;
  }
  await diagnoseAutoDraftFail("forge-build-prd");
  return 1;
}

function failedFeatureOutputs(): string[] {
  const prior = readAuthoringState(state.repoDir).stages.prd;
  return prior?.status === "failed" && prior.outputs.every((file) => /^docs\/features\/[^/]+\.md$/.test(file)) ? prior.outputs : [];
}

/** Authors a Feature PRD through the authoring skill; workflow execution is intentionally separate. */
async function runFeaturePrdInternal(repoDir: string, featurePrompt?: string): Promise<number> {
  setupStateForRepo(repoDir);
  authoringEvent("authoring.started", { operation: "feature-prd" });
  const featuresDir = path.join(repoDir, "docs", "features");
  const before = new Set(fs.existsSync(featuresDir)
    ? fs.readdirSync(featuresDir).filter((name) => name.endsWith(".md"))
    : []);
  const retryFiles = failedFeatureOutputs();
  for (const file of retryFiles) before.delete(path.basename(file));
  if (!featurePrompt?.trim()) {
    if (prompts.nonInteractive) throw new Error("feature-prd requires --prompt in non-interactive mode");
    featurePrompt = await prompt("What feature should be added?", "");
  }
  if (!featurePrompt.trim()) return 1;
  // ADR-060: a feature document is requirements, so it is authored in a session.
  // The stub runner is the sole non-interactive path (offline tests only).
  if (!requirementsAuthoringAllowed(headlessRunner(), state.options.dependencies?.allowNonInteractiveRequirements)) {
    recordFeatureIncrementHandoff(repoDir);
    authoringEvent("authoring.failed", { operation: "feature-prd", stage: "interactive-required" });
    out("");
    fail("Feature authoring is interactive (ADR-060); it is not run headlessly.");
    info("Open an interactive session and answer the interview:");
    command(`    /forge-build-feature-prd I want to add ${featurePrompt.trim()} to this project.`);
    out("");
    info("Then re-run: forge-launcher resume");
    return 1;
  }
  const message = `/forge-build-feature-prd I want to add ${featurePrompt.trim()} to this project. Analyze the existing PRD, features, codebase and team. Author the new canonical feature under docs/features/ and register it in the PRD feature table with exact dependency names. Preserve existing feature definitions and task IDs; reuse shared canonical requirements via version-2 contracts. Do not generate agents or skills, compile a manifest, or start the workflow engine.` + (retryFiles.length ? ` Repair the failed feature documents in place: ${retryFiles.join(", ")}. Preserve unrelated existing features.` : "");
  const ran = await runSkillHeadless(message, { nonInteractive: true });
  if (state.options.dryRun) return 0;
  if (!ran) {
    authoringEvent("authoring.failed", { operation: "feature-prd", stage: "authoring" });
    return 1;
  }
  const added = fs.existsSync(featuresDir)
    ? fs.readdirSync(featuresDir)
      .filter((name) => name.endsWith(".md") && !before.has(name))
      .filter((name) => fs.statSync(path.join(featuresDir, name)).isFile())
      .filter((name) => fs.readFileSync(path.join(featuresDir, name), "utf8").trim().length > 0)
    : [];
  if (added.length === 0) {
    fail("Feature PRD authoring exited without creating a new non-empty docs/features/*.md file.");
    await diagnoseAutoDraftFail("forge-build-feature-prd");
    authoringEvent("authoring.failed", { operation: "feature-prd", stage: "validation" });
    return 1;
  }
  await draftCommit("docs: add feature PRD");
  ok(`Feature PRD generated: ${added.join(", ")}`);
  authoringEvent("authoring.completed", { operation: "feature-prd", features: added });
  return 0;
}

/** Author a feature, update only affected team members, compile, and optionally run it. */
async function runFeatureIncrementInternal(repoDir: string, featurePrompt: string | undefined, run = false): Promise<number> {
  setupStateForRepo(repoDir);
  authoringEvent("authoring.started", { operation: "feature-increment", run });
  // The feature stage needs a session (ADR-060) and reports its own handoff;
  // team/skills/compile below it are headless derivations.
  const featureCode = await runFeaturePrdInternal(repoDir, featurePrompt);
  if (featureCode !== 0) { authoringEvent("authoring.failed", { operation: "feature-increment", stage: "feature-prd", code: featureCode }); return featureCode; }
  const featureOutputs = readAuthoringState(repoDir).stages.prd?.outputs ?? [];
  authoringEvent("authoring.stage.completed", { operation: "feature-increment", stage: "feature-prd" });
  return continueFeatureIncrementStages(repoDir, featureOutputs, run);
}

async function prepareFeatureIncrementInternal(repoDir: string): Promise<number> {
  setupStateForRepo(repoDir);
  authoringEvent("authoring.started", { operation: "feature-increment", continuation: true });
  if (!hasPrd() || !hasGeneratedTeam()) {
    fail("Feature increment continuation requires an existing PRD and generated agent team.");
    return 1;
  }
  if (!featureIncrementHandoffHasChange(repoDir)) {
    fail("Feature increment continuation requires a feature added or changed after opening an interactive feature-authoring session.");
    return 1;
  }
  if (!await existingPrdIsValid(true)) return 1;
  const code = await continueFeatureIncrementStages(repoDir, [], false);
  if (code === 0) clearFeatureIncrementHandoff(repoDir);
  return code;
}

async function continueFeatureIncrementStages(repoDir: string, featureOutputs: string[], run: boolean): Promise<number> {
  const teamCode = await runDraftTeamInternal(repoDir, true);
  if (teamCode !== 0) { authoringEvent("authoring.failed", { operation: "feature-increment", stage: "team", code: teamCode }); return teamCode; }
  authoringEvent("authoring.stage.completed", { operation: "feature-increment", stage: "team" });
  const skillsCode = await runDraftSkillsInternal(repoDir);
  if (skillsCode !== 0) { authoringEvent("authoring.failed", { operation: "feature-increment", stage: "skills", code: skillsCode }); return skillsCode; }
  authoringEvent("authoring.stage.completed", { operation: "feature-increment", stage: "skills" });
  const manifestCode = await runCompileManifestInternal(repoDir);
  if (manifestCode !== 0) { authoringEvent("authoring.failed", { operation: "feature-increment", stage: "manifest", code: manifestCode }); return manifestCode; }
  authoringEvent("authoring.stage.completed", { operation: "feature-increment", stage: "manifest" });
  if (!run) {
    out("Feature increment prepared. Review the manifest, then run: forge-launcher engine-run --repo \"" + path.resolve(repoDir) + "\" --yes");
    authoringEvent("authoring.completed", { operation: "feature-increment", run: false });
    return 0;
  }
  const code = await engineRunCliForIncrement(repoDir, featureOutputs.map((file) => path.basename(file, ".md")));
  authoringEvent(code === 0 ? "authoring.completed" : "authoring.failed", { operation: "feature-increment", run: true, code });
  return code;
}

async function engineRunCliForIncrement(repoDir: string, featureNames: string[]): Promise<number> {
  const manifestPath = path.join(repoDir, "docs", "EXECUTION-MANIFEST.json");
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      phases?: Array<{ id?: string; feature?: string; tasks?: Array<{ id: string }> }>;
    };
    const selected = featureTaskIds(manifest, featureNames);
    if (selected.length === 0) {
      fail("Cannot run feature increment: no task IDs were emitted for the feature PRD.");
      return 1;
    }
    const cfg = state.engineConfig;
    const args = ["--repo", path.resolve(repoDir), "--harness", cfg.harness || "opencode", "--execution-mode", "manual", "--selected-tasks", selected.join(","), "--yes"];
    if (cfg.granularity) args.push("--granularity", cfg.granularity);
    if (cfg.concurrency) args.push("--concurrency", cfg.concurrency);
    if (cfg.taskTimeoutMs) args.push("--task-timeout-ms", cfg.taskTimeoutMs);
    if (cfg.maxRetries) args.push("--max-retries", cfg.maxRetries);
    if (cfg.viz) args.push("--viz", ...(cfg.vizPort ? ["--viz-port", cfg.vizPort] : []));
    if (cfg.autoCommit === false) args.push("--no-auto-commit");
    args.push(cfg.logHarnessActivity ? "--log-harness-activity" : "--no-log-harness-activity");
    return engineRunCli(args);
  } catch {
    fail("Cannot run feature increment: execution manifest is missing or invalid.");
    return 1;
  }
}

/** Returns only task IDs belonging to the newly authored feature documents. */
export function featureTaskIds(
  manifest: { phases?: Array<{ id?: string; feature?: string; tasks?: Array<{ id: string }> }> },
  featureNames: string[],
): string[] {
  const featureCodes = new Set(featureNames.map((name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toUpperCase()));
  return (manifest.phases ?? [])
    .filter((phase) => phase.feature && (featureNames.includes(phase.feature) || featureCodes.has((phase.id ?? "").split("-")[0] ?? "")))
    .flatMap((phase) => (phase.tasks ?? []).map((task) => task.id));
}

/**
 * Headless pipeline advancement for the Forge Console: generate the agent team
 * from the PRD (when absent).
 */
async function runDraftTeamInternal(repoDir: string, featureIncrement = false): Promise<number> {
  setupStateForRepo(repoDir);
  if (hasPrd() && !await existingPrdIsValid()) return 1;
  const legacyTeam = hasGeneratedTeam() && !readAuthoringState(repoDir).stages.team;
  if (hasGeneratedTeam() && !featureIncrement && authoringStageIsCurrent(repoDir, "team", harnessRootDir())) {
    out("Agent team already exists.");
    return 0;
  }
  if (!hasPrd()) {
    fail("No PRD yet; draft the PRD first.");
    return 1;
  }
  out("Generating the agent team from the PRD (headless) …");
  // Capture this immediately before invoking the team skill. In feature mode
  // the preceding feature-PRD stage is expected to change docs, so those
  // changes must not be attributed to team generation.
  const featureSnapshot = featureIncrement || legacyTeam ? snapshotFeatureIncrementFiles(repoDir, harnessRootDir()) : undefined;
  const prdSource = prdSourceForTeam();
  const ran = await runSkillHeadless(
    `${buildTeamPrompt(prdSource, state.harness)} ${featureIncrement
      ? "This is Feature Increment Mode. Preserve every untouched existing agent and skill; update or add only agents affected by the new feature. Review the existing codebase and team before making changes."
      : legacyTeam
        ? "Adopt this existing team: validate and preserve existing agents, names, ownership and skills. Do not regenerate valid agents. Produce the missing skill-candidate handoff and request only targeted repairs. Ask no questions."
        : "Auto-proceed with default assumptions and no questions."}`,
    { nonInteractive: true },
  );
  if (!ran) return 1;
  if (state.options.dryRun) return 0;
  if (featureSnapshot && !validateFeatureIncrementFiles(featureSnapshot)) {
    const stage = readAuthoringState(repoDir).stages.team!;
    saveAuthoringStage(repoDir, "team", { ...stage, status: "failed", error: "Feature increment changed protected files." });
    return 1;
  }
  await draftCommit("feat: generate auto-drafted agent team");
  if (hasGeneratedTeam()) {
    ok("Agent team generated.");
    out(`    - Agents : ${link(harnessAgentsDir() + "/")}`);
    return 0;
  }
  await diagnoseAutoDraftFail("forge-build-agent-team");
  return 1;
}

async function runDraftSkillsInternal(repoDir: string): Promise<number> {
  setupStateForRepo(repoDir);
  if (!hasGeneratedTeam()) { fail("No generated agent team yet; run draft-team first."); return 1; }
  const team = readAuthoringState(repoDir).stages.team;
  if (team && !authoringStageIsCurrent(repoDir, "team", harnessRootDir())) {
    fail("Team authoring is incomplete or its inputs changed; run draft-team before draft-skills.");
    return 1;
  }
  const candidates = readSkillCandidates(repoDir);
  if (!candidates) {
    if (!team) { info("Legacy team has no skill handoff; existing build readiness is preserved."); return 0; }
    fail("Missing docs/SKILL-CANDIDATES.json; run draft-team first.");
    return 1;
  }
  if (authoringStageIsCurrent(repoDir, "skills", harnessRootDir())) { out("Project skills already complete."); return 0; }
  if (!candidates.candidates.some((candidate) => candidate.action !== "omit")) {
    const { runner, source: runnerSource } = headlessRunnerSelection();
    const invocation: AuthoringInvocation = { runner, source: "inherit", runnerSource };
    if (!state.options.dryRun) saveAuthoringStage(repoDir, "skills", {
      status: "complete", inputFingerprint: stageInputFingerprint(repoDir, "skills", harnessRootDir()),
      outputs: [], outputFingerprint: fingerprintFiles(repoDir, []), noSkillsRequired: true, completedAt: new Date().toISOString(), invocation,
    });
    ok("Project skills complete: no skills required.");
    return 0;
  }
  const ran = await runSkillHeadless(
    buildSkillsPrompt(),
    { ...state.options, nonInteractive: true },
  );
  if (!ran) return 1;
  if (state.options.dryRun) return 0;
  await draftCommit("feat: generate project skills");
  ok("Project skills generated.");
  return 0;
}

async function runCompileManifestInternal(repoDir: string): Promise<number> {
  setupStateForRepo(repoDir);
  const readiness = authoringReadiness(repoDir, harnessRootDir());
  if (!readiness.ready) { fail(readiness.reason!); return 1; }
  const manifestPath = path.join(repoDir, "docs", "EXECUTION-MANIFEST.json");
  if (fs.existsSync(manifestPath)) out("Recompiling the execution manifest (existing task state will be reconciled) …");
  if (!hasGeneratedTeam()) {
    fail("No generated agent team yet; generate the team first.");
    return 1;
  }
  const adapterDir = findAdapterDir(repoDir);
  if (!adapterDir) {
    fail("forge-execution-adapter is not installed under this repo.");
    return 1;
  }
  if (state.options.dryRun) {
    command(`npm --prefix ${JSON.stringify(adapterDir)} run forge-execution-adapter -- compile --repo ${JSON.stringify(repoDir)}`);
    return 0;
  }
  out("Preparing the build by compiling the execution manifest …");
  let code = await runLoggedStep("Installing execution adapter dependencies", "npm", ["install"], { cwd: adapterDir });
  if (code !== 0) return code;
  const compileArgs = ["run", "forge-execution-adapter", "--", "compile", "--repo", repoDir];
  if (state.engineConfig.granularity) compileArgs.push("--granularity", state.engineConfig.granularity);
  code = await runLoggedStep("Compiling execution manifest", "npm", compileArgs, { cwd: adapterDir });
  if (code !== 0) return code;
  if (!fs.existsSync(manifestPath)) {
    fail("Manifest compile exited without producing docs/EXECUTION-MANIFEST.json.");
    return 1;
  }
  ok("Execution manifest compiled.");
  out(`    - ${link(manifestPath)}`);
  return 0;
}

// ─── Re-derivation chain ──────────────────────────────────────────────────────
//
// Regenerating the team and project skills after a requirements change was a
// five-hop scavenger hunt across three Console views, with each action button
// hidden until the stage it regenerates went stale. This runs the whole tail as
// one background job and records per-step progress so the UI can show where it
// is and retry from a failure.
//
// Two deliberate limits:
//
//   * There is no PRD step. ADR-060 makes requirements authoring interactive, so
//     the chain starts at the first derivation and refuses to run without a
//     committed PRD rather than authoring one headlessly.
//   * The chain never resets changed completed tasks. That discards finished
//     work and stays an explicit, confirmed Console action.

const REDERIVE_FAILURE_MESSAGES: Record<RederiveStepId, string> = {
  team: "Agent team generation failed. Resolve the reported cause, then retry from this step.",
  skills: "Project-skill generation failed after the team was regenerated. Retry from this step.",
  manifest: "Manifest compilation failed after the team and skills were regenerated. Retry from this step.",
};

const REDERIVE_RUNNING_MESSAGES: Record<RederiveStepId, string> = {
  team: "Regenerating the agent team from the PRD…",
  skills: "Regenerating project skills from the new team…",
  manifest: "Recompiling the execution manifest…",
};

const REDERIVE_DONE_MESSAGES: Record<RederiveStepId, string> = {
  team: "Agent team regenerated.",
  skills: "Project skills regenerated.",
  manifest: "Execution manifest recompiled.",
};

/** A committed PRD plus at least one canonical feature document, or null. */
function hasCanonicalRequirements(repoDir: string): boolean {
  const features = path.join(repoDir, "docs", "features");
  return fs.existsSync(path.join(repoDir, "docs", "PRD.md")) && fs.existsSync(features) &&
    fs.statSync(features).isDirectory() &&
    fs.readdirSync(features).some((file) => file.endsWith(".md"));
}

/**
 * Re-derives team → project skills → execution manifest.
 *
 * `from` restarts the chain at a specific step (the Console's "retry from
 * here"), which re-runs that step and its tail and leaves earlier completed
 * steps alone. Without it the chain resumes at the first step that has not
 * completed, so re-invoking after a crash continues rather than restarting the
 * whole team generation.
 */
async function runRederiveInternal(repoDir: string, from?: RederiveStepId): Promise<number> {
  setupStateForRepo(repoDir);
  // Requirements are never authored headlessly (ADR-060), so a project without
  // them cannot be re-derived at all. Fail before writing any state.
  if (!hasCanonicalRequirements(repoDir)) {
    fail("No docs/PRD.md + docs/features/*.md; requirements authoring is always interactive.");
    info("Use the primary action on the Overview pipeline card to open the authoring session in a terminal.");
    return 1;
  }

  const requested = from ? REDERIVE_STEPS.indexOf(from) : -1;
  if (from && requested < 0) { fail(`Unknown re-derivation step '${from}'.`); return 1; }

  const existing = readRederiveState(repoDir);
  // An explicit retry starts a new run so the UI can tell it apart from the
  // failed one; an implicit resume keeps the run id and its step history.
  const state = from || !existing ? startRederive(repoDir) : existing;
  const startIndex = requested >= 0
    ? requested
    : Math.max(0, state.steps.findIndex((step) => step.status !== "complete"));
  if (startIndex >= REDERIVE_STEPS.length) {
    ok("Team, project skills, and the execution manifest are all up to date.");
    return 0;
  }

  // A feature increment means the PRD set changed deliberately, so the team
  // step must preserve untouched agents instead of regenerating wholesale.
  const featureIncrement = featureIncrementHandoffHasChange(repoDir);

  for (const index of Array.from({ length: REDERIVE_STEPS.length - startIndex }, (_unused, offset) => startIndex + offset)) {
    const id = REDERIVE_STEPS[index]!;
    step(`Re-derive ${index + 1} of ${REDERIVE_STEPS.length}: ${id}`);
    startRederiveStep(repoDir, id, REDERIVE_RUNNING_MESSAGES[id]);
    const code = id === "team"
      ? await runDraftTeamInternal(repoDir, featureIncrement)
      : id === "skills"
        ? await runDraftSkillsInternal(repoDir)
        : await runCompileManifestInternal(repoDir);
    if (code !== 0) {
      failRederiveStep(repoDir, id, REDERIVE_FAILURE_MESSAGES[id]);
      return code;
    }
    completeRederiveStep(repoDir, id, REDERIVE_DONE_MESSAGES[id]);
  }

  ok("Team, project skills, and the execution manifest are up to date.");
  info("Changed tasks are preserved by stable task ID; reset them for review from the Overview manifest panel if they must run again.");
  return 0;
}

function printEngineStatus(engine: ResumeEngineState): void {
  info("Engine run state:");
  out(`    - Run id   : ${engine.runId ?? "unknown"}`);
  out(`    - Status   : ${engine.status ?? "unknown"}`);
  out(`    - Harness  : ${engine.harness ?? "-"}`);
  if (engine.currentPhase) out(`    - Phase    : ${engine.currentPhase}`);
  const tasks = Object.values(engine.tasks ?? {});
  const counts: Record<string, number> = {};
  for (const t of tasks) counts[t.status ?? "pending"] = (counts[t.status ?? "pending"] ?? 0) + 1;
  out(`    - Tasks    : ${Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(", ") || "0"}`);
  const hollow = tasks.filter((t) => t.status === "complete" && (!t.outputFiles || t.outputFiles.length === 0));
  if (hollow.length) {
    out(`    - Completed without outputs : ${hollow.map((t) => t.taskId).join(", ")} (verify these actually delivered)`);
  }
  const failed = tasks.filter((t) => t.status === "failed");
  if (failed.length) {
    out(`    - Failed   : ${failed.map((t) => `${t.taskId ?? "?"}${t.errorMessage ? ` (${t.errorMessage})` : ""}`).join("; ")}`);
  }
  if (Array.isArray(engine.blockers) && engine.blockers.length) {
    out(`    - Blockers : ${engine.blockers.join("; ")}`);
  }
  out("");
}

function printMonitorCommands(): void {
  info("Monitor the build from another terminal:");
  command(`tail -f ${path.join(state.repoDir, "docs", "engine-run.log")}`);
  command(`tail -f ${path.join(state.repoDir, "docs", "PROGRESS.md")}`);
  command(`npx forge-launcher ${engineRunArgs().join(" ")}`);
  out("");
}

async function openCliFor(cmd: string): Promise<void> {
  const skill = skillNameFromMsg(cmd);
  const stage = authoringStageForSkill(skill);
  // Any Forge skill is an authoring-session command; only non-Forge commands
  // should fall back to the repository harness CLI. Without this, a command
  // with no stage (notably /forge-grill-idea) opened the harness's default CLI
  // (opencode for `.agents`) even when the project selected Freehand.
  const isForgeCommand = skill === "forge" || skill.startsWith("forge-");

  // A dry run prints commands instead of opening anything. Without this a dry run
  // (including the automated suite's) spawns a real detached terminal per stage,
  // and those detached `bash → cli` chains hold their stdio open indefinitely.
  if (state.options.dryRun) {
    warn("Dry-run: not opening an interactive session.");
    if (isForgeCommand) command(await authoringInteractiveCmdFor(cmd));
    else {
      const { cli, args } = harnessCliForHarness(state.harness);
      command(`cd "${state.repoDir}" && ${cli} ${args.join(" ")}`);
    }
    return;
  }

  if (stage || isForgeCommand) {
    const runner = headlessRunner();
    if (runner === "stub") { command(await headlessCmdFor(cmd)); return; }
    const invocation = stage
      ? await resolveAuthoringModel(state.repoDir, stage, runner, state.options.models, state.env, state.options.dependencies?.inventoryProbe)
      : undefined;
    // OpenCode and Freehand take the message on the interactive command line;
    // Copilot and Claude keep their bare session plus a printed command.
    const messageArgv = runner === "opencode" || runner === "freehand";
    const args = messageArgv
      ? interactiveAuthoringArgv(runner, cmd, invocation?.effectiveModel)
      : invocation?.effectiveModel ? ["--model", invocation.effectiveModel] : [];
    const launched = await launchCliInTerminal(runner, state.repoDir, args);
    if (!launched) warn(`Could not open the authoring terminal. Run: ${await authoringInteractiveCmdFor(cmd)}`);
    authoringEvent("authoring.handoff", { ...(invocation ? { stage, ...invocation } : { skill }), argv: args });
    if (messageArgv) command(formatRunnerCommand(runner, args));
    else out(`    Then run only this stage: ${cmd}`);
    out("    Continue with forge-launcher resume to select the next stage's model independently.");
    return;
  }

  const { cli, args } = harnessCliForHarness(state.harness);
  const launched = await launchCliInTerminal(cli, state.repoDir, args);
  if (launched) ok(`${cli} launched in a separate terminal.`);
  else {
    warn(`${cli} did not open automatically. Run:`);
    out(`    cd "${state.repoDir}" && ${cli} .`);
  }
  out(`    Then run: ${cmd}`);
  out("");
}

/** Stage: start/resume the build via the engine or hand off to the harness. */
async function resumeEngineStep(opts: ResumeOptions): Promise<void> {
  const engine = readEngineState();

  if (opts.auto) {
    if (engine?.status === "complete") {
      ok("The build is complete.");
      return;
    }
    if (engine?.status === "running") {
      warn("The engine is already running in the background - do not start a second run.");
      printMonitorCommands();
      return;
    }
    // No run yet, or a paused/failed run: engine-run resumes from
    // docs/WORKFLOW-STATE.json, so a single call covers both.
    await runEngineDetached(opts);
    return;
  }

  if (engine) {
    printEngineStatus(engine);
    if (opts.nonInteractive) {
      if (engine.status === "complete") {
        out("  The engine run is complete. Next:");
        command(`tail -f ${path.join(state.repoDir, "docs", "PROGRESS.md")}`);
      } else if (engine.status === "running") {
        warn("The engine is already running in the background - do not start a second run.");
        printMonitorCommands();
      } else {
        out("  Next: resume the engine run from WORKFLOW-STATE.json:");
        command(`npx forge-launcher ${engineRunArgs().join(" ")}`);
      }
      return;
    }
    if (engine.status === "complete") {
      ok("The build is complete.");
      const open = await promptYesNo("Open the harness CLI to continue (add features, review, etc.)?", "n");
      if (open === "y") await openCliFor("/forge-orchestrate-build");
      return;
    }
    if (engine.status === "running") {
      warn("The engine is currently running in the background.");
      const stopChoice = await promptSelect("The engine is running. What would you like to do?", [
        { value: "monitor", label: "Monitor the build (print commands)", hint: "default" },
        { value: "stop", label: "Stop the engine after the current task" },
        { value: "back", label: "Go back" },
      ], { initial: "monitor" });
      if (stopChoice === "stop") {
        await stopEngine(opts);
      } else if (stopChoice === "monitor") {
        printMonitorCommands();
      }
      return;
    }
    const choice = await promptSelect("What would you like to do?", [
      { value: "resume", label: "Resume the engine run", hint: "continues from WORKFLOW-STATE.json" },
      { value: "cli", label: "Open the harness CLI for project-orchestrator" },
      { value: "logs", label: "Print monitor / log commands" },
      { value: "stop", label: "Stop here" },
    ], { initial: "resume" });
    switch (choice) {
      case "resume": await runEngineDetached(opts); break;
      case "cli": await openCliFor(autobuildCommand()); break;
      case "logs": printMonitorCommands(); break;
    }
    return;
  }

  // No engine run yet (the team-absent case is handled by the earlier stages).
  if (opts.nonInteractive) {
    out("  Next: compile the manifest and start the engine:");
    command(`npx forge-launcher ${engineRunArgs().join(" ")}`);
    return;
  }
  await engineDecision(opts);
  if (state.engineStarted) return;
  const open = await promptYesNo(`Open the ${state.harnessLabel} CLI to build manually now?`, "n");
  if (open === "y") await openCliFor(autobuildCommand());
}

function resumeSummary(): void {
  out("");
  out("════════════════════════════════════════════════════════");
  out("  forge-launcher resume: where to pick up");
  out("════════════════════════════════════════════════════════");
  out("");
  out(`  Repository  : ${link(state.repoDir)}`);
  out(`  Harness     : ${state.harnessLabel}`);
  const ideaPath = path.join(state.repoDir, "docs", "IDEA.md");
  out(`  Idea file   : ${fs.existsSync(ideaPath) ? link(ideaPath) : "none"}`);
  out(`  PRD         : ${hasPrd() ? link(path.join(state.repoDir, "docs", "PRD.md")) : "none"}`);
  out(`  Agent team  : ${hasGeneratedTeam() ? link(harnessAgentsDir() + "/") : "none"}`);
  out("");
  out("  Next steps:");
  out("");
  if (state.engineStarted) {
    out(`  1. The workflow engine is building in the background.`);
    out(`     Monitor: tail -f ${path.join(state.repoDir, "docs", "PROGRESS.md")}`);
  } else if (!hasPrd()) {
    out(`  1. Run forge-launcher to continue: forge-launcher`);
  } else if (!hasGeneratedTeam()) {
    out(`  1. Generate the agent team: open the harness and run /forge-build-agent-team`);
  } else {
    out(`  1. Build: npx forge-launcher ${engineRunArgs().join(" ")}`);
    out(`  2. Or in the harness: ${autobuildCommand()}`);
  }
  out("");
}

/**
 * Re-enters an existing forge project at its current stage (idea → PRD → team →
 * build) so a run paused for review can be picked up later. Full interactive
 * wizard in a TTY; prints state + exact next commands with --non-interactive.
 */
async function runResumeInternal(opts: ResumeOptions = {}): Promise<number> {
  const repoDir = opts.repo ? path.resolve(opts.repo) : detectRepoRoot();
  if (!fs.existsSync(path.join(repoDir, ".git"))) {
    fail(`Not a git repository: ${repoDir}`);
    out("");
    info("Run forge-launcher to create and bootstrap a new project first.");
    return 1;
  }
  setupStateForRepo(repoDir);

  printResumeWhere();

  if (hasPrd() && !await existingPrdIsValid()) return 1;

  let go = await resumeIdeaStep(opts);
  if (!go) { resumeSummary(); return 0; }
  go = await resumePrdStep(opts);
  if (!go) { resumeSummary(); return 0; }
  go = await resumeTeamStep(opts);
  if (!go) { resumeSummary(); return 0; }
  const readiness = authoringReadiness(repoDir, harnessRootDir());
  if (!readiness.ready) {
    if (opts.nonInteractive) {
      out(`  ${readiness.reason}`);
      command(`forge-launcher draft-${readiness.nextStage ?? "skills"} --repo ${JSON.stringify(repoDir)}`);
      return 0;
    }
    if (await promptYesNo("Generate or retry the project skills now?", "y") === "n") return 0;
    if (await runDraftSkillsInternal(repoDir) !== 0) return 1;
  }
  await resumeEngineStep(opts);
  resumeSummary();
  return 0;
}

export interface NextOptions {
  repo?: string;
  json?: boolean;
}

interface NextReport {
  version: 1;
  repo: string;
  harness: string;
  stage: "repository" | "bootstrap" | "idea" | "prd" | "team" | "skills" | "manifest" | "build" | "done";
  thinIdea: boolean;
  next: string;
  reason?: string;
}

/**
 * Read-only "what is the single next action?" report. The `/forge` dispatcher
 * runs this instead of judging the stage and the thin-idea heuristic itself, so
 * the skill and the terminal driver cannot disagree.
 */
async function runNextInternal(opts: NextOptions = {}): Promise<number> {
  const repoDir = opts.repo ? path.resolve(opts.repo) : detectRepoRoot();
  const emit = (report: NextReport): number => {
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      step("MyForge next");
      out("");
      out(`  Repository : ${link(repoDir)}`);
      out(`  Harness    : ${report.harness}`);
      out(`  Stage      : ${report.stage}`);
      if (report.stage === "prd") {
        out(`  Idea       : ${report.thinIdea ? "thin - grilling recommended" : "detailed"}`);
      }
      out(`  Next       : ${report.next}`);
      if (report.reason) out(`  Why        : ${report.reason}`);
      out("");
    }
    return 0;
  };

  const base = { version: 1 as const, repo: repoDir };
  if (!fs.existsSync(path.join(repoDir, ".git"))) {
    return emit({ ...base, harness: "-", stage: "repository", thinIdea: false,
      next: `cd "${repoDir}" && git init && forge-launcher go --harness <name>`,
      reason: "Not a git repository yet. Initialize one here, or run forge-launcher from a parent directory." });
  }

  setupStateForRepo(repoDir);
  const harness = harnessRootDir();
  const harnessLabel = state.harnessLabel;

  if (!fs.existsSync(path.join(repoDir, harness))) {
    return emit({ ...base, harness: harnessLabel, stage: "bootstrap", thinIdea: false,
      next: `forge-launcher bootstrap . --harness ${state.harness}`,
      reason: "MyForge templates are not bootstrapped in this harness root." });
  }

  const thinIdea = ideaLooksThin(repoDir);
  if (!hasIdeaOrSource() && !hasPrd()) {
    return emit({ ...base, harness: harnessLabel, stage: "idea", thinIdea,
      next: "forge-launcher go",
      reason: "No docs/IDEA.md or docs/requirements-source.md yet." });
  }

  if (!hasPrd()) {
    return emit({ ...base, harness: harnessLabel, stage: "prd", thinIdea,
      next: await authoringInteractiveCmdFor(thinIdea ? GRILL_IDEA_INVOCATION : prdAuthoringInvocation()),
      reason: thinIdea
        ? "The idea is short and there is no substantial research/source; ask the user whether to grill it first."
        : "A reviewed docs/PRD.md plus docs/features/*.md is required before derivation." });
  }

  if (!hasGeneratedTeam()) {
    return emit({ ...base, harness: harnessLabel, stage: "team", thinIdea,
      next: await authoringInteractiveCmdFor(buildTeamPrompt(prdSourceForTeam(), state.harness)),
      reason: "No generated project agents yet." });
  }

  const readiness = authoringReadiness(repoDir, harness);
  if (!readiness.ready) {
    const stage = readiness.nextStage === "skills" ? "skills" : readiness.nextStage === "team" ? "team" : "prd";
    const next = stage === "skills"
      ? await authoringInteractiveCmdFor(buildSkillsPrompt())
      : stage === "team"
        ? await authoringInteractiveCmdFor(buildTeamPrompt(prdSourceForTeam(), state.harness))
        : await authoringInteractiveCmdFor(prdAuthoringInvocation());
    return emit({ ...base, harness: harnessLabel, stage, thinIdea, next, reason: readiness.reason });
  }

  if (!fs.existsSync(path.join(repoDir, "docs", "EXECUTION-MANIFEST.json"))) {
    return emit({ ...base, harness: harnessLabel, stage: "manifest", thinIdea,
      next: `npx forge-launcher compile-manifest --repo "${repoDir}"`,
      reason: "The execution manifest has not been compiled." });
  }

  const engine = readEngineState();
  if (engine?.status === "complete") {
    return emit({ ...base, harness: harnessLabel, stage: "done", thinIdea,
      next: `tail -f "${path.join(repoDir, "docs", "PROGRESS.md")}"`,
      reason: "The workflow run is complete." });
  }
  return emit({ ...base, harness: harnessLabel, stage: "build", thinIdea,
    next: `npx forge-launcher engine-run --repo "${repoDir}" --harness ${state.engineConfig.harness} --yes`,
    reason: engine ? `Engine status: ${engine.status ?? "unknown"}.` : "No workflow run yet." });
}

/** Chooses a harness for bootstrapping a repository that has no Forge root yet. */
async function goBootstrapHarness(opts: ResumeOptions): Promise<HarnessName> {
  if (opts.harness) return opts.harness;
  const envMap: Record<string, HarnessName> = { "1": "github", "2": "opencode", "3": "claude", "4": "agents" };
  const fromEnv = state.env.FORGE_HARNESS_CHOICE;
  if (fromEnv && envMap[fromEnv]) return envMap[fromEnv]!;
  if (opts.nonInteractive) return "agents";
  const answer = await promptSelect("Which agent harness should this project use?", [
    { value: "github", label: "GitHub Copilot", hint: ".github/" },
    { value: "opencode", label: "opencode", hint: ".opencode/" },
    { value: "claude", label: "Claude Code", hint: ".claude/" },
    { value: "agents", label: "Generic .agents", hint: ".agents/" },
  ], { initial: "agents" });
  return answer as HarnessName;
}

/**
 * One-command driver (`forge-launcher go`). A non-git directory delegates to
 * the full new-project launcher; an existing repository is bootstrapped when
 * needed, then advanced idea → PRD handoff → team/skills/manifest derivation →
 * engine run. Prompts remain only where the user must supply input or a
 * requirements gate is required by ADR-060.
 */
async function runGoInternal(opts: ResumeOptions = {}): Promise<number> {
  const repoDir = opts.repo ? path.resolve(opts.repo) : detectRepoRoot();
  if (!fs.existsSync(path.join(repoDir, ".git"))) {
    info("No git repository here yet; starting the full launcher to create and bootstrap a new project.");
    out("");
    return runLauncherInternal(opts.engineHarness === "freehand"
      ? { ...opts, harness: "agents", runner: "freehand" }
      : opts);
  }

  setupStateForRepo(repoDir);

  // Bootstrap the Forge scaffolding when the harness root is absent.
  if (!fs.existsSync(harnessRootDir())) {
    const harness = await goBootstrapHarness(opts);
    step(`Bootstrap MyForge (${harness})`);
    if (opts.dryRun) {
      warn(`Dry-run: would bootstrap MyForge (${harness}) into ${repoDir}.`);
      return 0;
    }
    const bootstrapRunner = (state.options.runner as AuthoringRunnerChoice | undefined)
      ?? (opts.engineHarness === "freehand" ? "freehand" as AuthoringRunnerChoice : undefined);
    const code = await bootstrap({
      targetDir: repoDir,
      harness,
      force: false,
      nonInteractive: Boolean(opts.nonInteractive),
      ...(bootstrapRunner ? { runner: bootstrapRunner } : {}),
    });
    if (code !== 0) return code;
    setupStateForRepo(repoDir);
    if (!opts.dryRun) await draftCommit("chore: bootstrap MyForge");
  }

  // A Freehand bootstrap also selects Freehand as the per-task engine harness,
  // so the build does not silently fall back to opencode, and records the
  // always-on AGENTS.md orientation block.
  if (opts.engineHarness) {
    state.engineConfig.harness = opts.engineHarness;
    if (!opts.dryRun) {
      if (opts.engineHarness === "freehand") persistFreehandProfile(repoDir);
      else saveEngineConfig(repoDir, state.engineConfig);
    }
  }

  printResumeWhere();

  if (hasPrd() && !(await existingPrdIsValid())) return 1;

  if (!(await resumeIdeaStep(opts))) { resumeSummary(); return 0; }
  if (!(await resumePrdStep(opts))) { resumeSummary(); return 0; }

  // Requirements are now present. If anything downstream will run on Freehand,
  // check the binary, doctor, and trust before spending a stage on it.
  if (headlessRunner() === "freehand" || state.engineConfig.harness === "freehand") {
    const preflight = await freehandPreflight(repoDir, state.env);
    if (!preflight.ok) {
      fail(preflight.message ?? "Freehand preflight failed.");
      return 1;
    }
  }

  step("Derive agent team, project skills, and execution manifest");
  const derived = await runRederiveInternal(repoDir);
  if (derived !== 0) return derived;

  await resumeEngineStep({ ...opts, auto: true });
  resumeSummary();
  return 0;
}

// --- Step 9: Summary -------------------------------------------------------

function completionSummary(): void {
  step("Step 9 of 9: Summary");
  out("");
  out("════════════════════════════════════════════════════════");
  out("  forge-launcher: Complete");
  out("════════════════════════════════════════════════════════");
  out("");
  out(`  Repository  : ${state.repoDir}`);
  out(`  Harness     : ${state.harnessLabel} (--harness ${state.harness})`);
  out(`  Remote      : ${state.remoteCreated ? "yes" : "none configured"}`);
  out(`  Idea file   : ${path.join(state.repoDir, "docs", "IDEA.md")}`);
  out(`  PRD         : ${state.prdAdded ? path.join(state.repoDir, "docs", "PRD.md") : "none (will be built from docs/IDEA.md by forge-build-prd)"}`);
  out(`  Research    : ${state.researchAdded ? path.join(state.repoDir, "docs", "research") + "/" : "none"}`);
  out("");
  out("  Next steps:");
  out("");
  if (state.engineStarted) {
    const engineHarness = state.env.FORGE_ENGINE_HARNESS ?? "opencode";
    out("  1. The workflow engine is building the project in the background");
    out("     (it keeps running after this launcher exits).");
    out("  2. Monitor progress from another terminal:");
    out("");
    out(`       tail -f ${path.join(state.repoDir, "docs", "engine-run.log")}`);
    out(`       tail -f ${path.join(state.repoDir, "docs", "PROGRESS.md")}`);
    out("");
    out(`  3. Re-run or resume the engine later if needed:`);
    out("");
    out(`       npx forge-launcher ${engineRunArgs().join(" ")}`);
    if (state.engineConfig.viz) {
      out("");
      out("  The Forge Board dashboard launches with the engine run; its URL");
      out("  is printed in docs/engine-run.log once the manifest is prepared.");
    }
  } else {
    out("  1. Open the project in your agent harness.");
    out("  2. Run the queued command:");
    out("");
    out(`       ${autobuildCommand()}`);
    out("");
    if (hasPrd() && hasGeneratedTeam()) {
      out("     (/forge-orchestrate-build drives the interactive build; use");
      out("      forge-launcher engine-run for autonomous execution instead.)");
    } else {
      out("  3. Review the pre-flight summary that the skill presents.");
      out("  4. Type GO to start the pipeline (add --workflow-engine to run the");
      out("     build through the workflow engine once the agent team is generated).");
    }
  }
  out("");
  out("  References:");
  out(`   • Prompt playbook : ${path.join(state.repoDir, "docs", "prompt-playbook.md")}`);
  const skillsRoot = state.harness === "github" ? ".github" : state.harness === "claude" ? ".claude" : state.harness === "opencode" ? ".opencode" : ".agents";
  out(`   • project-orchestrator   : ${path.join(state.repoDir, skillsRoot, "skills", "forge-orchestrate-build", "SKILL.md")}`);
  out(`   • workflow-engine        : ${path.join(state.repoDir, skillsRoot, "skills", "forge-workflow-engine", "SKILL.md")}`);
  out(`   • forge-build-prd   : ${path.join(state.repoDir, skillsRoot, "skills", "forge-build-prd", "SKILL.md")}`);
  out(`   • forge-auto-build       : ${path.join(state.repoDir, skillsRoot, "skills", "forge-auto-build", "SKILL.md")} (terminal/headless fast-path)`);
  out("       (paths may vary by harness)");
  out("");
}

// --- Entry -----------------------------------------------------------------

async function runLauncherInternal(opts: LauncherOptions = {}): Promise<number> {
  assertEngineHarnessAvailable(state.engineConfig.harness);

  header();
  try {
    await preflightCheck();
    await selectHarness(opts);
    await createRepo(opts);
    assertEngineHarnessAvailable(state.env.FORGE_ENGINE_HARNESS ?? loadEngineConfig(state.repoDir)?.harness ?? state.engineConfig.harness);
    if (!opts.dryRun && (Object.keys(state.options.models ?? {}).length > 0 || state.options.runner !== undefined)) {
      const config = loadAuthoringConfig(state.repoDir);
      const requested = state.options.runner?.trim();
      // Absent leaves the saved choice alone; "inherit" (or empty) clears it.
      const runner = requested === undefined
        ? config.runner
        : (requested && requested !== "inherit" ? requested as AuthoringRunnerChoice : undefined);
      saveAuthoringConfig(state.repoDir, {
        version: 1,
        models: { ...config.models, ...state.options.models },
        ...(runner ? { runner } : {}),
      });
    }
    await bootstrapForge(opts);
    await captureIdea(opts);
    await pauseForResume(opts, "idea captured");
    if (state.stopped) { resumeSummary(); return 0; }
    await addPrdAndResearch(opts);
    await pauseForResume(opts, "PRD added or skipped");
    if (state.stopped) { resumeSummary(); return 0; }
    await commitBootstrap();
    await launchAutobuild(opts);
    if (state.stopped) { resumeSummary(); return 0; }
    completionSummary();
    return 0;
  } catch (err) {
    if (err instanceof Error && err.message === "pre-flight failed") return 1;
    if (opts.dryRun) {
      warn(`Dry-run: stopped before executing: ${(err as Error).message}`);
      return 0;
    }

    throw err;
  }
}

export function runDraftPrd(repoDir: string, options: LauncherOptions = {}): Promise<number> {
  return withLauncherSession({ ...options, nonInteractive: true }, () => runDraftPrdInternal(repoDir));
}
export function runDraftExistingPrd(repoDir: string, options: LauncherOptions = {}): Promise<number> {
  return withLauncherSession({ ...options, nonInteractive: true }, () => runDraftExistingPrdInternal(repoDir));
}
export function runFeaturePrd(repoDir: string, featurePrompt?: string, options: LauncherOptions = {}): Promise<number> {
  return withLauncherSession({ ...options, nonInteractive: true }, () => runFeaturePrdInternal(repoDir, featurePrompt));
}
export function runFeatureIncrement(repoDir: string, featurePrompt: string | undefined, run = false, options: LauncherOptions = {}): Promise<number> {
  return withLauncherSession({ ...options, nonInteractive: true }, () => runFeatureIncrementInternal(repoDir, featurePrompt, run));
}
export function continueFeatureIncrement(repoDir: string, options: LauncherOptions = {}): Promise<number> {
  return withLauncherSession({ ...options, nonInteractive: true }, () => prepareFeatureIncrementInternal(repoDir));
}
export function runDraftTeam(repoDir: string, featureIncrement = false, options: LauncherOptions = {}): Promise<number> {
  return withLauncherSession({ ...options, nonInteractive: true }, () => runDraftTeamInternal(repoDir, featureIncrement));
}
export function runDraftSkills(repoDir: string, options: LauncherOptions = {}): Promise<number> {
  return withLauncherSession({ ...options, nonInteractive: true }, () => runDraftSkillsInternal(repoDir));
}
export function runCompileManifest(repoDir: string, options: LauncherOptions = {}): Promise<number> {
  return withLauncherSession({ ...options, nonInteractive: true }, () => runCompileManifestInternal(repoDir));
}
/**
 * Re-derives the team, project skills, and execution manifest as one chain.
 * `from` restarts at a named step, which is how the Console retries a failure.
 */
export function runRederive(repoDir: string, from?: RederiveStepId, options: LauncherOptions = {}): Promise<number> {
  return withLauncherSession({ ...options, nonInteractive: true }, () => runRederiveInternal(repoDir, from));
}
export function runResume(options: ResumeOptions = {}): Promise<number> {
  return withLauncherSession(options, () => runResumeInternal(options));
}
export function runGo(options: ResumeOptions = {}): Promise<number> {
  return withLauncherSession(options, () => runGoInternal(options));
}
export function runNext(options: NextOptions = {}): Promise<number> {
  return withLauncherSession({}, () => runNextInternal(options));
}
export function runLauncher(options: LauncherOptions = {}): Promise<number> {
  return withLauncherSession(options, () => runLauncherInternal(options));
}
