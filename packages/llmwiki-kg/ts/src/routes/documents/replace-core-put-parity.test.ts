/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-core-put-parity.test.ts
 * @description PRESERVE: the existing `PUT /stacks/:stackId/documents/:documentId` contract still
 * holds after the replacement core was extracted for the MCP tool. One case pins the accepted 200
 * body and key order, the stored bytes, the same-hash no-op and one coded refusal.
 */
import type { Express } from "express";
import { afterEach, beforeEach, expect, it } from "vitest";

import { setToolResponse } from "../../core/extraction-harness.js";
import { computeSha256 } from "../../core/files.js";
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
  freshReplaceApp,
  putFile,
  snapshot,
  uploadVia,
} from "./replace-harness.js";

useDomainPrefix("replace-core-put-parity");

/** The replacement bytes every accepted case sends. */
const NEW_BODY = "the replacement body\n";
/** The original bytes every fixture upload stores. */
const ORIGINAL_BODY = "the original body\n";
/** One entity the extraction answers for the new bytes. */
const ANSWER = { triplets: [], entities: [{ type: "role", name: "replacement" }] };

let app: Express;

beforeEach(async () => {
  app = await freshReplaceApp();
});

afterEach(async () => {
  await cleanReplaceSuite();
});

it.skipIf(skipReason !== false)("keeps the PUT 200 body, the same-hash no-op and the refusal token", async () => {
  const stackId = await insertStack(uniqueDomain("put-parity"));
  const target = await uploadVia(app, stackId, ORIGINAL_BODY, "notes.txt");
  setToolResponse([ANSWER]);
  const accepted = await putFile(app, stackId, target.id, NEW_BODY, "notes.txt");
  expect(accepted.status).toBe(200);
  expect(Object.keys(accepted.body)).toEqual([
    "documentId",
    "sourceHash",
    "chunks",
    "retiredEdges",
    "wikiSourceUpdated",
    "wikiSource",
  ]);
  expect(accepted.body).toEqual({
    documentId: target.id,
    sourceHash: computeSha256(Buffer.from(NEW_BODY)),
    chunks: 1,
    retiredEdges: [],
    wikiSourceUpdated: false,
    wikiSource: "not_linked",
  });
  const chunks = composeSectionChunks(NEW_BODY, { title: "notes.txt" });
  expect(chunks).toHaveLength(1);
  expect(await chunkRows(stackId, target.id)).toEqual([
    { chunk_index: 0, content: chunks[0] ?? "" },
  ]);
  const noop = await putFile(app, stackId, target.id, NEW_BODY, "notes.txt");
  expect(noop.status).toBe(200);
  expect(noop.body["wikiSource"]).toBe("unchanged");
  const before = await snapshot(stackId, target.id, target.storagePath);
  const refused = await putFile(app, stackId, target.id, "another body\n", "notes.md");
  expect(refused.status).toBe(409);
  expect(refused.body).toEqual({
    detail: "Replacement file extension does not match the stored document extension",
    code: "extension_mismatch",
  });
  expect(await snapshot(stackId, target.id, target.storagePath)).toEqual(before);
});
