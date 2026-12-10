/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/delete.ts
 * @description `DELETE /stacks/:stackId/documents/:doc_id` — 204, removes the file.
 *
 * Split out of `routes/documents.ts` as its own unit because it is the only
 * endpoint that touches the filesystem on the way out, and its deletion order —
 * row first, file second — is the reason a failed `unlink` cannot leave the
 * record behind.
 *
 * ## Why the Stack is in the path, and why it is in the WHERE clause
 *
 * A DELETE scoped by document id alone reaches every Stack, and it did so
 * unnoticed because the connection ran as a superuser that bypasses row-level
 * security. Under the application role the same statement deletes nothing, which
 * is a safe failure but a silent one.
 *
 * The Stack is therefore part of the statement, not only of the tenant context.
 * That distinction matters more here than on a read: a read that loses its filter
 * returns extra rows, while a delete that loses its filter DESTROYS another
 * tenant's document. Filtering in the `where` clause means the row either belongs
 * to this Stack or is untouched, whatever the policy does.
 */

import { unlink } from "node:fs/promises";
import { resolve } from "node:path";

import { sql } from "drizzle-orm";
import type { Request, Response } from "express";

import type { Database } from "../../db.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import { forgetDocumentRow } from "../../core/document-consolidation.js";
import { forgetExtractedChunkLedger } from "../../core/chunk-ledger-invalidation.js";
import { apiError } from "../../errors.js";
import { parseDocId, parseStackId, sendApiError, sendValidationError } from "./params.js";

/**
 * `DELETE /stacks/:stackId/documents/:doc_id` — 204, removes the stored file.
 *
 * The row is deleted first and the file afterwards, matching the Python order:
 * a failed `unlink` therefore cannot leave the record behind. A file that is
 * already gone is silent, because `storage_path` is not guaranteed to point at an
 * existing file (a crashed upload leaves the row without bytes).
 *
 * Chunk and `entity_source_documents` rows cascade from the foreign keys, so
 * nothing else has to be deleted here.
 */
export async function deleteDocument(
  req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  const stackId = parseStackId(req.params["stackId"]);
  if (!stackId.ok) {
    sendValidationError(res, stackId.failure);
    return;
  }

  const docId = parseDocId(req.params["doc_id"]);
  if (!docId.ok) {
    sendValidationError(res, docId.failure);
    return;
  }

  // The tenant is bound BEFORE the writes below: `stack_documents` carries a policy with a `WITH
  // CHECK`, and the closure's own appends read the binding. Binding late worked while this route
  // only deleted; it does not now that it states facts.
  await bindCallerStack(tx, stackId.value, null);

  // `stackId` is part of the statement, not merely of the tenant binding: a statement that loses
  // this clause reaches another Stack's document, and no policy can undo that. A document whose
  // own validity is already closed is NOT found — the route answers `404` for it, exactly as
  // `GET /documents/:id` does, and a repeat delete is idempotent rather than a second fact.
  const rows = await tx.execute<{ id: string; storage_path: string }>(sql`
    select id, storage_path
    from stack_documents
    where id = ${docId.value} and stack_id = ${stackId.value} and forgotten_at is null
  `);

  const row = rows[0];
  if (row === undefined) {
    sendApiError(res, apiError(404, `Document ${docId.value} not found`));
    return;
  }

  // THE DOCUMENT IS CLOSED, NOT ERASED (S21b, S21e). A `delete` here is what the schema now
  // refuses (`23503`, `entity_source_documents_document_id_fkey`) for any document the graph
  // attributes something to, so this route states the facts the forget path states instead — the
  // detachments, the closed attribution and the document's own mark — and the answer stays `204`,
  // which is the baseline's contract for this endpoint.
  await forgetDocumentRow(tx, stackId.value, row.id);

  // AFTER the closure and BEFORE the file: the chunk-reuse ledger must not outlive the document
  // rows whose extractions it records. `storage_path` IS the source identity the ledger is
  // keyed by (it is what `forgetDocumentRows` matches on and what the reader scopes on), and the
  // select above already returned it, so no second lookup is needed. Left behind, every chunk hash
  // of this source reads as already extracted and a re-ingest writes an EMPTY graph while answering
  // success.
  await forgetExtractedChunkLedger(tx, stackId.value, row.storage_path);

  try {
    await unlink(resolve(process.cwd(), row.storage_path));
  } catch (error) {
    // `Path.exists() / unlink()` in Python: absent file is not an error.
    if (!isMissingFile(error)) {
      throw error;
    }
  }

  // `.end()` with no payload: the oracle answers 204 with a zero-length body.
  res.status(204).end();
}

/** True when `error` is ENOENT, without widening the catch to everything. */
export function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    Reflect.get(error, "code") === "ENOENT"
  );
}
