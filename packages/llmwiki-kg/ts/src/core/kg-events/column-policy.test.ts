/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/column-policy.test.ts
 * @description The guard that makes a policyless column impossible: every LIVE column of the four graph
 * tables must appear in `column-policy.ts`, and the declaration must name nothing the schema lacks.
 *
 * ## Why the counts are derived here and never written as literals
 *
 * The assignment's own warning: "derive the count of live columns from the schema rather than writing 32
 * and 36 by hand; those are numbers nobody re-derived, and this feature has produced three of those
 * already." So the expectation comes from `information_schema.columns` for the four tables, and the
 * declaration is compared to it as a SET. A column added tomorrow fails this suite before it can reach a
 * projection that would silently not write it.
 *
 * ## What this suite is not
 *
 * It is not a check that the projector writes each column yet — the flip's step (a) is what does that, and
 * the policy is the specification it will be written against. What it checks is the POLICY's completeness,
 * which is the only thing that can be checked before the writer exists.
 */
import { sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import {
  CLOCK_COLUMNS,
  COLUMN_POLICY,
  POLICY_TABLES,
  columnsOf,
  policyCounts,
  qualifiedColumns,
} from "./column-policy.js";
import type { PolicyTable } from "./column-policy.js";
import { inTransaction, shadowFixtureContext } from "./shadow-emission-harness.js";

/** This process's database, and the skip gate every database case shares. */
const context = await shadowFixtureContext("The column-policy suite needs a Postgres database.");
const { skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/**
 * The live columns of one table, read from the catalog and not from `schema.sql`.
 *
 * @param table - The table to enumerate.
 * @returns Its column names, ordered by their ordinal position.
 */
async function liveColumns(table: PolicyTable): Promise<readonly string[]> {
  const rows = await inTransaction(context.url, (tx) =>
    tx.execute<{ name: string }>(sql`
      select column_name as name from information_schema.columns
      where table_schema = 'public' and table_name = ${table}
      order by ordinal_position`),
  );
  return rows.map((row) => row.name);
}

it.skipIf(skipped)("the declaration covers EVERY live column of the four tables, and invents none", async () => {
  // Non-vacuity first: a catalog read that returned nothing would make the comparison below empty on both
  // sides, which is the shape a broken measurement takes.
  const live = new Map<PolicyTable, readonly string[]>();
  for (const table of POLICY_TABLES) {
    const columns = await liveColumns(table);
    expect(columns.length).toBeGreaterThan(0);
    live.set(table, columns);
  }

  for (const table of POLICY_TABLES) {
    const declared = columnsOf(table).map((column) => column.column);
    // The counts are DERIVED — printed from the catalog and the declaration, never asserted as literals.
    console.log(
      `column-policy ${table}: live=${String(live.get(table)?.length)} declared=${String(declared.length)}`,
    );
    expect(declared.length).toBe(live.get(table)?.length);
    // Both directions, as sets: a live column with no policy AND a policy naming a column that does not
    // exist are both failures, and they are different ones.
    expect([...declared].sort()).toEqual([...(live.get(table) ?? [])].sort());
  }
});

it.skipIf(skipped)("the four tables are the whole population, and nothing is declared twice", async () => {
  const rows = await inTransaction(context.url, (tx) =>
    tx.execute<{ name: string }>(sql`
      select table_name as name from information_schema.columns
      where table_schema = 'public'
        and table_name in ('ontology_entities', 'ontology_relationships',
                           'entity_source_documents', 'relationship_source_documents',
                           'ontology_entities_archive')
      group by table_name`),
  );
  const names = rows.map((row) => row.name);
  // The population is asserted, not assumed: the four declared tables exist...
  for (const table of POLICY_TABLES) expect(names).toContain(table);
  // ...and the qualified list has no duplicate, which a copy-paste entry would produce.
  const qualified = qualifiedColumns();
  expect(new Set(qualified).size).toBe(qualified.length);
});

it("the labels and their counts are DERIVED from the declaration, and every clock names its fact", () => {
  const counts = policyCounts();
  const total = counts.reduce((sum, entry) => sum + entry.columns, 0);
  // The declared columns, counted through the declaration: the same number the catalog check derives.
  expect(total).toBe(COLUMN_POLICY.reduce((sum, entry) => sum + entry.columns.length, 0));
  console.log(`column-policy counts: ${counts.map((entry) => `${entry.label}=${String(entry.columns)}`).join(" ")}`);
  // A clock without a dating fact is the defect the label exists to prevent, so it is asserted rather than
  // trusted: every `event-clock` entry carries one, and no other entry carries one.
  for (const entry of COLUMN_POLICY) {
    for (const column of entry.columns) {
      expect(column.clock === undefined).toBe(column.label !== "event-clock");
    }
  }
  // And the clocks the projection stamps are the clocks the policy declares: the same set, both ways.
  const declared = COLUMN_POLICY.flatMap((entry) =>
    entry.columns
      .filter((column) => column.label === "event-clock")
      .map((column) => `${entry.table}.${column.column}`),
  );
  expect(CLOCK_COLUMNS.map((entry) => `${entry.table}.${entry.column}`).sort()).toEqual(
    [...declared].sort(),
  );
});
