/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-probes.test.ts
 * @description Independent probes (S2, S3): auth/path-parameter edges, extension case and
 * extensionless documents, hash conflict against a forgotten sibling, non-UTF8 and whitespace.
 * The two extension cases were updated by T6's S2 amendment (lowercase comparison, extensionless
 * upload accepting `.md`); every other assertion is untouched.
 *
 * Every case was supplied by the independent verification of T2 and is kept verbatim in substance:
 * only the formatting the repo's function-size limit requires, the typed `wrap` collaborator the
 * router dependency declares, and the `Express` type import were adapted. No assertion was weakened.
 */
import { randomUUID } from "node:crypto";

import express from "express";
import type { Express } from "express";
import request from "supertest";
import { afterEach, beforeEach, expect, it } from "vitest";

import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { createRequestTransactionWrapper, createTransactionRunner } from "../../db.js";
import { setToolResponse } from "../../core/extraction-harness.js";
import { composeSectionChunks } from "../../core/section-chunking.js";
import { createDocumentsRouter } from "../documents.js";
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
  freshReplaceApp,
  putFile,
  snapshot,
  uploadVia,
} from "./replace-harness.js";

useDomainPrefix("replace-probes");

/** One entity the extraction answers for an accepted replacement. */
const ANSWER = { triplets: [], entities: [{ type: "role", name: "replacement" }] };

/** Bytes that are neither UTF-8 text nor a readable DOCX. */
const BINARY = Buffer.from([0xff, 0xfe, 0x00, 0x01, 0x02]);

/** A Stack that exists, for the cases that only need a tenant. */
async function stack(): Promise<string> {
  return await insertStack(uniqueDomain("probe"));
}

/** A document uploaded through the real route, as one `.txt` source. */
async function uploadedText(body = "orig\n", filename = "notes.txt"): Promise<{
  readonly stackId: string;
  readonly id: string;
  readonly storagePath: string;
}> {
  const stackId = await stack();
  const up = await uploadVia(app, stackId, body, filename);
  return { stackId, ...up };
}

let app: Express;

beforeEach(async () => {
  app = await freshReplaceApp();
});

afterEach(async () => {
  await cleanReplaceSuite();
});

it.skipIf(skipReason !== false)("S2: 401 without the API key when one is configured", async () => {
  const keyed = express();
  keyed.use(
    createDocumentsRouter({
      wrap: createRequestTransactionWrapper(database()),
      apiKey: createRequireApiKey(parseConfig({ AKS_API_KEY: "secret" })),
      run: createTransactionRunner(database()),
    }),
  );
  const r = await request(keyed)
    .put(`/stacks/${randomUUID()}/documents/${randomUUID()}`)
    .attach("file", Buffer.from("x"), { filename: "a.txt", contentType: "text/plain" });
  expect(r.status).toBe(401);
  expect(r.body).toEqual({
    detail: "Invalid or missing API key. Provide it in the X-API-Key header.",
  });
});

it.skipIf(skipReason !== false)("S2: malformed path parameters answer the pydantic 422 array", async () => {
  const r = await request(app)
    .put("/stacks/not-a-uuid/documents/also-not")
    .attach("file", Buffer.from("x"), { filename: "a.txt", contentType: "text/plain" });
  expect(r.status).toBe(422);
  const detail = r.body.detail as { loc: string[] }[];
  expect(detail.map((d) => d.loc.join("."))).toEqual(["path.stackId", "path.documentId"]);
});

it.skipIf(skipReason !== false)("S2: a different extension CASE is accepted (lowercase)", async () => {
  const target = await uploadedText();
  const before = await documentRow(target.stackId, target.id);
  setToolResponse([ANSWER]);
  const r = await putFile(app, target.stackId, target.id, "new body\n", "notes.TXT");
  expect(r.status).toBe(200);
  expect(r.body["retiredEdges"]).toEqual([]);
  expect((await documentRow(target.stackId, target.id))?.["storage_path"]).toBe(
    before?.["storage_path"],
  );
  const chunks = composeSectionChunks("new body\n", { title: "notes.txt" });
  expect(chunks).toHaveLength(1);
  expect(await chunkRows(target.stackId, target.id)).toEqual([
    { chunk_index: 0, content: chunks[0] ?? "" },
  ]);
});

it.skipIf(skipReason !== false)("S2: an extensionless document keeps its path and accepts .md", async () => {
  const target = await uploadedText("orig\n", "README");
  setToolResponse([ANSWER]);
  await putFile(app, target.stackId, target.id, "new body\n", "OTHER").expect(200);
  const accepted = await putFile(app, target.stackId, target.id, "third body\n", "x.md");
  expect(accepted.status).toBe(200);
  expect((await documentRow(target.stackId, target.id))?.["storage_path"]).toBe(
    target.storagePath,
  );
  const chunks = composeSectionChunks("third body\n", { title: "README" });
  expect(chunks).toHaveLength(1);
  expect(await chunkRows(target.stackId, target.id)).toEqual([
    { chunk_index: 0, content: chunks[0] ?? "" },
  ]);
});

it.skipIf(skipReason !== false)("S2: a hash held by a FORGOTTEN sibling is 409 hash_conflict", async () => {
  const stackId = await stack();
  const a = await uploadVia(app, stackId, "a body\n", "a.txt");
  const b = await uploadVia(app, stackId, "b body\n", "b.txt");
  await request(app).delete(`/stacks/${stackId}/documents/${b.id}`).expect(204);
  const before = await snapshot(stackId, a.id, a.storagePath);
  const r = await putFile(app, stackId, a.id, "b body\n", "a.txt");
  expect(r.status).toBe(409);
  expect(r.body).toEqual({
    detail: `Replacement content already belongs to document ${b.id}`,
    code: "hash_conflict",
    existingDocumentId: b.id,
  });
  expect(await snapshot(stackId, a.id, a.storagePath)).toEqual(before);
});

it.skipIf(skipReason !== false)("S2: non-UTF8 replacement is 422 invalid_file and unchanged", async () => {
  const target = await uploadedText("orig\n", "a.txt");
  const before = await snapshot(target.stackId, target.id, target.storagePath);
  const r = await putFile(app, target.stackId, target.id, BINARY, "a.txt");
  expect(r.status).toBe(422);
  expect(r.body["code"]).toBe("invalid_file");
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
});

it.skipIf(skipReason !== false)("S2: the SAME non-UTF8 bytes already stored is a 200 no-op", async () => {
  const stackId = await stack();
  const up = await request(app)
    .post(`/stacks/${stackId}/documents`)
    .attach("file", BINARY, { filename: "a.bin", contentType: "application/octet-stream" });
  expect(up.status).toBe(201);
  const id = String(up.body["id"]);
  const r = await putFile(app, stackId, id, BINARY, "a.bin");
  expect(r.status).toBe(200);
  expect(r.body["retiredEdges"]).toEqual([]);
  expect(r.body["wikiSourceUpdated"]).toBe(false);
  expect(r.body["wikiSource"]).toBe("unchanged");
});

it.skipIf(skipReason !== false)("S3: a whitespace replacement leaves chunks matching the answer", async () => {
  const target = await uploadedText("orig\n", "a.txt");
  setToolResponse([{ triplets: [], entities: [] }]);
  const r = await putFile(app, target.stackId, target.id, "   \n  \n", "a.txt");
  expect(r.status).toBe(200);
  const rows = await chunkRows(target.stackId, target.id);
  const chunks = Number(r.body["chunks"]);
  expect(chunks).toBe(rows.length);
  expect(rows.every((row) => row.chunk_index < chunks)).toBe(true);
});

it.skipIf(skipReason !== false)("S2: a different basename with the same extension is accepted", async () => {
  const target = await uploadedText();
  setToolResponse([ANSWER]);
  const r = await putFile(app, target.stackId, target.id, "new body\n", "renamed.txt");
  expect(r.status).toBe(200);
  const chunks = composeSectionChunks("new body\n", { title: "notes.txt" });
  expect(chunks).toHaveLength(1);
  expect(await chunkRows(target.stackId, target.id)).toEqual([
    { chunk_index: 0, content: chunks[0] ?? "" },
  ]);
});
