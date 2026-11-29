/**
 * @file packages/llmwiki-kg/ts/src/core/chunk-ledger-invalidation.ts
 * @description The ONE statement that forgets a source's chunk-reuse ledger, shared by
 * every path that removes a source's document rows.
 *
 * ## Why this exists: the ledger outlives the rows, and that is a silent empty graph
 *
 * `wiki.kg_extracted_chunks` answers one question — which chunk TEXTS of this source has
 * this Stack already paid to extract (`packages/wiki/src/dimensions/kg/chunk-reuse.ts`,
 * `readLedgerHashes`). `prepare` asks it before the model is called, and a fully-reused run
 * hands `extractPendingChunks` an EMPTY list: no entities, no relationships, no model call
 * — while `registerDocumentRow` still records the document and the request still answers
 * success. Removing a source's document rows and leaving those hashes behind therefore
 * produces exactly the state no removal may produce: the source is listed again, its graph
 * is written EMPTY, and nothing threw.
 *
 * That defect had one home before this module and three doors. The retraction route
 * (`packages/api/src/host/api-source-retraction.ts`) had its own private copy of the
 * statement below; `POST /api/ingest {"retract": true}` and
 * `DELETE /stacks/:stackId/documents/:doc_id` each removed rows without it, so a re-ingest
 * through either door reused every hash and wrote nothing. The statement is the same for all
 * three, so it lives here once: a second copy is how one door silently loses the
 * invalidation the other two keep.
 *
 * ## Why the scoping is `(stack_id, source)` and nothing wider
 *
 * The table's key is `(stack_id, source, content_hash)`
 * (`packages/wiki/src/dimensions/wiki/migration_wiki_kg_extracted_chunks.sql`), and `source`
 * is the source identity exactly as `stack_documents.storage_path` records it — the same
 * value `forgetDocumentRows` matches on (`where stack_id = ... and storage_path = ...`) and
 * the same pair the reader scopes on. So every row this deletes belongs to THIS identity:
 * two sources whose chunks hash the same keep one row each, and a different source's rows
 * are not reachable from this `where`. It must also be exact and whole, for the same reason:
 * invalidating part of one source's hashes leaves the rest suppressing extraction for chunks
 * whose graph rows no longer exist, which is the same empty graph by another route.
 *
 * ## What the CALLER owes it
 *
 * A transaction whose tenant is ALREADY bound to `stackId` (`app.stack_id`), because the
 * table carries forced row-level security whose policy compares against that setting — an
 * unbound statement would find no rows to delete rather than fail, which is the silent
 * variant of the same bug. The three callers bind before they call: the retraction route
 * through `bindStack`, the legacy ingest branch through `bindStack` on its own transaction,
 * and the KG document delete through `bindCallerStack`.
 *
 * The ORDER it owes is the removal's, not a fixed line position: the invalidation must commit
 * together with, or in the same transaction as, the source-row removal, and it must precede any
 * compile or re-extraction that would read the ledger. Hashes that outlive their rows are the
 * defect above; a compile that ran first has already read them, which is the same empty graph.
 *
 * Both placements satisfy that, and neither needs to move: E7's retraction route and the legacy
 * inline branch run it BEFORE their row removal (before `forgetDocumentRows`, and before the
 * inline compile), while the KG document delete runs it AFTER its own `DELETE ... returning
 * storage_path` — that returned path IS the `source` it needs — but still inside the same
 * request transaction, so the ledger rows and the document row commit or roll back together.
 *
 * ## What this is NOT
 *
 * Not a retirement marker, not an audit record, and not a second removal mechanism: it
 * deletes cache rows and nothing else. The document rows, the graph rows and the source
 * registration remain each door's own business, unchanged.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../db.js";

/**
 * Drop every chunk-reuse row this Stack recorded for one source identity.
 *
 * Idempotent by construction: a source with no recorded hashes (never extracted, or already
 * forgotten by an earlier attempt) simply deletes nothing. That is the desired end state,
 * so a retried removal must not fail on it.
 *
 * @param tx - Transaction carrying the deletion, with `app.stack_id` already bound to
 *   `stackId`. The same handle type `forgetDocumentRows` accepts, so both callers pass the
 *   handle they already hold.
 * @param stackId - Stack the ledger rows are scoped to; prevents a cross-Stack delete.
 * @param source - Source identity as `stack_documents.storage_path` records it.
 */
export async function forgetExtractedChunkLedger(
  tx: Database,
  stackId: string,
  source: string,
): Promise<void> {
  await tx.execute(sql`
    delete from wiki.kg_extracted_chunks
    where stack_id = ${stackId} and source = ${source}
  `);
}
