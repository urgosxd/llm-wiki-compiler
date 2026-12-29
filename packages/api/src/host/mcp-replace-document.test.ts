/**
 * @file packages/api/src/host/mcp-replace-document.test.ts
 * @description The one-image MCP host wires the real wiki-corpus ports (S5, S12): a Class II
 * `replace_document` call made through the composed union server updates `wiki.source_documents`
 * and answers `wikiSource: "updated"` exactly as the HTTP PUT does, with no auto-compile.
 */
import { setToolResponse, toolCalls } from "../../../llmwiki-kg/ts/src/core/extraction-harness.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { access, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, it } from "vitest";

import { computeSha256 } from "../../../llmwiki-kg/ts/src/core/files.js";
import { saveSourceDocument } from "../../../wiki/src/dimensions/wiki/source-documents-store.js";
import { scratchProjectRoot } from "../../../../test/fixtures/host-scratch.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import { createUnionMcpServer } from "./mcp-union.js";
import { seedDocumentRow, withDatabase } from "./retraction-harness.js";

useStackEnv("mcp-replace-host");

/** The source identity the Class II document stores in `stack_documents.storage_path`. */
const IDENTITY = "text://docs/guide";
/** The seeded original bytes. */
const OLD_BODY = "the original source body\n";
/** The replacement markdown bytes. */
const NEW_BODY = "the replacement body\n\n```ts\nconst fresh = 2;\n```\n";
/** The seeded live wiki corpus body. */
const OLD_WIKI = "the old wiki body\n";
/** One entity the extraction answers for the new bytes. */
const ANSWER = { triplets: [], entities: [{ type: "role", name: "replacement" }] };
/** The fenced block the replacement declares. */
const NEW_BLOCK = "```ts\nconst fresh = 2;\n```";

/** The Stack `useStackEnv` provisioned for this case. */
function stackId(): string {
  const id = process.env["AKS_STACK_ID"];
  if (id === undefined) throw new Error("useStackEnv installed no AKS_STACK_ID");
  return id;
}

/** Fix the one database row `updateSourceDocumentContent` can see. */
async function wikiContent(): Promise<string | undefined> {
  return await withDatabase(async (db) => {
    const rows = await db.execute<{ content: string }>(sql`
      select content from wiki.source_documents
      where stack_id = ${stackId()} and source_identity = ${IDENTITY}
    `);
    return rows[0]?.content;
  });
}

/** The derived block rows the corpus update re-captures. */
async function wikiBlocks(): Promise<readonly Record<string, unknown>[]> {
  return await withDatabase(async (db) => {
    const rows = await db.execute<Record<string, unknown>>(sql`
      select source_identity, block, lang from wiki.fenced_blocks
      where stack_id = ${stackId()} order by occurrence
    `);
    return rows.map((row) => ({ ...row }));
  });
}

/** Whether a path resolved from the process cwd exists, so a stray Class II write is visible. */
async function pathExists(storagePath: string): Promise<boolean> {
  try {
    await access(resolve(process.cwd(), storagePath));
    return true;
  } catch {
    return false;
  }
}

/** Call `replace_document` through the composed union server over an in-memory transport. */
async function replaceViaUnion(
  root: string,
  args: Record<string, unknown>,
): Promise<{ readonly isError: boolean; readonly payload: Record<string, unknown> }> {
  const server = createUnionMcpServer({ root, version: "test" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "mcp-replace-host", version: "1.0.0" });
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({ name: "replace_document", arguments: args });
    const content = result.content as ReadonlyArray<{ type: string; text?: string }>;
    const text = content[0]?.text ?? "";
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(text) as Record<string, unknown>;
    } catch {
      payload = { raw: text };
    }
    return { isError: result.isError === true, payload };
  } finally {
    await client.close();
    await server.close();
  }
}

let root: string;
let documentId: string;

beforeEach(async () => {
  root = await scratchProjectRoot("mcp-replace-host-");
  documentId = await seedDocumentRow(IDENTITY, computeSha256(Buffer.from(OLD_BODY)));
  await withDatabase(async (db) => {
    await saveSourceDocument(db, stackId(), { title: "Guide", source: IDENTITY, document: OLD_WIKI });
  });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("updates wiki.source_documents and answers updated with no auto-compile", async () => {
  setToolResponse([ANSWER]);
  const answer = await replaceViaUnion(root, {
    stackId: stackId(),
    documentId,
    content: NEW_BODY,
  });
  expect(answer.isError).toBe(false);
  expect(answer.payload).toEqual({
    documentId,
    sourceHash: computeSha256(Buffer.from(NEW_BODY)),
    chunks: 1,
    retiredEdges: [],
    wikiSourceUpdated: true,
    wikiSource: "updated",
  });
  expect(await wikiContent()).toBe(NEW_BODY);
  expect(await wikiBlocks()).toMatchObject([
    { source_identity: IDENTITY, block: NEW_BLOCK, lang: "ts" },
  ]);
  expect(await pathExists(IDENTITY)).toBe(false);
  expect(toolCalls()).toBe(1);
}, 120_000);
