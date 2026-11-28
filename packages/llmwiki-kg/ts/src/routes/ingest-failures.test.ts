/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest-failures.test.ts
 * @description Missing files, non-UTF-8 content and a ZIP archive that is not a DOCX.
 *
 * ## Why the two 415 bodies are two cases, not one
 *
 * The decode seam now attempts a DOCX conversion when the bytes are a ZIP archive
 * (spec S4 of `odd/tasks/kg-docx-ingestion.md`), so "this surface cannot read the
 * file" has two distinct causes a caller must be able to tell apart: bytes that are
 * not text at all, and an archive that is not a readable Office Open XML package.
 * They are different messages and, in the second case, a different remedy.
 *
 * ## What every refusal proves
 *
 * A refusal that answered 415 and still wrote something would be the defect this
 * suite exists for. Each case therefore compares the Stack's whole stored state
 * before and after the request — row counts AND a content digest per table — rather
 * than only asserting the status code.
 */

import { describe, expect, it, beforeEach, afterEach } from "vitest";
import type { Express } from "express";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import request from "supertest";
import { createDocument, createStack, createTestApp, database, deleteFixtureRows, ingestUrl, skipReason, stackFingerprint, useDomainPrefix } from "./ingest-harness.js";
import { withFixtureTenant } from "./fixture-tenant.js";

// This file owns its own domain namespace: the split suites run in parallel
// against one database and the cleanup deletes by prefix.
useDomainPrefix("failures");

/** The 415 body for bytes that are not UTF-8 text and carry no ZIP signature. */
const NOT_TEXT_DETAIL =
  "Document is not UTF-8 text. This endpoint reads UTF-8 text and DOCX documents " +
  "only; convert the file to UTF-8 text before ingesting it.";

/** The 415 body for a ZIP archive the DOCX converter refuses. */
const NOT_READABLE_DOCX_DETAIL =
  "Document is a ZIP archive, but not a readable DOCX (Office Open XML) document. " +
  "This endpoint reads UTF-8 text and DOCX documents only.";

/**
 * The ZIP local-file-header signature followed by bytes that are not an archive.
 *
 * The trailing bytes are INVALID UTF-8 on purpose: `PK\x03\x04` alone is valid UTF-8
 * (it is four control/ASCII bytes), so a signature followed by ASCII would decode as
 * text and never reach the DOCX branch. A real archive's compressed body is exactly
 * this shape — a valid signature and bytes that are not text.
 */
function corruptArchive(): Uint8Array {
  return Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x80, 0x81]);
}

/**
 * The 415 refusal, plus the Stack's stored state on both sides of it.
 *
 * Both format refusals prove the same two things — the exact body, and that nothing was
 * written on the way to it — so the before/after fingerprint comparison lives here once
 * rather than being copied into each case.
 */
async function refusedIngest(app: Express, stackId: string, documentId: string) {
  const before = await stackFingerprint(stackId);
  const response = await request(app).post(ingestUrl(stackId, documentId)).expect(415);
  return { response, before, after: await stackFingerprint(stackId) };
}

// One setup for every case in this file: the two failure kinds share it, so it lives at
// file scope instead of being copied into each `describe`.
let app: Express;

beforeEach(async () => {
  await deleteFixtureRows();
  app = createTestApp();
});

afterEach(async () => {
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("ingest file failures: unreadable documents", () => {
  it("answers 500 text when the row exists but the file is gone", async () => {
    // Measured: `Document file is missing on disk`, status 500.
    const stackId = await createStack();
    const missing = randomUUID();
    await withFixtureTenant(database(), { stackId }, (tx) => tx.execute(sql`
      insert into stack_documents (
        id, stack_id, filename, storage_path, size_bytes, source_hash
      )
      values (
        ${missing}, ${stackId}, ${"gone.txt"},
        ${`uploads/${stackId}/definitely-not-there.txt`}, ${5}, ${randomUUID()}
      )
    `));

    const response = await request(app).post(ingestUrl(stackId, missing)).expect(500);

    expect(response.body).toEqual({ detail: "Document file is missing on disk" });
  });

  it("answers 415 when the bytes are neither UTF-8 text nor a ZIP archive", async () => {
    // Python's `raw.decode("utf-8")` raises; Node's `Buffer.toString` would
    // silently substitute U+FFFD, so the route decodes with `fatal: true`.
    const stackId = await createStack();
    const documentId = await createDocument(stackId, Uint8Array.from([0xff, 0xfe, 0x00, 0x01]));
    const { response, before, after } = await refusedIngest(app, stackId, documentId);

    // S1: the body enumerates what this surface DOES read, so a DOCX — which it
    // now reads — is no longer named as unsupported.
    expect(response.body).toEqual({ detail: NOT_TEXT_DETAIL });
    expect(after).toEqual(before);
    expect(before.chunks).toBe(0);
  });
});

describe.skipIf(skipReason !== false)("ingest file failures: an unreadable archive", () => {
  it("answers 415 for a ZIP archive that is not a readable DOCX, writing nothing", async () => {
    // The signature says "ZIP", the converter says "not Office Open XML". The
    // caller is told WHICH of the two failures it holds, and the Stack proves
    // nothing was chunked, embedded or recorded on the way to the refusal.
    const stackId = await createStack();
    const documentId = await createDocument(stackId, corruptArchive(), "corrupt.docx");
    const { response, before, after } = await refusedIngest(app, stackId, documentId);

    expect(response.body).toEqual({ detail: NOT_READABLE_DOCX_DETAIL });
    expect(after).toEqual(before);
    expect(before.chunks).toBe(0);
    // The document row itself is upload's, and it is untouched: the refusal
    // added no row and removed none.
    expect(before.documents).toHaveLength(1);
  });
});
