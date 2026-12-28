/**
 * @file test/schema/kg-contradiction-findings-mirror.test.ts
 * @description Pin the tables that are declared in more than one place:
 * `public.kg_contradiction_findings` and `public.kg_contradiction_verdicts`, and the two tables a
 * quarantine needs, `public.kg_contradiction_affected_rows` and `public.kg_contradiction_blocks`,
 * exist in `packages/llmwiki-kg/db/schema.sql` (GROUPs 14 to 16, the container's init script,
 * which is all a fresh volume ever gets) and in the `migration_contradiction_*.sql` files (the
 * upgrades an existing database runs), with the findings table's later columns arriving through
 * `migration_contradiction_resolution.sql`, `migration_contradiction_judgement.sql`,
 * `migration_contradiction_quarantine.sql` and `migration_contradiction_prose.sql` — files of their
 * own because a migration an operator already ran is never rewritten. Nothing failed if the copies drifted, so the drift would be
 * discovered as "the upgraded deployment is missing the column" months later.
 *
 * A second table is a STRUCTURAL contract and not a content pin: the verdict table is declared by a
 * migration and mirrored by the init script, so the same catalogue comparison that guards the
 * findings table guards it, and the case list is derived from {@link TABLES} rather than repeated.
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
 * the compared tables is identical by construction. In the first, the tables are dropped and
 * re-created by `schema.sql` alone -- the mirror copy. In the second they are dropped and
 * re-created by the migration files alone. Any divergence in a snapshot therefore belongs to the
 * two copies and to nothing else, and no snapshot can be contaminated by the other copy. Both
 * relations live in ONE database per copy, so a second table costs no second provision.
 *
 * ## What keeps it from passing vacuously, and from being a text test in disguise
 *
 * The first case fails if either copy stops creating a table at all (two absent tables compare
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
 * The LAST registered migration, which declares the sibling VERDICT table. Applied last, in the
 * order `scripts/apply-schemas.sh` registers the four files, because that order is what an operator
 * executes.
 */
const VERDICTS = "packages/llmwiki-kg/db/migration_contradiction_verdicts.sql";

/**
 * The QUARANTINE migration: the findings table's nullable provenance column, and the two tables a
 * block is recorded in. Applied after every file that shapes the findings table, in the order
 * `scripts/apply-schemas.sh` registers them, because each of its statements either alters that table
 * or references it.
 */
const QUARANTINE = "packages/llmwiki-kg/db/migration_contradiction_quarantine.sql";

/**
 * The PROSE migration: the findings table's nullable `prose` jsonb column, registered immediately
 * after the quarantine file, in the order `scripts/apply-schemas.sh` registers them.
 */
const PROSE = "packages/llmwiki-kg/db/migration_contradiction_prose.sql";

/**
 * Everything the upgrade path applies to reach today's shape, in registration order.
 *
 * Concatenated rather than compared file by file: the catalog a database ends up with is the
 * property under test, and which file contributed which column is the migration list's business
 * (`scripts/apply-schemas.sh` names all six, in this order).
 */
async function upgradeCopy(): Promise<string> {
  const files = [MIGRATION, RESOLUTION, JUDGEMENT, VERDICTS, QUARANTINE, PROSE];
  const texts = await Promise.all(files.map((file) => sqlText(file)));
  return texts.join("\n");
}

/**
 * The relations this file compares, each declared twice (or, for the findings table, once plus the
 * migrations that later added its columns).
 *
 * Two entries and not one: a table declared in both a migration and the init script is a structural
 * contract, so the verdict table earns the same catalogue comparison the findings table has. The
 * quarantine's two tables earn it for the same reason, and they are what makes the comparison cover
 * a FOREIGN KEY into a compared table: the affected-rows and block rows hang off
 * `(stack_id, finding_id)`, so a copy that renamed either column would show up here.
 */
const TABLES = [
  "kg_contradiction_findings",
  "kg_contradiction_verdicts",
  "kg_contradiction_affected_rows",
  "kg_contradiction_blocks",
] as const;

/** One compared relation. */
type Table = (typeof TABLES)[number];

/**
 * The relation, schema-qualified, so every compared line names its object.
 *
 * @param table - The relation's name.
 * @returns `public.<table>`.
 */
function tableId(table: Table): string {
  return `public.${table}`;
}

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
async function columnLines(client: Sql, table: Table): Promise<string[]> {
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
    where n.nspname = 'public' and c.relname = ${table}
      and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
  `;
  return rows
    .map((row) => {
      const nullability = row.is_not_null ? "not null" : "nullable";
      return `${tableId(table)}.${row.name} | ${row.type} | ${nullability} | default ${row.def ?? "-"}`;
    })
    .sort();
}

/** The primary key's columns, in key order, so `(stack_id, finding_id)` is not read as a set. */
async function primaryKeyOf(client: Sql, table: Table): Promise<string[]> {
  const rows = await client<{ columns: string | null }[]>`
    select string_agg(a.attname, ',' order by k.ord) as columns
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    join unnest(con.conkey) with ordinality as k(attnum, ord) on true
    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.attnum
    where n.nspname = 'public' and c.relname = ${table} and con.contype = 'p'
  `;
  const columns = rows[0]?.columns;
  if (columns === null || columns === undefined) return [`${tableId(table)} | no primary key`];
  return [`${tableId(table)} | primary key (${columns})`];
}

/** Every foreign key as `constraint | (columns) -> target(columns) on delete <action>`. */
async function foreignKeyLines(client: Sql, table: Table): Promise<string[]> {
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
    where n.nspname = 'public' and c.relname = ${table} and con.contype = 'f'
  `;
  return rows
    .map(
      (row) =>
        `${tableId(table)}.${row.name} | (${row.columns ?? ""}) -> ${row.target}(${row.keys ?? ""}) ` +
        `on delete ${ON_DELETE[row.action] ?? row.action}`,
    )
    .sort();
}

/** Every unique or check constraint on the table, as Postgres deparses it. */
async function constraintLines(client: Sql, table: Table): Promise<string[]> {
  const rows = await client<{ name: string; def: string }[]>`
    select con.conname as name, pg_get_constraintdef(con.oid) as def
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = ${table} and con.contype in ('u', 'c', 'x')
  `;
  return rows.map((row) => `${tableId(table)}.${row.name} | ${row.def}`).sort();
}

/** Every index on the table, so a copy that adds or drops one is a failure too. */
async function indexLines(client: Sql, table: Table): Promise<string[]> {
  const rows = await client<{ name: string; def: string }[]>`
    select indexname as name, indexdef as def
    from pg_indexes
    where schemaname = 'public' and tablename = ${table}
  `;
  return rows.map((row) => `${tableId(table)}.${row.name} | ${row.def}`).sort();
}

/** The row-level-security state: enabled, and forced onto the table OWNER. */
async function securityLine(client: Sql, table: Table): Promise<string[]> {
  const rows = await client<{ rls: boolean; forced: boolean }[]>`
    select c.relrowsecurity as rls, c.relforcerowsecurity as forced
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = ${table} and c.relkind = 'r'
  `;
  const row = rows[0];
  if (row === undefined) return [`${tableId(table)} | row security: no table`];
  return [`${tableId(table)} | row security: rls=${row.rls} force=${row.forced}`];
}

/** Every policy on the table: its command, roles, `using` predicate and `with check` clause. */
async function policyLines(client: Sql, table: Table): Promise<string[]> {
  const rows = await client<
    { name: string; cmd: string; roles: string; qual: string | null; check: string | null }[]
  >`
    select policyname as name, cmd, roles::text as roles, qual, with_check as check
    from pg_policies
    where schemaname = 'public' and tablename = ${table}
  `;
  return rows
    .map(
      (row) =>
        `${tableId(table)}.${row.name} | ${row.cmd} | roles=${row.roles} | ` +
        `using=${row.qual ?? "-"} | check=${row.check ?? "-"}`,
    )
    .sort();
}

/** One database's whole catalog, for every relation in {@link TABLES}. */
type Catalog = { readonly [T in Table]: TableCatalog };

/**
 * One database's whole catalog for ONE relation.
 *
 * @param client - The connection to the suite database.
 * @param table - The relation to describe.
 * @returns The catalogue.
 */
async function catalogOf(client: Sql, table: Table): Promise<TableCatalog> {
  const present = await client<{ name: string }[]>`
    select c.relname as name
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = ${table} and c.relkind = 'r'
  `;
  return {
    table: [`${tableId(table)} is ${present.length === 0 ? "ABSENT" : "present"}`],
    columns: await columnLines(client, table),
    primaryKey: await primaryKeyOf(client, table),
    foreignKeys: await foreignKeyLines(client, table),
    constraints: await constraintLines(client, table),
    indexes: await indexLines(client, table),
    rowSecurity: await securityLine(client, table),
    policies: await policyLines(client, table),
  };
}

/**
 * Catalog every compared relation after ONE copy created it.
 *
 * The suite database is built from the complete schema, every compared relation is dropped, and
 * `copy` -- the mirror file, the upgrade path, or a reformatted upgrade -- is the only thing that
 * re-creates them. Everything else in the two databases is identical by construction, and one
 * database answers every relation, so a second table costs no second provision.
 *
 * @param label - Suite-database label, for the failure text if provisioning fails.
 * @param copy - SQL to apply after the drop.
 * @returns Each relation's catalog.
 */
async function catalogFromCopy(label: string, copy: string): Promise<Catalog> {
  const suite = await createSuiteDatabase(label);
  suites.push(suite);
  const client = postgres(suite.url, { max: 1, onnotice: () => undefined });
  try {
    for (const table of TABLES) await client.unsafe(`drop table if exists ${table} cascade`);
    await client.unsafe(copy);
    const catalogs = await Promise.all(TABLES.map((table) => catalogOf(client, table)));
    return Object.fromEntries(TABLES.map((table, index) => [table, catalogs[index]])) as Catalog;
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

let mirror: Catalog;
let migrated: Catalog;
let reformattedCatalog: Catalog;

beforeAll(async () => {
  testDatabaseUrl();
  mirror = await catalogFromCopy("kg-findings-mirror", await sqlText(SCHEMA));
  const upgrade = await upgradeCopy();
  migrated = await catalogFromCopy("kg-findings-migration", upgrade);
  reformattedCatalog = await catalogFromCopy("kg-findings-reformatted", reformatted(upgrade));
}, 180_000);

afterAll(async () => {
  for (const suite of suites) await suite.drop();
}, 60_000);

describe.each(TABLES)("%s, declared in schema.sql and in its migration", (table: Table) => {
  it("is created by each copy alone, so the comparison cannot pass on two absent tables", () => {
    expect(mirror[table].table).toEqual([`${tableId(table)} is present`]);
    expect(migrated[table].table).toEqual([`${tableId(table)} is present`]);
    expect(mirror[table].columns.length).toBeGreaterThan(0);
    expect(migrated[table].columns.length).toBeGreaterThan(0);
  });

  it("has the same catalog objects whichever copy created it", () => {
    expectSameCatalog(migrated[table], mirror[table], "the migration copy vs the schema mirror");
  });

  it("is compared structurally: reformatting the migration changes no catalog object", () => {
    expectSameCatalog(
      reformattedCatalog[table],
      mirror[table],
      "a reformatted migration vs the schema mirror",
    );
  });
});
