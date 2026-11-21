/**
 * @file packages/llmwiki-kg/ts/src/core/health/attribution.ts
 * @description Axes A1a and A1b of the graph health report: whether a relationship can be
 * attributed to a document — directly, through a column on its own row, and transitively,
 * through the source documents of the two entities it joins.
 *
 * ## The headline: a relationship ROW has no document column of its own
 *
 * Three records exist and only one thing is absent, and the difference is the measurement:
 *
 * - `ontology_relationships` declares no document column at all (`db/schema.sql:181-204`), so
 *   no relationship row — present or future — can name a document by itself.
 * - Entity-level attribution lives in `entity_source_documents` (`db/schema.sql:215-221`):
 *   which documents fed each entity.
 * - Candidate-level evidence for BOTH kinds lives in `kg_evidence` (`db/schema.sql:588-609`):
 *   the document, chunk and character span each entity AND relationship candidate came from,
 *   written during ingest (`routes/ingest/persist-classification.ts:96-118`).
 *
 * So the gap is narrower than "relationships have nothing". A relationship has no column of its
 * own and no per-edge covering relation, but the candidate-level provenance of an edge does
 * exist, which is why A1a's count is a structural 0 rather than a claim that no such record was
 * ever written. A1a counts exactly what is absent — a column on the relationship row — and the
 * report states the finding rather than fixing it here (S1, S2 — read-only).
 *
 * Whether `kg_evidence` is enough to make staleness measurable, or to warrant an
 * evidence-based attribution record of its own, is a question this unit does not answer: it is
 * a scope decision for the Manager, so no axis here changes because of this note.
 *
 * ## Two directions, two records
 *
 * A structural 0 and a real coverage ratio are two facts with two numerators, and S16 rules
 * them into two axis records rather than one. Both denominators are the Stack's relationship
 * row count, which is why they are produced from ONE statement: two statements would be two
 * snapshots, and a report comparing a numerator from one instant with a denominator from
 * another is wrong in a way no reader can see.
 *
 * ## A1b's definition, in two sentences
 *
 * A relationship row is ATTRIBUTABLE when both of its endpoints have at least one row in
 * `entity_source_documents` (`db/schema.sql:215-221`), so its document set is the union of
 * the two endpoints' source documents and is well defined even when the edge crosses
 * documents. `count` is how many relationship rows of the Stack fail that test, measured
 * over the Stack's relationship rows.
 *
 * ## The residual ambiguity, stated rather than smoothed over
 *
 * A union of two documents is not a single owning document. A cross-document edge is
 * attributable to a SET, never to an owner, so this axis measures coverage and never
 * ownership — and it says so in the record rather than leaving a reader to infer that a
 * counted edge has one document behind it.
 *
 * ## Why A1a's zero is `reason` and not a silence
 *
 * "0 directly attributable" out of 400,000 rows reads exactly like a clean bill of health,
 * and it is not one: it is 0 because no column records an owner, which is a fact about the
 * schema and a gap in the model, not an absence of findings. The two facts are the same
 * digits and different meanings, and only `reason` separates them.
 *
 * ## Why the attributable figure is derived and never stated twice
 *
 * `count` is the FINDING — the relationship rows that fail the test — so a clean graph
 * reads 0 of N and that zero is the answer, not a gap. The attributable figure is
 * therefore `population - count`, and it gets no field and no sentence of its own: a second
 * copy of a derivable number is a number that can disagree with the first one without any
 * reader noticing, and `populationLabel`'s job is to describe the DENOMINATOR, not to carry
 * a numerator wearing a denominator's clothes.
 *
 * Read-only, deterministic, no model call (S2): every statement is a `select`.
 */
import { sql } from "drizzle-orm";

import { measuredAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord, HealthNamedItem } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";

/** A1a's id: attribution that would need a column on the relationship row itself. */
export const DIRECT_ATTRIBUTION_AXIS = "A1a-direct-attribution";

/** A1b's id: attribution inherited through the endpoints' source documents. */
export const TRANSITIVE_ATTRIBUTION_AXIS = "A1b-transitive-attribution";

/**
 * What both populations counted, in words — the denominator, and only the denominator.
 *
 * The denominator is the same row set for both directions, described the same way, so the
 * two records are comparable without the reader wondering whether one counted edges and the
 * other counted something else. It states no figure at all: the attributable figure is
 * `population - count`, and a digit in this label could drift from the population it claims
 * to describe.
 */
export const ATTRIBUTION_POPULATION_LABEL = "ontology relationship rows in this Stack";

/**
 * Why A1a's count is 0: no column exists, which is NOT the same as nothing being
 * unattributable.
 *
 * The distinction is the whole axis. If a column existed and every row used it, the count
 * would also be 0 — and that zero would be a clean result. This one is a structural gap the
 * report exists to state, so the sentence says which of the two it is and cites the DDL.
 */
export const DIRECT_ATTRIBUTION_REASON =
  "0 is structural, not a check that found nothing: ontology_relationships declares no " +
  "document column (db/schema.sql:181-204), so no relationship row — present or future — can " +
  "be attributed to a document directly. This count is 0 because no such column exists, not " +
  "because every row was attributed successfully; those are different facts, and only the " +
  "first one is about the schema.";

/**
 * How A1b measures, and what its number therefore does not mean.
 *
 * Both halves travel together on purpose: a count of covered edges without the ownership
 * caveat invites a reader to treat an edge's document set as an owner, and the caveat
 * without the definition leaves the count uninterpretable.
 */
export const TRANSITIVE_ATTRIBUTION_REASON =
  "A relationship row is attributable when BOTH of its endpoints have at least one row in " +
  "entity_source_documents (db/schema.sql:215-221), so its document set is the union of the " +
  "two endpoints' documents and is well defined even when the edge crosses documents. This " +
  "count is the rows that fail that test. The union is coverage, never ownership: a " +
  "cross-document edge's union is not a single owning document, so this axis says which " +
  "documents an edge came from, not which one owns it.";

/** One row of the counting statement: the whole population and how much of it is covered. */
type CoverageTotals = {
  population: number;
  attributable: number;
};

/** One relationship row that fails the transitively-attributable test, and which side fails. */
type UnattributableRow = {
  id: string;
  type: string;
  from_name: string;
  to_name: string;
  from_sourced: boolean;
  to_sourced: boolean;
};

/**
 * Count the Stack's relationship rows, and how many of them are attributable via endpoints.
 *
 * Both figures come from ONE statement: a separate `count(*)` and a separate "count the
 * covered ones" would be two snapshots of a table another writer can change between them,
 * and the record would then state a numerator from one instant beside a denominator from
 * another. Both `exists` subqueries are written positively — the coverage test is "has at
 * least one source document", not "has no missing one" — so an entity with three documents
 * and an entity with one are equally covered.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose relationships are measured.
 * @returns The population and the attributable subset, both as whole numbers.
 */
async function countCoverage(tx: Database, stackId: string): Promise<CoverageTotals> {
  const rows = await tx.execute<CoverageTotals>(sql`
    select count(*)::int as population,
           count(*) filter (
             where exists (
                     select 1 from entity_source_documents from_source
                     where from_source.entity_id = relationship.from_entity_id
                   )
               and exists (
                     select 1 from entity_source_documents to_source
                     where to_source.entity_id = relationship.to_entity_id
                   )
           )::int as attributable
    from ontology_relationships relationship
    where relationship.stack_id = ${stackId}
  `);
  return rows[0] ?? { population: 0, attributable: 0 };
}

/**
 * Name every relationship row that fails the transitively-attributable test.
 *
 * Only asked when the count is nonzero: the aggregate alone is what S4 forbids settling for,
 * and paying for identities on every health read of a fully covered graph is a cost with no
 * reader behind it. Endpoint names are joined in because an id alone tells a reader nothing
 * about WHICH side of the graph lost its provenance.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose relationships are measured.
 * @returns One named item per unattributable row, in a stable order.
 */
async function unattributableItems(
  tx: Database,
  stackId: string,
): Promise<readonly HealthNamedItem[]> {
  const rows = await tx.execute<UnattributableRow>(sql`
    select relationship.id::text as id,
           relationship.type::text as type,
           from_entity.name::text as from_name,
           to_entity.name::text as to_name,
           exists (
             select 1 from entity_source_documents from_source
             where from_source.entity_id = relationship.from_entity_id
           ) as from_sourced,
           exists (
             select 1 from entity_source_documents to_source
             where to_source.entity_id = relationship.to_entity_id
           ) as to_sourced
    from ontology_relationships relationship
    join ontology_entities from_entity on from_entity.id = relationship.from_entity_id
    join ontology_entities to_entity on to_entity.id = relationship.to_entity_id
    where relationship.stack_id = ${stackId}
      and (
        not exists (
          select 1 from entity_source_documents from_source
          where from_source.entity_id = relationship.from_entity_id
        )
        or not exists (
          select 1 from entity_source_documents to_source
          where to_source.entity_id = relationship.to_entity_id
        )
      )
    order by relationship.id
  `);
  return rows.map((row) => ({
    id: `ontology_relationships:${row.id}`,
    detail: unattributableDetail(row),
  }));
}

/**
 * Say which side of an unattributable relationship lacks a source document, in words.
 *
 * @param row - The unattributable relationship row.
 * @returns A sentence naming the uncovered side, or both when neither is covered.
 */
function unattributableDetail(row: UnattributableRow): string {
  const named = `relationship "${row.type}" from "${row.from_name}" to "${row.to_name}"`;
  if (!row.from_sourced && !row.to_sourced) {
    return `${named} is not attributable: neither endpoint has a source document`;
  }
  if (!row.from_sourced) {
    return (
      `${named} is not attributable: the from endpoint ` +
      `"${row.from_name}" has no source document`
    );
  }
  return `${named} is not attributable: the to endpoint "${row.to_name}" has no source document`;
}

/**
 * Measure A1a and A1b over one Stack: the structural zero, and the coverage ratio.
 *
 * @param tx - Transaction or handle carrying the read. Nothing is written through it.
 * @param stackId - The Stack to measure. An unknown id measures two empty populations,
 *   which is `measured-empty` — a measurement of nothing, not a refusal.
 * @returns Two records in the fixed order `[direct, transitive]`; the direct 0 is stated
 *   first because it explains the shape the transitive one works around. Both state the
 *   same denominator label, and the attributable figure travels only as the difference
 *   between `population` and `count`.
 */
export async function measureAttribution(
  tx: Database,
  stackId: string,
): Promise<readonly [HealthAxisRecord, HealthAxisRecord]> {
  const totals = await countCoverage(tx, stackId);
  const unattributable = totals.population - totals.attributable;
  return [
    measuredAxis({
      axis: DIRECT_ATTRIBUTION_AXIS,
      count: 0,
      population: totals.population,
      populationLabel: ATTRIBUTION_POPULATION_LABEL,
      reason: DIRECT_ATTRIBUTION_REASON,
      items: [],
    }),
    measuredAxis({
      axis: TRANSITIVE_ATTRIBUTION_AXIS,
      count: unattributable,
      population: totals.population,
      populationLabel: ATTRIBUTION_POPULATION_LABEL,
      reason: TRANSITIVE_ATTRIBUTION_REASON,
      items: unattributable === 0 ? [] : await unattributableItems(tx, stackId),
    }),
  ];
}
