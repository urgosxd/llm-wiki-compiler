/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/shadow-surfaces.ts
 * @description The relations the boundary compares: the LIVE table as one relation per surface, and
 * the materialized projection beside it — in both scopes.
 *
 * ## Why this is a module of its own
 *
 * It answers one question — WHAT is compared, on the live side — while `compared-columns.ts` answers
 * WHICH columns are compared at all, and `shadow-diff.ts` answers the other two: how the fold is
 * materialized (now `projection-materialization.ts`, shared with the replay writer) and what the
 * comparison found. S22 added a second scope over every surface, which took the combined file past
 * the `max-lines` cap; the split follows the seam the two questions already had.
 *
 * ## Why the narrow relations are DERIVED from the widened ones
 *
 * S22c asks for the counts with and without the validity columns, and "without" has to mean exactly
 * the surface B2 named before it — not a second hand-written query that could drift from the first by
 * a column or a filter. Every narrow relation is therefore a projection of its widened counterpart
 * ({@link withoutValidity}), and the vintage list it keeps is `compared-columns.ts`'s
 * {@link isB2} rather than a list here: the widening stays the ONLY difference between the two
 * numbers, including for the column S25 added.
 *
 * ## Why the validity marks are compared BY VALUE, and were BOOLEANS until `(c)`
 *
 * S22b compared them as `is not null`, and `S35` found the mechanism behind that choice: the three
 * wall-clock columns (`retired_at`, `detached_at` and the `updated_at` class) were each compared as a
 * BOOLEAN, and the boolean is why their VALUES were never looked at — a comparison that asks "does it
 * have a value" cannot surface "the value is not the event's time". Under the flip the projection
 * writes the dating fact's own instant (`NodeRetired.occurredAt`, `DocumentDetached.occurredAt`), so
 * the value IS reproducible and the boundary compares it, in UTC ISO-8601 on both sides
 * ({@link ISO_UTC}). Nothing is compared as existence on this surface except `forgotten`, whose
 * instant the log does not state at all (see `compared-columns.ts`'s `mark` kind).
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
 * The grain is the attribution because that is where the surface has a key on both sides (B2's), so a
 * document that supported NOTHING is compared nowhere — an honest limit of the KEY, not of the fact,
 * which the log now states anyway (measured in `document-forget.test.ts`).
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import { COMPARED_SURFACES, isB2, selectList } from "./compared-columns.js";
import type { ComparedSurface } from "./compared-columns.js";
import { shadowTarget } from "./projection-materialization.js";

/**
 * The UTC rendering both sides of a validity instant can agree on: ISO-8601, milliseconds.
 *
 * The SAME rendering `flip-capture.ts` freezes with, so a clock the boundary compares and a clock the
 * certificate freezes are one string rather than two spellings of one instant.
 */
const ISO_UTC = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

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
 * @param surface - The surface, for the vintage filter that decides B2's list.
 * @param openOnly - `true` when the surface excludes closed attributions, as B2 did before S22.
 * @returns The narrow relation.
 */
function withoutValidity(widened: SQL, surface: ComparedSurface, openOnly: boolean): SQL {
  const narrowed = sql`select ${sql.raw(selectList(surface, isB2))} from (${widened}) as b2_rows`;
  return openOnly ? sql`${narrowed} where detached_at is null` : narrowed;
}

/**
 * One surface in both scopes, with the narrow relations derived from the widened ones.
 *
 * @param surface - The surface to compare.
 * @param stackId - The Stack whose live rows are compared.
 * @returns Both scopes.
 */
function scopedSides(surface: ComparedSurface, stackId: string): ScopedSides {
  const target = shadowTarget();
  const relation = `${target.schema}.${target.prefix}${surface.table}`;
  const widened: Sides = {
    projected: sql.raw(`select ${selectList(surface)} from ${relation}`),
    live: liveRelation(surface, stackId),
  };
  // A closed attribution was on neither side before S22, so B2's scope filters it out of both.
  const openOnly = surface.name === "entity-attribution" || surface.name === "edge-attribution";
  return {
    widened,
    narrow: {
      projected: withoutValidity(widened.projected, surface, openOnly),
      live: withoutValidity(widened.live, surface, openOnly),
    },
  };
}

/** One surface descriptor by name, from the one list that defines them. */
function surfaceNamed(name: ComparedSurface["name"]): ComparedSurface {
  const surface = COMPARED_SURFACES.find((candidate) => candidate.name === name);
  if (surface === undefined) throw new Error(`no compared surface is named "${name}"`);
  return surface;
}

/**
 * The LIVE relation for one surface: the table's rows, projected onto the compared columns.
 *
 * The one place a compared column is mapped from a table column, which is why the diff can never
 * compare a column the live side does not actually have. `confidence` is cast to `real` because the
 * column IS `real`: the fold's value is rounded by the materialized column's own type, not by hand —
 * and so are `jev_confidence` / `jev_top_probability`, for the same reason (S31).
 *
 * @param surface - Which surface.
 * @param stackId - The Stack whose rows are read; every relation is scoped by it.
 * @returns The relation, as one `select`.
 */
export function liveRelation(surface: ComparedSurface, stackId: string): SQL {
  switch (surface.name) {
    case "nodes":
      return nodeRelation(stackId);
    case "edges":
      return edgeRelation(stackId);
    case "entity-attribution":
      return entityAttributionRelation(stackId);
    case "edge-attribution":
      return edgeAttributionRelation(stackId);
  }
}

/** The node rows, on the compared columns (B2's, the validity mark, the model and the catalog family). */
function nodeRelation(stackId: string): SQL {
  return sql`select e.identity_key, e.name, e.type, e.description,
      e.confidence::real as confidence, e.ontology_verdict, e.ontology_rejection_reason,
      e.ontology_offending_type,
      to_char(e.retired_at at time zone 'UTC', ${sql.raw(ISO_UTC)}) as retired_at, e.extracted_by_model,
      e.classification_state, e.canonical_type, e.support_state, e.jev_choice,
      e.jev_confidence::real as jev_confidence, e.jev_top_probability::real as jev_top_probability,
      e.jev_model, e.catalog_version, e.classifier_version
    from ontology_entities e where e.stack_id = ${stackId}`;
}

/** The edge rows, keyed on the full identity tuple, with the edge-only `compatibility` (S31). */
function edgeRelation(stackId: string): SQL {
  return sql`select f.identity_key as from_key, t.identity_key as to_key, r.type, r.polarity,
      r.modality, r.predicate, r.description, r.confidence::real as confidence,
      r.ontology_verdict, r.ontology_rejection_reason, r.ontology_offending_type,
      to_char(r.retired_at at time zone 'UTC', ${sql.raw(ISO_UTC)}) as retired_at,
      r.extracted_by_model,
      r.classification_state, r.canonical_type, r.support_state, r.jev_choice,
      r.jev_confidence::real as jev_confidence, r.jev_top_probability::real as jev_top_probability,
      r.jev_model, r.catalog_version, r.classifier_version, r.compatibility
    from ontology_relationships r
    join ontology_entities f on f.id = r.from_entity_id
    join ontology_entities t on t.id = r.to_entity_id
    where r.stack_id = ${stackId}`;
}

/** The entity attributions, on the subject's identity and the document's content hash. */
function entityAttributionRelation(stackId: string): SQL {
  return sql`select e.identity_key, d.source_hash as document_hash,
      to_char(esd.detached_at at time zone 'UTC', ${sql.raw(ISO_UTC)}) as detached_at,
      (d.forgotten_at is not null) as forgotten
    from entity_source_documents esd
    join ontology_entities e on e.id = esd.entity_id
    join stack_documents d on d.id = esd.document_id
    where e.stack_id = ${stackId}`;
}

/** The edge attributions, on the full identity tuple plus the document's content hash. */
function edgeAttributionRelation(stackId: string): SQL {
  return sql`select f.identity_key as from_key, t.identity_key as to_key, r.type, r.polarity,
      r.modality, d.source_hash as document_hash,
      to_char(rsd.detached_at at time zone 'UTC', ${sql.raw(ISO_UTC)}) as detached_at,
      (d.forgotten_at is not null) as forgotten
    from relationship_source_documents rsd
    join ontology_relationships r on r.id = rsd.relationship_id
    join ontology_entities f on f.id = r.from_entity_id
    join ontology_entities t on t.id = r.to_entity_id
    join stack_documents d on d.id = rsd.document_id
    where r.stack_id = ${stackId}`;
}

/**
 * The node surface: B2's columns plus `retired` and the birth-only model, from both sides.
 *
 * @param stackId - The Stack being measured.
 * @returns Both scopes.
 */
export function nodeSides(stackId: string): ScopedSides {
  return scopedSides(surfaceNamed("nodes"), stackId);
}

/**
 * The edge surface, keyed on the full identity tuple.
 *
 * @param stackId - The Stack being measured.
 * @returns Both scopes.
 */
export function edgeSides(stackId: string): ScopedSides {
  return scopedSides(surfaceNamed("edges"), stackId);
}

/**
 * The node attribution surface: `(identity_key, document source_hash)`, plus the two marks.
 *
 * @param stackId - The Stack being measured.
 * @returns Both scopes.
 */
export function entityAttributionSides(stackId: string): ScopedSides {
  return scopedSides(surfaceNamed("entity-attribution"), stackId);
}

/**
 * The edge attribution surface: the full identity tuple plus the document hash, plus the marks.
 *
 * @param stackId - The Stack being measured.
 * @returns Both scopes.
 */
export function edgeAttributionSides(stackId: string): ScopedSides {
  return scopedSides(surfaceNamed("edge-attribution"), stackId);
}
