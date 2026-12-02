/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/neighbourhood.ts
 * @description The neighbourhood PORT the engine retrieves through, and the pure row
 * projection that turns snake_case database columns into the camelCase edge (S1, S9).
 *
 * ## What is built here, and what is deliberately NOT
 *
 * Two things are built: the interface a caller satisfies to hand the engine the
 * compile's neighbourhood, and {@link toRelationshipEdges}, the pure projection from
 * database rows. Nothing else. The DB-backed `RelationshipEdgeSource` implementation
 * is deliberately NOT here: this module stays the port and the projection, and the
 * loader lives beside it in `neighbourhood-on-transaction.ts`, published by the unit
 * that decides when the engine runs rather than by the phase that declared the port.
 *
 * ## The query that implementation will run, and why it needs no migration (S9)
 *
 * For each `touchedEntityId` of the change set it reads `ontology_relationships`
 * filtered by `stack_id` and by `from_entity_id` OR `to_entity_id`. All three
 * columns are ALREADY indexed — `idx_rels_stack` (`db/schema.sql:111`),
 * `idx_rels_from` (:113) and `idx_rels_to` (:115) — so the neighbourhood query is
 * covered by the indexes that exist today. It needs NO new column, NO new index and
 * NO migration, which is why this slice writes no DDL, and why S9's "free
 * retrieval" claim is a statement about indexes rather than a hope.
 *
 * ## Why this module performs no I/O
 *
 * It operates on the port only: the interface above it and a pure function over rows
 * below it. No driver, no connection, no client, no embeddings — the only retrieval
 * cost the engine can have is the caller's, and the only billable call in the whole
 * engine stays the single classifier request per candidate.
 */

import type { Modality, Polarity } from "../claim-force.js";
import type { GraphChange, RelationshipEdge } from "./types.js";

/**
 * One `ontology_relationships` row as the database returns it.
 *
 * The endpoint names are OPTIONAL and nullable because they come from a join the
 * caller may not perform: a loader that resolves no labels must be able to say so
 * with `NULL`/absence rather than with the string `"null"`.
 *
 * `polarity` and `modality` are nullable for the same reason the columns are: a row
 * that states no force is a row that asserts what it always asserted, and absence has
 * to survive the projection so ONE place — the normalizer — decides what it means.
 */
export interface NeighbourhoodRow {
  readonly id: string;
  readonly from_entity_id: string;
  readonly to_entity_id: string;
  readonly type: string;
  readonly from_name?: string | null;
  readonly to_name?: string | null;
  readonly polarity?: string | null;
  readonly modality?: string | null;
}

/**
 * Where the engine gets the compile's neighbourhood (S1).
 *
 * Injected rather than reached for, exactly as the Jev client is (S8, S12): the
 * engine performs no I/O of its own, so a suite can hand it a fixed edge list and a
 * production caller can hand it the indexed query without the engine knowing which
 * happened.
 */
export interface RelationshipEdgeSource {
  /**
   * Reads the edges incident to the compile's change set.
   *
   * @param change - The compile's change set, whose stack and touched entities scope the read.
   * @returns The incident edges, in the order the source returned them.
   */
  edgesFor(change: GraphChange): Promise<readonly RelationshipEdge[]>;
}

/**
 * A SQL endpoint label, or absence — never the string `"null"`.
 *
 * The distinction matters downstream: `undefined` makes the normalizer fall back to
 * the entity id, while a `"null"` label would render as a name and silently disable
 * that fallback.
 *
 * @param name - The nullable column value.
 * @returns The name, or `undefined` when the column is absent or `NULL`.
 */
function presentName(name: string | null | undefined): string | undefined {
  return name === null || name === undefined ? undefined : name;
}

/**
 * One half of a row's stated force, carried only when the row stated one.
 *
 * Not validated here: this is a projection, and a value outside the vocabulary is either a corrupt
 * database (the two CHECKs forbid it) or a hand-built row in a test. `storedForceOf` refuses it at
 * the one place that turns a row into a claim, so the refusal is one rule rather than two.
 *
 * @param value - The nullable column value.
 * @returns The stored value, or `undefined` when the row states nothing.
 */
function presentForce<T extends Polarity | Modality>(
  value: string | null | undefined,
): T | undefined {
  return value === null || value === undefined ? undefined : (value as T);
}

/**
 * Projects one row, omitting the endpoint names the row does not have.
 *
 * @param row - The database row.
 * @param stackId - The stack the query was scoped to.
 * @returns The edge, with no field invented for an absent name.
 */
function edgeOf(row: NeighbourhoodRow, stackId: string): RelationshipEdge {
  const fromName = presentName(row.from_name);
  const toName = presentName(row.to_name);
  const polarity = presentForce<Polarity>(row.polarity);
  const modality = presentForce<Modality>(row.modality);
  return {
    id: row.id,
    stackId,
    fromEntityId: row.from_entity_id,
    toEntityId: row.to_entity_id,
    type: row.type,
    ...(polarity === undefined ? {} : { polarity }),
    ...(modality === undefined ? {} : { modality }),
    ...(fromName === undefined ? {} : { fromName }),
    ...(toName === undefined ? {} : { toName }),
  };
}

/**
 * Projects database rows into the edges the engine groups (S1, S9).
 *
 * The order and the length of the input are preserved exactly: sorting or
 * de-duplicating here would make the engine's output a property of this projection
 * instead of a property of the graph, and the grouping module already decides what a
 * duplicate edge means.
 *
 * @param rows - The rows the caller's neighbourhood query returned.
 * @param stackId - The stack the query was scoped to.
 * @returns One edge per row, in the caller's order.
 */
export function toRelationshipEdges(
  rows: readonly NeighbourhoodRow[],
  stackId: string,
): readonly RelationshipEdge[] {
  return rows.map((row) => edgeOf(row, stackId));
}
