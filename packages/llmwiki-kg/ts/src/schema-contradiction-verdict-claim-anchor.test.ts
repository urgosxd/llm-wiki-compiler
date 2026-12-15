/**
 * @file packages/llmwiki-kg/ts/src/schema-contradiction-verdict-claim-anchor.test.ts
 * @description The pin for the claim anchor on `kg_contradiction_verdicts` (T4c of
 * `odd/tasks/contradiction-surfaces.md`, S1).
 *
 * ## Why this reads the CATALOG and not the DDL file
 *
 * The same reason `schema-contradiction-case-claim-indexes.test.ts` gives one table over: a column
 * or an index that silently does not apply leaves every read correct and merely missing or slow,
 * and no gate in this repository looks. `scripts/schema-parity-check.ts` compares tables and
 * columns of the registered files against a live database, so it DOES catch a missing column --
 * but the `schema.sql` mirror and the migration carry the same statements, so a missing
 * REGISTRATION is invisible to it. So every case below asks PostgreSQL, on the database
 * `testing/per-run-database.ts` builds by parsing `SCHEMA_FILES=(...)` out of
 * `scripts/apply-schemas.sh`.
 *
 * ## Why the columns are NULLABLE, and why they carry no foreign key
 *
 * NULLABLE: every verdict row written before this migration has no referent, and a backfill is NOT
 * authorized. `not null` would either fail on those rows or force an invented value, and an
 * invented claim id is a fabricated judgement. A null anchor is a FACT about the row.
 *
 * NO foreign key, deliberately: a verdict must outlive the edge it judged. `on delete cascade`
 * would erase the record of a judgement when the asserted row is retired; `on delete restrict`
 * would block retiring a contradicted edge, which is the one thing the retirement path must be
 * able to do. `finding_id` on the same table is bare `text` with no foreign key for the same
 * family of reasons.
 *
 * ## Additive, and proven so
 *
 * The case that pins the fourteen pre-existing columns and the primary key is not decoration: the
 * change is additive, so a later edit that re-cut the table or replaced its key must fail here.
 * Idempotency is proven the way an operator meets it -- `scripts/apply-schemas.sh` replays every
 * registered file on every apply, so the migration is applied a SECOND time here and the
 * `kg_contradiction_verdicts` catalog snapshot must be byte-identical afterwards.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Sql } from "postgres";
import { expect, it } from "vitest";

import { freshDatabaseUrl } from "./schema-open-classification-harness.js";
import { withClient } from "./testing/per-run-database.js";

/** The table this task alters, named once so no case can pin a different one. */
const VERDICTS_TABLE = "kg_contradiction_verdicts";

/** One column's declared shape, as the catalog reports it. */
interface ColumnShape {
  readonly column_name: string;
  readonly data_type: string;
  readonly is_nullable: string;
  readonly column_default: string | null;
}

/** The two anchors: nullable `text`, no default, so a row written before T4c stays honest. */
const EXPECTED_COLUMNS: readonly ColumnShape[] = [
  { column_name: "claim_a_id", data_type: "text", is_nullable: "YES", column_default: null },
  { column_name: "claim_b_id", data_type: "text", is_nullable: "YES", column_default: null },
];

/** The two new indexes, as PostgreSQL deparses them: table, method and both columns, stack first. */
const EXPECTED_INDEXES: readonly string[] = [
  "CREATE INDEX idx_verdicts_claim_a ON public.kg_contradiction_verdicts USING btree " +
    "(stack_id, claim_a_id)",
  "CREATE INDEX idx_verdicts_claim_b ON public.kg_contradiction_verdicts USING btree " +
    "(stack_id, claim_b_id)",
];

/** The table's shape before T4c, in declaration order: the change must add to it, never cut it. */
const EXISTING_COLUMNS: readonly string[] = [
  "stack_id",
  "candidate_key",
  "kind",
  "rule",
  "classification",
  "severity_band",
  "confidence",
  "sufficiency",
  "explanation",
  "became_finding",
  "finding_id",
  "runs",
  "first_seen_at",
  "last_seen_at",
];

/** The primary key T4c must leave in place. */
const PRIMARY_KEY = "PRIMARY KEY (stack_id, candidate_key)";

/** The operator upgrade, read from the path an operator would run. */
const MIGRATION_FILE = "../../db/migration_contradiction_verdict_claim_anchor.sql";

/** The operator upgrade's text. */
function migrationSql(): string {
  return readFileSync(fileURLToPath(new URL(MIGRATION_FILE, import.meta.url)), "utf8");
}

/** The two anchors' declared shape, in name order, so a wrong nullability or type is readable. */
async function anchorColumns(client: Sql): Promise<ColumnShape[]> {
  return client<ColumnShape[]>`
    select column_name, data_type, is_nullable, column_default
    from information_schema.columns
    where table_schema = 'public' and table_name = ${VERDICTS_TABLE}
      and column_name in ('claim_a_id', 'claim_b_id')
    order by column_name`;
}

/** The two new indexes' definitions, in name order, so a wrong column order is readable. */
async function anchorIndexes(client: Sql): Promise<string[]> {
  const rows = await client<{ indexdef: string }[]>`
    select indexdef from pg_indexes
    where schemaname = 'public' and tablename = ${VERDICTS_TABLE}
      and indexname in ('idx_verdicts_claim_a', 'idx_verdicts_claim_b')
    order by indexname`;
  return rows.map((row) => row.indexdef);
}

/** Every column of the table, in declaration order, as the catalog reports the order. */
async function columnOrder(client: Sql): Promise<string[]> {
  const rows = await client<{ column_name: string }[]>`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = ${VERDICTS_TABLE}
    order by ordinal_position`;
  return rows.map((row) => row.column_name);
}

/** The table's primary key, as PostgreSQL deparses its constraint. */
async function primaryKey(client: Sql): Promise<string[]> {
  const rows = await client<{ definition: string }[]>`
    select pg_get_constraintdef(oid) as definition from pg_constraint
    where conrelid = ${VERDICTS_TABLE}::regclass and contype = 'p'`;
  return rows.map((row) => row.definition);
}

/** Everything this file pins about the table, as one comparable snapshot of the catalog. */
async function verdictsShape(client: Sql): Promise<string> {
  const columns = await client<{ fact: string }[]>`
    select column_name || ':' || data_type || ':' || is_nullable || ':'
           || coalesce(column_default, '') as fact
    from information_schema.columns
    where table_schema = 'public' and table_name = ${VERDICTS_TABLE}
    order by ordinal_position`;
  return JSON.stringify({
    columns: columns.map((row) => row.fact),
    indexes: await anchorIndexes(client),
    key: await primaryKey(client),
  });
}

it("declares both claim anchors as nullable text, with no default", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    expect(await anchorColumns(client)).toEqual(EXPECTED_COLUMNS);
  });
});

it("indexes each anchor on stack_id, on the verdicts table and in the right order", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    expect(await anchorIndexes(client)).toEqual(EXPECTED_INDEXES);
  });
});

it("keeps the fourteen existing columns and the primary key, so the change is additive", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    expect((await columnOrder(client)).slice(0, EXISTING_COLUMNS.length)).toEqual([...EXISTING_COLUMNS]);
    expect(await primaryKey(client)).toEqual([PRIMARY_KEY]);
  });
});

it("re-applies as a no-op, the way the runner replays every registered file", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const before = await verdictsShape(client);
    await client.unsafe(migrationSql());
    await client.unsafe(migrationSql());
    expect(await verdictsShape(client)).toEqual(before);
  });
});
