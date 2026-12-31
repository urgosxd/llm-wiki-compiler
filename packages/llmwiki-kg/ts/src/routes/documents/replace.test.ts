/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace.test.ts
 * @description `PUT /stacks/:stackId/documents/:documentId` (S2, S3): the accepted replacement, the
 * same-hash no-op, and every refusal — each refusal measured against a snapshot of the stored bytes,
 * the `stack_documents` row, the chunks, the projection and the log.
 *
 * ## Why the snapshots, not counts
 *
 * S2 says every refusal leaves all five unchanged. A rewritten row and an untouched row have the
 * same count, so the comparison is over the rows themselves plus the SHA-256 of the file at
 * `storage_path`; `replace-harness.ts` builds that snapshot once for every case.
 *
 * ## Why the provider is stubbed
 *
 * The replacement re-declares the new content's graph, so it extracts: the shared fetch stub answers
 * the embeddings and the extraction tool call. No vendor is reached, and the answer each case queues
 * is the whole of what the model "said" about the new bytes.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { sql } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";
import { afterEach, beforeEach, expect, it } from "vitest";

import { MAX_UPLOAD_BYTES, computeSha256 } from "../../core/files.js";
import { setToolResponse } from "../../core/extraction-harness.js";
import { composeSectionChunks } from "../../core/section-chunking.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  database,
  insertStack,
  skipReason,
  uniqueDomain,
  useDomainPrefix,
} from "../documents-harness.js";
import {
  chunkRows,
  cleanReplaceSuite,
  documentRow,
  fileHash,
  freshReplaceApp,
  putFile,
  replaceUrl,
  snapshot,
  uploadVia,
} from "./replace-harness.js";

useDomainPrefix("replace");

/** The replacement bytes every accepted case sends. */
const NEW_BODY = "the replacement body\n";

/** One entity the extraction answers for the new bytes, so a node is declared. */
const ANSWER = { triplets: [], entities: [{ type: "role", name: "replacement" }] };

/** The response key order S2 fixes. */
const REPLACE_KEYS = [
  "documentId",
  "sourceHash",
  "chunks",
  "retiredEdges",
  "wikiSourceUpdated",
  "wikiSource",
] as const;

/** A Stack with one uploaded `.txt` document: the world every case mutates or refuses. */
async function world(app: Express): Promise<{
  readonly stackId: string;
  readonly id: string;
  readonly storagePath: string;
}> {
  const stackId = await insertStack(uniqueDomain("replace"));
  const uploaded = await uploadVia(app, stackId, "the original body\n", "notes.txt");
  return { stackId, ...uploaded };
}

/** The bytes at `storage_path`, as text. */
async function storedText(storagePath: string): Promise<string> {
  return (await readFile(resolve(process.cwd(), storagePath))).toString("utf8");
}

/** Asserts a refusal body and that the whole stored world is byte-for-byte unchanged. */
async function expectRefused(
  app: Express,
  world: { stackId: string; id: string; storagePath: string },
  body: string | Buffer,
  filename: string,
  status: number,
  expected: Record<string, unknown>,
): Promise<void> {
  const before = await snapshot(world.stackId, world.id, world.storagePath);
  const response = await putFile(app, world.stackId, world.id, body, filename);
  expect(response.status).toBe(status);
  expect(response.body).toEqual(expected);
  expect(await snapshot(world.stackId, world.id, world.storagePath)).toEqual(before);
}

/** A Stack with one document whose stored bytes are the long, multi-chunk body. */
async function multiChunkWorld(app: Express): Promise<{
  readonly stackId: string;
  readonly id: string;
  readonly storagePath: string;
}> {
  const stackId = await insertStack(uniqueDomain("replace-chunks"));
  const uploaded = await uploadVia(app, stackId, "seed\n", "long.txt");
  const long = "Alpha relates to Beta. ".repeat(700);
  const first = await putFile(app, stackId, uploaded.id, long, "long.txt");
  expect(first.status).toBe(200);
  expect(first.body["chunks"]).toBeGreaterThan(1);
  return { stackId, ...uploaded };
}

let app: Express;

beforeEach(async () => {
  app = await freshReplaceApp();
});

afterEach(async () => {
  await cleanReplaceSuite();
});

it.skipIf(skipReason !== false)("answers 200 and rewrites bytes and content-derived columns", async () => {
  const target = await world(app);
  setToolResponse([ANSWER]);
  const response = await putFile(app, target.stackId, target.id, NEW_BODY, "notes.txt");

  expect(response.status).toBe(200);
  expect(Object.keys(response.body)).toEqual([...REPLACE_KEYS]);
  expect(response.body).toEqual({
    documentId: target.id,
    sourceHash: computeSha256(Buffer.from(NEW_BODY)),
    chunks: 1,
    retiredEdges: [],
    wikiSourceUpdated: false,
    wikiSource: "not_linked",
  });
  expect(await storedText(target.storagePath)).toBe(NEW_BODY);
  expect(await documentRow(target.stackId, target.id)).toMatchObject({
    id: target.id,
    filename: "notes.txt",
    storage_path: target.storagePath,
    size_bytes: Buffer.byteLength(NEW_BODY),
    content_type: "text/plain",
    source_hash: computeSha256(Buffer.from(NEW_BODY)),
    truncated: false,
    original_length: null,
  });
  const chunks = composeSectionChunks(NEW_BODY, { title: "notes.txt" });
  expect(chunks).toHaveLength(1);
  expect(await chunkRows(target.stackId, target.id)).toEqual([
    { chunk_index: 0, content: chunks[0] ?? "" },
  ]);
});

it.skipIf(skipReason !== false)("keeps the document id, filename and storage path", async () => {
  const target = await world(app);
  const before = await documentRow(target.stackId, target.id);
  setToolResponse([ANSWER]);
  await putFile(app, target.stackId, target.id, NEW_BODY, "notes.txt").expect(200);
  const after = await documentRow(target.stackId, target.id);
  expect(after?.["id"]).toBe(before?.["id"]);
  expect(after?.["filename"]).toBe(before?.["filename"]);
  expect(after?.["storage_path"]).toBe(before?.["storage_path"]);
});

it.skipIf(skipReason !== false)("a repeat of the same replacement is a 200 no-op", async () => {
  const target = await world(app);
  setToolResponse([ANSWER]);
  const first = await putFile(app, target.stackId, target.id, NEW_BODY, "notes.txt");
  expect(first.status).toBe(200);
  const before = await snapshot(target.stackId, target.id, target.storagePath);

  const second = await putFile(app, target.stackId, target.id, NEW_BODY, "notes.txt");

  expect(second.status).toBe(200);
  expect(second.body).toEqual({ ...first.body, wikiSource: "unchanged" });
  expect(second.body["retiredEdges"]).toEqual([]);
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
});

it.skipIf(skipReason !== false)("refuses an unknown Stack with 404 stack_not_found", async () => {
  const target = await world(app);
  const unknown = randomUUID();
  const before = await snapshot(target.stackId, target.id, target.storagePath);

  const response = await putFile(app, unknown, target.id, NEW_BODY, "notes.txt");

  expect(response.status).toBe(404);
  expect(response.body).toEqual({
    detail: `Stack ${unknown} not found`,
    code: "stack_not_found",
  });
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
});

it.skipIf(skipReason !== false)("refuses a missing document with 404 document_not_found", async () => {
  const target = await world(app);
  const missing = randomUUID();
  const before = await snapshot(target.stackId, target.id, target.storagePath);
  const response = await putFile(app, target.stackId, missing, NEW_BODY, "notes.txt");
  expect(response.status).toBe(404);
  expect(response.body).toEqual({
    detail: `Document ${missing} not found in Stack ${target.stackId}`,
    code: "document_not_found",
  });
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
});

it.skipIf(skipReason !== false)("refuses a document that belongs to ANOTHER Stack", async () => {
  const target = await world(app);
  const otherStack = await insertStack(uniqueDomain("replace-other"));
  const before = await snapshot(target.stackId, target.id, target.storagePath);
  const response = await putFile(app, otherStack, target.id, NEW_BODY, "notes.txt");
  expect(response.status).toBe(404);
  expect(response.body["code"]).toBe("document_not_found");
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
});

it.skipIf(skipReason !== false)("refuses a FORGOTTEN document with 404 document_not_found", async () => {
  const target = await world(app);
  await request(app)
    .delete(`/stacks/${target.stackId}/documents/${target.id}`)
    .expect(204);
  const before = await documentRow(target.stackId, target.id);

  const response = await putFile(app, target.stackId, target.id, NEW_BODY, "notes.txt");

  expect(response.status).toBe(404);
  expect(response.body).toEqual({
    detail: `Document ${target.id} not found in Stack ${target.stackId}`,
    code: "document_not_found",
  });
  expect(await documentRow(target.stackId, target.id)).toEqual(before);
  expect(await chunkRows(target.stackId, target.id)).toEqual([]);
});

it.skipIf(skipReason !== false)("refuses a superseded document with 409 already_superseded", async () => {
  const target = await world(app);
  await withFixtureTenant(database(), { stackId: target.stackId }, (tx) =>
    tx.execute(sql`
      update stack_documents
      set superseded_at = now(), superseded_by = 'the replacement document'
      where id = ${target.id}::uuid
    `),
  );
  await expectRefused(app, target, NEW_BODY, "notes.txt", 409, {
    detail: `Document ${target.id} is already superseded`,
    code: "already_superseded",
  });
});

it.skipIf(skipReason !== false)("refuses a different extension with 409 extension_mismatch", async () => {
  const target = await world(app);
  await expectRefused(app, target, NEW_BODY, "notes.md", 409, {
    detail: "Replacement file extension does not match the stored document extension",
    code: "extension_mismatch",
  });
});

it.skipIf(skipReason !== false)("refuses a hash already held by another document, naming it", async () => {
  const target = await world(app);
  const sibling = await uploadVia(app, target.stackId, "a sibling body\n", "sibling.txt");
  const before = await snapshot(target.stackId, target.id, target.storagePath);
  const response = await putFile(app, target.stackId, target.id, "a sibling body\n", "notes.txt");
  expect(response.status).toBe(409);
  expect(response.body).toEqual({
    detail: `Replacement content already belongs to document ${sibling.id}`,
    code: "hash_conflict",
    existingDocumentId: sibling.id,
  });
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
});

it.skipIf(skipReason !== false)("refuses an empty file with 400 invalid_file", async () => {
  const target = await world(app);
  await expectRefused(app, target, Buffer.from(""), "notes.txt", 400, {
    detail: "Uploaded file is empty",
    code: "invalid_file",
  });
});

it.skipIf(skipReason !== false)("refuses a missing file field with 422 invalid_file", async () => {
  const target = await world(app);
  const before = await snapshot(target.stackId, target.id, target.storagePath);
  const response = await request(app).put(replaceUrl(target.stackId, target.id));
  expect(response.status).toBe(422);
  expect(response.body).toEqual({ detail: "Field required", code: "invalid_file" });
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
});

it.skipIf(skipReason !== false)("refuses an oversized file with 413 payload_too_large", async () => {
  const target = await world(app);
  await expectRefused(
    app,
    target,
    Buffer.alloc(MAX_UPLOAD_BYTES + 1),
    "notes.txt",
    413,
    { detail: `File exceeds ${String(MAX_UPLOAD_BYTES)} byte limit`, code: "payload_too_large" },
  );
});

it.skipIf(skipReason !== false)("deletes surplus chunks so no stale chunk content remains", async () => {
  const target = await multiChunkWorld(app);
  const response = await putFile(app, target.stackId, target.id, NEW_BODY, "long.txt");
  expect(response.status).toBe(200);
  expect(response.body["chunks"]).toBe(1);
  const chunks = composeSectionChunks(NEW_BODY, { title: "long.txt" });
  expect(chunks).toHaveLength(1);
  expect(await chunkRows(target.stackId, target.id)).toEqual([
    { chunk_index: 0, content: chunks[0] ?? "" },
  ]);
});

it.skipIf(skipReason !== false)("forgets the chunk-reuse ledger marks of the replaced source", async () => {
  const target = await multiChunkWorld(app);
  await withFixtureTenant(database(), { stackId: target.stackId }, (tx) =>
    tx.execute(sql`
      insert into wiki.kg_extracted_chunks (stack_id, source, content_hash)
      values (${target.stackId}::uuid, ${target.storagePath}, 'stale-chunk-hash')
    `),
  );
  await putFile(app, target.stackId, target.id, NEW_BODY, "long.txt").expect(200);
  const rows = await withFixtureTenant(database(), { stackId: target.stackId }, (tx) =>
    tx.execute<{ n: number }>(sql`
      select count(*)::int as n from wiki.kg_extracted_chunks
      where stack_id = ${target.stackId}::uuid and source = ${target.storagePath}
    `),
  );
  expect(rows[0]?.n).toBe(0);
  expect(await fileHash(target.storagePath)).toBe(computeSha256(Buffer.from(NEW_BODY)));
});
