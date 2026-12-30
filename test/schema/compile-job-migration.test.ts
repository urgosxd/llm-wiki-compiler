/**
 * @file test/schema/compile-job-migration.test.ts
 * @description Pin the shape of `wiki.compile_job` in the registered migration set: the table
 * columns and primary key, its indexes, its tenant isolation and its registration in
 * `scripts/apply-schemas.sh`.
 *
 * ## Why this file exists
 *
 * `check_tenant_isolation` only inspects the tables named in `REQUIRED_TENANT_TABLES`, and the
 * registration coverage suite only demands an entry when a registered file creates a `stack_id`
 * table WITH row-level security. A compile-job table created without RLS could therefore be
 * omitted from the list and both checks would stay green. This suite asserts the shape the
 * migration must carry: the composite key, the jsonb snapshots, the listing indexes, the
 * `tenant_isolation` policy bound to `app.stack_id`, and the application-role grant.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** The runner that declares the registered schema files and required tenant tables. */
const RUNNER = "scripts/apply-schemas.sh";

/** The registered migration expected to create `wiki.compile_job`. */
const MIGRATION = "packages/wiki/src/dimensions/wiki/migration_wiki_jobs.sql";

/** The tenant table this suite pins. */
const TABLE = "wiki.compile_job";

/**
 * Read one repository-relative file as UTF-8, resolved from this file so the caller's cwd
 * cannot decide what is read.
 *
 * @param file - Repository-relative POSIX path.
 * @returns That file's contents.
 */
function readRepoFile(file: string): string {
  return readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
}

/**
 * Remove SQL comments so prose cannot satisfy or trip a statement assertion.
 *
 * @param sql - Raw SQL text.
 * @returns SQL with block and line comments removed.
 */
function stripComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

/**
 * Collapse whitespace so a statement matches across line breaks and indentation.
 *
 * @param sql - SQL text.
 * @returns Single-spaced text.
 */
function oneLine(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

/**
 * Extract a top-level bash array literal by name, dropping comments.
 *
 * The array closes with a `)` alone on its own line, the form the runner uses for both lists.
 *
 * @param script - The runner's text.
 * @param name - Array variable name without `=(`.
 * @returns Entries in declaration order.
 */
function extractArray(script: string, name: string): string[] {
  const declared = new RegExp(`^\\s*(?:readonly\\s+)?${name}=\\(([\\s\\S]*?)^\\)`, "m").exec(script);
  if (!declared) throw new Error(`${RUNNER} declares no array named ${name}`);
  const entries: string[] = [];
  for (const raw of declared[1].split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    const quoted = /^"([^"]*)"$/.exec(line) ?? /^'([^']*)'$/.exec(line);
    const entry = (quoted ?? /^([\w./@-]+)$/.exec(line))?.[1];
    if (entry !== undefined) entries.push(entry);
  }
  return entries;
}

/**
 * The parenthesized body of `create table [if not exists] wiki.compile_job`.
 *
 * A column list never contains a semicolon, so the statement ends at the first `);`.
 *
 * @returns The normalized column list, or `undefined` when the statement is absent.
 */
function compileJobBody(): string | undefined {
  const sql = stripComments(readRepoFile(MIGRATION));
  const statement = /create\s+table\s+(?:if\s+not\s+exists\s+)?wiki\.compile_job\s*\(([^;]*)\)\s*;/i;
  const match = statement.exec(sql);
  return match ? oneLine(match[1]) : undefined;
}

describe("wiki.compile_job registration and columns", () => {
  it("creates the table from a registered schema file and lists it in REQUIRED_TENANT_TABLES", () => {
    const script = readRepoFile(RUNNER);
    expect(extractArray(script, "SCHEMA_FILES")).toContain(MIGRATION);
    expect(extractArray(script, "REQUIRED_TENANT_TABLES")).toContain(TABLE);
    expect(compileJobBody()).toBeDefined();
  });

  it("declares the composite key, jsonb snapshots and timestamps", () => {
    const body = compileJobBody() ?? "";
    const required: readonly RegExp[] = [
      /\bstack_id\s+uuid\s+not\s+null\s+references\s+stacks\(id\)\s+on\s+delete\s+cascade\b/i,
      /\bjob_id\s+text\s+not\s+null\b/i,
      /\bstatus\s+text\s+not\s+null\b/i,
      /\bmode\s+text\s+not\s+null\s+default\s+'changed'/i,
      /\bsteps\s+jsonb\s+not\s+null\b/i,
      /\blint\s+jsonb\s+not\s+null\b/i,
      /\bdimensions\s+jsonb\s+not\s+null\b/i,
      /\bcreated_at\s+timestamptz\s+not\s+null\b/i,
      /\bupdated_at\s+timestamptz\s+not\s+null\b/i,
      /\bprimary\s+key\s*\(\s*stack_id\s*,\s*job_id\s*\)/i,
    ];
    for (const pattern of required) expect(body).toMatch(pattern);
  });

  it("adds mode defaulting to changed through an idempotent alter for existing databases", () => {
    const sql = oneLine(stripComments(readRepoFile(MIGRATION)));
    expect(sql).toMatch(
      /alter table wiki\.compile_job add column if not exists mode text not null default 'changed'/i,
    );
  });
});

describe("wiki.compile_job indexes, row-level security and grant", () => {
  it("indexes the newest-first listing and status lookups", () => {
    const sql = oneLine(stripComments(readRepoFile(MIGRATION)));
    expect(sql).toMatch(
      /create index if not exists idx_compile_job_recent on wiki\.compile_job \(stack_id, updated_at desc\)/i,
    );
    expect(sql).toMatch(
      /create index if not exists idx_compile_job_status on wiki\.compile_job \(stack_id, status\)/i,
    );
  });

  it("enables and forces tenant_isolation row-level security bound to app.stack_id", () => {
    const sql = oneLine(stripComments(readRepoFile(MIGRATION)));
    expect(sql).toMatch(/alter table wiki\.compile_job enable row level security/i);
    expect(sql).toMatch(/alter table wiki\.compile_job force row level security/i);
    expect(sql).toMatch(
      /create policy tenant_isolation on wiki\.compile_job using \(stack_id = nullif\(current_setting\('app\.stack_id', true\), ''\)::uuid\) with check \(stack_id = nullif\(current_setting\('app\.stack_id', true\), ''\)::uuid\)/i,
    );
  });

  it("grants the application role access to the table", () => {
    const sql = oneLine(stripComments(readRepoFile(MIGRATION)));
    expect(sql).toMatch(
      /grant select, insert, update, delete on wiki\.compile_job to llmwiki_app/i,
    );
  });
});
