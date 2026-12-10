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
 * map to the relationship pass. The map therefore carries the document id, exactly as it carries the
 * two counts the pass reports (`rejectedRows`, `disagreements`) — the documented pattern this file's
 * `EntityWriteMap` names. A caller that builds a fresh map, or passes none, states that it holds no
 * document, and gets no attribution instead of a guessed one.
 *
 * ## The two counts are NOT answered by the same thing, and that sentence used to say they were
 *
 * It read "the counts only its own writes could answer", which is true of `rejectedRows` and false of
 * `disagreements`. `rejectedRows` is the class the write REPORTED (`returning ontology_verdict`, keyed
 * by row id). `disagreements` is decided BEFORE any write, by `noteRefusal`, from two things neither of
 * which is a write's return: the class the SELECT found on the stored row, and the verdict this run's
 * extraction stated. That is why the number is recomputable at the command layer from (the run's input)
 * x (the projection) alone — `kg-events/pass-outcome.ts`'s `recomputedDisagreements`, pinned by
 * `pass-outcome.test.ts` — and why a pass that writes NOTHING can still report one. A reader who took
 * the old sentence at face value would rebuild `disagreements` from a `returning` that never carried it,
 * or conclude the log owes an event for it; it does not, because the audit record that owns the number
 * deletes its own key on the next run (a refusal that changes nothing is run telemetry).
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
 * What `consolidateEntityRows` returns: the name→id map plus the two counts the pass reports.
 *
 * `rejectedRows` is the class the writes returned; `disagreements` is the SELECT's stored class times
 * this run's input verdicts (see this file's header), which is why it survives a pass that writes
 * nothing.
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
 * What one contribution row turned out to be, which is the question R3's gate is asked twice.
 *
 * The three arms are the three outcomes the statement can have, and they are NOT interchangeable:
 *
 * - `new` — the document had never stated this subject, so its row was INSERTED. This is the only
 *   arm that is a new contribution, and the only one R3's `+0.05` may run on.
 * - `revived` — the row existed with its validity CLOSED (`detached_at`, S21a) and the statement
 *   RE-OPENED it, because the same document is a source again (S21e). The contribution is the SAME
 *   one coming back, not a second one (S24a): a forget/re-ingest cycle can repeat forever and the
 *   document still agrees once, which is what `confidence` has to mean if it means anything.
 * - `replayed` — the row existed and was already open: no statement decided anything, and the
 *   write path must not bump for a retried compile.
 *
 * The fold asks the same question of `KgNodeState.contributors`, which never loses a member: a
 * revived attribution is a member it already holds, so R3 does not run. Before S24a the write path
 * answered the third case only and treated a revival as `new`, which is the divergence
 * `document-forget-boundary.test.ts` pinned at `declared=0.7 table=0.75 fold=0.7`.
 */
export type ContributionOutcome = "new" | "revived" | "replayed";

/**
 * Records that `documentId` contributed to `entityId`, reporting WHICH of the three cases it was.
 *
 * `on conflict (entity_id, document_id) do nothing` — a re-ingest does not duplicate the
 * contribution, which is why `entity_source_documents` keeps exactly one row per entity/document
 * pair. The re-open is a SECOND statement and deliberately so: the insert's `returning` says whether
 * a row was CREATED, and a created row and a re-opened one are different facts, while
 * `do update … where detached_at is not null returning` collapses them into one `true`. Asking the
 * database twice, each time for the thing only it can answer, is what keeps "is this a new
 * contribution?" unambiguous.
 *
 * The third case is why the return value exists at all: `confidence` must mean "how many documents
 * agree", never "how many times we tried", and a replay and a revival both ran a statement.
 *
 * @param tx - Transaction the write path is already in.
 * @param entityId - The row the document contributed to.
 * @param documentId - The `stack_documents` row that stated it.
 * @param stackId - Stack both rows must belong to; scoping prevents a cross-stack contribution.
 * @returns Which of the three cases this statement was.
 */
export async function recordContribution(
  tx: DatabaseHandle,
  entityId: string,
  documentId: string,
  stackId: string,
): Promise<ContributionOutcome> {
  const inserted = await tx.execute<{ entity_id: string }>(sql`
    insert into entity_source_documents (entity_id, document_id, stack_id)
    values (${entityId}, ${documentId}, ${stackId})
    on conflict (entity_id, document_id) do nothing
    returning entity_id
  `);
  if (inserted.length > 0) return "new";
  const revived = await tx.execute<{ entity_id: string }>(sql`
    update entity_source_documents
    set detached_at = null
    where entity_id = ${entityId} and document_id = ${documentId}
      and detached_at is not null
    returning entity_id
  `);
  return revived.length > 0 ? "revived" : "replayed";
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
