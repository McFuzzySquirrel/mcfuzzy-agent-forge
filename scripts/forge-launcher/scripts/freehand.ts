import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { loadAuthoringConfig, saveAuthoringConfig } from "./authoring-config.ts";
import { loadEngineConfig, saveEngineConfig } from "./engine-config.ts";
import { runCommand } from "./format.ts";

const AGENTS_BEGIN = "<!-- forge:begin -->";
const AGENTS_END = "<!-- forge:end -->";

/** Freehand's home directory (`~/.freehand` unless FREEHAND_HOME is set). */
export function freehandHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.FREEHAND_HOME?.trim() || path.join(os.homedir(), ".freehand");
}

export function freehandConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(freehandHome(env), "config.json");
}

/**
 * The key Freehand records a trust decision for: the git root, else the
 * resolved folder itself. Mirrors `session.project_key`.
 */
export function freehandProjectKey(repoDir: string): string {
  const resolved = path.resolve(repoDir);
  let current = resolved;
  while (true) {
    if (fs.existsSync(path.join(current, ".git"))) return current;
    const parent = path.dirname(current);
    if (parent === current) return resolved;
    current = parent;
  }
}

export type FreehandTrust = "trusted" | "untrusted" | "unknown";

/** Reads Freehand's recorded trust decision for the repository. */
export function freehandTrust(repoDir: string, env: NodeJS.ProcessEnv = process.env): FreehandTrust {
  const file = freehandConfigPath(env);
  if (!fs.existsSync(file)) return "unknown";
  try {
    const config = JSON.parse(fs.readFileSync(file, "utf8")) as { projects?: Record<string, unknown> };
    const value = config.projects?.[freehandProjectKey(repoDir)];
    return value === "trusted" ? "trusted" : value === "untrusted" ? "untrusted" : "unknown";
  } catch {
    return "unknown";
  }
}

export const FREEHAND_TRUST_STEP =
  "Freehand only loads a repository's AGENTS.md and project skills after that repository is trusted. " +
  "Open it once with `freehand` and accept the trust prompt (Freehand records the decision in " +
  "~/.freehand/config.json), then retry.";

export interface FreehandPreflight {
  ok: boolean;
  message?: string;
}

function commandOnPath(env: NodeJS.ProcessEnv, cmd: string): boolean {
  const pathVar = env.PATH ?? env.Path ?? "";
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      try {
        fs.accessSync(path.join(dir, cmd + ext));
        return true;
      } catch {
        // keep looking
      }
    }
  }
  return false;
}

/**
 * Fail-fast check before a Freehand authoring or execution run: the binary,
 * `freehand doctor`, and the repository trust decision. A headless run cannot
 * ask for trust, so discovering it here is better than silently omitting the
 * project's AGENTS.md and skills for every task.
 */
export async function freehandPreflight(repoDir: string, env: NodeJS.ProcessEnv = process.env): Promise<FreehandPreflight> {
  const bin = env.FREEHAND_BIN?.trim() || "freehand";
  if (!commandOnPath(env, bin)) {
    return { ok: false, message: `Freehand is not installed or not on PATH (looked for '${bin}'). Install it, or set FREEHAND_BIN.` };
  }
  if (freehandTrust(repoDir, env) !== "trusted") {
    return { ok: false, message: FREEHAND_TRUST_STEP };
  }
  try {
    const result = await runCommand(bin, ["doctor"], { cwd: repoDir, env, capture: true });
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout).trim();
      return { ok: false, message: `Freehand preflight failed (freehand doctor exit ${result.code})${detail ? `: ${detail}` : ""}` };
    }
  } catch (error) {
    return { ok: false, message: `Freehand preflight failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  return { ok: true };
}

/** The managed block MyForge writes into AGENTS.md/CLAUDE.md for Freehand. */
export function forgeAgentsBlock(): string {
  return [
    AGENTS_BEGIN,
    "## MyForge",
    "",
    "- This repository uses MyForge. The one in-session entry point is the `forge`",
    "  skill at `.agents/skills/forge/SKILL.md`; a terminal equivalent is",
    "  `forge-launcher go`.",
    "- Requirements live in `docs/PRD.md` and `docs/features/*.md`. Author them",
    "  interactively; never invent or silently revise requirements.",
    "- The execution plan is `docs/EXECUTION-MANIFEST.json`. Progress is",
    "  `docs/PROGRESS.md` and `docs/WORKFLOW-STATE.json`.",
    "- Execute only the current task's execution file. Do not expand task scope.",
    AGENTS_END,
  ].join("\n");
}

/**
 * Writes or updates the managed Forge block. Freehand reads AGENTS.md first and
 * CLAUDE.md only when AGENTS.md is absent, so the block goes into whichever of
 * the two already exists to avoid shadowing the project's own instructions.
 */
export function writeForgeAgentsBlock(repoDir: string): { file: string; created: boolean } {
  const agents = path.join(repoDir, "AGENTS.md");
  const claude = path.join(repoDir, "CLAUDE.md");
  const target = fs.existsSync(agents) ? agents : fs.existsSync(claude) ? claude : agents;
  const created = !fs.existsSync(target);
  const block = forgeAgentsBlock();
  let content = created ? "" : fs.readFileSync(target, "utf8");
  const begin = content.indexOf(AGENTS_BEGIN);
  const end = content.indexOf(AGENTS_END);
  if (begin >= 0 && end > begin) {
    content = content.slice(0, begin) + block + content.slice(end + AGENTS_END.length);
    if (!content.endsWith("\n")) content += "\n";
  } else {
    const trimmed = content.replace(/\s+$/, "");
    content = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
  }
  fs.writeFileSync(target, content, "utf8");
  return { file: path.relative(repoDir, target), created };
}

/**
 * Persists the Freehand profile for a project: the authoring runner, the engine
 * harness, and the always-on AGENTS.md orientation block. Used only when a
 * project explicitly chooses Freehand, so classic projects are unchanged.
 */
export function persistFreehandProfile(repoDir: string): void {
  const authoring = loadAuthoringConfig(repoDir);
  saveAuthoringConfig(repoDir, { ...authoring, runner: "freehand" });
  const persisted = loadEngineConfig(repoDir);
  saveEngineConfig(repoDir, {
    harness: "freehand",
    granularity: persisted?.granularity ?? "",
    concurrency: persisted?.concurrency ?? "",
    taskTimeoutMs: persisted?.taskTimeoutMs ?? "",
    maxRetries: persisted?.maxRetries ?? "",
    viz: persisted?.viz ?? false,
    vizPort: persisted?.vizPort ?? "",
    ...(persisted?.autoCommit !== undefined ? { autoCommit: persisted.autoCommit } : {}),
    ...(persisted?.logHarnessActivity !== undefined ? { logHarnessActivity: persisted.logHarnessActivity } : {}),
    ...(persisted?.executionMode ? { executionMode: persisted.executionMode } : {}),
    ...(persisted?.selectionScope ? { selectionScope: persisted.selectionScope } : {}),
    ...(persisted?.selectedTaskIds ? { selectedTaskIds: persisted.selectedTaskIds } : {}),
  });
  writeForgeAgentsBlock(repoDir);
}
