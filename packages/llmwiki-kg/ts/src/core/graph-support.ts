/**
 * @file packages/llmwiki-kg/ts/src/core/graph-support.ts
 * @description The rows that attribute a compiled graph row to the DOCUMENT that stated it, for
 * entities and for relationships.
 *
 * ## Why both support writes live here
 *
 * `entity_source_documents` and `relationship_source_documents` are the same idea twice: this
 * document contributed to this row. Both writes are one `insert ... on conflict do nothing` and
 * both are called from the consolidation pass that writes the row itself, on the caller's
 * transaction. Keeping them in one module is what makes that visible: an edge and the record of
 * which document stated it are written by the same pass, so there is no second step nobody
 * remembers to run.
 *
 * ## FAIL CLOSED, and the case where there is nothing to record
 *
 * When a document id IS in scope the support write is MANDATORY. Nothing here catches, retries or
 * softens a failure: a support insert that cannot be recorded must abort the caller's transaction,
 * so the ingest fails instead of storing an edge whose attribution is silently absent. An edge with
 * no attribution is an edge no retraction can ever retire, and an edge written while its
 * attribution failed is worse than one never written.
 *
 * When NO document id is in scope — a backfeed, a consolidation, a repair — no support row is
 * written, deliberately. That is the UNKNOWN case the retirement predicate is built to protect:
 * absence of attribution means "nobody told us", never "this source owned it".
 *
 * ## How the document id travels
 *
 * `consolidateEntityRows` already receives the document id and already hands its `name → row id`
 * map to the relationship pass. The map therefore carries the document id, exactly as it carries
 * the counts only its own writes could answer (`rejectedRows`, `disagreements`) — the documented
 * pattern this file's `EntityWriteMap` names. A caller that builds a fresh map, or passes none,
 * states that it holds no document, and gets no attribution instead of a guessed one.
 */
import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

/**
 * A folded entity name→row-id map, carrying the document its writer recorded the rows for.
 *
 * `documentId` is optional because a write path that holds no document passes a plain map.
 */
export type SupportBearingNames = ReadonlyMap<string, string> & {
  /** The `stack_documents` row this pass is writing for, or `undefined` when it has none. */
  readonly documentId?: string;
};

/**
 * What `consolidateEntityRows` returns: the name→id map plus the facts only its writes can answer.
 */
export type EntityWriteMap = Map<string, string> & {
  /** Distinct entity rows this pass left `rejected`. */
  readonly rejectedRows: number;
  /** Stored acceptances this pass's verdicts refused without being able to change them. */
  readonly disagreements?: number;
  /** The document every row of this pass was attributed to, when the caller held one. */
  readonly documentId?: string;
};

/**
 * Records that `documentId` contributed to `entityId`, reporting whether this is
 * a NEW contribution or a REPLAY of one already recorded.
 *
 * `on conflict (entity_id, document_id) do nothing` — a re-ingest does not
 * duplicate the contribution, which is why `entity_source_documents` keeps
 * exactly one row per entity/document pair.
 *
 * ## Why the return value exists, and the THREE outcomes of the conflict clause
 *
 * `RETURNING` yields ZERO rows for a conflict the statement does not act on, and one
 * row otherwise (measured). The `do update … where detached_at is not null` makes the
 * single statement answer all three cases the caller must distinguish:
 *
 * - **no row** → the insert runs → one row → a NEW contribution;
 * - **a LIVE row** → the conflict fires and the `where` is false → zero rows → a REPLAY,
 *   which is what stops a retried compile from inflating a confidence;
 * - **a CLOSED row** (S21a: the attribution survived a forget) → the conflict fires, the
 *   `where` is true, and the row is RE-OPENED → one row → a NEW contribution.
 *
 * The third is the revival, and it is the same rule `entityUpdateSql` applies with
 * `retired_at = null` one layer down: a document that left and came back is a source
 * again, so its contribution must count again — and, without this, a re-ingest after a
 * forget was recorded as a replay, so the retired subject it names stayed retired and
 * the graph answered empty while the text was back. Measured: three re-ingest cases
 * (`api-source-retraction.test.ts`, `api-source-retraction-coherence.test.ts`,
 * `api-ingest-ledger-coherence.test.ts`) went from a served graph to `node_count 0`.
 *
 * @returns `true` when a contribution row was actually inserted.
 */
export async function recordContribution(
  tx: DatabaseHandle,
  entityId: string,
  documentId: string,
  stackId: string,
): Promise<boolean> {
  const inserted = await tx.execute<{ entity_id: string }>(sql`
    insert into entity_source_documents (entity_id, document_id, stack_id)
    values (${entityId}, ${documentId}, ${stackId})
    on conflict (entity_id, document_id) do update set detached_at = null
      where entity_source_documents.detached_at is not null
    returning entity_id
  `);
  return inserted.length > 0;
}

/**
 * Records that the document behind `names` stated `relationshipId`, when that document is in
 * scope, and reports whether this is a NEW attribution or a REPLAY of one already recorded.
 *
 * Idempotent by primary key: `on conflict (relationship_id, document_id) do nothing`, so
 * re-ingesting the same document does not duplicate the attribution — and the first
 * `contributed_at` is kept, because the row is never rewritten.
 *
 * ## Why the return value exists
 *
 * `RETURNING` on a conflict-skipped insert yields ZERO rows while a real insert yields one — the
 * same measured difference `recordContribution` reports, and it is the only available proof of
 * whether this document is new TO THIS EDGE. The caller needs it for the same reason the entity
 * pass needs it: the log must state a `DocumentAttached` for a new attribution and must state none
 * for a replay, and a count that did not change cannot tell the two apart.
 *
 * A FAILURE IS NEVER SWALLOWED. There is no `try`/`catch` and no second attempt here on purpose: if
 * this insert cannot be recorded, the caller's transaction must abort, because the alternative is
 * an edge stored with no attribution that no retraction will ever be able to retire.
 *
 * @param tx - Transaction carrying the edge upsert; the caller binds the tenant.
 * @param stackId - Stack the edge and the document belong to.
 * @param relationshipId - The `ontology_relationships.id` the upsert stored.
 * @param names - The entity pass's map, which carries the document id when there is one.
 * @returns `true` when a support row was actually inserted, `false` when it was a replay or when no
 *   document is in scope.
 */
export async function recordRelationshipSupport(
  tx: DatabaseHandle,
  stackId: string,
  relationshipId: string,
  names: SupportBearingNames,
): Promise<boolean> {
  const documentId = names.documentId;
  // No document in scope: a backfeed, a consolidation, a repair. The edge is written and its
  // attribution stays UNKNOWN, which the retirement predicate treats as "not this source's".
  if (documentId === undefined) return false;
  const inserted = await tx.execute<{ relationship_id: string }>(sql`
    insert into relationship_source_documents (relationship_id, document_id, stack_id)
    values (${relationshipId}, ${documentId}, ${stackId})
    on conflict (relationship_id, document_id) do update set detached_at = null
      where relationship_source_documents.detached_at is not null
    returning relationship_id
  `);
  return inserted.length > 0;
}
