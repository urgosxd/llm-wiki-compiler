/**
 * @file test/schema/merge-union-registry.test.ts
 * @description Pin what `scripts/apply-schemas.sh` is the union of: the single-side entries a merge
 * conflict silently loses, each named BY NAME, plus the resolution, ordering, duplicate and
 * declarer facts every entry in both arrays must satisfy.
 *
 * ## The hazard this file exists for
 *
 * `SCHEMA_FILES` and `REQUIRED_TENANT_TABLES` are each the union of two independently written
 * chains: block capture added the fenced-block trio to both, source retirement added the
 * retraction entries, and today both lists are correct only because somebody read the merged file
 * once. The runner is a file nobody opens in review — a conflict resolution that keeps the
 * knowledge-graph half and drops the wiki half is a syntactically valid bash array, so the apply
 * run still starts, `--check` still prints its ok line for whatever remains, and the missing
 * migration is discovered on a database that never got it.
 *
 * The entries case one names are the ones those chains ADDED: they are the lines a keep-one-side
 * resolution loses while every other gate stays green, which is why they are pinned individually.
 *
 * ## What this pin covers, and where it stops
 *
 * Covered: the single-side entries case one names, the resolution of every SURVIVING entry, the
 * six dependency edges case three names, duplicates in either array, and a registered declarer for
 * every `REQUIRED_TENANT_TABLES` entry.
 *
 * NOT covered, stated here because a reader would otherwise assume it: the MEMBERSHIP of an
 * ordinary entry. Delete an unpinned line such as `migration_claim_supersession.sql` from
 * `SCHEMA_FILES` and every case below stays green — the entry is gone, so nothing that iterates
 * the parsed list can report it as missing. Whole-registry membership has no witness to assert
 * against in this repository, by explicit design: the parity guide states that the declaration side
 * is read from `SCHEMA_FILES` itself "so there is no second manifest that can drift from the
 * runner" (`docs/guides/wiki-db-parity-migration.mdx`, the section on the column comparison), and
 * the one disk-derived candidate rule — "every `.sql` under the two schema directories is applied
 * by the runner" — is false on purpose: `docs/turborepo.md`'s migration-inventory section records
 * migrations that no default selector applies and a drop migration that "is applied by nothing, by
 * design". Writing the expected list out here would prove only that two copies agree, which the
 * next section rejects as the whole point.
 *
 * So this file is a pin on NAMES, ORDER and DECLARERS, not a completeness proof. Widening it needs
 * a machine-readable source of expected membership, and the repository deliberately has none.
 *
 * ## Why the lists are PARSED and not restated
 *
 * A test that writes the 41 file paths and the 49 table names back out proves only that two copies
 * of the same list agree; it goes green the moment both copies lose the same line. (Both figures are
 * prose, not assertions: counted at the close-out of the contradiction-surfaces feature with the
 * parsing rule the next paragraph states, over `scripts/apply-schemas.sh` — 41 `SCHEMA_FILES` entries
 * and 49 `REQUIRED_TENANT_TABLES` entries there.) So both arrays
 * are read out of the runner's own source, following the parsing approach its existing consumer
 * uses (`scripts/schema-parity-check.ts`, the `schemaFiles`/`quotedPaths` pair): find
 * `<NAME>=(`, stop at the `)` in column zero the runner closes every array with, drop blank and
 * whole-line-comment lines, and take the double-quoted literals. So the only names written out below
 * are these three groups and nothing else: the entries case one pins BY NAME, the ordering anchors
 * case three names, and the two control literals the declarer sweep is calibrated with (a table that
 * is certainly declared and one that is certainly not). Neither array is copied into this file, and
 * the numbers 41 and 49 appear in this header as prose, never as assertions.
 *
 * ## Why every failure names its entry
 *
 * A pin that cannot say WHAT went missing is not a pin: the reader is left diffing two long arrays
 * by eye, which is the work the test was supposed to do. So the presence cases are per-entry and
 * the entry is in the test title, the resolution and ordering cases carry an explicit
 * `expect` message naming the entries involved, and the duplicate case reports the repeated entry.
 *
 * ## Why this file has an environment knob
 *
 * Case one has to be provably able to fail, and proving it means running THIS file against a
 * runner whose array is missing one pinned single-side entry — never against the tree, because the
 * tree is the artifact under test. `LLMWIKI_SCHEMA_RUNNER` therefore selects the runner's path:
 * unset (the default, and what any ordinary `vitest run` sees) it reads the repository's real
 * `scripts/apply-schemas.sh`; set to a path it reads that instead, which is how the mutation proof
 * runs the identical assertions against a scratch copy. The knob changes WHICH FILE is read and
 * nothing else — no expectation is relaxed when it is set, so a scratch copy with an entry deleted
 * fails for the same reason the tree would. It is not a way to point the suite at a different
 * registry.
 *
 * ## What this file does not do
 *
 * It never reads git, never names a commit and never touches a database: the runner's text and
 * the files it registers are all it needs, so the pin cannot rot with history.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** Repository root, from this file, so the caller's cwd cannot decide what is read. */
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");

/** Selects the runner to read: unset means {@link RUNNER}, set means a scratch copy (see header). */
const RUNNER_PATH_ENV = "LLMWIKI_SCHEMA_RUNNER";

/** The runner that owns both arrays, the arrays' consumer, and the apply loop that reads them. */
const RUNNER = "scripts/apply-schemas.sh";

/** The registered schema files, in apply order. */
const SCHEMA_FILES_ARRAY = "SCHEMA_FILES";

/** The tenant-isolated relations a complete database must expose. */
const REQUIRED_TABLES_ARRAY = "REQUIRED_TENANT_TABLES";

/** The runner closes every top-level array literal with a `)` in column zero. */
const ARRAY_CLOSE = "\n)";

/** The only entry form the runner uses: one double-quoted literal per line. */
const QUOTED_ENTRY = /"([^"]+)"/g;

/** A whole-line `#` comment, and a trailing one, inside an array body. */
const COMMENT_LINE = /^[ \t]*#.*$/;

/** A trailing `#` comment after an entry on the same line. */
const TRAILING_COMMENT = /\s+#.*$/;

/** Every registered entry is a complete SQL path; the runner appends no extension. */
const SQL_EXTENSION = ".sql";

/**
 * The path template the apply loop builds from {@link SCHEMA_FILES_ARRAY}.
 *
 * Case two asserts against this literal because "the entry resolves" is only half the claim: the
 * other half is that the runner opens `$REPO_ROOT/$file` exactly — a future edit that appended
 * `.sql`, or resolved against the caller's cwd, would satisfy a bare existence check while
 * opening a different file than the one registered.
 */
const RUNNER_PATH_TEMPLATE = "$REPO_ROOT/$file";

/** The schema every unqualified `create table` in this repository lands in (`search_path` unset). */
const PUBLIC_SCHEMA = "public";

/** A table that certainly has a declarer, used as the positive half of the sweep's control. */
const BASE_STACKS_TABLE = "public.stacks";

/** A table no registered file declares, used as the negative half: a sweep must not pass on any text. */
const UNDECLARED_TABLE = "public.no_such_table_here";

/** The file that declares `wiki.source_documents`, the ordering anchor for the table below it. */
const SOURCES = "packages/wiki/src/dimensions/wiki/migration_wiki_sources.sql";

/** The file that declares `public.stacks`, which every tenant table's `stack_id` references. */
const BASE_SCHEMA = "packages/llmwiki-kg/db/schema.sql";

/** Block capture, entry one of the trio: `wiki.fenced_blocks`. */
const FENCED_BLOCKS = "packages/wiki/src/dimensions/wiki/migration_wiki_fenced_blocks.sql";

/** Block capture, entry two: `wiki.removed_fenced_blocks`. */
const REMOVED_FENCED_BLOCKS = "packages/wiki/src/dimensions/wiki/migration_wiki_removed_fenced_blocks.sql";

/** Block capture, entry three: the ALTER that classifies the blocks entry one created. */
const FENCED_CLASSIFICATION =
  "packages/wiki/src/dimensions/wiki/migration_wiki_fenced_blocks_classification.sql";

/** Source retirement: `wiki.removed_pages` and the pages a retraction deletes. */
const REMOVED_PAGES = "packages/wiki/src/dimensions/wiki/migration_wiki_removed_pages.sql";

/**
 * The claim-id indexes on `contradiction_cases` (`odd/tasks/contradiction-surfaces.md`, T4a).
 *
 * Pinned for a DIFFERENT hazard than the four above, and the difference is why it is named here
 * instead of left as an ordinary entry. Those are lines a merge resolution can lose; this one is a
 * line that can be forgotten from the start while every other gate stays green. `schema.sql` carries
 * the same `create index` statements as their mirror and is ITSELF an entry of this array, so an
 * index found in a runner-built database is satisfiable by either path and cannot witness that this
 * file was applied; `scripts/schema-parity-check.ts` does not compare indexes at all. The pin is the
 * only witness that the registration exists, and deleting the line from `SCHEMA_FILES` must fail it.
 */
const CASE_CLAIM_INDEXES = "packages/llmwiki-kg/db/migration_contradiction_case_claim_indexes.sql";

/**
 * The claim anchor on `kg_contradiction_verdicts` (`odd/tasks/contradiction-surfaces.md`, T4c).
 *
 * Pinned for the same hazard as the entry above, on the table production actually writes: its
 * `schema.sql` mirror carries the same columns and indexes and `schema.sql` is ITSELF an entry of
 * this array, so a catalog that reports the anchors is satisfiable by either path and cannot
 * witness that this file was applied -- and `scripts/schema-parity-check.ts` compares columns but
 * not indexes. Without the registration an operator upgrade would silently produce verdicts with no
 * referent. The pin is the only witness that the registration exists, and deleting the line from
 * `SCHEMA_FILES` must fail it.
 */
const VERDICT_CLAIM_ANCHOR = "packages/llmwiki-kg/db/migration_contradiction_verdict_claim_anchor.sql";

/** The schema-file entries a merge must keep BY NAME, with the chain that added each. */
const PINNED_SCHEMA_FILES: readonly string[] = [
  FENCED_BLOCKS,
  REMOVED_FENCED_BLOCKS,
  FENCED_CLASSIFICATION,
  REMOVED_PAGES,
  CASE_CLAIM_INDEXES,
  VERDICT_CLAIM_ANCHOR,
];

/** The tenant tables a merge must keep BY NAME: the fenced pair plus the retraction table. */
const PINNED_TENANT_TABLES: readonly string[] = [
  "wiki.fenced_blocks",
  "wiki.removed_fenced_blocks",
  "wiki.removed_pages",
];

/** One dependency edge: `after` alters or references what `before` creates. */
interface OrderingRule {
  /** The entry that must be applied first. */
  before: string;
  /** The entry that depends on it. */
  after: string;
}

/**
 * The dependency edges the merged order must preserve.
 *
 * `migration_wiki_fenced_blocks_classification.sql` alters the table the fenced-blocks migration
 * creates, and every wiki migration that references `stack_id` needs `public.stacks` to exist,
 * which `schema.sql` provides — the same reasoning the runner's own comments give for its order.
 */
const ORDERING_RULES: readonly OrderingRule[] = [
  { before: SOURCES, after: FENCED_BLOCKS },
  { before: SOURCES, after: REMOVED_FENCED_BLOCKS },
  { before: SOURCES, after: FENCED_CLASSIFICATION },
  { before: SOURCES, after: REMOVED_PAGES },
  { before: FENCED_BLOCKS, after: FENCED_CLASSIFICATION },
  { before: BASE_SCHEMA, after: REMOVED_PAGES },
];

/**
 * The runner this file reads: the repository's own unless {@link RUNNER_PATH_ENV} says otherwise.
 *
 * @returns An absolute path to the runner source.
 */
function runnerFile(): string {
  const override = (process.env[RUNNER_PATH_ENV] ?? "").trim();
  if (override === "") return path.join(REPO_ROOT, RUNNER);
  return path.isAbsolute(override) ? override : path.join(REPO_ROOT, override);
}

/**
 * The runner's source text.
 *
 * @returns The text of {@link runnerFile}, for parsing only — it is never executed here.
 */
function runnerText(): string {
  return readFileSync(runnerFile(), "utf8");
}

/**
 * Extract one top-level bash array literal from the runner by name.
 *
 * The dialect matches the runner's existing consumer: declaration marker, close at the `)` in
 * column zero, blank and whole-line-comment lines dropped, double-quoted literals kept.
 *
 * @param script - The runner's text.
 * @param name - Array variable name, without the `=(` suffix.
 * @returns The entries, in declaration order.
 */
function entriesOf(script: string, name: string): readonly string[] {
  const marker = `${name}=(`;
  const start = script.indexOf(marker);
  const end = start === -1 ? -1 : script.indexOf(ARRAY_CLOSE, start);
  if (start === -1 || end === -1) throw new Error(`${runnerFile()} declares no closed ${name} array`);
  const body = script
    .slice(start + marker.length, end)
    .replace(new RegExp(COMMENT_LINE, "gm"), "")
    .replace(new RegExp(TRAILING_COMMENT, "gm"), "");
  const declared = [...body.matchAll(new RegExp(QUOTED_ENTRY, "g"))].flatMap((match) => match[1] ?? []);
  if (declared.length === 0) throw new Error(`${runnerFile()} declares ${name} but lists no entry`);
  return declared;
}

/**
 * The registered schema files, read fresh so no case can see another's snapshot.
 *
 * @returns The entries of {@link SCHEMA_FILES_ARRAY}, in apply order.
 */
function schemaFiles(): readonly string[] {
  return entriesOf(runnerText(), SCHEMA_FILES_ARRAY);
}

/**
 * The required tenant tables, read fresh so no case can see another's snapshot.
 *
 * @returns The entries of {@link REQUIRED_TABLES_ARRAY}, as declared.
 */
function requiredTables(): readonly string[] {
  return entriesOf(runnerText(), REQUIRED_TABLES_ARRAY);
}

/**
 * The SQL of every registered file, comments blanked, as one text to search.
 *
 * Comments are blanked so a commented-out `create table` cannot count as a declarer. This is the
 * same fact `test/schema/tenant-registration-coverage.test.ts` establishes — a registered table
 * must be created by a registered file — asked per entry instead of by building the whole table
 * map, so the two suites share the contract without sharing an implementation.
 *
 * @param files - Repository-relative paths of the registered schema files.
 * @returns The concatenated, comment-blanked SQL.
 */
function registeredSql(files: readonly string[]): string {
  const text = files.map((file) => readFileSync(path.join(REPO_ROOT, file), "utf8")).join("\n");
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

/**
 * Escape `name` so a SQL identifier is matched literally inside a RegExp.
 *
 * @param name - The identifier, dot-free.
 * @returns The escaped identifier.
 */
function literalName(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A pattern matching the `create table` statement that declares `table`.
 *
 * Matching is schema-exact, with one Postgres fact behind it: no registered file sets
 * `search_path`, so an unqualified `create table` declares a `public` relation — a `wiki.`
 * relation is always written qualified. A bare name is therefore accepted only for a `public`
 * entry; accepting it for any other schema would let a table in the wrong schema answer for the
 * entry, which is the shape this half of the contract exists to catch.
 *
 * The trailing `(?![\w$])` is the other half: without it the pattern is a PREFIX test, so
 * `create table stacks_backup` would answer for `public.stacks` and `create table wiki.pages_v2`
 * for `wiki.pages`, and a rename that lengthens a table would leave the entry reported as declared.
 *
 * @param table - A `schema.table` entry, or a bare name meaning `public`.
 * @returns A case-insensitive pattern over comment-blanked SQL.
 */
function declarerPattern(table: string): RegExp {
  const [schema, name] = table.includes(".") ? table.split(".") : [PUBLIC_SCHEMA, table];
  const qualified = `${literalName(schema)}\\.${literalName(name)}`;
  const target = schema === PUBLIC_SCHEMA ? `(?:${qualified}|${literalName(name)})` : qualified;
  return new RegExp(
    `create\\s+(?:unlogged\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?${target}(?![\\w$])`,
    "i",
  );
}

/**
 * Whether `file` is a regular file — the predicate the runner's own guard applies.
 *
 * The apply loop tests `[[ -f "$path" ]]` and exits 1 with `error: missing <file>` when it fails,
 * so a directory named by a registry entry is a missing entry to the runner. A bare existence test
 * would accept it here and let the runner fail later, which is the drift this case exists to stop.
 * A path that cannot be stat-ed at all is not a regular file either.
 *
 * @param file - An absolute path.
 * @returns True when it exists and is a regular file.
 */
function isRegularFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

describe("single-side entries the merged registry must keep", () => {
  it.each(PINNED_SCHEMA_FILES)("keeps %s in SCHEMA_FILES", (entry) => {
    expect(schemaFiles(), `${entry} is missing from SCHEMA_FILES in ${runnerFile()}`).toContain(entry);
  });

  it.each(PINNED_TENANT_TABLES)("keeps %s in REQUIRED_TENANT_TABLES", (entry) => {
    expect(requiredTables(), `${entry} is missing from REQUIRED_TENANT_TABLES in ${runnerFile()}`).toContain(
      entry,
    );
  });
});

describe("every SCHEMA_FILES entry", () => {
  it("resolves at the exact path the runner opens, with no extension appended", () => {
    const files = schemaFiles();
    expect(files.length).toBeGreaterThan(0);
    expect(runnerText(), `the apply loop must build ${RUNNER_PATH_TEMPLATE}`).toContain(RUNNER_PATH_TEMPLATE);
    for (const file of files) {
      expect(file.endsWith(SQL_EXTENSION), `${file} is registered without a ${SQL_EXTENSION} extension`).toBe(
        true,
      );
      expect(
        isRegularFile(path.join(REPO_ROOT, file)),
        `${file} does not resolve to a regular file at ${REPO_ROOT}/${file}: the runner appends ` +
          "nothing to the entry and its guard is [[ -f \"$path\" ]]",
      ).toBe(true);
    }
  });
});

describe("the dependency order", () => {
  it.each(ORDERING_RULES)("applies $before before $after", ({ before, after }) => {
    const files = schemaFiles();
    const beforeIndex = files.indexOf(before);
    const afterIndex = files.indexOf(after);
    expect(beforeIndex, `${before} must be registered for ${after} to depend on it`).toBeGreaterThanOrEqual(0);
    expect(afterIndex, `${after} must be registered for ${before} to precede it`).toBeGreaterThanOrEqual(0);
    expect(beforeIndex, `${before} must be applied before ${after}`).toBeLessThan(afterIndex);
  });
});

describe.each([SCHEMA_FILES_ARRAY, REQUIRED_TABLES_ARRAY])("the %s array", (name) => {
  it("names no entry twice", () => {
    const entries = entriesOf(runnerText(), name);
    const repeated = entries.filter((entry, index) => entries.indexOf(entry) !== index);
    expect(repeated, `${name} repeats an entry: a duplicate can only be a merge artifact`).toEqual([]);
  });
});

describe("REQUIRED_TENANT_TABLES registration", () => {
  it("names only tables some registered schema file creates", () => {
    const sql = registeredSql(schemaFiles());
    expect(
      declarerPattern(BASE_STACKS_TABLE).test(sql),
      `the declarer sweep must find ${BASE_STACKS_TABLE}, or every entry would read as declared`,
    ).toBe(true);
    expect(
      declarerPattern(UNDECLARED_TABLE).test(sql),
      `${UNDECLARED_TABLE} is declared nowhere: a pattern that matched it would make the sweep vacuous`,
    ).toBe(false);
    const orphaned = requiredTables().filter((table) => !declarerPattern(table).test(sql));
    expect(orphaned, "each of these is required but no registered schema file declares it").toEqual([]);
  });
});
