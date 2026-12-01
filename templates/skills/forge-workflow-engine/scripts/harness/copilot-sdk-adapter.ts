import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { CopilotClient, CopilotSession, CreateSessionOptions } from "@microsoft/copilot-sdk";
import type { HarnessAdapter, SessionResumeStrategy, TaskAttemptRequest, TaskResult } from "../types.ts";
import { inlinePersona } from "../request.ts";
import { executionPrompt } from "../task-execution.ts";
import { stripProviderPrefix } from "./run.ts";

type Client = Pick<CopilotClient, "start" | "stop" | "forceStop" | "createSession" | "resumeSession">;
type Session = Pick<CopilotSession, "sessionId" | "on" | "sendAndWait">;
type Factory = (repoRoot: string) => Promise<{ client: Client; approveAll: NonNullable<CreateSessionOptions["permissions"]>["onRequest"] }>;

class SdkConfigurationError extends Error {}

const createClient: Factory = async (repoRoot) => {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  if (!(major === 20 && minor >= 19 || major === 22 && minor >= 12 || major > 22)) {
    throw new SdkConfigurationError("The experimental Copilot SDK requires Node.js ^20.19.0 or >=22.12.0.");
  }
  const { CopilotClient, RuntimeConnection, approveAll } = await import("@microsoft/copilot-sdk");
  return {
    client: new CopilotClient({
      mode: "coding-agent",
      runtime: RuntimeConnection.forSpawnedStdio({ workingDirectory: repoRoot, env: { ...process.env, PWD: repoRoot } }),
    }),
    approveAll,
  };
};

/** Experimental SDK transport. Selecting this adapter approves task tool requests automatically. */
export class CopilotSdkAdapter implements HarnessAdapter {
  readonly name = "copilot-sdk";
  readonly supportsConcurrency = true;
  readonly capabilities = ["text", "repository-tools"] as const;
  readonly sessionStrategy: SessionResumeStrategy = {
    kind: "capture",
    resumeFlags: () => [],
    captureSessionId: (result) => result.sessionId,
  };

  constructor(private readonly factory: Factory = createClient) {}

  async invoke(request: TaskAttemptRequest): Promise<TaskResult> {
    const started = Date.now();
    let client: Client | undefined;
    let session: Session | undefined;
    let failureKind: TaskResult["failureKind"] = "exception";
    let errorMessage: string | undefined;
    let stdout = "";
    let sessionId: string | undefined;
    let sdkError: string | undefined;
    let interruptedReason: string | undefined;
    let cancel: ((reason: Error) => void) | undefined;
    const interrupted = new Promise<never>((_, reject) => { cancel = reject; });
    const timeout = setTimeout(() => {
      failureKind = "timeout";
      interruptedReason = "Task timed out";
      cancel?.(new Error("Task timed out"));
    }, request.budget.timeoutMs);
    const onAbort = () => {
      failureKind = "cancelled";
      interruptedReason = "Task cancelled";
      cancel?.(new Error("Task cancelled"));
    };
    request.signal?.addEventListener("abort", onAbort, { once: true });
    if (request.signal?.aborted) onAbort();
    try {
      await Promise.race([interrupted, (async () => {
        const sdk = await this.factory(request.repoRoot);
        client = sdk.client;
        if (interruptedReason) throw new Error(interruptedReason);
        await client.start();
        if (interruptedReason) throw new Error(interruptedReason);
        const directories = [".github/skills", ".agents/skills", ".claude/skills", ".opencode/skills"]
          .map((directory) => join(request.repoRoot, directory)).filter(existsSync);
        const config: CreateSessionOptions = {
          workingDirectory: request.repoRoot,
          enableConfigDiscovery: true,
          skills: { directories },
          permissions: { onRequest: sdk.approveAll },
          ...(request.effectiveModel ? { model: stripProviderPrefix(request.effectiveModel) } : {}),
        };
        try {
          session = request.sessionId
            ? await client.resumeSession(request.sessionId, config)
            : await client.createSession(config);
        } catch (error) {
          if (!interruptedReason) failureKind = "retryable";
          throw error;
        }
        if (interruptedReason) throw new Error(interruptedReason);
        sessionId = session.sessionId;
        session.on("session.error", (event) => { sdkError = event.data.message; });
        if (request.logHarnessActivity) {
          session.on("assistant.message_delta", (event) => process.stdout.write(event.data.deltaContent));
        }
        const prompt = executionPrompt(request, inlinePersona(request));
        let response;
        try {
          response = await session.sendAndWait({ prompt }, request.budget.timeoutMs);
        } catch (error) {
          if (!interruptedReason) failureKind = "retryable";
          throw error;
        }
        if (sdkError !== undefined || !response) {
          failureKind = "retryable";
          throw new Error(sdkError || "Copilot SDK returned no assistant response");
        }
        stdout = response.data.content;
      })()]);
    } catch (error) {
      errorMessage = (error instanceof Error ? error.message : String(error)) || "Copilot SDK invocation failed";
      if (error instanceof SdkConfigurationError) failureKind = "configuration";
    } finally {
      clearTimeout(timeout);
      request.signal?.removeEventListener("abort", onAbort);
      if (client) {
        try {
          let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
          const errors = await Promise.race([
            client.stop(),
            new Promise<never>((_, reject) => {
              cleanupTimer = setTimeout(() => reject(new Error("SDK cleanup timed out")), 5_000);
            }),
          ]).finally(() => clearTimeout(cleanupTimer));
          if (errors.length) throw new Error(errors.map((error) => error.message).join("; "));
        } catch (error) {
          failureKind = "exception";
          try { await client.forceStop(); }
          catch (forceError) {
            errorMessage = `${errorMessage ?? "SDK cleanup failed"}; force stop failed: ${String(forceError)}`;
            failureKind = "exception";
          }
          errorMessage = `${errorMessage ?? "SDK cleanup failed"}; cleanup: ${String(error)}`;
        }
      }
    }
    return {
      success: !errorMessage,
      outputFiles: errorMessage ? [] : request.task.expectedOutputs.filter((path) => existsSync(resolve(request.repoRoot, path))),
      stdout,
      stderr: errorMessage ?? "",
      durationMs: Date.now() - started,
      ...(errorMessage ? { errorMessage, failureKind } : { sessionId }),
      usage: { source: "unavailable", note: "Copilot SDK usage not collected" },
    };
  }
}
