/**
 * @file packages/llmwiki-kg/ts/src/core/health/class-composition.ts
 * @description Axis A4 of the graph health report: how many rows the ontology ACCEPTED and
 * how many it REJECTED, counted separately for entities and for relationships, each beside
 * its own denominator, with every rejected row named by identity.
 *
 * ## Why this is TWO axis records and not one
 *
 * The shared record carries exactly one `count` and one `population`, and entities and
 * relationships are two tables with two independent denominators — folding them into one
 * record would state one table's rows against the other table's denominator, which is the
 * omission S3 forbids wearing a smaller font. So A4 contributes one record per table,
 * distinguished by the axis id's suffix, and the two are comparable precisely because each
 * states its own population. Within a record the split is exact rather than sampled: the
 * verdict domain is closed to two values and the reason is present exactly when the verdict
 * is `rejected` (`check ((ontology_verdict = 'rejected') = (ontology_rejection_reason is not
 * null));` at `db/schema.sql:488-489` for entities and `:516-517` for relationships), so
 * `count` rejected out of `population` rows leaves the accepted figure as the exact
 * complement, and the label states both numbers in words for a reader who should not have to
 * subtract.
 *
 * ## Why it matters more than its size suggests
 *
 * Nothing in production counts composition: six readers filter by `ontology_verdict` and
 * none reports the split, and the only graph digest that ever existed is a test instrument
 * keyed on `(name, type)` / `(from, type, to)`. Composition is therefore invisible to the
 * hash by construction — a graph where every row flipped class hashes identically — which
 * makes this report the only observability of it in the product.
 *
 * ## Why the invariant is asserted against the DATABASE, not the comment
 *
 * The complement arithmetic above is only honest if "rejected without a reason" is
 * unrepresentable. That is a CHECK, so the axis test inserts one and requires the database
 * to refuse it: an axis resting on a documented constraint would report a null reason as
 * evidence the moment a migration dropped it.
 *
 * Read-only, deterministic, no model call (S2): every statement is a `select`.
 */
import { sql } from "drizzle-orm";

import { measuredAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord, HealthNamedItem } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";

/** The axis id both records are named from; the suffix says which table a record describes. */
export const CLASS_COMPOSITION_AXIS = "A4-class-composition";

/** How many rows of one table carry each verdict. */
export interface CompositionSplit {
  /** Rows the ontology admitted. */
  readonly accepted: number;
  /** Rows the ontology refused, each of which carries its reason. */
  readonly rejected: number;
}

/**
 * One table's contribution to A4, described once so both tables share one implementation.
 *
 * The two tables carry the SAME three columns and the same pair of CHECKs, so writing the
 * counting logic twice would be two places to drift rather than two honest measurements.
 * Every field is a closed literal, which is what makes interpolating the table and label
 * column into the statement safe.
 */
interface CompositionTable {
  /** Suffix that turns the axis id into this table's record id. */
  readonly suffix: "entities" | "relationships";
  /** Physical table the record counts. */
  readonly table: "ontology_entities" | "ontology_relationships";
  /** The column a human recognises this row by, used for ordering and for naming. */
  readonly labelColumn: "name" | "type";
  /** What the population counted, in words, before any split is stated. */
  readonly noun: "ontology entity rows" | "ontology relationship rows";
  /** What one row is called in a named item. */
  readonly itemNoun: "entity" | "relationship";
  /** Where the equivalence CHECK that makes the split exact is declared. */
  readonly checkCitation: string;
}

/** Entities first: the table the graph is made of, before the edges over it. */
const ENTITIES: CompositionTable = {
  suffix: "entities",
  table: "ontology_entities",
  labelColumn: "name",
  noun: "ontology entity rows",
  itemNoun: "entity",
  checkCitation: "db/schema.sql:488-489",
};

/** The edges, counted over their own rows and their own denominator. */
const RELATIONSHIPS: CompositionTable = {
  suffix: "relationships",
  table: "ontology_relationships",
  labelColumn: "type",
  noun: "ontology relationship rows",
  itemNoun: "relationship",
  checkCitation: "db/schema.sql:516-517",
};

/** One row of the counting statement: both classes, from one snapshot. */
type SplitRow = {
  accepted: number;
  rejected: number;
};

/** One rejected row, with what a reader needs to identify it. */
type RejectedRow = {
  id: string;
  label: string;
  reason: string | null;
};

/**
 * Count one table's rows by verdict in the Stack.
 *
 * One statement returns both classes on purpose: two statements would take two snapshots,
 * and a row admitted between them would be counted in one class and neither denominator.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stack - Which table, and how it is described.
 * @param stackId - The Stack to measure.
 * @returns The accepted and rejected figures for that table.
 */
async function countTable(
  tx: Database,
  stack: CompositionTable,
  stackId: string,
): Promise<CompositionSplit> {
  const rows = await tx.execute<SplitRow>(sql`
    select count(*) filter (where ontology_verdict = 'accepted')::int as accepted,
           count(*) filter (where ontology_verdict = 'rejected')::int as rejected
    from ${sql.raw(stack.table)}
    where stack_id = ${stackId}
  `);
  // count(*) returns exactly one row, so this fallback is a type guard and not a reachable
  // measurement path.
  return rows[0] ?? { accepted: 0, rejected: 0 };
}

/**
 * Name every rejected row of one table in the Stack.
 *
 * Only asked when the count is nonzero: the aggregate alone is what S4 forbids settling
 * for, and paying for identities on every health read of a healthy graph is a cost with no
 * reader behind it.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stack - Which table, and how it is described.
 * @param stackId - The Stack to measure.
 * @returns One named item per rejected row, in the table's own label order.
 */
async function rejectedItems(
  tx: Database,
  stack: CompositionTable,
  stackId: string,
): Promise<readonly HealthNamedItem[]> {
  const rows = await tx.execute<RejectedRow>(sql`
    select id::text as id,
           ${sql.raw(stack.labelColumn)}::text as label,
           ontology_rejection_reason as reason
    from ${sql.raw(stack.table)}
    where stack_id = ${stackId} and ontology_verdict = 'rejected'
    order by ${sql.raw(stack.labelColumn)}
  `);
  return rows.map((row) => ({
    id: `${stack.table}:${row.id}`,
    detail: `${stack.itemNoun} "${row.label}" rejected: ${row.reason ?? "no reason recorded"}`,
  }));
}

/**
 * State the whole split in words, so a reader is not asked to subtract.
 *
 * The accepted figure is not stored anywhere: it is the exact complement of the rejected
 * figure over the population, and it is exact only because the verdict domain is closed and
 * the reason travels with the verdict. Naming that constraint beside the numbers is what
 * stops the complement from reading like an assumption.
 *
 * @param stack - Which table, and where its CHECK is declared.
 * @param split - The two classes counted.
 * @returns The sentence a report carries as this record's population label.
 */
function splitLabel(stack: CompositionTable, split: CompositionSplit): string {
  const total = split.accepted + split.rejected;
  return (
    `${String(total)} ${stack.noun} in this Stack: ` +
    `${String(split.accepted)} accepted and ${String(split.rejected)} rejected. ` +
    `The verdict domain is closed to those two values, and the reason is present exactly ` +
    `when the verdict is rejected (check at ${stack.checkCitation}), so the split is exact ` +
    `rather than sampled.`
  );
}

/**
 * Measure A4 over one Stack: the accepted and rejected composition of both tables.
 *
 * Neither record can refuse: `./total-axes.ts` declares both among the total axes (S1), because
 * each is a `count(*)` with a `count(*) filter` beside it over a domain closed to two values, so
 * the split is exact and a served record is always a measurement.
 *
 * @param tx - Transaction or handle carrying the read. Nothing is written through it.
 * @param stackId - The Stack to measure. An unknown id measures two empty populations,
 *   which is `measured-empty` — a measurement of nothing, not a refusal.
 * @returns Two records in the fixed order `[entities, relationships]`, the order the
 *   tables are declared in, never the order the rows happened to arrive.
 */
export async function measureClassComposition(
  tx: Database,
  stackId: string,
): Promise<readonly [HealthAxisRecord, HealthAxisRecord]> {
  return [
    await compositionRecord(tx, ENTITIES, stackId),
    await compositionRecord(tx, RELATIONSHIPS, stackId),
  ];
}

/**
 * Build one table's record from its counts and, when there are any, its refused rows.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stack - Which table, and how it is described.
 * @param stackId - The Stack to measure.
 * @returns The record, with the rejected count beside the whole population.
 */
async function compositionRecord(
  tx: Database,
  stack: CompositionTable,
  stackId: string,
): Promise<HealthAxisRecord> {
  const split = await countTable(tx, stack, stackId);
  return measuredAxis({
    axis: `${CLASS_COMPOSITION_AXIS}/${stack.suffix}`,
    count: split.rejected,
    population: split.accepted + split.rejected,
    populationLabel: splitLabel(stack, split),
    items: split.rejected === 0 ? [] : await rejectedItems(tx, stack, stackId),
  });
}
