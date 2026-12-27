/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/neighbourhood-on-transaction.ts
 * @description The DB-backed `RelationshipEdgeSource` the engine retrieves through: one indexed
 * read of `ontology_relationships` over the compile's own change set, projected by the pure helper
 * that already exists — and the sibling read of `ontology_entities` its node pass is projected
 * from (S2, S9).
 *
 * ## Why the port is satisfied here and not inside the engine
 *
 * `neighbourhood.ts` declares the port and refuses to implement it, for a reason it states: a
 * loader with no caller is dead production code. This unit is the caller. The engine keeps taking an
 * injected source, so a suite still drives it with a fixed edge list and this module is the only
 * place a transaction is opened for retrieval — the boundary the port exists to draw.
 *
 * ## The query, and why it needs no migration
 *
 * `stack_id`, `from_entity_id` and `to_entity_id` are the three indexed columns
 * (`packages/llmwiki-kg/db/schema.sql:206-208`), so the neighbourhood read is covered by indexes
 * that shipped long before this feature. The filter is the diff's own scope: edges of this Stack
 * whose `from` OR `to` is one of the entities the compile touched, which is what
 * `selectCandidatePairs` would filter for anyway — doing it in SQL is what keeps the read
 * proportional to the change set instead of to the graph.
 *
 * The endpoint names come from a LEFT JOIN on the entity rows, and they are OPTIONAL in the row
 * type: a name the join cannot resolve is `NULL` and stays absent rather than becoming the string
 * `"null"`, which would silently disable the normalizer's fallback to the entity id.
 *
 * ## Why an empty change set issues no statement at all
 *
 * `in`/`any` over an empty list is either a syntax error or a guaranteed-empty scan, and a compile
 * that touched nothing is a normal outcome (a document with no extractable entities). Answering
 * `[]` here keeps that outcome free and keeps the rule "the query only runs when there is something
 * to ask about" in one place instead of in the caller.
 *
 * ## Why the entity rows are read here, beside the edges
 *
 * The engine's node rules need a name and a class per touched entity, and the change set carries
 * row IDS — so the projection is a READ, not an inference from `PreparedIngest.entityIds`, which
 * is a folded name→id map with no class in it. It lives in this module because it is the same kind
 * of read as {@link relationshipEdgesOnTransaction}: the same transaction, the same diff scope, and
 * the same empty-change-set short circuit before any statement. A caller that holds an already
 * projected node list (`selectNodeCandidates`) still passes it directly, and then no read happens
 * here at all.
 *
 * ## Rejected edges are not part of the scan
 *
 * An edge whose `ontology_verdict` is `rejected` was never admitted to the graph, so it is excluded
 * here — at the earliest read, before candidate derivation — whatever the rejection reason
 * (`SUBJECT_TYPE_NOT_IN_DOMAIN` or any other). Only `rejected` is excluded: `accepted` and every
 * null-like/unjudged value stay candidates. The filter lives in this statement, not in the shared
 * `retirement-filter.ts` helper, which serves every live-edge read.
 *
 * Read-only (S9): this module issues `select`s and writes nothing.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import { toPostgresArrayLiteral } from "../aks_serializers.js";
import { retirementClause } from "../retirement-filter.js";
import { toRelationshipEdges } from "./neighbourhood.js";
import type { RelationshipEdgeSource } from "./neighbourhood.js";
import type { GraphNode } from "./node-candidates.js";
import type { GraphChange, RelationshipEdge } from "./types.js";

/**
 * One joined relationship row as the database returns it.
 *
 * A `type` alias and not an `interface`: `tx.execute` constrains its row type to
 * `Record<string, unknown>`, and only an object type alias carries the implicit index signature
 * that satisfies it — the same form the lint modules use for the same reason.
 */
type EdgeRow = {
  readonly id: string;
  readonly from_entity_id: string;
  readonly to_entity_id: string;
  readonly type: string;
  readonly from_name: string | null;
  readonly to_name: string | null;
  /** The force the row states, nullable: NULL means the row states none (S10). */
  readonly polarity: string | null;
  readonly modality: string | null;
};

/**
 * One entity row as the database returns it, in the three columns a node claim needs.
 *
 * A `type` alias for the reason {@link EdgeRow} is one: `tx.execute` constrains its row type to
 * `Record<string, unknown>`.
 */
type EntityRow = {
  readonly id: string;
  readonly stack_id: string;
  readonly name: string;
  readonly type: string;
};

/**
 * Where the change set's entity rows are read from.
 *
 * A port and not a function so a caller can hand over an already projected list instead — the same
 * substitution point `RelationshipEdgeSource` gives the edge pass.
 */
export interface EntityNodeSource {
  /**
   * Reads the entity rows the compile's change set names.
   *
   * @param change - The change set, whose stack and touched entities scope the read.
   * @returns The nodes, ordered by row id; empty when the diff touched nothing.
   */
  nodesFor(change: GraphChange): Promise<readonly GraphNode[]>;
}

/**
 * Reads the edges incident to one compile's change set, on the caller's transaction.
 *
 * The transaction is the caller's for the reason `routes/ingest/compile-chunks.ts` documents: a
 * second connection runs at its own READ COMMITTED snapshot and cannot see the rows the compile
 * wrote, so it would retrieve the graph as it stood BEFORE the compile — an empty neighbourhood
 * over a diff that is about to land.
 *
 * @param tx - The transaction the compile is writing in; the caller has bound its tenant.
 * @returns The port the engine retrieves through.
 */
export function relationshipEdgesOnTransaction(tx: Database): RelationshipEdgeSource {
  return {
    async edgesFor(change: GraphChange): Promise<readonly RelationshipEdge[]> {
      if (change.touchedEntityIds.length === 0) return [];
      const touched = toPostgresArrayLiteral(change.touchedEntityIds);
      // Exclude every rejected edge regardless of rejection reason: a rejected edge was never
      // admitted to the graph, so it can neither contradict nor be paired with.
      const rows = await tx.execute<EdgeRow>(sql`
        select relationship.id::text as id,
               relationship.from_entity_id::text as from_entity_id,
               relationship.to_entity_id::text as to_entity_id,
               relationship.type as type,
               relationship.polarity as polarity,
               relationship.modality as modality,
               source_entity.name as from_name,
               target_entity.name as to_name
        from ontology_relationships relationship
        left join ontology_entities source_entity on source_entity.id = relationship.from_entity_id
        left join ontology_entities target_entity on target_entity.id = relationship.to_entity_id
        where relationship.stack_id = ${change.stackId}
          and (
            relationship.from_entity_id = any(${touched}::uuid[])
            or relationship.to_entity_id = any(${touched}::uuid[])
          )
          and relationship.ontology_verdict is distinct from 'rejected'
          ${retirementClause("relationship")}
        order by relationship.id
      `);
      return toRelationshipEdges(rows, change.stackId);
    },
  };
}

/**
 * The entity rows one compile's change set names, read on the caller's transaction.
 *
 * Shaped as a port and not as a bare function so a caller can drive {@link selectNodeCandidates}
 * with a fixed list instead, exactly as the engine's edge source can: the same seam, the same
 * substitution point.
 *
 * The scope mirrors the edge read: this Stack's rows, among the ids the compile touched, which is
 * the diff and not the graph. The three columns are the ones `GraphNode` carries — no polarity, no
 * modality, no description — because those are the only assertions an entity row makes.
 *
 * @param tx - The transaction the compile is writing in; the caller has bound its tenant.
 * @returns The port the node projection is read through.
 */
export function entityNodesOnTransaction(tx: Database): EntityNodeSource {
  return {
    async nodesFor(change: GraphChange): Promise<readonly GraphNode[]> {
      if (change.touchedEntityIds.length === 0) return [];
      const touched = toPostgresArrayLiteral(change.touchedEntityIds);
      const rows = await tx.execute<EntityRow>(sql`
        select entity.id::text as id,
               entity.stack_id::text as stack_id,
               entity.name as name,
               entity.type as type
        from ontology_entities entity
        where entity.stack_id = ${change.stackId}
          and entity.id = any(${touched}::uuid[])
          ${retirementClause("entity")}
        order by entity.id
      `);
      return rows.map((row) => ({
        id: row.id,
        stackId: row.stack_id,
        name: row.name,
        type: row.type,
      }));
    },
  };
}
