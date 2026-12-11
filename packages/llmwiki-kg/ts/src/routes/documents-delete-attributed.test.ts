/**
 * @file packages/llmwiki-kg/ts/src/routes/documents-delete-attributed.test.ts
 * @description `DELETE /stacks/:stackId/documents/:doc_id` on a document the graph ATTRIBUTES to:
 * the answer is `204`, the row is CLOSED rather than erased, and it is still there.
 *
 * ## The defect this case exists for
 *
 * S21b changed the two `document_id` foreign keys of `entity_source_documents` and
 * `relationship_source_documents` from `cascade` to `restrict`, and the attribution rows stopped
 * being erased. The route still issued `delete from stack_documents`, so for any document the graph
 * attributes something to, Postgres refused it with `23503` and the endpoint answered **500** where
 * the baseline answered **204**. No suite covered it — the delete route had no test with an
 * attribution row — so the gate that runs `src/routes/` stayed green over a broken endpoint.
 *
 * The route now states the same three facts the forget path states (the detachments, the closed
 * attribution and the document's own `forgotten_at`) and answers `204`, which is the baseline's
 * contract. This file measures exactly that, through the REAL router: status, the mark, and the row
 * count — the three things a `500` and a `204`-after-a-delete both failed to satisfy.
 */
import { beforeEach, expect, it } from "vitest";
import request from "supertest";
import { sql } from "drizzle-orm";

import { consolidateEntityRows } from "../core/document-consolidation.js";
import { withFixtureTenant } from "./fixture-tenant.js";

import {
  buildApp,
  countFixtureDocuments,
  database,
  deleteFixtureFiles,
  deleteFixtureRows,
  insertStack,
  skipReason,
  uniqueDomain,
  useDomainPrefix,
} from "./documents-harness.js";

useDomainPrefix("documents-delete-attributed");

/** Upload one file through the REAL route and hand back the document id it stored. */
async function uploadAttributed(
  app: ReturnType<typeof buildApp>,
  stackId: string,
  body: string,
  filename: string,
): Promise<string> {
  const uploaded = await request(app)
    .post(`/stacks/${stackId}/documents`)
    .attach("file", Buffer.from(body), { filename, contentType: "text/plain" });
  expect(uploaded.status).toBe(201);
  return String(uploaded.body["id"]);
}

/**
 * The entity the document is a source of: one node plus the attribution that makes it a source of it.
 *
 * Written through the SHIPPED path, not by `insert` (S13). The flip's row is the projection, so a row
 * inserted straight into the table is a fact no log states: the document's delete would state a
 * `DocumentDetached` the fold could not address, and the closure would be applied to nothing. This
 * helper used to insert an entity and an attribution row by hand, which is exactly the bypass the
 * bucket-B rule forbids after the flip.
 *
 * @param stackId - The Stack the document belongs to.
 * @param documentId - The document row the upload created.
 * @returns The entity row's id, as the pass minted it.
 */
async function attributeDocument(stackId: string, documentId: string): Promise<string> {
  // One transaction, because the pass binds the tenant inside it and the append reads that binding.
  return await withFixtureTenant(database(), { stackId }, async (tx) => {
    const names = await consolidateEntityRows(tx, stackId, documentId, [
      { name: "Alpha", type: "concept", description: "", confidence: 0.7, sourceChunkIndices: [] },
    ]);
    const entityId = names.get("alpha");
    if (entityId === undefined) throw new Error("consolidateEntityRows declared no Alpha row");
    return entityId;
  });
}

/** The document row the Stack still holds, with its own validity mark. */
async function documentMark(
  stackId: string,
  documentId: string,
): Promise<{ readonly id: string; readonly closed: boolean } | undefined> {
  const rows = await database().execute<{ id: string; forgotten: string | null }>(sql`
    select id, forgotten_at::text as forgotten
    from stack_documents
    where stack_id = ${stackId} and id = ${documentId}::uuid
  `);
  const row = rows[0];
  return row === undefined ? undefined : { id: row.id, closed: row.forgotten !== null };
}

beforeEach(async () => {
  await deleteFixtureRows();
  await deleteFixtureFiles();
});

it.skipIf(skipReason !== false)("answers 204 and CLOSES an attributed row instead of erasing it", async () => {
  const app = buildApp();
  const stackId = await insertStack(uniqueDomain("delete-attributed"));
  const documentId = await uploadAttributed(app, stackId, "attributed bytes\n", "attributed.txt");
  await attributeDocument(stackId, documentId);
  expect(await countFixtureDocuments()).toBe(1);

  const answer = await request(app).delete(`/stacks/${stackId}/documents/${documentId}`);

  // The baseline's contract for this endpoint. A `500` here is what the `restrict` keys answered
  // while the route still deleted.
  expect(answer.status).toBe(204);
  // The row is STILL THERE and carries the mark — a delete would answer zero on both counts.
  expect(await documentMark(stackId, documentId)).toEqual({ id: documentId, closed: true });
  expect(await countFixtureDocuments()).toBe(1);
});

it.skipIf(skipReason !== false)("keeps the attribution row, so the closure is replayable", async () => {
  const app = buildApp();
  const stackId = await insertStack(uniqueDomain("delete-detached"));
  const documentId = await uploadAttributed(app, stackId, "one more attribution\n", "detached.txt");
  const entityId = await attributeDocument(stackId, documentId);

  await request(app).delete(`/stacks/${stackId}/documents/${documentId}`);

  const rows = await database().execute<{ detached: string | null }>(sql`
    select detached_at::text as detached
    from entity_source_documents
    where entity_id = ${entityId} and document_id = ${documentId}::uuid
  `);
  expect(rows.length).toBe(1);
  expect(rows[0]?.detached).not.toBeNull();
});

it.skipIf(skipReason !== false)("answers 404 for a document that is already closed", async () => {
  const app = buildApp();
  const stackId = await insertStack(uniqueDomain("delete-repeat"));
  const documentId = await uploadAttributed(app, stackId, "closed twice\n", "twice.txt");

  expect((await request(app).delete(`/stacks/${stackId}/documents/${documentId}`)).status).toBe(
    204,
  );
  // A repeat is not a second fact: the row is closed, so it is not found, which is the same answer
  // `GET /documents/:id` gives it.
  expect((await request(app).delete(`/stacks/${stackId}/documents/${documentId}`)).status).toBe(
    404,
  );
});
