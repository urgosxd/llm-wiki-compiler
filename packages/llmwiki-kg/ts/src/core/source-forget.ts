/**
 * @file packages/llmwiki-kg/ts/src/core/source-forget.ts
 * @description Retires the GRAPH rows a source ALONE supported, as one step of forgetting
 * that source.
 *
 * ## Why forgetting a source needs a second statement at all
 *
 * `forgetDocumentRows` deletes the source's `stack_documents` row and lets the foreign keys
 * cascade `document_chunks`, `entity_source_documents` and `kg_evidence` away. That retires
 * the source's TEXT and its contribution RECORDS, but not its compiled knowledge:
 * `ontology_entities` and `ontology_relationships` carry no document column, so a retracted
 * source left its entities and relationships in place AND SERVED — `core/graph_read.ts` and
 * `core/stack_graph.ts` read `ontology_entities` directly, and `entity_source_documents` is
 * only a secondary "contributing documents" list beside them.
 *
 * ## The rule, exactly
 *
 * An ENTITY is retired when it has at least one supporting document whose `storage_path` is
 * this source, AND no supporting document whose `storage_path` is anything else. Retiring the
 * entity cascades its relationships through `ontology_relationships.from_entity_id` /
 * `to_entity_id ... on delete cascade`, which is why no edge is ever deleted by endpoint here.
 *
 * An entity with NO `entity_source_documents` rows at all is NEVER retired: it was not
 * necessarily this source's, and absence of support is not evidence of ownership.
 *
 * Both statements of the rule — "this source supports it" and "nothing else does" — read
 * `entity_source_documents`, which is exactly why the retirement MUST run BEFORE the
 * `stack_documents` delete: that cascade is what destroys the support information the
 * predicate is made of. {@link retireGraphRowsOnlySupportedBy} is therefore a helper composed
 * by `forgetDocumentRows` and is deliberately not a way to forget a source on its own — the
 * document delete remains the one place a source stops being a source.
 *
 * ## The stated limitation, deliberately not an oversight
 *
 * A RELATIONSHIP between two entities that both survive is NOT retired, even if this source
 * was the only one that stated it. `kg_evidence.candidate_ref` for a relationship is a
 * RUN-SCOPED TEXT KEY (`relationship:<documentId>:<from>|<predicate>|<to>`, written at
 * `routes/ingest/candidates.ts:100-107`), never the relationship's UUID, so a relationship row
 * cannot be attributed to the documents that stated it. Reconstructing that key to match rows
 * would couple the deletion to a classifier format that is free to change, which is a worse
 * contract than a documented gap: an edge whose endpoints both still have a source stays, and
 * a later compile that no longer states it removes it by the ordinary reconcile.
 *
 * Every statement binds `stack_id`, so a sibling Stack holding the same `storage_path` is
 * untouched: two Stacks may ingest one source identity, and that is the shape a lost scope
 * clause would silently reach across.
 */
import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

/**
 * Retires every entity — and, through the cascade, every relationship — that `source` alone
 * supported in `stackId`.
 *
 * Must run while the source's `stack_documents` rows still exist, because the predicate reads
 * its support from `entity_source_documents`, which cascades away with them.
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
    where entity.stack_id = ${stackId}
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
      )
  `);
}
