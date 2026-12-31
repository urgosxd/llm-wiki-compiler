/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-extension.test.ts
 * @description S2 (amended): the Class I extension matrix of `PUT /stacks/:stackId/documents/:documentId`
 * — lowercase comparison, `md` == `markdown`, the extensionless upload document accepting markdown, the
 * refusals that keep the protection, and the storage path kept identical on every accepted replacement.
 *
 * ## Why the whole matrix goes through the route
 *
 * The extension rule is only observable on the wire: a 200 that rewrote the document (bytes, chunks,
 * row) with the same `storage_path`, or a 409 that left the whole stored world byte-for-byte
 * unchanged. The snapshots and the document row read below are the same fixtures the sibling
 * replacement suites use.
 */
import type { Express } from "express";
import { afterEach, beforeEach, expect, it } from "vitest";

import { computeSha256 } from "../../core/files.js";
import { setToolResponse } from "../../core/extraction-harness.js";
import { composeSectionChunks } from "../../core/section-chunking.js";
import {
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
  snapshot,
  uploadVia,
} from "./replace-harness.js";

useDomainPrefix("replace-extension");

/** The stored bytes every fixture upload writes. */
const ORIGINAL_BODY = "the original body\n";

/** The replacement bytes every accepted case sends. */
const NEW_BODY = "the replacement body\n";

/** One entity the extraction answers for an accepted replacement. */
const ANSWER = { triplets: [], entities: [{ type: "role", name: "replacement" }] };

/** The stored extension mismatch detail the route fixes. */
const MISMATCH_DETAIL = "Replacement file extension does not match the stored document extension";

/** One uploaded document, as the matrix cases read it. */
interface Uploaded {
  readonly stackId: string;
  readonly id: string;
  readonly storagePath: string;
  readonly filename: string;
}

/** A Stack with one uploaded document whose filename carries the given stored extension. */
async function uploadedDoc(app: Express, filename: string): Promise<Uploaded> {
  const stackId = await insertStack(uniqueDomain("ext"));
  const uploaded = await uploadVia(app, stackId, ORIGINAL_BODY, filename);
  return { stackId, filename, ...uploaded };
}

/** Asserts one accepted replacement's observable effects, with the storage path kept identical. */
async function expectAccepted(
  app: Express,
  target: Uploaded,
  replacementFilename: string,
  body = NEW_BODY,
): Promise<void> {
  setToolResponse([ANSWER]);
  const response = await putFile(app, target.stackId, target.id, body, replacementFilename);
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({
    documentId: target.id,
    sourceHash: computeSha256(Buffer.from(body)),
    chunks: 1,
    retiredEdges: [],
    wikiSourceUpdated: false,
    wikiSource: "not_linked",
  });
  const row = await documentRow(target.stackId, target.id);
  expect(row?.["storage_path"]).toBe(target.storagePath);
  expect(row?.["filename"]).toBe(target.filename);
  const chunks = composeSectionChunks(body, { title: target.filename });
  expect(chunks).toHaveLength(1);
  expect(await chunkRows(target.stackId, target.id)).toEqual([
    { chunk_index: 0, content: chunks[0] ?? "" },
  ]);
  expect(await fileHash(target.storagePath)).toBe(computeSha256(Buffer.from(body)));
}

/** Asserts one extension refusal answers 409 and leaves the whole stored world unchanged. */
async function expectRefused(
  app: Express,
  storedFilename: string,
  replacementFilename: string,
): Promise<void> {
  const target = await uploadedDoc(app, storedFilename);
  const before = await snapshot(target.stackId, target.id, target.storagePath);
  const response = await putFile(
    app,
    target.stackId,
    target.id,
    NEW_BODY,
    replacementFilename,
  );
  expect(response.status).toBe(409);
  expect(response.body).toEqual({ detail: MISMATCH_DETAIL, code: "extension_mismatch" });
  expect(response.body).not.toHaveProperty("wikiSource");
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
}

let app: Express;

beforeEach(async () => {
  app = await freshReplaceApp();
});

afterEach(async () => {
  await cleanReplaceSuite();
});

it.skipIf(skipReason !== false)("S2: a .md document accepts a .md replacement", async () => {
  const target = await uploadedDoc(app, "notes.md");
  await expectAccepted(app, target, "notes.md");
});

it.skipIf(skipReason !== false)("S2: a .md document accepts a .MD replacement (lowercase)", async () => {
  const target = await uploadedDoc(app, "notes.md");
  await expectAccepted(app, target, "notes.MD");
});

it.skipIf(skipReason !== false)("S2: a .markdown document accepts a .md replacement", async () => {
  const target = await uploadedDoc(app, "notes.markdown");
  await expectAccepted(app, target, "notes.md");
});

it.skipIf(skipReason !== false)("S2: a .md document accepts a .markdown replacement", async () => {
  const target = await uploadedDoc(app, "notes.md");
  await expectAccepted(app, target, "notes.markdown");
});

it.skipIf(skipReason !== false)("S2: an extensionless upload accepts .md and keeps its path", async () => {
  const target = await uploadedDoc(app, "README");
  expect(target.storagePath.endsWith(target.id)).toBe(true);
  await expectAccepted(app, target, "README.md");
  await expectAccepted(app, target, "README.md", "a second replacement body\n");
});

it.skipIf(skipReason !== false)("S2: an extensionless upload accepts .markdown and keeps its path", async () => {
  const target = await uploadedDoc(app, "README");
  await expectAccepted(app, target, "README.markdown");
});

it.skipIf(skipReason !== false)("S2: an extensionless upload refuses .pdf with extension_mismatch", async () => {
  await expectRefused(app, "README", "notes.pdf");
});

it.skipIf(skipReason !== false)("S2: a .md document refuses .txt with extension_mismatch", async () => {
  await expectRefused(app, "notes.md", "notes.txt");
});
