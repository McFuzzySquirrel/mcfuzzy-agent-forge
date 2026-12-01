import type { CopilotClient } from "@microsoft/copilot-sdk";

export async function runSdkPrdInterview(
  client: Pick<CopilotClient, "createSession">,
  repoRoot: string,
  directories: string[],
  io: { ask(question: string): Promise<string>; write(text: string): void },
): Promise<void> {
  const session = await client.createSession({
    workingDirectory: repoRoot,
    enableConfigDiscovery: true,
    skills: { directories },
    events: { streaming: true },
    permissions: {
      onRequest: async (request) => {
        io.write(`\nPermission requested:\n${JSON.stringify(request, null, 2)}\n`);
        const answer = await io.ask("Approve this request once? [y/N] ");
        return /^y(?:es)?$/i.test(answer.trim())
          ? { kind: "approve-once", approvedInteractively: true }
          : { kind: "reject" };
      },
    },
    interaction: {
      onUserInputRequest: async (request) => {
        const choices = request.choices ?? [];
        if (request.allowFreeform === false && choices.length === 0) throw new Error("SDK requested a choice without providing any choices.");
        for (;;) {
          const answer = await io.ask(`\n${request.question}${choices.length ? `\n${choices.map((choice, index) => `${index + 1}. ${choice}`).join("\n")}` : ""}\n> `);
          const selected = choices[Number(answer.trim()) - 1];
          if (selected !== undefined) return { answer: selected, wasFreeform: false };
          if (request.allowFreeform !== false) return { answer, wasFreeform: true };
          io.write("Choose one of the listed numbers.\n");
        }
      },
    },
  });
  try {
    let streamed = false;
    let errorMessage: string | undefined;
    session.on("assistant.message_delta", (event) => {
      streamed = true;
      io.write(event.data.deltaContent);
    });
    session.on("session.error", (event) => { errorMessage = event.data.message; });
    io.write("Experimental Copilot SDK PRD interview. Tool requests require your approval. Type /exit to end.\n");
    let prompt = "Use the forge-build-prd skill. Read docs/IDEA.md and any docs/requirements-source.md when present; otherwise inspect the existing repository. Interview me in rounds and wait for my answers. After my review, author docs/PRD.md and docs/features/*.md, validate the PRD, and commit if approved. Do not generate the team or start a build.";
    for (;;) {
      streamed = false;
      errorMessage = undefined;
      const response = await session.sendAndWait({ prompt }, 24 * 60 * 60 * 1000);
      if (errorMessage !== undefined) throw new Error(errorMessage || "Copilot SDK reported a session error.");
      if (!response) throw new Error("Copilot SDK returned no assistant response.");
      if (!streamed) io.write(response.data.content);
      for (;;) {
        prompt = await io.ask("\n\n> ");
        if (prompt.trim() === "/exit") return;
        if (prompt.trim()) break;
        io.write("Enter a response or /exit.\n");
      }
    }
  } finally {
    await session.disconnect();
  }
}
