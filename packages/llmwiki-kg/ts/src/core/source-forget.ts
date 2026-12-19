/**
 * @file packages/llmwiki-kg/ts/src/core/source-forget.ts
 * @description Retires the GRAPH rows a source ALONE supported, as one step of forgetting
 * that source — as a fact about VALIDITY, never as an erasure.
 *
 * ## Why forgetting a source needs a second statement at all
 *
 * `forgetDocumentRows` deletes the source's `stack_documents` row and lets the foreign keys
 * cascade `document_chunks`, `entity_source_documents`, `relationship_source_documents` and
 * `kg_evidence` away. That retires the source's TEXT and its contribution RECORDS, but not its
 * compiled knowledge: `ontology_entities` and `ontology_relationships` carry no document column,
 * so a retracted source left its entities and relationships in place AND SERVED —
 * `core/graph_read.ts` and `core/stack_graph.ts` read them directly, and the support tables are
 * only a "contributing documents" list beside them.
 *
 * ## Why this is a MARK and not a DELETE (S20c)
 *
 * A hard delete is forbidden here: the graph is becoming a projection of an append-only log, and a
 * deletion that leaves no trace cannot be replayed, so a row that vanished could never be
 * reproduced by a rebuild. The two statements below therefore set `retired_at`
 * (`db/migration_kg_retirement.sql`) and keep the row: `retirementClause()`
 * (`core/retirement-filter.ts`) is exactly `retired_at is null`, and it is the predicate every
 * graph read already splices, so a retired row disappears from the reads while remaining a row.
 *
 * Each closure ALSO states its fact on the caller's transaction — `NodeRetired`, `EdgeRetired` —
 * because a mark nobody records is a projection change no replay can see. T10 measured that these
 * two kinds already state this fact (S20d), so no `Forgotten` kind was minted for it.
 *
 * ## The rule, exactly, for each kind of row
 *
 * An ENTITY is retired when it has at least one supporting document whose `storage_path` is this
 * source, AND no supporting document whose `storage_path` is anything else.
 *
 * A CLOSED ATTRIBUTION IS NOT SUPPORT (S21a). Both halves of that rule read `detached_at is null`,
 * because an attribution a document no longer holds is not evidence that anyone still holds the
 * subject: without the filter, the closed row left behind by an earlier forget counts as ongoing
 * support forever, so forgetting the LAST source of a subject retires nothing and the subject stays
 * served after every source that stated it has left. Measured: two sources both state `Alpha`,
 * forget one and then the other, and the second forget answered `nodesRetired 0` where the baseline
 * retired the node. The served reads filter the same column, so the closure and the reads agree
 * about who supports what.
 *
 * A RELATIONSHIP is retired by the SAME two clauses over `relationship_source_documents`, which is
 * what lets a retraction reach an edge whose endpoints both survive.
 *
 * An edge with NO support rows at all is never retired by the relationship statement above. An
 * ENTITY that loses its last support row IS retired — and, unlike the delete this replaced, the
 * retirement reaches no further than that: an edge is closed only if its OWN attribution names
 * this source and nothing else. An edge that merely hangs off a retired entity keeps its mark
 * cleared, exactly as an unretired edge whose endpoint is retired does today, because "the subject
 * this source alone stated" and "a subject whose neighbour left" are different facts and only the
 * first one was ever this rule.
 *
 * An entity with no attribution at all is never retired: absence of attribution is not ownership.
 * That is the rule this module exists to protect rather than a detail of it: every entity and every
 * edge written before `relationship_source_documents` existed has zero rows there, and so does
 * every row a path that holds no document wrote. Absence of attribution is UNKNOWN, never "this
 * source owned it", and a rule that read absence as ownership would retire the whole pre-existing
 * graph on the first retraction.
 *
 * Every statement binds `stack_id` for the rows AND for the joined documents, so a sibling Stack
 * holding the same `storage_path` is untouched: two Stacks may ingest one source identity, and that
 * is the shape a lost scope clause would silently reach across.
 *
 * ## Both statements of each rule are written ONCE
 *
 * The predicate that closes a row and the predicate that COUNTS are the same text, spliced from one
 * fragment per kind ({@link entitySupportedOnlyBy}, {@link relationshipSupportedOnlyBy}). A count
 * written a second time by hand is the shape that drifts: it would keep answering a plausible number
 * after a change to the closure, which is exactly the number a client is told. Both the closure and
 * its count carry `retirementClause()` too, so they agree about a row that is already closed — the
 * count is what the closure WILL retire, which is zero for a row whose validity is already shut.
 *
 * ## The order the two closures run in, and why it no longer carries weight
 *
 * These helpers are composed by `forgetDocumentRows`, which runs the RELATIONSHIPS first. That order
 * WAS load-bearing while this module deleted: an entity `DELETE` cascaded its edges and their
 * support rows away, so a later relationship statement could neither see the attribution it needs
 * nor tell an unattributed edge from one whose attribution had just gone. A retirement has no
 * cascade — `UPDATE` fires no `on delete` action — so either closure can now run first and the two
 * produce the same rows, the same marks and the same events. The composition keeps the historical
 * order, and nothing below depends on it.
 *
 * These functions must still run BEFORE the document rows are MARKED: they read the source's own
 * support rows, and the mark is what says the source stopped being one. They are therefore helpers
 * composed by `forgetDocumentRows` and are deliberately not a way to forget a source on their own —
 * that function remains the one place a source stops being a source.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

import { edgeRetirement } from "./kg-events/emissions.js";
import { createKgEmitter } from "./kg-events/emitter.js";
import type { EdgeRetiredPayload, NodeRetiredPayload } from "./kg-events/vocabulary.js";
import { retirementClause } from "./retirement-filter.js";
import { bindCallerStack } from "./stack_resolver.js";

/**
 * The one clause that decides whether an attribution row still counts as support: it must not be
 * CLOSED (S21a).
 *
 * Spliced into all four arms of the two rules below, and EXPORTED because it is the same rule a read
 * that answers "who supports this subject" needs: the test helpers that measure supporters splice
 * this fragment instead of re-spelling `detached_at is null`, so the divergence that let a closed
 * attribution count as support in production while a test filtered it out cannot recur — one
 * definition, both sides.
 *
 * @param alias - The attribution table's alias in the statement that splices it.
 * @returns The predicate, ready to be spliced.
 */
export function openSupportClause(alias: "support" | "contribution"): SQL {
  return sql`${sql.raw(alias)}.detached_at is null`;
}

/**
 * The entity half of the rule, as one fragment: `entity` is supported by `source`, and by nothing
 * else.
 *
 * Written against the alias `entity` so a caller can splice it into the closure's `where` and into
 * a nested `exists` over `ontology_entities entity`.
 *
 * @param stackId - Stack both the rows and the documents must belong to.
 * @param source - Source identity, matched against the document's `storage_path`.
 * @returns The predicate, with both bindings already in it.
 */
function entitySupportedOnlyBy(stackId: string, source: string): SQL {
  return sql`entity.stack_id = ${stackId}
      and exists (
        select 1
        from entity_source_documents support
        join stack_documents document on document.id = support.document_id
        where support.entity_id = entity.id
          and support.stack_id = ${stackId}
          and ${openSupportClause("support")}
          and document.stack_id = ${stackId}
          and document.storage_path = ${source}
      )
      and not exists (
        select 1
        from entity_source_documents support
        join stack_documents document on document.id = support.document_id
        where support.entity_id = entity.id
          and support.stack_id = ${stackId}
          and ${openSupportClause("support")}
          and document.stack_id = ${stackId}
          and document.storage_path <> ${source}
      )`;
}

/**
 * The relationship half of the rule, as one fragment: `edge` is supported by `source`, and by
 * nothing else.
 *
 * An edge with NO `relationship_source_documents` rows satisfies neither clause, which is what
 * makes a pre-existing or unattributed edge UNKNOWN rather than unsupported.
 *
 * @param stackId - Stack both the rows and the documents must belong to.
 * @param source - Source identity, matched against the document's `storage_path`.
 * @returns The predicate, with both bindings already in it.
 */
function relationshipSupportedOnlyBy(stackId: string, source: string): SQL {
  return sql`edge.stack_id = ${stackId}
      and exists (
        select 1
        from relationship_source_documents support
        join stack_documents document on document.id = support.document_id
        where support.relationship_id = edge.id
          and support.stack_id = ${stackId}
          and ${openSupportClause("support")}
          and document.stack_id = ${stackId}
          and document.storage_path = ${source}
      )
      and not exists (
        select 1
        from relationship_source_documents support
        join stack_documents document on document.id = support.document_id
        where support.relationship_id = edge.id
          and support.stack_id = ${stackId}
          and ${openSupportClause("support")}
          and document.stack_id = ${stackId}
          and document.storage_path <> ${source}
      )`;
}

/** The identity one closed node row states, read back from the statement that closed it. */
type RetiredNode = { readonly identityKey: string };

/** The claim one closed edge row states, resolved to identity keys rather than to uuids. */
type RetiredEdge = {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
};

/**
 * State the retirements this transaction just applied, on the SAME transaction.
 *
 * Nothing is emitted when nothing was closed, which is what keeps a repeated forget — or a source
 * that supported no graph row at all — a no-op both in the tables and in the log. The Stack is bound
 * first because `EventStore.append` reads the tenant from the transaction's own `app.stack_id`
 * binding, and a caller that reached here with an unbound handle would otherwise fail with an
 * append error instead of reporting what it retired.
 *
 * @param tx - Transaction that carries both the closure and these appends.
 * @param stackId - Stack the events belong to.
 * @param payloads - One retirement per closed row.
 */
async function stateRetirements(
  tx: DatabaseHandle,
  stackId: string,
  payloads: readonly (NodeRetiredPayload | EdgeRetiredPayload)[],
): Promise<void> {
  if (payloads.length === 0) return;
  await bindCallerStack(tx, stackId, null);
  const emitter = createKgEmitter(tx, stackId);
  for (const payload of payloads) await emitter.emit(payload);
}

/**
 * Closes the validity of every entity that `source` alone supported in `stackId`, and states each
 * closure.
 *
 * The row is KEPT and marked (S20c): `retired_at` is the mark every graph read filters on, so the
 * entity stops being served without being erased. Nothing else is closed with it — the delete this
 * replaced cascaded its edges, and a mark cascades nothing.
 *
 * Must run while the source's `stack_documents` rows still exist, because the predicate reads its
 * support from `entity_source_documents`, which cascades away with them.
 *
 * @param tx - Transaction carrying the closure; the caller binds the tenant.
 * @param stackId - Stack the source belongs to; scoping prevents a cross-stack retirement.
 * @param source - Source identity recorded at ingest time, matched against `storage_path`.
 */
export async function retireGraphRowsOnlySupportedBy(
  tx: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<void> {
  // The DECISION is this read; the CLOSURE is the fact below and the projection that writes it (S13).
  // The `update` this replaces decided and wrote in one statement, which is exactly what the flip
  // separates: a row's validity is the log's to state, not a command's to author.
  const rows = await tx.execute<RetiredNode>(sql`
    select entity.identity_key as "identityKey"
    from ontology_entities entity
    where ${entitySupportedOnlyBy(stackId, source)}
      ${retirementClause("entity")}
  `);
  await stateRetirements(
    tx,
    stackId,
    rows.map((row): NodeRetiredPayload => ({ eventType: "NodeRetired", identityKey: row.identityKey })),
  );
}

/**
 * Closes the validity of every relationship that `source` alone stated in `stackId`, whatever its
 * endpoints did, and states each closure.
 *
 * The claim is read back from the statement that closed it, joined to the endpoints for their
 * IDENTITY KEYS: an edge stream is the full identity tuple (S3, S14) and a database-owned uuid
 * cannot be rebuilt from the log, so the event names the keys and never the ids.
 *
 * @param tx - Transaction carrying the closure; the caller binds the tenant.
 * @param stackId - Stack the source belongs to; scoping prevents a cross-stack retirement.
 * @param source - Source identity recorded at ingest time, matched against `storage_path`.
 */
export async function retireRelationshipsOnlySupportedBy(
  tx: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<void> {
  // The same split as the entity half: this SELECT decides which slots the source alone stated, the
  // events below state the closure, and the projection writes the mark.
  const rows = await tx.execute<RetiredEdge>(sql`
    select source_entity.identity_key as "from",
           target_entity.identity_key as "to",
           edge.type, edge.polarity, edge.modality
    from ontology_relationships edge
    join ontology_entities source_entity on source_entity.id = edge.from_entity_id
    join ontology_entities target_entity on target_entity.id = edge.to_entity_id
    where ${relationshipSupportedOnlyBy(stackId, source)}
      ${retirementClause("edge")}
  `);
  await stateRetirements(
    tx,
    stackId,
    // The ground is this path's own: it has no caller identity to carry, so the actor states the
    // path itself — PROVIDED, NOT VERIFIED, as every actor here is.
    rows.map((row): EdgeRetiredPayload =>
      edgeRetirement(row, { reason: "sources alone supported this edge", actor: "source-forget" }),
    ),
  );
}

/**
 * How many relationships forgetting `source` will retire, counted with the SAME predicate the
 * closure uses.
 *
 * ONE PATH, ONE NUMBER. The delete this replaced retired edges two ways — by their own attribution,
 * and through the cascade its entity `DELETE` fired — so the count carried both arms. A retirement
 * cascades nothing, so the second arm is gone rather than quietly over-reporting: what this answers
 * is exactly the set of edges {@link retireRelationshipsOnlySupportedBy} closes.
 *
 * Read-only: call it before the closure, on the same transaction, to report what that closure is
 * about to do. Afterwards the answer is `0`, because the support rows the predicate is made of went
 * with the source's document rows — not because the graph rows left.
 *
 * @param tx - Transaction the count runs on; the caller binds the tenant.
 * @param stackId - Stack to count within.
 * @param source - Source identity that is about to be forgotten.
 * @returns The number of relationship rows the closure will close.
 */
export async function countRelationshipsRetiredBy(
  tx: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<number> {
  const rows = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n
    from ontology_relationships edge
    where ${relationshipSupportedOnlyBy(stackId, source)}
      ${retirementClause("edge")}
  `);
  return rows[0]?.n ?? 0;
}

/**
 * How many entities forgetting `source` will retire, counted with the SAME predicate the closure
 * uses.
 *
 * Read-only, and reported beside {@link countRelationshipsRetiredBy} for the same reason: a number
 * a client is told must be the number the closure applies, not a difference measured across a
 * compile that may have written rows of its own.
 *
 * @param tx - Transaction the count runs on; the caller binds the tenant.
 * @param stackId - Stack to count within.
 * @param source - Source identity that is about to be forgotten.
 * @returns The number of entity rows the closure will close.
 */
export async function countEntitiesRetiredBy(
  tx: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<number> {
  const rows = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n
    from ontology_entities entity
    where ${entitySupportedOnlyBy(stackId, source)}
      ${retirementClause()}
  `);
  return rows[0]?.n ?? 0;
}
