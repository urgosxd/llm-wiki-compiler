/**
 * @file packages/llmwiki-kg/ts/src/schema-kg-retirement.test.ts
 * @description S1's durable pin: the retirement mark, on both graph tables, with its partial index.
 *
 * The DDL alone cannot fail visually — a missing column surfaces months later as "the upgraded
 * deployment is missing `retired_at`", and a FULL index over the same rows answers the same queries
 * while costing twice the writes. So this file reads the shapes back out of the CATALOG of the
 * database the repository's own runner built, and compares the operator migration against its
 * `schema.sql` mirror statement by statement.
 *
 * What it deliberately does NOT assert: that anything filters `retired_at`. Nothing does at this
 * commit — the mark ships inert, the filter is a later task, and an assertion that a read filtered
 * it would pass on a comment rather than on a query. The four statements S1 authorises are the
 * whole authorised surface, and the last case pins the ABSENCE of the second mark S1 forbids
 * (`retired`, `retired_reason`, `deleted_at`, `retracted_at`) so a well-meaning follow-up cannot add
 * one quietly.
 *
 * Idempotency is asserted the way an operator meets it: `scripts/apply-schemas.sh` replays every
 * registered file on every apply, so the migration is applied a second time here and the catalog
 * must be byte-identical afterwards.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Sql } from "postgres";
import { expect, it } from "vitest";

import { freshDatabaseUrl } from "./schema-open-classification-harness.js";
import { withClient } from "./testing/per-run-database.js";

/** The two tables S1 marks, named once so no case can pin one and forget the other. */
const GRAPH_TABLES = ["ontology_entities", "ontology_relationships"] as const;

/** The four statements S1 authorises: two nullable columns, two partial indexes. */
const STATEMENTS = [
  "alter table ontology_entities add column if not exists retired_at timestamptz;",
  "alter table ontology_relationships add column if not exists retired_at timestamptz;",
  "create index if not exists idx_entities_live on ontology_entities (stack_id) where retired_at is null;",
  "create index if not exists idx_rels_live on ontology_relationships (stack_id) where retired_at is null;",
];

/** One column's declared shape, as the catalog reports it. */
interface ColumnShape {
  readonly table_name: string;
  readonly column_name: string;
  readonly data_type: string;
  readonly is_nullable: string;
  readonly column_default: string | null;
}

/** `retired_at` on both graph tables: nullable `timestamptz`, no default, so rows are LIVE. */
const EXPECTED_COLUMNS: readonly ColumnShape[] = [
  {
    table_name: "ontology_entities",
    column_name: "retired_at",
    data_type: "timestamp with time zone",
    is_nullable: "YES",
    column_default: null,
  },
  {
    table_name: "ontology_relationships",
    column_name: "retired_at",
    data_type: "timestamp with time zone",
    is_nullable: "YES",
    column_default: null,
  },
];

/** The two new indexes, as PostgreSQL deparses them; `WHERE (... IS NULL)` IS the partiality. */
const EXPECTED_INDEXES: readonly string[] = [
  "CREATE INDEX idx_entities_live ON public.ontology_entities USING btree (stack_id) " +
    "WHERE (retired_at IS NULL)",
  "CREATE INDEX idx_rels_live ON public.ontology_relationships USING btree (stack_id) " +
    "WHERE (retired_at IS NULL)",
];

/** The statements of one SQL file, comments and blank lines removed, whitespace normalised. */
function statementsOf(relative: string): string[] {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.trimStart().startsWith("--"))
    .map((line) => line.trim().replace(/\s+/g, " "));
}

/** The operator upgrade, read from the path an operator would run. */
const MIGRATION = statementsOf("../../db/migration_kg_retirement.sql");

/** The init script's mirror copy of the same statements. */
const MIRROR = statementsOf("../../db/schema.sql");

/** `retired_at`'s declared shape on both graph tables, as the catalog reports it. */
async function retiredColumns(client: Sql): Promise<ColumnShape[]> {
  return client<ColumnShape[]>`
    select table_name, column_name, data_type, is_nullable, column_default
    from information_schema.columns
    where table_schema = 'public' and column_name = 'retired_at'
    order by table_name`;
}

/** Both new indexes' definitions, in name order, so full-versus-partial is readable. */
async function retirementIndexes(client: Sql): Promise<string[]> {
  const rows = await client<{ indexdef: string }[]>`
    select indexdef from pg_indexes
    where schemaname = 'public' and indexname in ('idx_entities_live', 'idx_rels_live')
    order by indexname`;
  return rows.map((row) => row.indexdef);
}

/** Everything this file pins about the two tables, as one comparable snapshot. */
async function retirementShape(client: Sql): Promise<string> {
  const columns = await client<{ fact: string }[]>`
    select table_name || '.' || column_name || ':' || data_type || ':' || is_nullable
           || coalesce(':' || column_default, ':') as fact
    from information_schema.columns
    where table_schema = 'public' and table_name = any(${[...GRAPH_TABLES]})
      and column_name in ('retired_at', 'superseded_at')
    order by table_name, column_name`;
  return JSON.stringify({ columns: columns.map((row) => row.fact), indexes: await retirementIndexes(client) });
}

it("declares the same four statements in the operator file and in its schema.sql mirror", () => {
  expect(MIGRATION).toEqual(STATEMENTS);
  for (const statement of MIGRATION) expect(MIRROR).toContain(statement);
});

it("declares retired_at nullable, with no default, on both graph tables", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    expect(await retiredColumns(client)).toEqual(EXPECTED_COLUMNS);
  });
});

it("indexes the live rows on stack_id with a partial, non-unique index per table", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    expect(await retirementIndexes(client)).toEqual(EXPECTED_INDEXES);
  });
});

it("re-applies as a no-op, the way the runner replays every registered file", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const before = await retirementShape(client);
    await client.unsafe(MIGRATION.join("\n"));
    await client.unsafe(MIGRATION.join("\n"));
    expect(await retirementShape(client)).toEqual(before);
  });
});

it("adds no second mark, and leaves the supersession mark and its index untouched", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const extra = await client<{ column_name: string }[]>`
      select column_name from information_schema.columns
      where table_schema = 'public' and table_name = any(${[...GRAPH_TABLES]})
        and column_name in ('retired', 'retired_reason', 'deleted_at', 'retracted_at')`;
    expect(extra).toEqual([]);
    const current = await client<{ indexdef: string }[]>`
      select indexdef from pg_indexes
      where schemaname = 'public' and indexname = 'idx_rels_current'`;
    expect(current.map((row) => row.indexdef)).toEqual([
      "CREATE INDEX idx_rels_current ON public.ontology_relationships USING btree (stack_id) " +
        "WHERE (superseded_at IS NULL)",
    ]);
  });
});
