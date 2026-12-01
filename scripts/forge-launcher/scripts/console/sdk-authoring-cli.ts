import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { validateAuthoredPrd } from "../prd-validation.ts";
import { runSdkPrdInterview } from "./sdk-interview.ts";

async function main(): Promise<void> {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  if (!(major === 20 && minor >= 19 || major === 22 && minor >= 12 || major > 22)) {
    throw new Error("The experimental Copilot SDK requires Node.js ^20.19.0 or >=22.12.0.");
  }
  const repoRoot = process.cwd();
  const directories = [".github/skills", ".agents/skills", ".claude/skills", ".opencode/skills"]
    .map((directory) => join(repoRoot, directory)).filter(existsSync);
  if (!directories.some((directory) => existsSync(join(directory, "forge-build-prd", "SKILL.md")))) {
    throw new Error("The forge-build-prd skill was not found. Bootstrap this project before starting the interview.");
  }
  const { CopilotClient, RuntimeConnection } = await import("@microsoft/copilot-sdk");
  const client = new CopilotClient({
    mode: "coding-agent",
    runtime: RuntimeConnection.forSpawnedStdio({ workingDirectory: repoRoot, env: { ...process.env, PWD: repoRoot } }),
  });
  const rl = createInterface({ input: stdin, output: stdout });
  let promptQueue = Promise.resolve();
  const ask = (question: string): Promise<string> => {
    const answer = promptQueue.then(() => rl.question(question));
    promptQueue = answer.then(() => undefined, () => undefined);
    return answer;
  };
  const stop = () => {
    rl.close();
    void client.forceStop().then(() => process.exit(143), (error: unknown) => {
      console.error("SDK cleanup failed:", error);
      process.exit(1);
    });
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    await client.start();
    await runSdkPrdInterview(client, repoRoot, directories, { ask, write: (text) => stdout.write(text) });
    await validateAuthoredPrd(repoRoot);
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    rl.close();
    const errors = await client.stop();
    if (errors.length) throw new Error(`SDK cleanup failed: ${errors.map((error) => error.message).join("; ")}`);
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
