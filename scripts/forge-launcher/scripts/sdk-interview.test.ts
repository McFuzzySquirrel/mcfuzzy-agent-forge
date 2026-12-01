import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CopilotClient, CreateSessionOptions } from "@microsoft/copilot-sdk";
import { runSdkPrdInterview } from "./console/sdk-interview.ts";

test("SDK interview handles approval, questions and multiple conversation turns", async () => {
  const answers = ["y", "2", "use TypeScript", "/exit"];
  const output: string[] = [];
  const prompts: string[] = [];
  let config: CreateSessionOptions | undefined;
  let disconnected = false;
  const session = {
    on: () => () => {},
    disconnect: async () => { disconnected = true; },
    sendAndWait: async ({ prompt }: { prompt: string }) => {
      prompts.push(prompt);
      if (prompts.length === 1) {
        assert.ok(config?.permissions?.onRequest);
        assert.ok(config.interaction?.onUserInputRequest);
        const approved = await config.permissions.onRequest(
          { kind: "shell", commands: ["pwd"] } as never, { sessionId: "s" },
        );
        assert.deepEqual(approved, { kind: "approve-once", approvedInteractively: true });
        const answer = await config.interaction.onUserInputRequest(
          { question: "Which?", choices: ["A", "B"], allowFreeform: false }, { sessionId: "s" },
        );
        assert.deepEqual(answer, { answer: "B", wasFreeform: false });
      }
      return { data: { content: "Question from assistant" } };
    },
  };
  const client = {
    createSession: async (value: CreateSessionOptions) => { config = value; return session; },
  } as unknown as Pick<CopilotClient, "createSession">;
  await runSdkPrdInterview(client, "/project", ["/project/.github/skills"], {
    ask: async () => answers.shift() ?? "",
    write: (text) => output.push(text),
  });
  assert.equal(config?.workingDirectory, "/project");
  assert.match(prompts[0]!, /forge-build-prd/);
  assert.equal(prompts[1], "use TypeScript");
  assert.ok(output.some((text) => text.includes("Question from assistant")));
  assert.equal(disconnected, true);
});

test("SDK interview rejects denied permissions and disconnects on errors", async () => {
  let disconnected = false;
  const client = {
    createSession: async (config: CreateSessionOptions) => ({
      on: () => () => {},
      disconnect: async () => { disconnected = true; },
      sendAndWait: async () => {
        const result = await config.permissions!.onRequest!({ kind: "shell" } as never, { sessionId: "s" });
        assert.deepEqual(result, { kind: "reject" });
        throw new Error("model unavailable");
      },
    }),
  } as unknown as Pick<CopilotClient, "createSession">;
  await assert.rejects(runSdkPrdInterview(client, "/project", [], {
    ask: async () => "n",
    write: () => {},
  }), /model unavailable/);
  assert.equal(disconnected, true);
});

test("SDK interview handles a real runtime question and permission using a local model", {
  skip: !((Number(process.versions.node.split(".")[0]) === 20 && Number(process.versions.node.split(".")[1]) >= 19)
    || (Number(process.versions.node.split(".")[0]) === 22 && Number(process.versions.node.split(".")[1]) >= 12)
    || Number(process.versions.node.split(".")[0]) > 22),
}, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "forge-sdk-interview-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let requests = 0;
  const server = createServer((incoming, response) => {
    let body = "";
    incoming.on("data", (chunk: Buffer) => { body += chunk.toString(); });
    incoming.on("end", () => {
      const { stream } = JSON.parse(body) as { stream?: boolean };
      requests++;
      const tool = requests === 1
        ? { name: "ask_user", arguments: JSON.stringify({ question: "What should the project do?" }) }
        : requests === 2 ? { name: "create", arguments: JSON.stringify({ path: join(root, "brief.txt"), file_text: "Track ideas" }) } : undefined;
      const toolCall = tool ? { id: `fixture-${requests}`, type: "function", function: tool } : undefined;
      const content = "Brief drafted.";
      if (stream) {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "test", choices: [{ index: 0, delta: toolCall ? { role: "assistant", tool_calls: [{ index: 0, ...toolCall }] } : { role: "assistant", content }, finish_reason: null }] })}\n\n`);
        response.end(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "test", choices: [{ index: 0, delta: {}, finish_reason: toolCall ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
      } else {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "fixture", object: "chat.completion", created: 1, model: "test", choices: [{ index: 0, message: toolCall ? { role: "assistant", content: null, tool_calls: [toolCall] } : { role: "assistant", content }, finish_reason: toolCall ? "tool_calls" : "stop" }] }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const sdk = await import("@microsoft/copilot-sdk");
  const client = new sdk.CopilotClient({
    mode: "coding-agent",
    github: { useLoggedInUser: false },
    runtime: sdk.RuntimeConnection.forSpawnedStdio({ workingDirectory: root, baseDirectory: join(root, ".copilot-test") }),
  });
  const answers = ["Track ideas", "y", "/exit"];
  const prompts: string[] = [];
  try {
    await client.start();
    await runSdkPrdInterview({
      createSession: (config) => client.createSession({
        ...config, model: "test", github: { capi: { enabled: false } },
        inference: { defaultProvider: "local", providers: [{ name: "local", type: "openai", baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: "fixture" }] },
      }),
    }, root, [], {
      ask: async (question) => { prompts.push(question); return answers.shift() ?? "/exit"; },
      write: () => {},
    });
    assert.equal(readFileSync(join(root, "brief.txt"), "utf8"), "Track ideas");
    assert.ok(prompts.some((prompt) => prompt.includes("What should the project do?")));
    assert.ok(prompts.some((prompt) => prompt.includes("Approve this request")));
    assert.ok(requests >= 3);
  } finally {
    const errors = await client.stop();
    assert.deepEqual(errors, []);
  }
});
