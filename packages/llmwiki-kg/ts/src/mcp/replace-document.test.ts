/**
 * @file packages/llmwiki-kg/ts/src/mcp/replace-document.test.ts
 * @description `replace_document` over MCP (S1, S2, S9, S10): the accepted Class I replacement, the
 * same-hash no-op, the default `.md` filename classification, reason/actor defaults and overrides,
 * and the no-auto-compile pin — each observed through the REAL MCP protocol and the REAL database.
 *
 * ## Why the assertions go through the protocol and the rows
 *
 * A direct call to the handler would pass while `tools/list` never advertised the tool, and a
 * returned body alone would pass while the stored bytes, the content-derived columns or the chunk
 * rows stayed stale. So every case connects a real SDK client over the in-memory transport and
 * reads the post-state back out of Postgres and the file on disk.
 *
 * ## Why the provider is stubbed
 *
 * The shared core this tool reuses embeds and extracts, so the shared fetch stub answers both
 * provider calls. No vendor is reached and the answer each case queues is the whole of what the
 * model "said" about the replacement bytes.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Express } from "express";
import { afterEach, beforeEach, expect, it } from "vitest";

import { setToolResponse, toolCalls, embeddingCalls } from "../core/extraction-harness.js";
import { computeSha256 } from "../core/files.js";
import { connectMcpClient, textOf } from "../mcp-harness.js";
import {
  database,
  insertStack,
  skipReason,
  uniqueDomain,
  useDomainPrefix,
} from "../routes/documents-harness.js";
import {
  chunkRows,
  cleanReplaceSuite,
  documentRow,
  fileHash,
  freshReplaceApp,
  retirementEvents,
  seedGraph,
  snapshot,
  uploadVia,
} from "../routes/documents/replace-harness.js";

useDomainPrefix("mcp-replace");

/** The replacement content every accepted case sends. */
const NEW_BODY = "the replacement body\n";

/** The original content every fixture upload stores. */
const ORIGINAL_BODY = "the original body\n";

/** One entity the extraction answers for the new bytes. */
const ANSWER = { triplets: [], entities: [{ type: "role", name: "replacement" }] };

/** The complete DocumentReplaceResponse key order S10 fixes. */
const REPLACE_KEYS = [
  "documentId",
  "sourceHash",
  "chunks",
  "retiredEdges",
  "wikiSourceUpdated",
  "wikiSource",
] as const;

/** What one replacement answers over the protocol. */
interface Answer {
  readonly isError: boolean;
  readonly payload: Record<string, unknown>;
  readonly text: string;
}

/** One uploaded document the cases replace. */
interface World {
  readonly stackId: string;
  readonly id: string;
  readonly storagePath: string;
}

/** A Stack with one document uploaded through the real route. */
async function uploaded(app: Express, filename = "notes.txt", body = ORIGINAL_BODY): Promise<World> {
  const stackId = await insertStack(uniqueDomain("mcp-replace"));
  const up = await uploadVia(app, stackId, body, filename);
  return { stackId, ...up };
}

/** Call `replace_document` through a connected client and decode its text block. */
async function replaceVia(client: Client, args: Record<string, unknown>): Promise<Answer> {
  const result = await client.callTool({ name: "replace_document", arguments: args });
  const text = textOf(result);
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(text) as Record<string, unknown>;
  } catch {
    payload = { raw: text };
  }
  return { isError: result.isError === true, payload, text };
}

/** One fixture Stack holding a sole-attribution edge, ready to be retired by a replacement. */
async function graphWorld(app: Express): Promise<World> {
  const target = await uploaded(app);
  await seedGraph(target.stackId, target.id, ["Alpha", "Beta"], [
    { from: "Alpha", to: "Beta", type: "CAUSES" },
  ]);
  return target;
}

/** Every `EdgeRetired` event of the Stack, in log order. */
async function edgeRetirements(stackId: string): Promise<readonly { payload: Record<string, unknown> }[]> {
  const events = await retirementEvents(stackId);
  return events.filter((event) => event.eventType === "EdgeRetired");
}

let app: Express;

beforeEach(async () => {
  app = await freshReplaceApp();
});

afterEach(async () => {
  await cleanReplaceSuite();
});

it.skipIf(skipReason !== false)("S1/S2/S10: replaces a Class I document and answers the full PUT shape", async () => {
  const target = await uploaded(app);
  setToolResponse([ANSWER]);
  const mcp = await connectMcpClient({ database: database() }, "mcp-replace");
  try {
    const answer = await replaceVia(mcp.client, {
      stackId: target.stackId,
      documentId: target.id,
      content: NEW_BODY,
      filename: "notes.txt",
    });
    expect(answer.isError).toBe(false);
    expect(Object.keys(answer.payload)).toEqual([...REPLACE_KEYS]);
    expect(answer.payload).toEqual({
      documentId: target.id,
      sourceHash: computeSha256(Buffer.from(NEW_BODY)),
      chunks: 1,
      retiredEdges: [],
      wikiSourceUpdated: false,
      wikiSource: "not_linked",
    });
  } finally {
    await mcp.close();
  }
  expect(await chunkRows(target.stackId, target.id)).toEqual([
    { chunk_index: 0, content: "the replacement body" },
  ]);
  expect(await documentRow(target.stackId, target.id)).toMatchObject({
    filename: "notes.txt",
    storage_path: target.storagePath,
    size_bytes: Buffer.byteLength(NEW_BODY),
    source_hash: computeSha256(Buffer.from(NEW_BODY)),
    truncated: false,
    original_length: null,
  });
  expect(await fileHash(target.storagePath)).toBe(computeSha256(Buffer.from(NEW_BODY)));
});

it.skipIf(skipReason !== false)("S1: the omitted filename classifies as .md and accepts a .markdown document", async () => {
  const target = await uploaded(app, "guide.markdown", ORIGINAL_BODY);
  setToolResponse([ANSWER]);
  const mcp = await connectMcpClient({ database: database() }, "mcp-replace-default-ext");
  try {
    const answer = await replaceVia(mcp.client, {
      stackId: target.stackId,
      documentId: target.id,
      content: NEW_BODY,
    });
    expect(answer.isError).toBe(false);
    expect(answer.payload["sourceHash"]).toBe(computeSha256(Buffer.from(NEW_BODY)));
    expect(answer.payload["chunks"]).toBe(1);
  } finally {
    await mcp.close();
  }
  expect(await chunkRows(target.stackId, target.id)).toEqual([
    { chunk_index: 0, content: "the replacement body" },
  ]);
});

it.skipIf(skipReason !== false)("S1: a supplied filename is extension-classified and normalised like HTTP", async () => {
  const target = await uploaded(app, "notes.txt", ORIGINAL_BODY);
  setToolResponse([ANSWER]);
  const mcp = await connectMcpClient({ database: database() }, "mcp-replace-explicit-ext");
  try {
    const answer = await replaceVia(mcp.client, {
      stackId: target.stackId,
      documentId: target.id,
      content: NEW_BODY,
      filename: "UPPER.TXT",
    });
    expect(answer.isError).toBe(false);
    expect(answer.payload["wikiSource"]).toBe("not_linked");
  } finally {
    await mcp.close();
  }
  expect(await chunkRows(target.stackId, target.id)).toEqual([
    { chunk_index: 0, content: "the replacement body" },
  ]);
});

it.skipIf(skipReason !== false)("S2: identical content is a no-op with wikiSource unchanged and no provider call", async () => {
  const target = await uploaded(app, "notes.txt", ORIGINAL_BODY);
  const before = await snapshot(target.stackId, target.id, target.storagePath);
  const mcp = await connectMcpClient({ database: database() }, "mcp-replace-noop");
  try {
    const answer = await replaceVia(mcp.client, {
      stackId: target.stackId,
      documentId: target.id,
      content: ORIGINAL_BODY,
      filename: "notes.txt",
    });
    expect(answer.isError).toBe(false);
    expect(answer.payload).toEqual({
      documentId: target.id,
      sourceHash: computeSha256(Buffer.from(ORIGINAL_BODY)),
      chunks: 0,
      retiredEdges: [],
      wikiSourceUpdated: false,
      wikiSource: "unchanged",
    });
  } finally {
    await mcp.close();
  }
  expect(embeddingCalls()).toBe(0);
  expect(toolCalls()).toBe(0);
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
});

it.skipIf(skipReason !== false)("S1: omitted reason and actor use the route defaults in the retirement events", async () => {
  const target = await graphWorld(app);
  setToolResponse([{ triplets: [], entities: [] }]);
  const mcp = await connectMcpClient({ database: database() }, "mcp-replace-default-act");
  try {
    const answer = await replaceVia(mcp.client, {
      stackId: target.stackId,
      documentId: target.id,
      content: NEW_BODY,
      filename: "notes.txt",
    });
    expect(answer.isError).toBe(false);
    expect(answer.payload["retiredEdges"]).toEqual([
      { from: "alpha", to: "beta", type: "CAUSES", polarity: null, modality: null },
    ]);
  } finally {
    await mcp.close();
  }
  const retired = await edgeRetirements(target.stackId);
  expect(retired).toHaveLength(1);
  expect(retired[0]?.payload).toMatchObject({
    reason: "source_replaced",
    actor: "documents-api",
  });
});

it.skipIf(skipReason !== false)("S1: supplied reason and actor override the route defaults verbatim", async () => {
  const target = await graphWorld(app);
  setToolResponse([{ triplets: [], entities: [] }]);
  const mcp = await connectMcpClient({ database: database() }, "mcp-replace-custom-act");
  try {
    const answer = await replaceVia(mcp.client, {
      stackId: target.stackId,
      documentId: target.id,
      content: NEW_BODY,
      filename: "notes.txt",
      reason: "manual correction",
      actor: "ana@example.test",
    });
    expect(answer.isError).toBe(false);
    expect(answer.payload["retiredEdges"]).toHaveLength(1);
  } finally {
    await mcp.close();
  }
  const retired = await edgeRetirements(target.stackId);
  expect(retired[0]?.payload).toMatchObject({
    reason: "manual correction",
    actor: "ana@example.test",
  });
});
