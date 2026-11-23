/**
 * @file test/schema/tenant-registration-coverage.test.ts
 * @description Pin the two directions in which `REQUIRED_TENANT_TABLES` in
 * `scripts/apply-schemas.sh` must be complete, because `check_tenant_isolation` iterates that
 * list and NOTHING else: a table that is not on it can never fail `--check`, so an omission is
 * silently a green.
 *
 * ## The gap this file exists for
 *
 * `public.kg_evidence`, `public.kg_classification_log`, `public.kg_finding_acceptances`,
 * `wiki.activity_log`, `wiki.derived_artifact` and `wiki.ingest_job` all carry a `stack_id`
 * column with row-level security enabled by the file set the runner registers, and none of them
 * was listed. `--check` reported "every tenant table enforces row-level security" while never
 * asking about those six. Two independent units measured the omission; the first case below is
 * what turns it red.
 *
 * ## Why the population is derived here instead of trusted
 *
 * The brief that motivated this work counted the population from a constant and got it wrong,
 * and a list asserting against itself would have agreed with it. So this suite parses the
 * REGISTERED SQL FILES — `SCHEMA_FILES` as the runner declares it — and derives which tables
 * exist, which carry `stack_id`, and which have a row-level-security statement, exactly the
 * three facts the runner's catalog query depends on. The parser stays intentionally shallow:
 * the script's own `--check` derives the truth from the live catalog, while this suite is the
 * offline guard that makes the registration list complete before a database is ever reached.
 *
 * ## Two directions, and only two
 *
 * Case one: every `stack_id`-keyed table with row-level security is registered, so a new tenant
 * table cannot be added and silently go unverified. Case two: every registered entry is a table
 * some registered file actually creates, so the list cannot accumulate a name no file defines —
 * a phantom entry burns a `psql` round trip per check and reads as coverage that does not exist.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Repository root, from this file, so the caller's cwd cannot decide what is read. */
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The runner that owns both arrays and the `--check` mode that consumes them. */
const RUNNER = "scripts/apply-schemas.sh";

/** One table one registered file creates, with the body its column list lives in. */
interface CreatedTable {
  /** Normalized `schema.table` name. */
  name: string;
  /** The parenthesized body of the `create table`, comments removed. */
  body: string;
}

/**
 * Read one repository-relative file as UTF-8.
 *
 * @param file - Repository-relative POSIX path.
 * @returns That file's contents.
 */
function readRepoFile(file: string): string {
  return readFileSync(path.join(REPO_ROOT, file), "utf8");
}

/**
 * The index of the parenthesis that closes the one at `open`, or the script's end when none does.
 *
 * @param script - The runner's text.
 * @param open - Index of the opening parenthesis.
 * @returns Index of the matching close parenthesis.
 */
function closingParen(script: string, open: number): number {
  let depth = 0;
  for (let index = open; index < script.length; index += 1) {
    if (script[index] === "(") depth += 1;
    else if (script[index] === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return script.length;
}

/**
 * One array-literal line with its whole-line and trailing `#` comments dropped.
 *
 * @param raw - The line as written.
 * @returns The candidate entry, trimmed.
 */
function withoutComment(raw: string): string {
  return raw
    .replace(/^\s*#.*$/, "")
    .replace(/\s+#.*$/, "")
    .trim();
}

/**
 * The entry a line declares: double-quoted, single-quoted or bare, and nothing else.
 *
 * Only quoted or bare entries are kept, which is the entire form the runner uses: these are file
 * paths and table names, never expansions, so a heavier bash parse would add risk without truth.
 *
 * @param line - A comment-stripped, trimmed line.
 * @returns The entry, or `undefined` when the line declares none.
 */
function entryOf(line: string): string | undefined {
  const quoted = /^"([^"]*)"$/.exec(line) ?? /^'([^']*)'$/.exec(line);
  return (quoted ?? /^([\w./@-]+)$/.exec(line))?.[1];
}

/**
 * Extract a top-level bash array literal by name.
 *
 * @param script - The runner's text.
 * @param name - Array variable name, without the `=(` suffix.
 * @returns The entries, in declaration order.
 */
function extractArray(script: string, name: string): readonly string[] {
  const declaration = script.indexOf(`${name}=(`);
  if (declaration === -1) throw new Error(`${RUNNER} declares no array named ${name}`);
  const open = script.indexOf("(", declaration);
  const body = script.slice(open + 1, closingParen(script, open));
  const entries: string[] = [];
  for (const line of body.split("\n")) {
    const entry = entryOf(withoutComment(line));
    if (entry !== undefined) entries.push(entry);
  }
  return entries;
}

/**
 * Remove SQL comments, so a commented-out `create table` cannot count as a created table.
 *
 * @param sql - Raw SQL text.
 * @returns The same text with `/* *\/` blocks and `--` line comments removed.
 */
function stripComments(sql: string): string {
  const withoutBlocks = sql.replace(/\/\*[\s\S]*?\*\//g, "");
  return withoutBlocks
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

/**
 * Resolve a table name the way Postgres would for the file that declares it.
 *
 * An already-qualified name is kept. Otherwise the file's own `create schema` decides, and a
 * file that declares none resolves to `public` — which is what an unqualified `create table` in
 * `packages/llmwiki-kg/db/` does, since no registered file sets `search_path`.
 *
 * @param rawName - The name as written after `create table`.
 * @param sql - The declaring file, comment-stripped.
 * @returns A lower-cased `schema.table` name.
 */
function qualify(rawName: string, sql: string): string {
  const name = rawName.toLowerCase();
  if (name.includes(".")) return name;
  const declared = /create\s+schema\s+(?:if\s+not\s+exists\s+)?([a-z_]\w*)/i.exec(sql);
  return `${declared ? declared[1].toLowerCase() : "public"}.${name}`;
}

/**
 * Slice the parenthesized body that starts at a given open paren.
 *
 * @param sql - Comment-stripped SQL.
 * @param open - Index of the body's opening parenthesis.
 * @returns The text from that paren through its matching close paren, inclusive.
 */
function bodyAt(sql: string, open: number): string {
  let depth = 0;
  for (let index = open; index < sql.length; index += 1) {
    if (sql[index] === "(") depth += 1;
    else if (sql[index] === ")") {
      depth -= 1;
      if (depth === 0) return sql.slice(open, index + 1);
    }
  }
  throw new Error("unbalanced parentheses in a create table body");
}

/**
 * Every table the registered files create, keyed by normalized name.
 *
 * @param files - Repository-relative paths of the registered schema files.
 * @returns Normalized name to that table's create body. A later file re-declaring a table keeps
 * the later body, which is what the runner's own apply order produces.
 */
function createdTables(files: readonly string[]): Map<string, CreatedTable> {
  const created = new Map<string, CreatedTable>();
  for (const file of files) {
    const sql = stripComments(readRepoFile(file));
    const pattern = /create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?([\w.]+)/gi;
    for (let match = pattern.exec(sql); match; match = pattern.exec(sql)) {
      const open = sql.indexOf("(", match.index + match[0].length);
      created.set(qualify(match[1], sql), { name: qualify(match[1], sql), body: bodyAt(sql, open) });
    }
  }
  return created;
}

/**
 * Every table some registered file enables row-level security on.
 *
 * The statement is usually in a different file from the `create table` — the tenancy migration
 * enables policies on the KG tables and each wiki migration enables its own — so this is a
 * separate sweep over the same registered set rather than a per-table check.
 *
 * @param files - Repository-relative paths of the registered schema files.
 * @returns Normalized `schema.table` names.
 */
function rlsTables(files: readonly string[]): Set<string> {
  const secured = new Set<string>();
  const pattern = /alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?([\w.]+)\s+enable\s+row\s+level\s+security/gi;
  for (const file of files) {
    const sql = stripComments(readRepoFile(file));
    for (let match = pattern.exec(sql); match; match = pattern.exec(sql)) {
      secured.add(qualify(match[1], sql));
    }
  }
  return secured;
}

/** The two arrays the runner owns, as declared. */
interface RegisteredLists {
  /** `SCHEMA_FILES`, in apply order. */
  schemaFiles: readonly string[];
  /** `REQUIRED_TENANT_TABLES`, as declared. */
  required: readonly string[];
}

/**
 * Read both arrays out of the runner.
 *
 * @returns The registered file list and the tenant-table list.
 */
function registeredLists(): RegisteredLists {
  const script = readRepoFile(RUNNER);
  return {
    schemaFiles: extractArray(script, "SCHEMA_FILES"),
    required: extractArray(script, "REQUIRED_TENANT_TABLES"),
  };
}

describe("REQUIRED_TENANT_TABLES registration", () => {
  it("lists every created table that has stack_id and row level security", () => {
    const { schemaFiles, required } = registeredLists();
    const created = createdTables(schemaFiles);
    const secured = rlsTables(schemaFiles);
    const tenantTables = [...created.values()]
      .filter((table) => /\bstack_id\b/.test(table.body) && secured.has(table.name))
      .map((table) => table.name)
      .sort();
    expect(tenantTables.length).toBeGreaterThan(0);
    expect(tenantTables.filter((name) => !required.includes(name))).toEqual([]);
  });

  it("lists no tenant table that no registered schema file creates", () => {
    const { schemaFiles, required } = registeredLists();
    const created = createdTables(schemaFiles);
    expect(created.size).toBeGreaterThan(0);
    expect(required.filter((name) => !created.has(name))).toEqual([]);
  });
});
