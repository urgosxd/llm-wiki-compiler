/**
 * @file test/schema/kg-contradiction-findings-mirror.test.ts
 * @description Pin the one table that is declared in more than one place:
 * `public.kg_contradiction_findings`
 * exists in `packages/llmwiki-kg/db/schema.sql` (GROUP 14, the container's init script, which is
 * all a fresh volume ever gets) and in `packages/llmwiki-kg/db/migration_contradiction_findings.sql`
 * (the upgrade an existing database runs), with its later columns arriving through
 * `packages/llmwiki-kg/db/migration_contradiction_resolution.sql` and
 * `packages/llmwiki-kg/db/migration_contradiction_judgement.sql` — files of their own because a
 * migration an operator already ran is never rewritten. Nothing failed if the copies drifted, so
 * the drift would be discovered as "the upgraded deployment is missing the column" months later.
 *
 * ## Why the comparison is a CATALOG, never the file text
 *
 * A text diff fails on formatting and -- worse -- PASSES on a semantic change made identically in
 * both files, which is neither the invariant nor a useful signal. So each copy is applied to a
 * real database and the resulting catalog objects are read back out of `pg_catalog` /
 * `pg_policies`: column names, types, nullability, defaults, primary-key columns, foreign-key
 * target and `on delete` action, indexes, the row-level-security flags and every policy. Those are
 * the facts a reader of the table observes, and comment or whitespace edits cannot move them.
 *
 * ## How two independent catalogs are obtained
 *
 * Both databases start as the same complete schema (`createSuiteDatabase`), so everything except
 * the one table is identical by construction. In the first, the table is dropped and re-created by
 * `schema.sql` alone -- the mirror copy. In the second it is dropped and re-created by the
 * migration file alone. Any divergence in the snapshot therefore belongs to the two copies and to
 * nothing else, and neither snapshot can be contaminated by the other copy.
 *
 * ## What keeps it from passing vacuously, and from being a text test in disguise
 *
 * The first case fails if either copy stops creating the table at all (two absent tables compare
 * equal). The last case applies a REFORMATTED migration -- same statements, extra comments and
 * indentation -- and demands the identical catalog, which is what a text comparison could not do.
 * Sensitivity is the mirror image and was measured by mutation rather than shipped: changing
 * `tier text` to `tier integer` in the migration copy alone turns the parity case red, and the
 * failure names `public.kg_contradiction_findings.tier` with both types.
 *
 * ## It must never skip
 *
 * A database-backed suite that skips asserts nothing. Nothing here catches an unreachable server:
 * `beforeAll` throws, the file fails, and the message carries the connection error. Every database
 * this suite mints is dropped in `afterAll`, by name, and never by pattern.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createSuiteDatabase, type SuiteDatabase } from "../fixtures/per-run-database.js";
import { testDatabaseUrl } from "../fixtures/test-database.js";

/** Repository root, from this file, so the caller's cwd cannot matter. */
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The container's init script: the mirror copy of the table. */
const SCHEMA = "packages/llmwiki-kg/db/schema.sql";

/** The operator migration: the other copy of the same table. */
const MIGRATION = "packages/llmwiki-kg/db/migration_contradiction_findings.sql";

/**
 * The LATER registered migration, which adds what the table gained after the file above ran
 * everywhere: today the resolution timestamp. Applied after {@link MIGRATION}, in the order
 * `scripts/apply-schemas.sh` registers the two, because that order is what an operator executes.
 */
const RESOLUTION = "packages/llmwiki-kg/db/migration_contradiction_resolution.sql";

/**
 * The LATEST registered migration, which adds the four judgement columns (S3): the model's
 * confidence, classification and severity band, and the assessor's explanation. Applied last, in the
 * order `scripts/apply-schemas.sh` registers the three files, because that order is what an
 * operator executes.
 */
const JUDGEMENT = "packages/llmwiki-kg/db/migration_contradiction_judgement.sql";

/**
 * Everything the upgrade path applies to reach today's shape, in registration order.
 *
 * Concatenated rather than compared file by file: the catalog a database ends up with is the
 * property under test, and which file contributed which column is the migration list's business
 * (`scripts/apply-schemas.sh` names both, in this order).
 */
async function upgradeCopy(): Promise<string> {
  return `${await sqlText(MIGRATION)}\n${await sqlText(RESOLUTION)}\n${await sqlText(JUDGEMENT)}`;
}

/** The relation both copies declare. */
const TABLE = "kg_contradiction_findings";

/** The relation, schema-qualified, so every compared line names its object. */
const TABLE_ID = `public.${TABLE}`;

/** The dimensions compared, in reporting order. Each one is a sorted list of lines. */
const DIMENSIONS = [
  "table",
  "columns",
  "primaryKey",
  "foreignKeys",
  "constraints",
  "indexes",
  "rowSecurity",
  "policies",
] as const;

/** One dimension of the comparison. */
type Dimension = (typeof DIMENSIONS)[number];

/** One database's catalog for {@link TABLE_ID}, as normalised lines per dimension. */
type TableCatalog = { readonly [D in Dimension]: readonly string[] };

/** `pg_constraint.confdeltype` to the action it spells. */
const ON_DELETE: Readonly<Record<string, string>> = {
  a: "no action",
  r: "restrict",
  c: "cascade",
  n: "set null",
  d: "set default",
};

/** Every database this suite minted, so teardown drops exactly those. */
const suites: SuiteDatabase[] = [];

/** Read one repository-relative SQL file. */
async function sqlText(file: string): Promise<string> {
  return readFile(path.join(REPO_ROOT, file), "utf-8");
}

/** `table.column | type | nullability | default`, the line compared for a column. */
async function columnLines(client: Sql): Promise<string[]> {
  const rows = await client<
    { name: string; type: string; is_not_null: boolean; def: string | null }[]
  >`
    select a.attname as name,
           format_type(a.atttypid, a.atttypmod) as type,
           a.attnotnull as is_not_null,
           pg_get_expr(d.adbin, d.adrelid) as def
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where n.nspname = 'public' and c.relname = ${TABLE}
      and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
  `;
  return rows
    .map((row) => {
      const nullability = row.is_not_null ? "not null" : "nullable";
      return `${TABLE_ID}.${row.name} | ${row.type} | ${nullability} | default ${row.def ?? "-"}`;
    })
    .sort();
}

/** The primary key's columns, in key order, so `(stack_id, finding_id)` is not read as a set. */
async function primaryKeyOf(client: Sql): Promise<string[]> {
  const rows = await client<{ columns: string | null }[]>`
    select string_agg(a.attname, ',' order by k.ord) as columns
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    join unnest(con.conkey) with ordinality as k(attnum, ord) on true
    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.attnum
    where n.nspname = 'public' and c.relname = ${TABLE} and con.contype = 'p'
  `;
  const columns = rows[0]?.columns;
  if (columns === null || columns === undefined) return [`${TABLE_ID} | no primary key`];
  return [`${TABLE_ID} | primary key (${columns})`];
}

/** Every foreign key as `constraint | (columns) -> target(columns) on delete <action>`. */
async function foreignKeyLines(client: Sql): Promise<string[]> {
  const rows = await client<
    { name: string; columns: string | null; target: string; keys: string | null; action: string }[]
  >`
    select con.conname as name,
           (select string_agg(a.attname, ',' order by k.ord)
              from unnest(con.conkey) with ordinality as k(attnum, ord)
              join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.attnum) as columns,
           rn.nspname || '.' || rc.relname as target,
           (select string_agg(a.attname, ',' order by k.ord)
              from unnest(con.confkey) with ordinality as k(attnum, ord)
              join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.attnum) as keys,
           con.confdeltype::text as action
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    join pg_class rc on rc.oid = con.confrelid
    join pg_namespace rn on rn.oid = rc.relnamespace
    where n.nspname = 'public' and c.relname = ${TABLE} and con.contype = 'f'
  `;
  return rows
    .map(
      (row) =>
        `${TABLE_ID}.${row.name} | (${row.columns ?? ""}) -> ${row.target}(${row.keys ?? ""}) ` +
        `on delete ${ON_DELETE[row.action] ?? row.action}`,
    )
    .sort();
}

/** Every unique or check constraint on the table, as Postgres deparses it. */
async function constraintLines(client: Sql): Promise<string[]> {
  const rows = await client<{ name: string; def: string }[]>`
    select con.conname as name, pg_get_constraintdef(con.oid) as def
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = ${TABLE} and con.contype in ('u', 'c', 'x')
  `;
  return rows.map((row) => `${TABLE_ID}.${row.name} | ${row.def}`).sort();
}

/** Every index on the table, so a copy that adds or drops one is a failure too. */
async function indexLines(client: Sql): Promise<string[]> {
  const rows = await client<{ name: string; def: string }[]>`
    select indexname as name, indexdef as def
    from pg_indexes
    where schemaname = 'public' and tablename = ${TABLE}
  `;
  return rows.map((row) => `${TABLE_ID}.${row.name} | ${row.def}`).sort();
}

/** The row-level-security state: enabled, and forced onto the table OWNER. */
async function securityLine(client: Sql): Promise<string[]> {
  const rows = await client<{ rls: boolean; forced: boolean }[]>`
    select c.relrowsecurity as rls, c.relforcerowsecurity as forced
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = ${TABLE} and c.relkind = 'r'
  `;
  const row = rows[0];
  if (row === undefined) return [`${TABLE_ID} | row security: no table`];
  return [`${TABLE_ID} | row security: rls=${row.rls} force=${row.forced}`];
}

/** Every policy on the table: its command, roles, `using` predicate and `with check` clause. */
async function policyLines(client: Sql): Promise<string[]> {
  const rows = await client<
    { name: string; cmd: string; roles: string; qual: string | null; check: string | null }[]
  >`
    select policyname as name, cmd, roles::text as roles, qual, with_check as check
    from pg_policies
    where schemaname = 'public' and tablename = ${TABLE}
  `;
  return rows
    .map(
      (row) =>
        `${TABLE_ID}.${row.name} | ${row.cmd} | roles=${row.roles} | ` +
        `using=${row.qual ?? "-"} | check=${row.check ?? "-"}`,
    )
    .sort();
}

/** One database's whole catalog for {@link TABLE_ID}. */
async function catalogOf(client: Sql): Promise<TableCatalog> {
  const present = await client<{ name: string }[]>`
    select c.relname as name
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = ${TABLE} and c.relkind = 'r'
  `;
  return {
    table: [`${TABLE_ID} is ${present.length === 0 ? "ABSENT" : "present"}`],
    columns: await columnLines(client),
    primaryKey: await primaryKeyOf(client),
    foreignKeys: await foreignKeyLines(client),
    constraints: await constraintLines(client),
    indexes: await indexLines(client),
    rowSecurity: await securityLine(client),
    policies: await policyLines(client),
  };
}

/**
 * Catalog the table after ONE copy created it.
 *
 * The suite database is built from the complete schema, the table is dropped, and `copy` -- the
 * mirror file, the migration file, or a reformatted migration -- is the only thing that re-creates
 * it. Everything else in the two databases is identical by construction.
 *
 * @param label - Suite-database label, for the failure text if provisioning fails.
 * @param copy - SQL to apply after the drop.
 * @returns The table's catalog.
 */
async function catalogFromCopy(label: string, copy: string): Promise<TableCatalog> {
  const suite = await createSuiteDatabase(label);
  suites.push(suite);
  const client = postgres(suite.url, { max: 1, onnotice: () => undefined });
  try {
    await client.unsafe(`drop table ${TABLE} cascade`);
    await client.unsafe(copy);
    return await catalogOf(client);
  } finally {
    await client.end({ timeout: 10 });
  }
}

/** The migration's statements, re-indented and wrapped in comments: same effect, other bytes. */
function reformatted(sql: string): string {
  const indented = sql
    .split("\n")
    .map((line) => (line.trim() === "" ? line : `      ${line}`))
    .join("\n");
  return `/* reformatted copy: comments and indentation differ, statements do not */\n\n${indented}\n\n-- trailing comment\n`;
}

/** Assert two catalogs agree, naming every line that differs along with its dimension. */
function expectSameCatalog(actual: TableCatalog, expected: TableCatalog, sides: string): void {
  const divergences = DIMENSIONS.flatMap((dimension) => {
    const inActual = new Set(actual[dimension]);
    const inExpected = new Set(expected[dimension]);
    return [
      ...[...inActual]
        .filter((line) => !inExpected.has(line))
        .map((line) => `${dimension} | migration copy only: ${line}`),
      ...[...inExpected]
        .filter((line) => !inActual.has(line))
        .map((line) => `${dimension} | schema mirror only: ${line}`),
    ];
  });
  expect({ sides, divergences }).toEqual({ sides, divergences: [] });
}

let mirror: TableCatalog;
let migrated: TableCatalog;
let reformattedCatalog: TableCatalog;

beforeAll(async () => {
  const base = testDatabaseUrl();
  mirror = await catalogFromCopy("kg-findings-mirror", await sqlText(SCHEMA));
  const upgrade = await upgradeCopy();
  migrated = await catalogFromCopy("kg-findings-migration", upgrade);
  reformattedCatalog = await catalogFromCopy("kg-findings-reformatted", reformatted(upgrade));
}, 180_000);

afterAll(async () => {
  for (const suite of suites) await suite.drop();
}, 60_000);

describe("kg_contradiction_findings, declared in schema.sql and in its migration", () => {
  it("is created by each copy alone, so the comparison cannot pass on two absent tables", () => {
    expect(mirror.table).toEqual([`${TABLE_ID} is present`]);
    expect(migrated.table).toEqual([`${TABLE_ID} is present`]);
    expect(mirror.columns.length).toBeGreaterThan(0);
    expect(migrated.columns.length).toBeGreaterThan(0);
  });

  it("has the same catalog objects whichever copy created it", () => {
    expectSameCatalog(migrated, mirror, "the migration copy vs the schema mirror");
  });

  it("is compared structurally: reformatting the migration changes no catalog object", () => {
    expectSameCatalog(reformattedCatalog, mirror, "a reformatted migration vs the schema mirror");
  });
});
