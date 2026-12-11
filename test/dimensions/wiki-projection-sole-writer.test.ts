/**
 * @file test/dimensions/wiki-projection-sole-writer.test.ts
 * @description T4a of `odd/tasks/wiki-topology-flip.md` (S3): `wiki.page_links` and `wiki.page_nodes`
 * are written by the projector and by NOTHING ELSE, measured over the production tree as a SET of
 * files and as a COUNT of statements, against a declared inventory.
 *
 * ## What this pins, and what it cannot pin
 *
 * S3 says the log is the write model and both tables are derived state written only by
 * `packages/wiki/src/dimensions/wiki/topology-projection.ts`. That sentence is an exclusivity claim
 * about the whole tree, and the DDL does not grant it: both migrations hand
 * `llmwiki_app` `select, insert, update, delete` on the table (`migration_wiki_page_links.sql:80`,
 * `migration_wiki_page_nodes.sql:83`), so a second writer would have the privilege to write and no
 * trigger would object. The exclusivity is therefore enforced HERE — a projection invariant, held by
 * this file, not by the schema.
 *
 * This file measures FILES and STATEMENTS, not behaviour: a stage that wrote a row through the same
 * file, or a statement the pattern cannot see, is outside it. The pattern's reach is exercised
 * explicitly below so a measurement that sees nothing cannot pass as a measurement that found
 * nothing.
 *
 * ## Why TEST-only writers are out of scope
 *
 * The claim S3 makes is about PRODUCTION: "no compiler, resolver, curated-links or ingest stage
 * writes them". A fixture that inserts a row to set up a case is not such a stage, and five suites
 * in `test/` legitimately insert or delete these rows (`test/topology-projection-diff.test.ts:504`,
 * `test/topology-node-diff.test.ts:375`, `test/fixtures/topology-window-suite.ts:233-234`,
 * `test/dimensions/wiki-topology-rows.test.ts:60`, `test/dimensions/wiki-page-links-vigencia.test.ts:160`).
 * Counting them would leave two equally bad outcomes: either the pin reds on every new fixture and
 * is "fixed" by allowlisting test files — an inventory that grows to match whatever appears is not a
 * pin — or the pin would have to distinguish "a fixture" from "a test that proves the flip", which no
 * source scan can decide. So the population is production sources with the test-shaped exclusions
 * named in {@link isProductionSource}, and the number that excludes them is asserted to be non-zero
 * so the exclusion is a measured filter rather than a filter that happens to exclude nothing.
 *
 * ## Why the absence has no RED, and what stands in for one
 *
 * A test of an ABSENCE has no natural failing state to observe first: the pattern's first run over a
 * tree that already satisfies S3 is green, and writing it any other way would have been writing it
 * wrong on purpose. The equivalent evidence is a MUTATION: with a copy of this worktree under
 * `/tmp`, a write statement added to another production module reds this file naming that module,
 * and a fifth statement added to the projector reds it on the count. Both were observed and are
 * recorded in the feature document (L5). The alternative — asserting nothing because the first run is
 * green — is how an exclusivity claim rots in silence.
 *
 * ## The shape copied from the KG dimension
 *
 * `packages/llmwiki-kg/ts/src/core/kg-events/writer-inventory.ts` declares its writer set as DATA
 * that its suite checks the tree against, for exactly this reason. Its scan lives in a production
 * module (`writer-scan.ts`) because TWO suites share it; here only one suite asks, so the scan stays
 * in this file and no production module is minted to hold it. The part that generalises — a declared
 * inventory compared against a fresh scan, with the count carried alongside the file — is what
 * {@link SOLE_WRITER_INVENTORY} is.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/** The repository root, derived from this file's location (`test/dimensions/`). */
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The production source roots S3's claim is made over, repository-relative.
 *
 * The claim is about the WHOLE production tree, not about one package: a second writer is a defect
 * wherever it lives, and `packages/llmwiki-kg/ts/src` and `packages/foundation/src` are as capable of
 * naming `wiki.page_links` as `packages/wiki/src` is (the KG dimension is the dimension this one is
 * modelled on, and the shared event store already lives in `foundation`). `src` is the conventional
 * top-level production tree and does not exist in this checkout; a root that is absent is SKIPPED
 * rather than treated as an empty measurement, so the day it appears its writers are scanned without
 * anyone remembering to add it here. The inventory and the pattern are unchanged by this widening:
 * only the population the same claim is measured over grew.
 */
const SCAN_ROOTS: readonly string[] = [
  "packages/wiki/src",
  "packages/llmwiki-kg/ts/src",
  "packages/foundation/src",
  "src",
];

/**
 * A write statement over either projection table, whatever its line breaks and letter case.
 *
 * `\s+` spans newlines on purpose: a Drizzle template is routinely written as `insert` and the table
 * name on separate lines, and a pattern built for single lines would report such a write as absent —
 * the one failure mode of this file that would be silent. Comments are NOT stripped, because
 * stripping them needs a parser; a prose mention of one of these statements therefore reds the suite
 * and names its own file, which is the loud direction of error.
 */
const WRITE = /(insert|update|delete)\s+(into\s+|from\s+)?wiki\.page_(links|nodes)/gi;

/** One declared writer: the file, how many write statements it holds, and what those statements are. */
interface SoleWriterRow {
  /** The repository-relative path, spelled exactly as the scan spells it. */
  readonly file: string;
  /** How many write statements the file holds. A fifth one is a change to S3's surface. */
  readonly statements: number;
  /** What those statements do, so a reader of the inventory does not have to open the file. */
  readonly why: string;
}

/**
 * The inventory: the ONE writer S3 names, as data this suite compares the tree against.
 *
 * A second row here is how a reviewer would express "a fourth statement moved to another module",
 * and every case below reads this value rather than a literal of its own, so the inventory and the
 * scan cannot drift into two different claims about the same tree.
 */
const SOLE_WRITER_INVENTORY: readonly SoleWriterRow[] = [
  {
    file: "packages/wiki/src/dimensions/wiki/topology-projection.ts",
    statements: 4,
    why:
      "`rebuildWikiPageLinks`' two deletes (one per table) and its two chunked inserts, " +
      "`insertRows` into `wiki.page_links` and `insertNodeRows` into `wiki.page_nodes`.",
  },
];

/** What one scan of the production roots measured. */
interface ProductionScan {
  /** Every file holding at least one write statement, and the statement bodies it holds. */
  readonly writers: ReadonlyMap<string, readonly string[]>;
  /** How many production files the walk read. */
  readonly scanned: number;
  /** How many test-shaped files the filter removed from that walk. */
  readonly skipped: number;
}

/**
 * Whether a walked file belongs to the PRODUCTION population this claim is about.
 *
 * The three exclusions are the three test shapes this repository uses: a suite (`.test.ts`), a
 * support directory (`testing/`) and a harness suffixed module. Any of them removed from the scan
 * would let a fixture's INSERT read as a production writer.
 *
 * @param file - A repository-relative, forward-slashed path.
 */
function isProductionSource(file: string): boolean {
  if (file.endsWith(".test.ts")) return false;
  if (file.split("/").includes("testing")) return false;
  return !file.endsWith("-harness.ts");
}

/**
 * Every `.ts` file under one root, as repository-relative forward-slashed paths, sorted.
 *
 * Sorted because the scan's map is compared to the inventory's ORDER: a walk's order is a
 * filesystem accident, and a comparison that depended on it would pass here and fail on another
 * machine for a reason that has nothing to do with the inventory.
 *
 * @param start - An absolute directory to walk.
 */
function walkDir(start: string): readonly string[] {
  const found: string[] = [];
  const pending: string[] = [start];
  while (pending.length > 0) {
    const dir = pending.pop();
    if (dir === undefined) break;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.name.endsWith(".ts")) found.push(relative(REPO_ROOT, full).split(sep).join("/"));
    }
  }
  return found.sort();
}

/**
 * The TEMPLATE BODIES of every write statement a text holds: from the keyword to its closing backtick.
 *
 * The body is cut at the backtick so the reported statement is the statement, not the statement plus
 * the next one's columns: a column test that read to the end of the file would match a neighbouring
 * write. The 400-character fallback only fires for an unterminated template.
 *
 * @param text - One file's contents, or any text a caller wants the pattern exercised against.
 */
function writeStatements(text: string): readonly string[] {
  return [...text.matchAll(WRITE)].map((match) => {
    const end = text.indexOf("`", match.index);
    return text.slice(match.index, end === -1 ? match.index + 400 : end);
  });
}

/** One measured scan of the declared production roots. */
function scanProduction(): ProductionScan {
  const writers = new Map<string, readonly string[]>();
  let scanned = 0;
  let skipped = 0;
  for (const root of SCAN_ROOTS) {
    if (!existsSync(join(REPO_ROOT, root))) continue;
    for (const file of walkDir(join(REPO_ROOT, root))) {
      if (!isProductionSource(file)) {
        skipped += 1;
        continue;
      }
      scanned += 1;
      const statements = writeStatements(readFileSync(join(REPO_ROOT, file), "utf8"));
      if (statements.length > 0) writers.set(file, statements);
    }
  }
  return { writers, scanned, skipped };
}

/** The measurement, taken ONCE: every case below reads this value, so no two cases measure twice. */
const SCAN = scanProduction();

/** The verb and table of one statement, e.g. `delete wiki.page_links`, for a tally a reader can read. */
function summarise(statement: string): string {
  const [, verb, table] =
    /^(insert|update|delete)\s+(?:into\s+|from\s+)?wiki\.(page_\w+)/i.exec(statement) ?? [];
  return `${verb?.toLowerCase()} wiki.${table}`;
}

/** Every statement this scan observed, across every writer file. */
function allStatements(): readonly string[] {
  return [...SCAN.writers.values()].flat();
}

describe("S3 — the two topology tables have exactly one production writer", () => {
  it("measures a production population, and the test-shaped filter removes a non-zero population", () => {
    const report = `scanned ${SCAN.scanned} production files, skipped ${SCAN.skipped} test-shaped ones`;
    expect(SCAN.scanned, report).toBeGreaterThan(400);
    // Non-vacuity for the EXCLUSION, not only for the walk: if the filter matched nothing, "the
    // fixture writers do not count" would be a sentence about a filter that never ran.
    expect(SCAN.skipped, report).toBeGreaterThan(0);
    for (const file of SCAN.writers.keys()) {
      expect(file.endsWith(".test.ts"), `${file} reached the production population`).toBe(false);
      expect(file.startsWith("test/"), `${file} reached the production population`).toBe(false);
    }
  });

  it("names exactly the projector as the writer of wiki.page_links or wiki.page_nodes", () => {
    const observed = [...SCAN.writers.keys()].sort();
    const counts = SOLE_WRITER_INVENTORY.map((row) => row.file).map((f) => `${f}:${SCAN.writers.get(f)?.length ?? 0}`);
    const report =
      `observed writer set ${JSON.stringify(observed)} holding ${allStatements().length} write ` +
      `statements (declared: ${JSON.stringify(counts)}); statements: ${JSON.stringify(allStatements())}`;
    expect(observed, report).toEqual(SOLE_WRITER_INVENTORY.map((row) => row.file));
  });

  it("holds exactly four statements, so a fifth write in the same file is noticed too", () => {
    const statements = allStatements();
    const report = `observed ${statements.length} statements: ${JSON.stringify(statements.map(summarise))}`;
    // The count from the SCAN, not from the inventory: an added fifth statement in the sole writer
    // file moves no file, so only the count and the tally below can see it.
    expect(statements.length, report).toBe(4);
    expect([...statements.map(summarise)].sort(), report).toEqual([
      "delete wiki.page_links",
      "delete wiki.page_nodes",
      "insert wiki.page_links",
      "insert wiki.page_nodes",
    ]);
    expect(SOLE_WRITER_INVENTORY.map((row) => row.statements), report).toEqual([statements.length]);
    expect(SOLE_WRITER_INVENTORY.every((row) => row.why.length > 20)).toBe(true);
  });

  it("recognises a write spelled across lines or in either case, and never a read", () => {
    // The measurement's reach, exercised on the shapes a real writer takes: a pattern narrowed to
    // single lines or lower case would report a write as absent, and every case above would pass.
    expect(writeStatements("INSERT\n  INTO\n  wiki.page_links (a) values (1)")).toHaveLength(1);
    expect(writeStatements("await tx.execute(sql`delete\n   from wiki.page_nodes where b = 1`)")).toHaveLength(1);
    expect(writeStatements("await tx.execute(sql`update wiki.page_links set valid_to = now()`)")).toHaveLength(1);
    // And the other direction: a READER of either table is not a writer, which is what T2's row store is.
    expect(writeStatements("select from_page_id from wiki.page_links where stack_id = $1")).toHaveLength(0);
    expect(writeStatements("select page_id from wiki.page_nodes order by page_id asc")).toHaveLength(0);
  });
});
