/**
 * @file packages/llmwiki-kg/ts/src/core/registry/graph-immutability-sources.test.ts
 * @description S5, structurally: the registry's own module sources may name NOTHING but the four
 * tables it owns, may never mention a supersession column, and may contain no destructive statement.
 *
 * ## Why a source scan when there is already a behavioural guard
 *
 * `./graph-immutability.test.ts` proves that the lifecycle as it exists today leaves the graph
 * alone. It cannot prove the next change will: a single `update ontology_relationships` added to a
 * store would pass that suite today — the lifecycle it drives would simply not call the new line —
 * and would be caught by a reviewer only if the reviewer thought to look. This file is what makes
 * the absence STRUCTURAL rather than conventional: the next person who reaches for
 * `update ontology_relationships` from this directory gets a failing test naming the file and the
 * table, not a code review comment.
 *
 * ## Why the scan reads CODE and not prose
 *
 * The modules' documentation talks about exactly the things they refuse to do — `case-store.ts`
 * says it never touches `superseded_at`, and `acceptance-store.ts` says a case cannot be dropped.
 * Stripping comments before scanning is therefore not a convenience: a column named in a promise not
 * to write it is the opposite of a violation, while the same token in a string or a template literal
 * is executable text and IS a violation. So comments are removed and everything else — including
 * every string and template literal, which is where SQL lives — is scanned.
 *
 * ## The one reading that does NOT skip prose
 *
 * `core/health/served-prose-citations.test.ts` serves a sentence saying nothing in this package
 * writes the graph's supersession designation, and it pins the population of sources whose PROSE
 * names that designation. The modules in this directory must stay out of that population, which is
 * a claim about their documentation and therefore invisible to a scan that strips comments. So the
 * designation case below reads the files verbatim, through the same walk: a MODULE's comment may
 * explain the constraint and may not spell the columns the resolver owns, while a SUITE still may,
 * because a test that measures those columns has to name them (and is excluded from that
 * population for exactly this reason).
 *
 * ## Why the extraction is pinned to an exact set
 *
 * A scan that finds no table names passes every allowlist assertion put to it. {@link REFERENCES} is
 * therefore asserted to be EXACTLY the four registry tables plus the one tenant fixture the harness
 * writes, so an extractor that stopped matching, a file that stopped being read, or a table that
 * quietly stopped being named all fail here instead of hollowing the guard out.
 *
 * `semantic_assessment_cache` is one of the four. It is the table S6 tombstones verdicts in, and it
 * is on the allowlist for the same reason the other three are: it is the registry's own state, not
 * knowledge. Its invalidated rows are kept, which is why the "no destructive statement" case below
 * is what makes a tombstone rather than a delete a structural property of the cache.
 *
 * ## The one admitted exception
 *
 * `case-harness.ts` is test plumbing in this directory: it creates the fixture Stack, and creating a
 * Stack is naming `stacks`, not touching the graph. That single file may name `stacks` and nothing
 * else outside the allowlist — the graph tables stay forbidden there too, which is what stops the
 * exception from becoming a door.
 */
import { expect, it } from "vitest";

import { moduleSources, rawModuleSources } from "./source-scan.js";

/** The registry tables the store owns and is allowed to write. */
const REGISTRY_TABLES = [
  "contradiction_acceptances",
  "contradiction_case_transitions",
  "contradiction_cases",
  "semantic_assessment_cache",
] as const;

/** The test-plumbing module that creates the fixture Stack, and the one table it may name for it. */
const TENANT_FIXTURE_FILE = "case-harness.ts";

/** The tenant table the fixture Stack insert names. It is not a graph table. */
const TENANT_FIXTURE_TABLE = "stacks";

/** The modules the guard must have read: the four that hold SQL, so a bad filter cannot pass. */
const SQL_BEARING_MODULES = [
  "acceptance-store.ts",
  "assessment-cache.ts",
  "case-rows.ts",
  "case-store.ts",
] as const;

/** A statement that removes or destroys rows or objects. None of these may appear at all. */
const DESTRUCTIVE = /\b(?:delete\s+from|drop|truncate)\b/i;

/** The supersession columns, as a prefix that covers all three. */
const SUPERSESSION_COLUMN = "superseded_";

/**
 * Any naming of the graph's supersession designation, in SQL's spelling or in the drizzle maps'.
 *
 * The same literal `core/health/served-prose-citations.test.ts` pins a population with, because it
 * is the same promise: that suite serves a sentence saying nothing in this package writes the
 * designation, and a source that NAMES it has to be classified by a human before the sentence stays
 * true. These modules are not among the classified sources and must not become one, so this case
 * reads the raw files — prose included — rather than the stripped text the cases above use.
 */
const DESIGNATION_NAMING = /\bsuperseded(?:_at|At|_by|By|_reason|Reason)\b/;

/** A table named after one of the keywords that introduces a table reference. */
const TABLE_REFERENCE =
  /\b(?:from|join|into|update|table|truncate)\s+([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?)/gi;

/**
 * Tokens that follow one of those keywords without naming a table.
 *
 * `update` in `on conflict ... do update set` is the reason this list exists; it is closed and
 * short on purpose, because anything else in it would be an exemption the guard cannot justify.
 */
const NOT_A_TABLE = new Set(["set", "if", "only", "excluded"]);

/** One table a module names, and the module that names it. */
interface TableReference {
  readonly file: string;
  readonly table: string;
}

/**
 * Every table name the executable text of one module refers to.
 *
 * A `public.` prefix is dropped, because that is the schema these four tables live in; any other
 * prefix (a `wiki.` one, say) is kept verbatim so it cannot masquerade as the allowlist entry it
 * would otherwise be trimmed into.
 *
 * @param code - One module's comment-free text.
 * @returns The table names it names, in the order they appear, repeats included.
 */
function tableReferences(code: string): readonly string[] {
  const names: string[] = [];
  for (const match of code.matchAll(TABLE_REFERENCE)) {
    const named = (match[1] ?? "").toLowerCase();
    if (named === "" || NOT_A_TABLE.has(named)) continue;
    names.push(named.startsWith("public.") ? named.slice("public.".length) : named);
  }
  return names;
}

/**
 * Is this reference allowed? The four tables anywhere, `stacks` in the tenant fixture only.
 *
 * @param reference - One table a module names.
 * @returns `true` when the guard accepts it.
 */
function isAllowed(reference: TableReference): boolean {
  if ((REGISTRY_TABLES as readonly string[]).includes(reference.table)) return true;
  return (
    reference.table === TENANT_FIXTURE_TABLE && reference.file === TENANT_FIXTURE_FILE
  );
}

/** Every module source, read once: four cases below scan the same text. */
const SOURCES = await moduleSources();

/** Every table every module names, so the allowlist and the positive control share one read. */
const REFERENCES: readonly TableReference[] = SOURCES.flatMap((source) =>
  tableReferences(source.code).map((table) => ({ file: source.file, table })),
);

/** How {@link TableReference} reads in a failure message. */
function label(reference: TableReference): string {
  return `${reference.file}: ${reference.table}`;
}

it("reads every module in the directory and none of the suites", async () => {
  const files = SOURCES.map((source) => source.file);

  expect(files.length).toBeGreaterThanOrEqual(SQL_BEARING_MODULES.length);
  expect(files.filter((file) => file.endsWith(".test.ts"))).toEqual([]);
  expect(files).toEqual([...files].sort());
  for (const moduleFile of SQL_BEARING_MODULES) expect(files).toContain(moduleFile);
});

it("names no table in its SQL besides the registry's own four", async () => {
  const offenders = REFERENCES.filter((reference) => !isAllowed(reference)).map(label);

  expect(offenders).toEqual([]);
});

it("names exactly the four registry tables plus the tenant fixture, so the scan is not vacuous", async () => {
  const named = [...new Set(REFERENCES.map((reference) => reference.table))].sort();
  const expected = [...REGISTRY_TABLES, TENANT_FIXTURE_TABLE].sort();
  const harnessTables = [
    ...new Set(
      REFERENCES.filter((reference) => reference.file === TENANT_FIXTURE_FILE).map(
        (reference) => reference.table,
      ),
    ),
  ].sort();

  expect(named).toEqual(expected);
  expect(harnessTables).toEqual(
    ["contradiction_acceptances", "contradiction_cases", TENANT_FIXTURE_TABLE].sort(),
  );
});

it("never mentions a supersession column in its executable text", async () => {
  const mentions = SOURCES.filter((source) =>
    source.code.includes(SUPERSESSION_COLUMN),
  ).map((source) => source.file);

  expect(mentions).toEqual([]);
});

it("contains no delete, drop or truncate statement at all", async () => {
  const offenders = SOURCES.filter((source) => DESTRUCTIVE.test(source.code)).map(
    (source) => source.file,
  );

  expect(offenders).toEqual([]);
});

it("never names the supersession designation, its prose included", async () => {
  const raw = await rawModuleSources();
  const offenders = raw
    .filter((source) => DESIGNATION_NAMING.test(source.code))
    .map((source) => source.file);

  expect(offenders).toEqual([]);
  // Not vacuous: the modules were really read, and the pattern really matches the designation it
  // forbids — otherwise a broken anchor would pass this case while guarding nothing.
  expect(raw.length).toBeGreaterThanOrEqual(SQL_BEARING_MODULES.length);
  expect(DESIGNATION_NAMING.test("set superseded_at = now()")).toBe(true);
  expect(DESIGNATION_NAMING.test("a supersession column")).toBe(false);
});
