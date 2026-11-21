/**
 * @file packages/llmwiki-kg/ts/src/core/lint/type-composition-axis.ts
 * @description A11's two composition records: how many entity rows and how many relationship rows
 * each DECLARED type carries, one record per class, each stating the rows it was counted against.
 *
 * ## A measurement, never a rule
 *
 * This module emits NO finding and declares NO rule id, because every fact it states is already
 * stated once: a declared type at zero is S3's `kg.type-unused` `info`, and a having-a-rule-here
 * shape would report the same verbatim collision twice, at two severities, inside one report — the
 * exact defect this campaign deleted once. What the rules cannot say, and this can, is the
 * distribution: `ORGANIZATION` at 4,000 rows and `PRODUCT` at 1 are both "used" and are not the
 * same fact about the index. So the output is two axis records and nothing a consumer filters on.
 *
 * ## Why two records and not one
 *
 * The shared record carries exactly one `count` beside one `population`, and entities and
 * relationships are two tables with two independent denominators (`class-composition.ts` makes the
 * same split for the same reason). Folding them would state one table's rows over the other's
 * denominator, which is the omission S2 forbids. So one record per class, distinguished by the
 * axis id's suffix, exactly like `A4-class-composition/entities` + `/relationships`.
 *
 * ## What `count` means here, and why it is in ROWS
 *
 * `count` is the entity (or relationship) rows whose type value the declaration NAMES, and
 * `population` is every row of that table: the two figures are in the same unit, so the pair means
 * "8 of 10 rows carry a type the ontology can describe". Counting TYPES against a denominator of
 * ROWS would be the unit mismatch `@repo/foundation` rejects by construction — and counting the
 * ITEMS directly would throw on every Stack that declares more types than it holds rows, because a
 * numerator may not exceed its denominator. The `items` carry the per-type breakdown, including the
 * declared types at zero, which is the half of the picture a numerator can never show.
 *
 * ## "in words", in this file, means a sentence rather than a bare figure
 *
 * Both `populationLabel` and each item's `detail` state their figure as prose with the unit noun
 * attached (`2 entity rows in this Stack carry this type`) rather than as a naked number: the
 * denominator's unit and the count's unit are the two things a reader cannot recover from the
 * digits. The digits themselves stay digits — spelling cardinal numbers out would be a second,
 * unrelated contract in a module that measures composition.
 *
 * ## Why an absent ontology refuses BOTH records, and an empty Stack does not
 *
 * A Stack whose `stacks.ontology` column is NULL declared nothing, so there is no type name to
 * carry a count: `0` for every type would read exactly like a declaration nothing uses, and the
 * `items` list would be empty for a reason the reader cannot see. `refusedAxis` says that once.
 *
 * An ontology present over zero rows is the opposite case: `measuredAxis` derives `measured-empty`
 * from `population === 0`, and the items still name every declared type at zero. Refusing that
 * would tell an operator the axis was never measured when it was.
 *
 * ## Why the ontology is read through the caller's handle, and why matching is EXACT
 *
 * `loadStoredOntology` opens its own client from `config.DATABASE_URL`, which would put the read
 * outside the request's transaction and outside the tenant binding row-level security needs, so the
 * column is read through the handle the caller supplied — the same statement the detector uses, and
 * `readStackDeclaration` is reused rather than copied so the meaning of a NULL column lives in one
 * place. Type matching is case-sensitive and exact: a row stored as `organization` is NOT a row of
 * the declared `ORGANIZATION`, and folding the two would be the second name fold this campaign
 * already paid for once.
 *
 * Read-only and deterministic (S1): every statement is a `select`, and the record order is a
 * property of the declaration, not of the order PostgreSQL returned rows in.
 */
import { sql } from "drizzle-orm";

import { measuredAxis, refusedAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord, HealthNamedItem } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";
import { CLASS_TABLES } from "./classes.js";
import type { KgFindingClass } from "./findings.js";
import { readStackDeclaration } from "./type-consistency.js";

/** The axis id both A11 records are named from; the suffix says which table a record describes. */
export const TYPE_COMPOSITION_AXIS = "A11-type-composition";

/** A11 over the entity rows: how many entities each DECLARED entity type carries. */
export const ENTITY_COMPOSITION_AXIS = "A11-type-composition/entities";

/** A11 over the relationship rows: how many relationships each DECLARED relationship type carries. */
export const RELATIONSHIP_COMPOSITION_AXIS = "A11-type-composition/relationships";

/**
 * Why both records are refused when the column is NULL, pinned verbatim: composition needs names
 * to count under, and a Stack that declared nothing has none.
 */
export const NO_ONTOLOGY_COMPOSITION_REASON =
  "the index declares no ontology, so per-type composition cannot be named";

/** What the entities record was counted against, in words. */
export const ENTITY_POPULATION_LABEL =
  "entity rows stored in this Stack, every ontology verdict, each one counted under the type " +
  "value it carries";

/** What the relationships record was counted against, in words. */
export const RELATIONSHIP_POPULATION_LABEL =
  "relationship rows stored in this Stack, every ontology verdict, each one counted under the " +
  "type value it carries";

/** The population label and the count's unit noun, per class. */
const CLASS_WORDING: Readonly<Record<KgFindingClass, { label: string; noun: string }>> = {
  entity: { label: ENTITY_POPULATION_LABEL, noun: "entity row" },
  relationship: { label: RELATIONSHIP_POPULATION_LABEL, noun: "relationship row" },
};

/**
 * Count one table's rows per stored `type` value for a Stack.
 *
 * `group by type` in SQL rather than in JavaScript so the values counted are exactly the ones
 * stored, and no verdict filter is applied: a refused row is a STORED row, which is the premise
 * every axis of the report states. Values with no declared type are counted too — they are part of
 * the population even though they produce no item.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param entityClass - Which table to read.
 * @param stackId - The Stack whose rows are counted.
 * @returns Row counts keyed by the type value as stored.
 */
async function rowCountsByType(
  tx: Database,
  entityClass: KgFindingClass,
  stackId: string,
): Promise<ReadonlyMap<string, number>> {
  const rows = await tx.execute<{ type: string; rows: number }>(sql`
    select type, count(*)::int as rows
    from ${sql.raw(CLASS_TABLES[entityClass])}
    where stack_id = ${stackId}
    group by type
  `);
  return new Map(rows.map((row) => [row.type, row.rows]));
}

/**
 * One type's count as a sentence, because a bare number has no unit.
 *
 * @param entityClass - Which class's noun to use.
 * @param rows - How many rows of that table carry the type.
 * @returns The count in words, singular and zero included.
 */
function countSentence(entityClass: KgFindingClass, rows: number): string {
  const noun = CLASS_WORDING[entityClass].noun;
  if (rows === 0) return `no ${noun} in this Stack carries this type`;
  if (rows === 1) return `1 ${noun} in this Stack carries this type`;
  return `${String(rows)} ${noun}s in this Stack carry this type`;
}

/**
 * One item per DECLARED type, ordered by type name, zero counts included.
 *
 * The declaration is the subject, not the rows: a type the graph does not use is still part of the
 * composition, and a value the declaration does not name is A8's subject, not this record's.
 *
 * @param entityClass - Which class's noun to use.
 * @param declared - The type names the ontology declares for that class.
 * @param counts - Row counts keyed by stored type value.
 * @returns The items, ascending by type name.
 */
function itemsFor(
  entityClass: KgFindingClass,
  declared: readonly string[],
  counts: ReadonlyMap<string, number>,
): readonly HealthNamedItem[] {
  // Default sort compares code unit by code unit, so the order is a property of the names and not
  // of the locale or of the order the declaration listed them in.
  return [...declared].sort().map((type) => ({
    id: type,
    detail: countSentence(entityClass, counts.get(type) ?? 0),
  }));
}

/**
 * How many rows of one table carry a type the declaration names.
 *
 * Summed over the COUNTED values rather than over the declaration, so a duplicated declaration can
 * never count one row twice, and the total can never exceed the population it is reported beside.
 *
 * @param declared - The type names the ontology declares for that class.
 * @param counts - Row counts keyed by stored type value.
 * @returns The number of rows whose stored type value is declared, verbatim.
 */
function declaredRows(declared: readonly string[], counts: ReadonlyMap<string, number>): number {
  const names = new Set(declared);
  let total = 0;
  for (const [type, rows] of counts) {
    if (names.has(type)) total += rows;
  }
  return total;
}

/**
 * Build one class's composition record: the declared rows beside every row of that table.
 *
 * @param axis - Which record this is.
 * @param entityClass - Which table it counted, and therefore which words it speaks.
 * @param declared - The type names the ontology declares for that class.
 * @param counts - Row counts keyed by stored type value.
 * @returns The measured record, `measured-empty` when the Stack holds no row of that table.
 */
function compositionRecord(
  axis: string,
  entityClass: KgFindingClass,
  declared: readonly string[],
  counts: ReadonlyMap<string, number>,
): HealthAxisRecord {
  let population = 0;
  for (const rows of counts.values()) population += rows;
  return measuredAxis({
    axis,
    count: declaredRows(declared, counts),
    population,
    populationLabel: CLASS_WORDING[entityClass].label,
    items: itemsFor(entityClass, declared, counts),
  });
}

/**
 * A11's records for a Stack whose declaration is absent: two refusals, never two zeros.
 *
 * @returns Both records in `no-verificado`, carrying the reason verbatim.
 */
function refusedRecords(): readonly [HealthAxisRecord, HealthAxisRecord] {
  return [
    refusedAxis({ axis: ENTITY_COMPOSITION_AXIS, reason: NO_ONTOLOGY_COMPOSITION_REASON }),
    refusedAxis({ axis: RELATIONSHIP_COMPOSITION_AXIS, reason: NO_ONTOLOGY_COMPOSITION_REASON }),
  ];
}

/**
 * Measure A11 over one Stack: entity rows and relationship rows per DECLARED type, with the
 * population each figure was counted against named in words.
 *
 * @param tx - Transaction or handle carrying the population reads. Nothing is written through it.
 * @param stackId - The Stack to measure.
 * @returns Two records in the fixed order `[entities, relationships]`. Both are refused when the
 *   Stack declared no ontology; otherwise each states its declared-row count beside its table's row
 *   count and names every declared type, including those at zero.
 * @throws {OntologyError} When the stored declaration is present but malformed: a lint that
 *   silently skipped an unreadable declaration would report a composition it never measured.
 */
export async function measureTypeComposition(
  tx: Database,
  stackId: string,
): Promise<readonly [HealthAxisRecord, HealthAxisRecord]> {
  const ontology = await readStackDeclaration(tx, stackId);
  if (ontology === undefined) return refusedRecords();
  const entityCounts = await rowCountsByType(tx, "entity", stackId);
  const relationshipCounts = await rowCountsByType(tx, "relationship", stackId);
  return [
    compositionRecord(ENTITY_COMPOSITION_AXIS, "entity", ontology.entityTypes, entityCounts),
    compositionRecord(
      RELATIONSHIP_COMPOSITION_AXIS,
      "relationship",
      ontology.relationshipTypes,
      relationshipCounts,
    ),
  ];
}
