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
 * Whether `kg_evidence` is enough to make staleness measurable is a separate question this
 * unit does not answer; the Manager ruled that it stays `no-verificado` (L14).
 *
 * ## Three directions, three records
 *
 * A structural 0, a coverage ratio and an evidence-presence count are three facts with three
 * numerators, and S16 rules them into three axis records rather than one. All three
 * denominators are the Stack's relationship row count, which is why they are produced from ONE
 * statement: two statements would be two snapshots, and a report comparing a numerator from
 * one instant with a denominator from another is wrong in a way no reader can see.
 *
 * ## A1c's resolution, and why it is not a join to `ontology_relationships.id`
 *
 * `kg_evidence.candidate_ref` is NOT a foreign key and NOT the row id: a candidate is judged
 * before it has a UUID, so the ref is the run-scoped string ingest composed —
 * `relationship:<documentId>:<foldedFrom>|<foldedPredicate>|<foldedTo>`
 * (`routes/ingest/candidates.ts:100-108`), written verbatim
 * (`routes/ingest/persist-classification.ts:96-118`). The one resolution that genuinely exists
 * is the SUFFIX: a relationship row is resolved to its evidence when a ref ends with the
 * folded triple of its two endpoint names and its predicate, which is exactly how the shipped
 * reclassify reader finds a row's quote (`routes/reclassify/select.ts:276-293`, matched at
 * `:141-186` with `right(candidate_ref, char_length(key) + 1) = ':' || key`). A1c reuses that
 * convention instead of inventing a join that would look plausible and resolve nothing.
 *
 * Two limits follow from it, and both are stated rather than smoothed over: the fold is the
 * repository's one label fold, rebuilt in SQL and pinned against `normalizeCatalogName` by
 * `evidence-presence.test.ts`; and two rows whose endpoints fold to the same names (a homonym
 * pair keyed apart by identity, S29) share a triple, so presence can be over-reported for a
 * twin. That is a narrower error than a confident ownership ratio, and it is why A1c counts
 * PRESENCE and never says which document owns a row.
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
import { sql, type SQL } from "drizzle-orm";

import { measuredAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord, HealthNamedItem } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";

/** A1a's id: attribution that would need a column on the relationship row itself. */
export const DIRECT_ATTRIBUTION_AXIS = "A1a-direct-attribution";

/** A1b's id: attribution inherited through the endpoints' source documents. */
export const TRANSITIVE_ATTRIBUTION_AXIS = "A1b-transitive-attribution";

/** A1c's id: relationship rows no `kg_evidence` row ever resolved to. */
export const EVIDENCE_ATTRIBUTION_AXIS = "A1c-evidence-presence";

/**
 * What both populations counted, in words — the denominator, and only the denominator.
 *
 * The denominator is the same row set for all three directions, described the same way, so the
 * records are comparable without the reader wondering whether one counted edges and the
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

/**
 * Why A1c's count is presence and never ownership.
 *
 * The digits are the part a reader will over-read: "0 of 3 unevidenced" invites the conclusion
 * that three documents own three rows. Evidence is recorded per CANDIDATE, and a relationship
 * row is the MERGE of every candidate that asserted it, so an evidenced row proves that some
 * candidate came from a document and chunk — never that the row came from exactly one document.
 * The sentence is in the field rather than in a comment because the field is what a consumer
 * reads, and the ratio without it is a ratio read as ownership.
 */
export const EVIDENCE_ATTRIBUTION_REASON =
  "Evidence is recorded per CANDIDATE, so this axis proves PRESENCE and never OWNERSHIP: a " +
  "kg_evidence row proves that a candidate came from a document and a chunk, never that the " +
  "relationship row came from exactly one document, because a row may be merged from many " +
  "candidates and each candidate brings its own span. This count is the relationship rows no " +
  "evidence row resolved to at all — the rows no extraction ever recorded provenance for. It " +
  "does not say the remaining rows are owned by one document; one row's evidence may rest on " +
  "any number of documents, and this axis reads presence through the run-scoped candidate ref " +
  "the ingest wrote, which ends with the row's folded endpoints and predicate and is not a " +
  "foreign key to it (routes/reclassify/select.ts:141-186, the resolution that already ships).";

/** One row of the counting statement: the whole population and how much of it is covered. */
type CoverageTotals = {
  population: number;
  attributable: number;
  unevidenced: number;
};

/**
 * The repository's one label fold, in SQL: `normalizeCatalogName` (`core/catalog/names.ts:40-41`).
 *
 * The fold collapses whitespace and hyphen runs to a single underscore and lower-cases, and a
 * candidate ref carries endpoint names and a predicate folded exactly that way. Rebuilding the
 * key in SQL is the only way to resolve a row to its evidence in ONE statement — the alternative
 * is a second read, and a numerator from one instant beside a denominator from another. Because
 * the fold now exists in two languages, `evidence-presence.test.ts` pins the SQL form against
 * `normalizeCatalogName` over the spellings that differ.
 *
 * @param expression - The column or expression to fold.
 * @returns The SQL fragment.
 */
function foldedSql(expression: SQL): SQL {
  return sql`lower(regexp_replace(btrim(${expression}), '[\\s-]+', '_', 'g'))`;
}

/**
 * The key segment a relationship candidate's ref ends with, rebuilt from the stored row.
 *
 * Predicate before type, matching `routes/reclassify/select.ts:292-293`: the original verb is
 * what the ref was built from, and `type` is the column the trigger copies into `predicate`
 * only when the caller supplied none.
 *
 * @returns The SQL fragment for `folded(from) || '|' || folded(predicate) || '|' || folded(to)`.
 */
function candidateKey(): SQL {
  return sql`${foldedSql(sql`from_entity.name`)} || '|' || ${foldedSql(
    sql`coalesce(relationship.predicate, relationship.type)`,
  )} || '|' || ${foldedSql(sql`to_entity.name`)}`;
}

/**
 * Whether an evidence row's ref resolves to this relationship row: the ref ENDS with its key.
 *
 * `right(...)` rather than `like` on purpose, exactly as the shipped reader reasons: a name may
 * contain `%` or `_`, and a wildcard match would attribute one candidate's provenance to
 * another row.
 *
 * @returns The SQL condition, correlated on `evidence`.
 */
function evidenceResolvesToRow(): SQL {
  const key = candidateKey();
  return sql`right(evidence.candidate_ref, char_length(${key}) + 1) = ':' || ${key}`;
}

/** One relationship row that fails the transitively-attributable test, and which side fails. */
type UnattributableRow = {
  id: string;
  type: string;
  from_name: string;
  to_name: string;
  from_sourced: boolean;
  to_sourced: boolean;
};

/** One relationship row no evidence row resolved to, named so a reader can act on it. */
type UnevidencedRow = {
  id: string;
  type: string;
  from_name: string;
  to_name: string;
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
           )::int as attributable,
           count(*) filter (
             where not exists (
                     select 1 from kg_evidence evidence
                     where evidence.stack_id = relationship.stack_id
                       and evidence.candidate_kind = 'relationship'
                       and ${evidenceResolvesToRow()}
                   )
           )::int as unevidenced
    from ontology_relationships relationship
    join ontology_entities from_entity on from_entity.id = relationship.from_entity_id
    join ontology_entities to_entity on to_entity.id = relationship.to_entity_id
    where relationship.stack_id = ${stackId}
  `);
  return rows[0] ?? { population: 0, attributable: 0, unevidenced: 0 };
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
 * Name every relationship row no evidence row resolved to.
 *
 * Only asked when the count is nonzero, for the same reason the coverage items are: the
 * aggregate alone is what S4 forbids settling for, and paying for identities on every health
 * read of a fully evidenced graph is a cost with no reader behind it.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose relationships are measured.
 * @returns One named item per unevidenced row, in a stable order.
 */
async function unevidencedItems(tx: Database, stackId: string): Promise<readonly HealthNamedItem[]> {
  const rows = await tx.execute<UnevidencedRow>(sql`
    select relationship.id::text as id,
           relationship.type::text as type,
           from_entity.name::text as from_name,
           to_entity.name::text as to_name
    from ontology_relationships relationship
    join ontology_entities from_entity on from_entity.id = relationship.from_entity_id
    join ontology_entities to_entity on to_entity.id = relationship.to_entity_id
    where relationship.stack_id = ${stackId}
      and not exists (
        select 1 from kg_evidence evidence
        where evidence.stack_id = relationship.stack_id
          and evidence.candidate_kind = 'relationship'
          and ${evidenceResolvesToRow()}
      )
    order by relationship.id
  `);
  return rows.map((row) => ({
    id: `ontology_relationships:${row.id}`,
    detail:
      `relationship "${row.type}" from "${row.from_name}" to "${row.to_name}" has no ` +
      "kg_evidence row: no extraction ever recorded provenance for it",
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
 * Measure A1a, A1b and A1c over one Stack: the structural zero, the coverage ratio and the
 * evidence-presence count.
 *
 * One statement produces all three figures, so the three records state one snapshot and their
 * shared denominator cannot disagree with itself.
 *
 * @param tx - Transaction or handle carrying the read. Nothing is written through it.
 * @param stackId - The Stack to measure. An unknown id measures three empty populations,
 *   which is `measured-empty` — a measurement of nothing, not a refusal.
 * @returns Three records in the fixed order `[direct, transitive, evidence]`; the direct 0 is
 *   stated first because it explains the shape the other two work around. All three state the
 *   same denominator label, and the attributable figure travels only as the difference
 *   between `population` and `count`.
 */
export async function measureAttribution(
  tx: Database,
  stackId: string,
): Promise<readonly [HealthAxisRecord, HealthAxisRecord, HealthAxisRecord]> {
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
    measuredAxis({
      axis: EVIDENCE_ATTRIBUTION_AXIS,
      count: totals.unevidenced,
      population: totals.population,
      populationLabel: ATTRIBUTION_POPULATION_LABEL,
      reason: EVIDENCE_ATTRIBUTION_REASON,
      items: totals.unevidenced === 0 ? [] : await unevidencedItems(tx, stackId),
    }),
  ];
}
