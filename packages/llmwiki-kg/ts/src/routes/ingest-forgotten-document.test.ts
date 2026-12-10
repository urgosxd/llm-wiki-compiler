/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest-forgotten-document.test.ts
 * @description Ingesting a FORGOTTEN document: the command answers the baseline's `404` instead of
 * compiling closed text, and re-registering the same bytes REVIVES the row so its id is served again
 * (S21e).
 *
 * ## The defect this case exists for
 *
 * `findDocument` is the ingest's own lookup, and it did not read the document's validity mark — so a
 * re-ingest of a document that had left the Stack answered `200` where the baseline answered `404`,
 * and went on to corroborate served rows from text the Stack no longer serves. The rule is the one
 * every served document read applies, one layer in: a closed document is ABSENT for the command, and
 * the caller that wants it back re-registers it.
 *
 * ## Why the revival half is in this file
 *
 * The `404` alone is satisfiable by a command that could never get the document back.
 * `registerDocumentRow` clears `forgotten_at` on the same bytes, because the row that carries them is
 * the row this source IS — a second row would collide on `unique_hash_per_stack` — so the pair
 * (`404`, then revival) is the whole contract, measured on the REAL route plus the REAL registration
 * function the compile pipeline calls.
 */
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";

import { forgetDocumentRow, registerDocumentRow } from "../core/document-consolidation.js";
import { findDocument } from "./ingest/request.js";
import {
  createStack,
  createTestApp,
  database,
  deleteFixtureRows,
  ingestUrl,
  skipReason,
  useDomainPrefix,
} from "./ingest-harness.js";

useDomainPrefix("ingest-forgotten");

/** The bytes both halves of this file are about. */
const BODY = "El runbook deja sin efecto la política anterior.";

beforeEach(deleteFixtureRows);

/** The document's own validity mark, read straight off the table. */
async function forgotAt(stackId: string, documentId: string): Promise<string | null | undefined> {
  const rows = await database().execute<{ forgotten: string | null }>(sql`
    select forgotten_at::text as forgotten
    from stack_documents
    where stack_id = ${stackId} and id = ${documentId}::uuid
  `);
  return rows[0]?.forgotten;
}

describe.skipIf(skipReason !== false)("an ingest of a forgotten document (live database)", () => {
  it("answers 404 for the closed row, and the re-registered bytes come back served", async () => {
    const app = createTestApp();
    const stackId = await createStack();
    // Registered through the PRODUCTION function the compile pipeline calls, so the row's identity
    // is the content hash that decides a revival — the harness's own `createDocument` writes a
    // random hash, which would make the second registration a genuinely different document.
    const source = `uploads/${stackId}/forgotten.txt`;
    const documentId = await database().transaction((tx) =>
      registerDocumentRow(tx, { stackId, source, body: BODY, title: "forgotten.txt" }),
    );

    // BEFORE: the document is open. The 404 below therefore cannot pass for a Stack that never held
    // the row.
    expect(await forgotAt(stackId, documentId)).toBeNull();

    await database().transaction((tx) => forgetDocumentRow(tx, stackId, documentId));

    // A closed document is ABSENT for the command: the baseline's 404, not a 200 over closed text.
    const refused = await request(app).post(ingestUrl(stackId, documentId));
    expect(refused.status).toBe(404);
    expect(String(refused.body["detail"])).toContain(documentId);

    // Re-registering the SAME bytes revives the row: the identity is the content, and the row that
    // carries it is the one this source is.
    const revivedId = await database().transaction((tx) =>
      registerDocumentRow(tx, { stackId, source, body: BODY, title: "forgotten.txt" }),
    );
    expect(revivedId).toBe(documentId);
    expect(await forgotAt(stackId, documentId)).toBeNull();

    // And the COMMAND finds it again — `findDocument` is the function both ingest routes read —
    // which is what the revival is for. (The documents router is not mounted on this app, so the
    // served-read half is measured in `documents-upload.test.ts`'s revival case instead of here.)
    const found = await database().transaction((tx) => findDocument(tx, stackId, documentId));
    expect(found?.id).toBe(documentId);
  });
});
