/**
 * @file packages/llmwiki-kg/ts/src/core/source-forget.ts
 * @description Retires the GRAPH rows a source ALONE supported, as one step of forgetting
 * that source.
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
 * ## The rule, exactly, for each kind of row
 *
 * An ENTITY is retired when it has at least one supporting document whose `storage_path` is this
 * source, AND no supporting document whose `storage_path` is anything else.
 *
 * A RELATIONSHIP is retired by the SAME two clauses over `relationship_source_documents`, which is
 * what lets a retraction reach an edge whose endpoints both survive. Retiring an entity also
 * cascades its edges through `ontology_relationships.from_entity_id` / `to_entity_id ... on delete
 * cascade`, so the relationship statement only ever has to name edges nothing else supports.
 *
 * An edge with NO support rows at all is never retired by the relationship statement above. An
 * ENTITY that loses its last support row IS retired, and that cascade then takes its edges with it
 * — including edges that had no support rows of their own. An entity with no attribution at all is
 * never retired: absence of attribution is not ownership. That is the rule this
 * module exists to protect rather than a detail of it: every entity and every edge written before
 * `relationship_source_documents` existed has zero rows there, and so does every row a path that
 * holds no document wrote. Absence of attribution is UNKNOWN, never "this source owned it", and a
 * rule that read absence as ownership would delete the whole pre-existing graph on the first
 * retraction.
 *
 * Every statement binds `stack_id` for the rows AND for the joined documents, so a sibling Stack
 * holding the same `storage_path` is untouched: two Stacks may ingest one source identity, and that
 * is the shape a lost scope clause would silently reach across.
 *
 * ## Both statements of each rule are written ONCE
 *
 * The predicate that deletes and the predicate that COUNTS are the same text, spliced from one
 * fragment per kind ({@link entitySupportedOnlyBy}, {@link relationshipSupportedOnlyBy}). A count
 * written a second time by hand is the shape that drifts: it would keep answering a plausible number
 * after a change to the delete, which is exactly the number a client is told.
 *
 * These functions must run BEFORE the `stack_documents` delete: the support rows they read cascade
 * away with it. They are therefore helpers composed by `forgetDocumentRows` and are deliberately not
 * a way to forget a source on their own — the document delete remains the one place a source stops
 * being a source.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

/**
 * The entity half of the rule, as one fragment: `entity` is supported by `source`, and by nothing
 * else.
 *
 * Written against the alias `entity` so a caller can splice it both into a `delete` and into a
 * nested `exists` over `ontology_entities entity`.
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
          and document.stack_id = ${stackId}
          and document.storage_path = ${source}
      )
      and not exists (
        select 1
        from entity_source_documents support
        join stack_documents document on document.id = support.document_id
        where support.entity_id = entity.id
          and support.stack_id = ${stackId}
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
          and document.stack_id = ${stackId}
          and document.storage_path = ${source}
      )
      and not exists (
        select 1
        from relationship_source_documents support
        join stack_documents document on document.id = support.document_id
        where support.relationship_id = edge.id
          and support.stack_id = ${stackId}
          and document.stack_id = ${stackId}
          and document.storage_path <> ${source}
      )`;
}

/**
 * Retires every entity — and, through the cascade, every relationship it carried — that `source`
 * alone supported in `stackId`.
 *
 * Must run while the source's `stack_documents` rows still exist, because the predicate reads its
 * support from `entity_source_documents`, which cascades away with them.
 *
 * @param tx - Transaction carrying the deletion; the caller binds the tenant.
 * @param stackId - Stack the source belongs to; scoping prevents a cross-stack delete.
 * @param source - Source identity recorded at ingest time, matched against `storage_path`.
 */
export async function retireGraphRowsOnlySupportedBy(
  tx: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<void> {
  await tx.execute(sql`
    delete from ontology_entities entity
    where ${entitySupportedOnlyBy(stackId, source)}
  `);
}

/**
 * Retires every relationship that `source` alone stated in `stackId`, whatever its endpoints did.
 *
 * Runs BEFORE {@link retireGraphRowsOnlySupportedBy}, and that order is load-bearing twice over: an
 * entity delete cascades its edges AND their support rows away, so after it this statement could
 * neither see the support it needs nor tell an unattributed edge from one whose attribution just
 * disappeared with the entity.
 *
 * @param tx - Transaction carrying the deletion; the caller binds the tenant.
 * @param stackId - Stack the source belongs to; scoping prevents a cross-stack delete.
 * @param source - Source identity recorded at ingest time, matched against `storage_path`.
 */
export async function retireRelationshipsOnlySupportedBy(
  tx: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<void> {
  await tx.execute(sql`
    delete from ontology_relationships edge
    where ${relationshipSupportedOnlyBy(stackId, source)}
  `);
}

/**
 * How many relationships forgetting `source` will retire, counted with the SAME predicate the
 * deletion uses.
 *
 * TWO PATHS, ONE NUMBER, because a retirement removes edges two ways and a client told about only
 * one of them would be told the others did not happen: the edges this source alone stated
 * ({@link relationshipSupportedOnlyBy}) and the edges carried by the entities it alone supported,
 * which leave through the cascade. Both fragments are spliced, neither is re-written.
 *
 * Read-only: call it before the deletion, on the same transaction, to report what that deletion
 * is about to do. After the deletion the answer is `0`, because the support rows are gone.
 *
 * @param tx - Transaction the count runs on; the caller binds the tenant.
 * @param stackId - Stack to count within.
 * @param source - Source identity that is about to be forgotten.
 * @returns The number of relationship rows the retirement will delete.
 */
export async function countRelationshipsRetiredBy(
  tx: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<number> {
  const rows = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n
    from ontology_relationships edge
    where (${relationshipSupportedOnlyBy(stackId, source)}
      or exists (
        select 1 from ontology_entities entity
        where entity.id in (edge.from_entity_id, edge.to_entity_id)
          and ${entitySupportedOnlyBy(stackId, source)}
      ))
  `);
  return rows[0]?.n ?? 0;
}

/**
 * How many entities forgetting `source` will retire, counted with the SAME predicate the deletion
 * uses.
 *
 * Read-only, and reported beside {@link countRelationshipsRetiredBy} for the same reason: a number
 * a client is told must be the number the deletion applies, not a difference measured across a
 * compile that may have written rows of its own.
 *
 * @param tx - Transaction the count runs on; the caller binds the tenant.
 * @param stackId - Stack to count within.
 * @param source - Source identity that is about to be forgotten.
 * @returns The number of entity rows the retirement will delete.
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
  `);
  return rows[0]?.n ?? 0;
}
