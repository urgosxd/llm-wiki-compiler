/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/shadow-surfaces.ts
 * @description The relations the shadow diff compares: one per surface, per scope, as SQL over the
 * materialized projection and over the live tables.
 *
 * ## Why this is a module of its own
 *
 * It answers one question — WHAT is compared — and `shadow-diff.ts` answers the other two: how the
 * fold is materialized, and what the comparison found. S22 added a second scope over every surface,
 * which took the combined file past the `max-lines` cap; the split follows the seam the two questions
 * already had, and no statement moved between them.
 *
 * ## Why the narrow relations are DERIVED from the widened ones
 *
 * S22c asks for the counts with and without the validity columns, and "without" has to mean exactly
 * the surface B2 named before it — not a second hand-written query that could drift from the first by
 * a column or a filter. Every narrow relation is therefore a projection of its widened counterpart
 * ({@link withoutValidity}), which leaves the widening as the only difference between the two numbers.
 *
 * ## Why the validity marks are BOOLEANS
 *
 * S22b: a rebuild cannot know WHEN a row was closed, only THAT it is, so the compared column is
 * `is not null`. Comparing the timestamp would make a faithful log disagree with the tables about a
 * clock it cannot reproduce — the reason `created_at` is excluded from this surface entirely.
 *
 * ## Why `forgotten_at` is compared at the ATTRIBUTION grain
 *
 * The log states a document's departure once per DOCUMENT (S23's `DocumentForgotten`), and the tables
 * state the same fact twice: on the attribution row (`detached_at`) and on the document row
 * (`forgotten_at`). The projection therefore holds BOTH — the attribution closure and the set of
 * documents that left — and the `forgotten` column compares the table's document mark against the
 * fold's own document-level fact. Before S23 that column was the projection's closure under another
 * name, which is why a closure staged without the mark could not be seen: the comparison derived one
 * side of itself.
 *
 * The grain is the attribution because that is where the surface has a key on both sides (B2's), so
 * a document that supported NOTHING is compared nowhere — an honest limit of the KEY, not of the
 * fact, which the log now states anyway (measured in `document-forget.test.ts`).
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

/** The two SQL relations one surface is compared over. */
interface Sides {
  readonly projected: SQL;
  readonly live: SQL;
}

/** One surface's relations in both scopes. */
export interface ScopedSides {
  readonly widened: Sides;
  readonly narrow: Sides;
}

/**
 * B2's own column list for one side, read off the widened relation so the two cannot drift.
 *
 * @param widened - The widened relation for one side.
 * @param columns - B2's columns for that surface, as a select list.
 * @param openOnly - `true` when the surface excludes closed attributions, as B2 did before S22.
 * @returns The narrow relation.
 */
function withoutValidity(widened: SQL, columns: string, openOnly = false): SQL {
  const narrowed = sql`select ${sql.raw(columns)} from (${widened}) as b2_rows`;
  return openOnly ? sql`${narrowed} where not detached` : narrowed;
}

/**
 * One surface in both scopes, with the narrow relations derived from the widened ones.
 *
 * @param widened - The relations S22 compares.
 * @param columns - B2's columns for this surface.
 * @param openOnly - `true` when a closed attribution was on neither side before S22.
 * @returns Both scopes.
 */
function scoped(widened: Sides, columns: string, openOnly = false): ScopedSides {
  return {
    widened,
    narrow: {
      projected: withoutValidity(widened.projected, columns, openOnly),
      live: withoutValidity(widened.live, columns, openOnly),
    },
  };
}

/** B2's node columns, which S22 leaves exactly as they were. */
const NODE_COLUMNS =
  "identity_key, name, type, description, confidence, ontology_verdict, ontology_rejection_reason, ontology_offending_type";

/** B2's edge columns, plus the identity tuple they are keyed on. */
const EDGE_COLUMNS =
  "from_key, to_key, type, polarity, modality, predicate, description, confidence, ontology_verdict, ontology_rejection_reason, ontology_offending_type";

/** B2's node-attribution columns: the subject's identity and the source's content hash. */
const ENTITY_ATTRIBUTION_COLUMNS = "identity_key, document_hash";

/** B2's edge-attribution columns: the full identity tuple plus the source's content hash. */
const EDGE_ATTRIBUTION_COLUMNS = "from_key, to_key, type, polarity, modality, document_hash";

/**
 * The node surface: B2's columns plus `retired`, from both sides.
 *
 * @param stackId - The Stack being measured.
 * @returns Both scopes.
 */
export function nodeSides(stackId: string): ScopedSides {
  return scoped(
    {
      projected: sql`select identity_key, name, type, description, confidence, ontology_verdict,
          ontology_rejection_reason, ontology_offending_type, retired from pg_temp.kg_shadow_nodes`,
      live: sql`select e.identity_key, e.name, e.type, e.description, e.confidence::real as confidence,
          e.ontology_verdict, e.ontology_rejection_reason, e.ontology_offending_type,
          (e.retired_at is not null) as retired
        from ontology_entities e where e.stack_id = ${stackId}`,
    },
    NODE_COLUMNS,
  );
}

/**
 * The edge surface: B2's columns plus `retired`, keyed on the full identity tuple.
 *
 * @param stackId - The Stack being measured.
 * @returns Both scopes.
 */
export function edgeSides(stackId: string): ScopedSides {
  return scoped(
    {
      projected: sql`select from_key, to_key, type, polarity, modality, predicate, description,
          confidence, ontology_verdict, ontology_rejection_reason, ontology_offending_type, retired
        from pg_temp.kg_shadow_edges`,
      live: sql`select f.identity_key as from_key, t.identity_key as to_key, r.type, r.polarity,
          r.modality, r.predicate, r.description, r.confidence::real as confidence,
          r.ontology_verdict, r.ontology_rejection_reason, r.ontology_offending_type,
          (r.retired_at is not null) as retired
        from ontology_relationships r
        join ontology_entities f on f.id = r.from_entity_id
        join ontology_entities t on t.id = r.to_entity_id
        where r.stack_id = ${stackId}`,
    },
    EDGE_COLUMNS,
  );
}

/**
 * The node attribution surface: `(identity_key, document source_hash)`, plus the two marks.
 *
 * `forgotten` is the DOCUMENT's own fact, materialized from the fold's `forgottenDocuments` set
 * (S23). It is not `detached`: the closure and the departure are two facts at two grains, and the
 * column exists because inferring one from the other made the comparison true by construction.
 *
 * @param stackId - The Stack being measured.
 * @returns Both scopes.
 */
export function entityAttributionSides(stackId: string): ScopedSides {
  return scoped(
    {
      projected: sql`select identity_key, document_hash, detached, forgotten
        from pg_temp.kg_shadow_entity_attribution`,
      live: sql`select e.identity_key, d.source_hash as document_hash,
          (esd.detached_at is not null) as detached, (d.forgotten_at is not null) as forgotten
        from entity_source_documents esd
        join ontology_entities e on e.id = esd.entity_id
        join stack_documents d on d.id = esd.document_id
        where e.stack_id = ${stackId}`,
    },
    ENTITY_ATTRIBUTION_COLUMNS,
    true,
  );
}

/**
 * The edge attribution surface: the full identity tuple plus the document hash, plus the marks.
 *
 * @param stackId - The Stack being measured.
 * @returns Both scopes.
 */
export function edgeAttributionSides(stackId: string): ScopedSides {
  return scoped(
    {
      projected: sql`select from_key, to_key, type, polarity, modality, document_hash, detached,
          forgotten from pg_temp.kg_shadow_edge_attribution`,
      live: sql`select f.identity_key as from_key, t.identity_key as to_key, r.type, r.polarity,
          r.modality, d.source_hash as document_hash,
          (rsd.detached_at is not null) as detached, (d.forgotten_at is not null) as forgotten
        from relationship_source_documents rsd
        join ontology_relationships r on r.id = rsd.relationship_id
        join ontology_entities f on f.id = r.from_entity_id
        join ontology_entities t on t.id = r.to_entity_id
        join stack_documents d on d.id = rsd.document_id
        where r.stack_id = ${stackId}`,
    },
    EDGE_ATTRIBUTION_COLUMNS,
    true,
  );
}
