#!/usr/bin/env node
import { createInterface } from "node:readline";

import { handleRpc, repoRootFromArgs, type RpcResponse } from "./mcp-server.ts";

/** Stdio MCP transport: one JSON-RPC request per line, one response per line. */
function main(): void {
  const repoRoot = repoRootFromArgs(process.argv.slice(2));
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    const text = line.trim();
    if (!text) return;
    let response: RpcResponse | null;
    try {
      response = handleRpc(JSON.parse(text) as Parameters<typeof handleRpc>[0], repoRoot);
    } catch {
      response = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } };
    }
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  });
}

main();
