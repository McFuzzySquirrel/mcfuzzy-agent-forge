// ─── Harness mapping rules (one source for server and client) ────────────────
//
// This module is deliberately import-free so it compiles unchanged in both the
// DOM client bundle (tsconfig.client.json, rootDir scripts/console/dashboard)
// and the Node server build (tsconfig.json, rootDir scripts).

export type HarnessKey = "github" | "claude" | "opencode" | "agents" | "freehand" | "";
export type AuthoringRunnerName = "copilot" | "opencode" | "claude" | "freehand";
export type EngineHarnessName = "copilot" | "opencode" | "claude" | "freehand";
export type HarnessCliName = "copilot" | "claude" | "opencode" | "freehand";

const HARNESS_KEYS: readonly HarnessKey[] = ["github", "claude", "opencode", "agents", "freehand"];

/**
 * Normalises a harness name (`github`) or harness root (`.github`) to a key.
 * One leading dot is stripped before comparing; anything unrecognised, empty,
 * null or undefined becomes `""`, which both rules below treat as the default.
 */
export function harnessKey(nameOrRoot: string | null | undefined): HarnessKey {
  if (!nameOrRoot) return "";
  const name = nameOrRoot.startsWith(".") ? nameOrRoot.slice(1) : nameOrRoot;
  return HARNESS_KEYS.includes(name as HarnessKey) ? (name as HarnessKey) : "";
}

/**
 * Authoring runner for a harness: GitHub gives Copilot, Claude gives Claude
 * Code, and the remaining harnesses give OpenCode.
 */
export function authoringRunnerForHarness(nameOrRoot: string | null | undefined): AuthoringRunnerName {
  const key = harnessKey(nameOrRoot);
  if (key === "github") return "copilot";
  if (key === "claude") return "claude";
  if (key === "freehand") return "freehand";
  return "opencode";
}

/**
 * Engine harness for a harness. Diverges from the runner rule at `claude`,
 * which is exactly the divergence the two maps were kept separate for: the
 * engine axis also admits openai and stub, which are never runners, so neither
 * map silently drags the other along.
 */
export function engineHarnessForHarness(nameOrRoot: string | null | undefined): EngineHarnessName {
  const key = harnessKey(nameOrRoot);
  if (key === "github") return "copilot";
  if (key === "claude") return "claude";
  if (key === "freehand") return "freehand";
  return "opencode";
}

/**
 * Interactive CLI a human drives for a harness, and the args that open the repo
 * in it: github gives copilot with no args; claude and everything else open
 * with ".".
 */
export function harnessCliForHarness(nameOrRoot: string | null | undefined): { cli: HarnessCliName; args: string[] } {
  const key = harnessKey(nameOrRoot);
  if (key === "github") return { cli: "copilot", args: [] };
  if (key === "claude") return { cli: "claude", args: ["."] };
  if (key === "freehand") return { cli: "freehand", args: ["."] };
  return { cli: "opencode", args: ["."] };
}
