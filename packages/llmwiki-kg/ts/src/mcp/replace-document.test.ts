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
 * rows stayed stale. So every case runs the real SDK client against the real server and reads the
 * post-state back out of Postgres and the file on disk.
 *
 * ## Why the provider is stubbed
 *
 * The shared core this tool reuses embeds and extracts, so the shared fetch stub answers both
 * provider calls. No vendor is reached and the answer each case queues is the whole of what the
 * model "said" about the replacement bytes.
 */
import { expect, it } from "vitest";

import { setToolResponse, toolCalls, embeddingCalls } from "../core/extraction-harness.js";
import { computeSha256 } from "../core/files.js";
import { composeSectionChunks } from "../core/section-chunking.js";
import {
  expectReplacedBody,
  expectSingleChunk,
  replaceOnce,
  uploadDocument,
  useReplaceApp,
  type ReplaceAnswer,
  type UploadedDocument,
} from "./replace-document-harness.js";
import {
  documentRow,
  fileHash,
  retirementEvents,
  seedGraph,
  snapshot,
} from "../routes/documents/replace-harness.js";
import { database, skipReason, useDomainPrefix } from "../routes/documents-harness.js";

useDomainPrefix("mcp-replace");

/** The replacement content every accepted case sends. */
const NEW_BODY = "the replacement body\n";

/** The original content every fixture upload stores. */
const ORIGINAL_BODY = "the original body\n";

/** One entity the extraction answers for the new bytes. */
const ANSWER = { triplets: [], entities: [{ type: "role", name: "replacement" }] };

/** The fixture app's getter, bound to the app lifecycle hooks. */
const app = useReplaceApp();

/** A Stack with one document uploaded through the real route. */
async function uploaded(filename = "notes.txt", body = ORIGINAL_BODY): Promise<UploadedDocument> {
  return await uploadDocument(app(), "mcp-replace", filename, body);
}

/** One fixture Stack holding a sole-attribution edge, ready to be retired by a replacement. */
async function graphWorld(): Promise<UploadedDocument> {
  const target = await uploaded();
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

/** Assert the sole retirement event carries the expected reason and actor verbatim. */
async function expectRetirementAct(stackId: string, reason: string, actor: string): Promise<void> {
  const retired = await edgeRetirements(stackId);
  expect(retired).toHaveLength(1);
  expect(retired[0]?.payload).toMatchObject({ reason, actor });
}

/** A connected call whose answer the acceptance helper can inspect. */
async function replaceTarget(
  target: UploadedDocument,
  extra: Record<string, unknown> = {},
): Promise<ReplaceAnswer> {
  return await replaceOnce(
    { database: database() },
    { stackId: target.stackId, documentId: target.id, content: NEW_BODY, ...extra },
  );
}

/** The exact stored chunk text of the replacement body under one filename title. */
function replacementChunk(title: string): string {
  const chunks = composeSectionChunks(NEW_BODY, { title });
  expect(chunks).toHaveLength(1);
  return chunks[0] ?? "";
}

it.skipIf(skipReason !== false)("S1/S2/S10: replaces a Class I document and answers the full PUT shape", async () => {
  const target = await uploaded();
  setToolResponse([ANSWER]);
  const answer = await replaceTarget(target, { filename: "notes.txt" });
  expectReplacedBody(answer, {
    documentId: target.id,
    sourceHash: computeSha256(Buffer.from(NEW_BODY)),
    chunks: 1,
    retiredEdges: [],
    wikiSourceUpdated: false,
    wikiSource: "not_linked",
  });
  await expectSingleChunk(
    target.stackId,
    target.id,
    replacementChunk("notes.txt"),
  );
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
  const target = await uploaded("guide.markdown", ORIGINAL_BODY);
  setToolResponse([ANSWER]);
  const answer = await replaceTarget(target);
  expect(answer.isError).toBe(false);
  expect(answer.payload["sourceHash"]).toBe(computeSha256(Buffer.from(NEW_BODY)));
  expect(answer.payload["chunks"]).toBe(1);
  await expectSingleChunk(
    target.stackId,
    target.id,
    replacementChunk("guide.markdown"),
  );
});

it.skipIf(skipReason !== false)("S1: a supplied filename is extension-classified and normalised like HTTP", async () => {
  const target = await uploaded("notes.txt", ORIGINAL_BODY);
  setToolResponse([ANSWER]);
  const answer = await replaceTarget(target, { filename: "UPPER.TXT" });
  expect(answer.isError).toBe(false);
  expect(answer.payload["wikiSource"]).toBe("not_linked");
  await expectSingleChunk(
    target.stackId,
    target.id,
    replacementChunk("notes.txt"),
  );
});

it.skipIf(skipReason !== false)("S2: identical content is a no-op with wikiSource unchanged and no provider call", async () => {
  const target = await uploaded("notes.txt", ORIGINAL_BODY);
  const before = await snapshot(target.stackId, target.id, target.storagePath);
  const answer = await replaceOnce(
    { database: database() },
    { stackId: target.stackId, documentId: target.id, content: ORIGINAL_BODY, filename: "notes.txt" },
  );
  expectReplacedBody(answer, {
    documentId: target.id,
    sourceHash: computeSha256(Buffer.from(ORIGINAL_BODY)),
    chunks: 0,
    retiredEdges: [],
    wikiSourceUpdated: false,
    wikiSource: "unchanged",
  });
  expect(embeddingCalls()).toBe(0);
  expect(toolCalls()).toBe(0);
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
});

it.skipIf(skipReason !== false)("S1: omitted reason and actor use the route defaults in the retirement events", async () => {
  const target = await graphWorld();
  setToolResponse([{ triplets: [], entities: [] }]);
  const answer = await replaceTarget(target, { filename: "notes.txt" });
  expect(answer.isError).toBe(false);
  expect(answer.payload["retiredEdges"]).toEqual([
    { from: "alpha", to: "beta", type: "CAUSES", polarity: null, modality: null },
  ]);
  await expectRetirementAct(target.stackId, "source_replaced", "documents-api");
});

it.skipIf(skipReason !== false)("S1: supplied reason and actor override the route defaults verbatim", async () => {
  const target = await graphWorld();
  setToolResponse([{ triplets: [], entities: [] }]);
  const answer = await replaceTarget(target, {
    filename: "notes.txt",
    reason: "manual correction",
    actor: "ana@example.test",
  });
  expect(answer.isError).toBe(false);
  expect(answer.payload["retiredEdges"]).toHaveLength(1);
  await expectRetirementAct(target.stackId, "manual correction", "ana@example.test");
});
