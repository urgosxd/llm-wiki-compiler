/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/compared-columns.ts
 * @description WHAT the boundary compares, as DATA: four surfaces, each with the key the log can
 * derive and the columns a rebuild has to reproduce, plus the widening that put each column there.
 *
 * ## Why this is data and not four hand-written select lists
 *
 * Two measurements now ask the same question of the same surface, and they must never disagree about
 * it: `shadow-diff.ts` compares the fold against the live tables in `pg_temp`, and `replay-writer.ts`
 * rebuilds from the log ALONE into an empty schema and diffs per column. A column that is compared in
 * one and not the other is a column whose zero means "not counted", which is the failure mode the
 * Manager's step 6 names in as many words. So the surface is written ONCE here, and both measurements
 * derive their select lists, their `pg_temp`/scratch DDL and their per-column counts from it.
 *
 * ## Why every column carries the widening that introduced it
 *
 * `narrow` is B2's surface as it stood before S22, and it is derived by FILTERING this list rather
 * than by writing a second one — so "with and without the validity marks" stays an effect of the
 * widening and nothing else (`vintage: "validity"`, S22). `vintage: "s25"` is the birth-only model
 * column this unit minted: it is COMPARED (step 4) and it is NOT part of B2's narrow surface, which
 * is what makes a mutation on it attributable to that column alone. `vintage: "catalog"` is S31's
 * widening: the classification family was EXCLUDED from B2 and unstated by genesis, so a projection
 * rebuilt from a genesis log lost it INVISIBLY — the one class of loss this feature exists to make
 * impossible. It is compared now, and it is outside the narrow scope for the same reason the other
 * two vintages are.
 *
 * ## Why the keys are B2's and never the row's `id`
 *
 * `id` is database-owned and cannot be rebuilt, which is the reason the acceptance criterion is an
 * `EXCEPT` on identities and not on uuids. Attribution is keyed on the subject's identity plus the
 * document's CONTENT hash: the events name a document by id, so materialization resolves the id to
 * `stack_documents.source_hash`, and an id that names no row becomes a visible
 * `unknown-document:<id>` key instead of a silently dropped attribution.
 */

/** The SQL type a compared column has on BOTH sides, so the comparison is same-type by construction. */
export type ComparedType = "text" | "real" | "boolean";

/**
 * Which widening introduced a column.
 *
 * `b2` — the surface the acceptance criterion started with; `validity` — S22's closure marks, `s25` —
 * the birth-only model column, and `catalog` — S31's classification family. Never reused, never
 * reordered by taste.
 */
export type ColumnVintage = "b2" | "validity" | "s25" | "catalog";

/** One compared column: its name on both sides, its type, and the widening that put it there. */
export interface ComparedColumn {
  readonly name: string;
  readonly type: ComparedType;
  readonly vintage: ColumnVintage;
}

/** The four surfaces, named the way every report and every case names them. */
export type SurfaceName = "nodes" | "edges" | "entity-attribution" | "edge-attribution";

/** One surface: the key both sides are joined on, and every column compared on it. */
export interface ComparedSurface {
  readonly name: SurfaceName;
  /** The scratch table this surface materialises into, without the schema or the shadow prefix. */
  readonly table: string;
  readonly key: readonly string[];
  readonly columns: readonly ComparedColumn[];
}

/** A column that exists in both relations with the same meaning. */
function column(name: string, type: ComparedType, vintage: ColumnVintage): ComparedColumn {
  return { name, type, vintage };
}

/** The catalog family one row states: one decision, ten columns that move together (S31). */
const CATALOG_COLUMNS: readonly ComparedColumn[] = [
  column("classification_state", "text", "catalog"),
  column("canonical_type", "text", "catalog"),
  column("support_state", "text", "catalog"),
  column("jev_choice", "text", "catalog"),
  column("jev_confidence", "real", "catalog"),
  column("jev_top_probability", "real", "catalog"),
  column("jev_model", "text", "catalog"),
  column("catalog_version", "text", "catalog"),
  column("classifier_version", "text", "catalog"),
];

/**
 * The columns both graph tables state in the same shape: the description, the confidence, the verdict
 * trio, the validity mark and the birth-only model.
 *
 * Written ONCE and spread into both lists, because two copies of a nine-entry tail drift by a column and
 * the surface then compares two different things depending on which table you ask about.
 */
const BOTH_TABLES: readonly ComparedColumn[] = [
  column("description", "text", "b2"),
  column("confidence", "real", "b2"),
  column("ontology_verdict", "text", "b2"),
  column("ontology_rejection_reason", "text", "b2"),
  column("ontology_offending_type", "text", "b2"),
  column("retired", "boolean", "validity"),
  column("extracted_by_model", "text", "s25"),
];

/** B2's node columns, S22's validity mark, S25's birth-only model and S31's catalog family. */
const NODE_COLUMNS: readonly ComparedColumn[] = [
  column("name", "text", "b2"),
  column("type", "text", "b2"),
  ...BOTH_TABLES,
  ...CATALOG_COLUMNS,
];

/** The same three families for an edge slot, whose key carries the full identity tuple. */
const EDGE_COLUMNS: readonly ComparedColumn[] = [
  column("predicate", "text", "b2"),
  ...BOTH_TABLES,
  ...CATALOG_COLUMNS,
  // The edge table's catalog decision carries one column the node's does not.
  column("compatibility", "text", "catalog"),
];

/** The two attribution marks: the closure of one attribute, and the departure of its document. */
const ATTRIBUTION_MARKS: readonly ComparedColumn[] = [
  column("detached", "boolean", "validity"),
  column("forgotten", "boolean", "validity"),
];

/** One edge's identity tuple, which is also its stream key (S3, S14). */
const EDGE_KEY = ["from_key", "to_key", "type", "polarity", "modality"] as const;

/**
 * Every compared surface, keyed on the identity the log can derive.
 *
 * The node surface has no `id` and the edge surface has no endpoint uuids; attribution has neither a
 * subject id nor a document id. Those are the rows' database-owned addresses, and the whole reason the
 * criterion is stated on identities.
 */
export const COMPARED_SURFACES: readonly ComparedSurface[] = [
  {
    name: "nodes",
    table: "nodes",
    key: ["identity_key"],
    columns: NODE_COLUMNS,
  },
  {
    name: "edges",
    table: "edges",
    key: [...EDGE_KEY],
    columns: EDGE_COLUMNS,
  },
  {
    name: "entity-attribution",
    table: "entity_attribution",
    key: ["identity_key", "document_hash"],
    columns: ATTRIBUTION_MARKS,
  },
  {
    name: "edge-attribution",
    table: "edge_attribution",
    key: [...EDGE_KEY, "document_hash"],
    columns: ATTRIBUTION_MARKS,
  },
];

/**
 * The key and the columns of one surface, as one comma-separated select list.
 *
 * Used by both measurements so a `select` can never name a column the comparison does not count.
 *
 * @param surface - The surface to list.
 * @param only - Which vintages to include; the default is every compared column.
 * @returns `identity_key, name, …` in report order.
 */
export function selectList(
  surface: ComparedSurface,
  only: (compared: ComparedColumn) => boolean = () => true,
): string {
  return [...surface.key, ...surface.columns.filter(only).map((entry) => entry.name)].join(", ");
}

/**
 * The column names of one surface that one scope compares, in report order.
 *
 * @param surface - The surface to list.
 * @param only - Which vintages to include; the default is every compared column.
 * @returns The names, without the key.
 */
export function columnNames(
  surface: ComparedSurface,
  only: (compared: ComparedColumn) => boolean = () => true,
): readonly string[] {
  return surface.columns.filter(only).map((entry) => entry.name);
}

/** B2's own surface: everything the criterion compared before S22 widened it. */
export const isB2 = (compared: ComparedColumn): boolean => compared.vintage === "b2";

/**
 * The `create table` body of one compared surface, for a materialized projection.
 *
 * The key columns are `text` and the compared columns carry {@link ComparedColumn.type}, so the
 * scratch relation and the live relation are same-type and the diff is exact — the reason
 * `confidence` is `real` on both sides instead of a float64 that would differ by rounding.
 *
 * @param surface - The surface to describe.
 * @returns The parenthesised column list.
 */
export function tableBody(surface: ComparedSurface): string {
  const key = surface.key.map((name) => `${name} text`);
  const compared = surface.columns.map((entry) => `${entry.name} ${entry.type}`);
  return [...key, ...compared].join(", ");
}
