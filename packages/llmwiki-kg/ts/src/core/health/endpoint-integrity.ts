/**
 * @file packages/llmwiki-kg/ts/src/core/health/endpoint-integrity.ts
 * @description Axis A3 of the graph health report: how many relationship rows point at an
 * entity that does not exist — and, because the answer is unavoidably zero, WHY it is zero.
 *
 * ## This axis reports a 0 whose reason is a constraint, not an absence of findings
 *
 * "0 dangling endpoints" and "0 dangling endpoints because a dangling endpoint cannot be
 * stored" are different facts that render identically, and only the second one is worth
 * reading. The schema settles it: `from_entity_id` and `to_entity_id` are declared
 * `not null ... references ontology_entities(id)` (`db/schema.sql:185-186`) — real
 * PostgreSQL foreign keys, non-deferrable, `on delete cascade` — so every relationship row
 * that exists resolves both of its endpoints, and the count is 0 for every row that can
 * ever exist. That is the opposite of a check that looked and found nothing: it is a check
 * that will keep finding nothing no matter what the data says, which is exactly what makes
 * a later nonzero value meaningful. If this axis ever reports one, a constraint was dropped
 * or bypassed, and the report says so before any reader has to guess.
 *
 * ## Where that sentence is carried, and why in `reason`
 *
 * On `reason`, and nowhere else. The shared shape in `@repo/foundation/health-report` uses
 * the field for both states: on a REFUSED axis it says why the axis was not measured (S5);
 * on a MEASURED axis it says why the figure is what it is. A3 is measured — 0 out of a real
 * population of rows — and the sentence explains that 0, so `reason` is exactly its home.
 *
 * It used to ride on `populationLabel` because the shape admitted no reason on a measured
 * axis. That was wrong on both counts: the label's job is to describe the DENOMINATOR, and
 * the sentence is a claim about the NUMERATOR. Burying it there is the "0 that means
 * nothing" this axis exists to prevent, wearing the one field a reader would trust as a
 * denominator description. The label therefore states the denominator and only the
 * denominator, and the test pins both sentences verbatim so neither half can be edited
 * away without a failure.
 *
 * ## What a "row" is here
 *
 * Both endpoints are resolved by UUID join against `ontology_entities`, never by name: the
 * table stores endpoints by id (`db/schema.sql:185-186`, identity
 * `(stack_id, from_entity_id, to_entity_id, type)` at `:203`), so there is no `(name, type)`
 * reference that could dangle. The join is a `left join` in BOTH directions on purpose —
 * an inner join would silently drop the very rows this axis is asking about, and an axis
 * that can only ever see resolving rows can never report a broken one.
 *
 * ## The one restriction this module keeps
 *
 * Read-only, deterministic, no model call (S2): it runs two `select` statements, writes
 * nothing, and its result depends only on the rows present. The count travels beside the
 * population it was measured over (S3) and any finding travels NAMED (S4), so a future
 * nonzero value is actionable rather than a number.
 */
import { sql } from "drizzle-orm";

import { measuredAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord, HealthNamedItem } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";
import { retirementClause } from "../retirement-filter.js";

/** This axis's id in the report. One module per axis, so the id has exactly one home. */
export const ENDPOINT_INTEGRITY_AXIS = "A3-endpoint-integrity";

/**
 * What the population counted, in words — the denominator, and only the denominator.
 *
 * Deliberately silent about the numerator: a label that also explained the count would be
 * the reason wearing the label's clothes, and a reader taking it for a denominator
 * description would read a claim about the count as a fact about the population.
 */
export const ENDPOINT_INTEGRITY_POPULATION_LABEL = "ontology relationship rows in this Stack";

/**
 * Why the count is 0: the foreign key forbids the finding, and that is a different fact
 * from a check that looked and found nothing.
 *
 * A zero whose cause is unstated is indistinguishable from a clean bill of health, and
 * this sentence is what separates them — which is why the test pins it verbatim rather
 * than only checking that some reason exists.
 */
export const ENDPOINT_INTEGRITY_REASON =
  "0 is structural, not a check that found nothing: from_entity_id and to_entity_id are NOT NULL " +
  "foreign keys into ontology_entities (db/schema.sql:185-186), so a relationship row whose endpoint " +
  "does not resolve cannot be stored, and this count is 0 for every row that can ever exist.";

/** One row of the counting statement: the whole population and how much of it dangles. */
type EndpointTotals = {
  population: number;
  dangling: number;
};

/** One relationship row whose endpoint does not resolve, with which side is broken. */
type DanglingRow = {
  id: string;
  from_missing: boolean;
  to_missing: boolean;
};

/**
 * Count the Stack's relationship rows, and how many of them fail to resolve an endpoint.
 *
 * One statement rather than two: a separate `count(*)` and a separate "count the bad ones"
 * would be two snapshots of a table another writer can change between them, and the report
 * would then state a numerator from one instant beside a denominator from another.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose relationships are measured.
 * @returns The population and the dangling subset, both as whole numbers.
 */
async function countEndpoints(tx: Database, stackId: string): Promise<EndpointTotals> {
  const rows = await tx.execute<EndpointTotals>(sql`
    select count(*)::int as population,
           count(*) filter (
             where from_entity.id is null or to_entity.id is null
           )::int as dangling
    from ontology_relationships relationship
    left join ontology_entities from_entity on from_entity.id = relationship.from_entity_id
    left join ontology_entities to_entity on to_entity.id = relationship.to_entity_id
    where relationship.stack_id = ${stackId}
      ${retirementClause("relationship")}
  `);
  // count(*) returns exactly one row, so this fallback is a type guard and not a reachable
  // measurement path.
  return rows[0] ?? { population: 0, dangling: 0 };
}

/**
 * Name every relationship row whose endpoint does not resolve.
 *
 * Only asked when the count is nonzero, which in a correctly migrated database is never:
 * the aggregate alone is what S4 forbids a report from settling for, so the identities are
 * fetched on demand instead of being paid for on every health read.
 *
 * @param tx - Transaction or handle carrying the read.
 * @param stackId - The Stack whose relationships are measured.
 * @returns One named item per broken row, in a stable order.
 */
async function danglingItems(tx: Database, stackId: string): Promise<readonly HealthNamedItem[]> {
  const rows = await tx.execute<DanglingRow>(sql`
    select relationship.id::text as id,
           (from_entity.id is null) as from_missing,
           (to_entity.id is null) as to_missing
    from ontology_relationships relationship
    left join ontology_entities from_entity on from_entity.id = relationship.from_entity_id
    left join ontology_entities to_entity on to_entity.id = relationship.to_entity_id
    where relationship.stack_id = ${stackId}
      and (from_entity.id is null or to_entity.id is null)
      ${retirementClause("relationship")}
    order by relationship.id
  `);
  return rows.map((row) => ({
    id: `ontology_relationships:${row.id}`,
    detail: missingEndpointDetail(row),
  }));
}

/**
 * Say which endpoint of a broken row is missing, in words.
 *
 * @param row - The broken relationship row.
 * @returns A sentence naming the absent side, or both when both are absent.
 */
function missingEndpointDetail(row: DanglingRow): string {
  if (row.from_missing && row.to_missing) return "neither endpoint resolves to an entity";
  if (row.from_missing) return "from_entity_id does not resolve to an entity";
  return "to_entity_id does not resolve to an entity";
}

/**
 * Measure A3 over one Stack: how many relationship rows point at an entity that is not there.
 *
 * It cannot refuse: `./total-axes.ts` declares this record among the total axes (S1), because
 * the population and the count come from one `count(*)` statement, so the record always reports
 * a measurement of the rows that were read.
 *
 * @param tx - Transaction or handle carrying the read. Nothing is written through it.
 * @param stackId - The Stack to measure; the population is that Stack's relationship rows.
 * @returns The axis record, carrying the count beside its population, the denominator
 *   described in words, and the constraint that makes the count 0 as its `reason`. A Stack
 *   with no relationships is `measured-empty`, never a refusal — the axis WAS measured, the
 *   Stack is simply empty.
 * @throws {Error} Never for an empty or unknown Stack; an unknown id measures an empty
 *   population, because "no rows" is an answer this axis can state honestly. A malformed
 *   identifier reaches PostgreSQL and surfaces as its own error, which is not swallowed
 *   here: a query that could not run must not render as a clean zero.
 */
export async function measureEndpointIntegrity(
  tx: Database,
  stackId: string,
): Promise<HealthAxisRecord> {
  const totals = await countEndpoints(tx, stackId);
  const items = totals.dangling === 0 ? [] : await danglingItems(tx, stackId);
  return measuredAxis({
    axis: ENDPOINT_INTEGRITY_AXIS,
    count: totals.dangling,
    population: totals.population,
    populationLabel: ENDPOINT_INTEGRITY_POPULATION_LABEL,
    reason: ENDPOINT_INTEGRITY_REASON,
    items,
  });
}

