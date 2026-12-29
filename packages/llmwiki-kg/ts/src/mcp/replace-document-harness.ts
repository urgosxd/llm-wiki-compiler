/**
 * @file packages/llmwiki-kg/ts/src/mcp/replace-document-harness.ts
 * @description Shared scaffolding for the `replace_document` MCP suites: the fixture-app lifecycle,
 * the protocol call + decode helper, the shared-stack upload and the response/body assertions.
 *
 * ## Why this module exists
 *
 * Three behavior suites drive the same real protocol and the same real database. Carrying a copy of
 * the connect/call/decode protocol and the app lifecycle in each one made the suite a duplication
 * clone group against itself, and a third copy of one fixture drifts the first time a teardown
 * changes. One module owns the scaffolding; each suite keeps only its own cases and pins.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Express } from "express";
import { afterEach, beforeEach, expect } from "vitest";

import { connectMcpClient, textOf } from "../mcp-harness.js";
import { insertStack, uniqueDomain } from "../routes/documents-harness.js";
import type { Database } from "../db.js";
import {
  chunkRows,
  cleanReplaceSuite,
  freshReplaceApp,
  uploadVia,
} from "../routes/documents/replace-harness.js";
import type { McpDependencies } from "./handlers.js";

/** One decoded tool answer from the protocol. */
export interface ReplaceAnswer {
  readonly isError: boolean;
  readonly payload: Record<string, unknown>;
  readonly text: string;
}

/** One uploaded Class I document: the Stack, its id and its stored path. */
export interface UploadedDocument {
  readonly stackId: string;
  readonly id: string;
  readonly storagePath: string;
}

/** The complete DocumentReplaceResponse key order S10 fixes. */
const REPLACE_RESPONSE_KEYS = [
  "documentId",
  "sourceHash",
  "chunks",
  "retiredEdges",
  "wikiSourceUpdated",
  "wikiSource",
] as const;

/** The live fixture app of this test file, set by {@link useReplaceApp}'s hooks. */
let currentApp: Express | undefined;

/**
 * Register the fixture app's `beforeEach`/`afterEach` and answer a getter for the live app.
 *
 * @returns A getter that fails loudly when a case reads it outside the registered lifecycle.
 */
export function useReplaceApp(): () => Express {
  beforeEach(async () => {
    currentApp = await freshReplaceApp();
  });
  afterEach(async () => {
    await cleanReplaceSuite();
    currentApp = undefined;
  });
  return () => {
    if (currentApp === undefined) throw new Error("replace app was not booted");
    return currentApp;
  };
}

/**
 * Upload one Class I document through the real route in a fresh fixture Stack.
 *
 * @param app - The fixture app.
 * @param domainPrefix - This suite's domain prefix, so cleanup cannot touch a neighbour.
 * @param filename - The stored filename, whose extension selects the document's class rule.
 * @param body - The original bytes the upload stores.
 * @returns The Stack id, document id and storage path.
 */
export async function uploadDocument(
  app: Express,
  domainPrefix: string,
  filename: string,
  body: string,
): Promise<UploadedDocument> {
  const stackId = await insertStack(uniqueDomain(domainPrefix));
  const up = await uploadVia(app, stackId, body, filename);
  return { stackId, ...up };
}

/** Decode the single text block of one tool result as JSON, keeping raw text on malformed replies. */
function decodeAnswer(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { raw: text };
  }
}

/**
 * Call `replace_document` through a connected client and decode its single text block.
 *
 * @param client - A connected MCP client.
 * @param args - The tool arguments.
 * @returns The error flag, the decoded payload and the raw text.
 */
export async function callReplace(
  client: Client,
  args: Record<string, unknown>,
): Promise<ReplaceAnswer> {
  const result = await client.callTool({ name: "replace_document", arguments: args });
  const text = textOf(result);
  return { isError: result.isError === true, payload: decodeAnswer(text), text };
}

/**
 * Call `replace_document` on a fresh in-memory server bound to `deps`, closing both ends.
 *
 * @param deps - The dependencies the server's tools run with.
 * @param args - The tool arguments.
 * @param clientName - The client name announced in `initialize`.
 * @returns The decoded answer.
 */
export async function replaceOnce(
  deps: McpDependencies,
  args: Record<string, unknown>,
  clientName = "mcp-replace",
): Promise<ReplaceAnswer> {
  const mcp = await connectMcpClient(deps, clientName);
  try {
    return await callReplace(mcp.client, args);
  } finally {
    await mcp.close();
  }
}

/**
 * Assert one accepted answer carries the full `DocumentReplaceResponse` body in its key order.
 *
 * @param answer - The decoded tool answer.
 * @param expected - The exact body the act must answer with.
 */
export function expectReplacedBody(
  answer: ReplaceAnswer,
  expected: Record<string, unknown>,
): void {
  expect(answer.isError).toBe(false);
  expect(Object.keys(answer.payload)).toEqual([...REPLACE_RESPONSE_KEYS]);
  expect(answer.payload).toEqual(expected);
}

/**
 * Assert one document stores exactly one chunk with the expected content.
 *
 * @param stackId - The Stack owning the document.
 * @param documentId - The replaced document id.
 * @param content - The exact stored chunk text.
 */
export async function expectSingleChunk(
  stackId: string,
  documentId: string,
  content: string,
): Promise<void> {
  expect(await chunkRows(stackId, documentId)).toEqual([{ chunk_index: 0, content }]);
}

/**
 * A database handle whose `execute` throws, proving a refused call never queries.
 *
 * @returns The throwing handle.
 */
export function untouchedDatabase(): Database {
  return {
    execute: () => {
      throw new Error("database must not be read for a refused call");
    },
  } as unknown as Database;
}
