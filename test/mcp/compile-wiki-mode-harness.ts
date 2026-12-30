/**
 * @file test/mcp/compile-wiki-mode-harness.ts
 * @description Shared helpers for the two `compile_wiki` mode test files: the real
 * client-over-in-memory-transport driver and the tool-envelope readers.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "../fixtures/mcp-test-env.js";

/** A Stack id that satisfies the Stack-id shape; file mode never looks one up. */
export const STACK_ID = "11111111-1111-4111-8111-111111111111";

/** The tool result shape `Client.callTool` resolves to. */
type ToolResult = Awaited<ReturnType<Client["callTool"]>>;

/** Collect the text content blocks of one tool result. */
export function textOf(result: ToolResult): string {
  const blocks = result.content as Array<{ type: string; text?: string }>;
  const parts: string[] = [];
  for (const block of blocks) {
    if (typeof block.text === "string") parts.push(block.text);
  }
  return parts.join("");
}

/** Parse the pretty-printed JSON payload out of a successful tool result. */
export function payloadOf(result: ToolResult): Record<string, unknown> {
  return JSON.parse(textOf(result)) as Record<string, unknown>;
}

/** Call `compile_wiki` through the real client with the given arguments. */
export function callCompile(client: Client, args: Record<string, unknown>): ReturnType<Client["callTool"]> {
  return client.callTool({ name: "compile_wiki", arguments: args });
}

/** Run `work` against a real client connected to a fresh server over the in-memory transport. */
export async function withCompileWikiClient<T>(root: string, run: (client: Client) => Promise<T>): Promise<T> {
  const server: McpServer = buildServer(root);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "compile-wiki-mode", version: "0" });
  await client.connect(clientTransport);
  try {
    return await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}
