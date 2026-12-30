/**
 * @file test/schema/mirror-harness.ts
 * @description Shared catalog-comparison harness for the schema-mirror suites: apply one SQL copy
 * alone to a fresh per-run database and read the resulting catalog objects back out of
 * `pg_catalog` / `pg_policies`, so a table declared in both `schema.sql` and a migration is
 * compared structurally instead of by file text.
 *
 * ## Why the comparison is a CATALOG, never the file text
 *
 * A text diff fails on formatting and passes on a semantic change made identically in both files.
 * Each copy is applied to a real database and the catalog is read back: column names, types,
 * nullability, defaults, primary key columns, foreign-key target and `on delete` action, indexes,
 * the row-level-security flags and every policy. Reformatting a migration therefore changes no
 * catalog object, which is the property the suites pin.
 *
 * ## Not a test file
 *
 * The module name carries no `.test.` suffix, so neither `vitest run` nor the test partitioner
 * collects it; imports of `vitest` here are used only by {@link expectSameCatalog}.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import type { Sql } from "postgres";
import { expect, it } from "vitest";

import { createSuiteDatabase, type SuiteDatabase } from "../fixtures/per-run-database.js";

/** Repository root, from this file, so the caller's cwd cannot matter. */
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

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

/** One database's catalog for one relation, as normalised lines per dimension. */
export type TableCatalog = { readonly [D in Dimension]: readonly string[] };

/** `pg_constraint.confdeltype` to the action it spells. */
const ON_DELETE: Readonly<Record<string, string>> = {
  a: "no action",
  r: "restrict",
  c: "cascade",
  n: "set null",
  d: "set default",
};

/**
 * The relation, schema-qualified, so every compared line names its object.
 *
 * @param table - The relation's name.
 * @returns `public.<table>`.
 */
export function tableId(table: string): string {
  return `public.${table}`;
}

/**
 * Read one repository-relative SQL file.
 *
 * @param file - Repository-relative POSIX path.
 * @returns That file's contents.
 */
export async function sqlText(file: string): Promise<string> {
  return readFile(path.join(REPO_ROOT, file), "utf-8");
}

/** `table.column | type | nullability | default`, the line compared for a column. */
async function columnLines(client: Sql, table: string): Promise<string[]> {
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
async function primaryKeyOf(client: Sql, table: string): Promise<string[]> {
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
async function foreignKeyLines(client: Sql, table: string): Promise<string[]> {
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
async function constraintLines(client: Sql, table: string): Promise<string[]> {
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
async function indexLines(client: Sql, table: string): Promise<string[]> {
  const rows = await client<{ name: string; def: string }[]>`
    select indexname as name, indexdef as def
    from pg_indexes
    where schemaname = 'public' and tablename = ${table}
  `;
  return rows.map((row) => `${tableId(table)}.${row.name} | ${row.def}`).sort();
}

/** The row-level-security state: enabled, and forced onto the table OWNER. */
async function securityLine(client: Sql, table: string): Promise<string[]> {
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
async function policyLines(client: Sql, table: string): Promise<string[]> {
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

/**
 * One database's whole catalog for ONE relation.
 *
 * @param client - The connection to the suite database.
 * @param table - The relation to describe.
 * @returns The catalogue.
 */
async function catalogOf(client: Sql, table: string): Promise<TableCatalog> {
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
 * @param tables - The relations this copy is expected to create.
 * @param suites - Collector the minted suite is pushed onto for teardown.
 * @returns Each relation's catalog.
 */
export async function catalogFromCopy<T extends string>(
  label: string,
  copy: string,
  tables: readonly T[],
  suites: SuiteDatabase[],
): Promise<{ readonly [K in T]: TableCatalog }> {
  const suite = await createSuiteDatabase(label);
  suites.push(suite);
  const client = postgres(suite.url, { max: 1, onnotice: () => undefined });
  try {
    for (const table of tables) await client.unsafe(`drop table if exists ${table} cascade`);
    await client.unsafe(copy);
    const catalogs = await Promise.all(tables.map((table) => catalogOf(client, table)));
    return Object.fromEntries(tables.map((table, index) => [table, catalogs[index]])) as {
      readonly [K in T]: TableCatalog;
    };
  } finally {
    await client.end({ timeout: 10 });
  }
}

/**
 * The migration's statements, re-indented and wrapped in comments: same effect, other bytes.
 *
 * @param sql - The migration text.
 * @returns A reformatted copy with identical effect.
 */
export function reformatted(sql: string): string {
  const indented = sql
    .split("\n")
    .map((line) => (line.trim() === "" ? line : `      ${line}`))
    .join("\n");
  return `/* reformatted copy: comments and indentation differ, statements do not */\n\n${indented}\n\n-- trailing comment\n`;
}

/**
 * Assert two catalogs agree, naming every line that differs along with its dimension.
 *
 * @param actual - The catalog under test.
 * @param expected - The reference catalog.
 * @param sides - A short description of the two sides for the failure text.
 */
export function expectSameCatalog(
  actual: TableCatalog,
  expected: TableCatalog,
  sides: string,
): void {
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

/** One suite's tables catalogued against the shared dropped-and-recreated database pool. */
export interface MirrorRun {
  readonly tableId: string;
  readonly suites: SuiteDatabase[];
  oneTable(label: string, copy: string): Promise<TableCatalog>;
  dropAll(): Promise<void>;
}

/**
 * Build the per-suite catalog runner for ONE mirrored relation.
 *
 * @param table - The unqualified relation name (`public.<table>` is compared).
 * @returns A runner whose minted databases are dropped by `dropAll`.
 */
export function mirrorRun(table: string): MirrorRun {
  const suites: SuiteDatabase[] = [];
  const id = tableId(table);
  return {
    tableId: id,
    suites,
    async oneTable(label, copy) {
      const catalogs = await catalogFromCopy(label, copy, [table], suites);
      return catalogs[table];
    },
    async dropAll() {
      for (const suite of suites) await suite.drop();
    },
  };
}

/** The three catalogs every mirror parity suite compares. */
export interface MirrorParityCatalogs {
  readonly mirror: TableCatalog;
  readonly migrated: TableCatalog;
  readonly reformatted: TableCatalog;
}

/**
 * Registers the two shared parity cases: the migration copy and a reformatted migration must
 * each produce the schema mirror's catalog.
 *
 * @param catalogs - Getter for the catalogs loaded in `beforeAll`.
 */
export function describeMirrorParity(catalogs: () => MirrorParityCatalogs): void {
  it("has the same catalog objects whichever copy created it", () => {
    const { mirror, migrated } = catalogs();
    expectSameCatalog(migrated, mirror, "the migration copy vs the schema mirror");
  });
  it("is compared structurally: reformatting the migration changes no catalog object", () => {
    const { mirror, reformatted } = catalogs();
    expectSameCatalog(reformatted, mirror, "a reformatted migration vs the schema mirror");
  });
}
