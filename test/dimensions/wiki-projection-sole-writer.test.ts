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
 * ## Why this file is NOT relocated under a package it censuses
 *
 * Its subject is FOUR production roots across three packages (`packages/wiki/src`,
 * `packages/llmwiki-kg/ts/src`, `packages/foundation/src`, `src`), so the repository-wide test tree is
 * its correct home: placed under `packages/wiki/src`, `turbo run test --filter=@repo/wiki` would run
 * an assertion about kg and foundation — the false attribution `scripts/package-selection.ts`
 * refuses for `test/artifact`. Since T18b this file imports its census scanner from
 * `test/fixtures/`, a `META_ROOTS` directory, so the selection attributes it to `meta` instead of
 * `orphan`. That is the honest bucket for a tooling census, it is why the retired `FROZEN_ORPHANS`
 * entry was a DECREASE rather than a relaxation, and it changes nothing about the constraint above.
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
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  censusOfCollectedTests,
  noDatabaseSkips,
  skipGateCall,
  type SkipSite,
} from "../fixtures/no-database-skip-census.js";

/**
 * The repository root, derived from this file's location (`test/dimensions/`).
 *
 * `path`, not `new URL("../..", import.meta.url)`: fallow reads a `new URL` base string as a module
 * specifier and the audit reports it as an unresolved import — see `docs/fallow-gates.md`.
 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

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

/*
 * THE NO-DATABASE SKIP CENSUS (T18): no COLLECTED test file may hide a case behind an absent
 * database, and the flip's own three suites may not carry the shape at all.
 *
 * A `skipIf` whose condition is the database's reachability is a test that can be GREEN and assert
 * nothing: the case returns before its first assertion, the runner reports a SKIP, and the defect it
 * exists to catch is reported by a run nobody made. This feature met the shape twice and converted it
 * twice — `test/topology-flip-divergence.test.ts` (T13) and `test/topology-flip-surfaces.test.ts`
 * (T18) — and a conversion by hand is worth exactly as much as the check that the converted shape
 * cannot come back. So the check lives here, beside the other repository-wide text census, and it is
 * taken over the population the RUNNER collects (`vitest list --filesOnly`), not over a glob: a file
 * this scan read that the runner never runs, or one the runner runs that this scan never read, would
 * make the census describe a tree nobody executes.
 *
 * ## Why it is not in `test/package-selection-union.test.ts`, which holds the same population
 *
 * That file is the natural first home — it already enumerates `collected` — and it was measured and
 * refused, not skipped. Its own contract is the UNION guarantee: *"every collected test belongs to a
 * task surface"*, asserted as buckets (`packages`, `meta`, `orphan`, `uncovered`) and as disjointness
 * between them, and nothing in it is a statement about what a test file CONTAINS. The mechanical
 * obstacle is worse than the subject mismatch: `max-lines` is 399 non-comment lines, that file
 * already measures 290, and this gate costs 135 lines of scanner plus a 77-entry frozen inventory —
 * a file at 425 lines is an eleventh `max-lines` excess and this feature may inherit ten and add
 * none. Compacting the inventory to a digest would still land at 427. Shrinking the union guard to
 * make room is a refactor of a surface this task does not own.
 *
 * ## Where the SCANNER lives, and why it is not in this file
 *
 * In `test/fixtures/no-database-skip-census.ts`, since T18b. This file measured 368 of the 399
 * non-comment lines `max-lines` allows, and a scanner written into that headroom is a scanner written
 * to a budget: `fallow audit --gate new-only` measured the first version at three functions over the
 * complexity thresholds, and `// fallow-ignore-next-line complexity` would have traded a finding for
 * a suppression in reviewed material — worse, because the suppression outlives the reason for it. So
 * the scanner moved out and was rewritten SIMPLY: table-driven predicates, early returns, one
 * bracket token at a time. The findings are gone because the functions are smaller, not because
 * they are silenced. A fixture module is not COLLECTED, so the population measured below is the same
 * population it was, and the extraction changed no census number.
 *
 * ## The forms this SEES, and the blind spots it inherits
 *
 * The four seen forms and the four blind spots are declared beside the scanner, where the code they
 * describe lives. The blind spots are restated here so no reader of this pin has to trust a file it
 * does not open:
 *

 *  - a condition computed AWAY from its binding: `describe.skipIf(skipped !== "")` in
 *    `test/compile-pending-embeddings-resolved.test.ts` and
 *    `test/compile-candidate-seam-resolved.test.ts`, where `skipped` comes from a probe helper this
 *    scan cannot follow;
 *  - a computed alias of the GATE rather than of its condition: a `const dbIt = it.skipIf(...)`, a
 *    helper that wraps that call and is invoked under another name, or `it.skip` chosen by a ternary
 *    on reachability — none of those contains a `.skipIf(` call site at all;
 *  - reachability spelled without the word: `skipIf(!up)`, `skipIf(probe() === false)`;
 *  - a `//` inside a regex literal truncates the rest of that line, which could hide a site on it.
 *
 * ## Why the pre-existing inventory is FROZEN and not repaired here
 *
 * The tree already carries this shape at 265 sites across 77 collected files at the commit that added
 * this census. Repairing them is a repository-wide conversion of gate call sites, which this feature
 * neither asked for nor may absorb; leaving the census out is what let the shape come back twice. So
 * the existing sites are FROZEN by file and count, with the direction the orphan ratchet above states:
 * a NEW site, or a raised count, is the defect ARRIVING and the repair is `requireDatabase()` in that
 * file, never a new row; a LOWER count is a decrease and the row must be lowered to match. The three
 * flip suites are named in {@link NO_DATABASE_SKIP_FORBIDDEN_IN} and may carry no site at all, which
 * is asserted separately, so no refresh of the inventory can re-admit them.
 */

/**
 * The pre-existing no-database skip sites, per collected file: the frozen inventory.
 *
 * Both halves are asserted: an undeclared file or a raised count fails, and so does a lower count,
 * because a stale entry describes a defect that is no longer there.
 */
const NO_DATABASE_SKIP_INVENTORY: Readonly<Record<string, number>> = {
  "packages/api/src/host/api-ingest-jobs-concurrent-settle.test.ts": 1,
  "packages/api/src/host/api-job-delete-version-precision.test.ts": 2,
  "packages/api/src/host/api-job-recovery.test.ts": 7,
  "packages/api/src/host/boot-reaper.test.ts": 2,
  "packages/api/src/host/ingest-job-delete-refusal-invariant.test.ts": 1,
  "packages/api/src/host/ingest-job-status-derived-reason.test.ts": 1,
  "packages/api/src/host/port-invocation.test.ts": 1,
  "packages/api/src/host/server-shutdown-flush.test.ts": 1,
  "packages/wiki/src/dimensions/cross-dimension-lint-order.test.ts": 3,
  "packages/wiki/src/dimensions/wiki/lint-after-compile.test.ts": 3,
  "packages/wiki/src/dimensions/wiki/source-documents-retraction.test.ts": 2,
  "packages/wiki/src/dimensions/wiki/topology-events.test.ts": 7,
  "packages/wiki/src/ingest/web-markdown-path-html-guard.test.ts": 12,
  "packages/wiki/src/search/block-search.test.ts": 1,
  "packages/wiki/src/utils/fenced-block-index.test.ts": 1,
  "packages/wiki/src/utils/fenced-blocks-store.test.ts": 1,
  "test/block-chunk-embeddings.test.ts": 1,
  "test/commands/ingest-status.test.ts": 2,
  "test/compiler/graph-retirement-dimensions.test.ts": 1,
  "test/compiler/graph-retirement-port-invocation.test.ts": 1,
  "test/compiler/rule-state-default-stack.test.ts": 1,
  "test/concept-merged-emission.test.ts": 7,
  "test/dimensions/block-capture-backfill.test.ts": 1,
  "test/dimensions/chunk-section-context-reuse.test.ts": 3,
  "test/dimensions/compile-config-isolation.test.ts": 1,
  "test/dimensions/coordinator.test.ts": 1,
  "test/dimensions/default-stack-both-dimensions.test.ts": 1,
  "test/dimensions/ingest-atomicity.test.ts": 1,
  "test/dimensions/kg-forget.test.ts": 4,
  "test/dimensions/kg-graph-hash-includes-class.test.ts": 1,
  "test/dimensions/kg-ingest-item1.test.ts": 2,
  "test/dimensions/kg-ingest-item2.test.ts": 4,
  "test/dimensions/kg-postgres-integrity.test.ts": 4,
  "test/dimensions/kg-read-service.test.ts": 6,
  "test/dimensions/kg-reader.test.ts": 5,
  "test/dimensions/kg-rls-tenant-catalog.test.ts": 6,
  "test/dimensions/kg-rls-write-refusal.test.ts": 8,
  "test/dimensions/kg-runtime-e2e.test.ts": 10,
  "test/dimensions/kg-runtime-extraction-provenance.test.ts": 2,
  "test/dimensions/kg-runtime-rls-trap.test.ts": 1,
  "test/dimensions/page-write-sink.test.ts": 1,
  "test/dimensions/source-identity-consequence.test.ts": 1,
  "test/dimensions/wiki-activation-stack.test.ts": 1,
  "test/dimensions/wiki-page-links-vigencia.test.ts": 6,
  "test/dimensions/wiki-page-reader.test.ts": 7,
  "test/dimensions/wiki-page-store.test.ts": 8,
  "test/dimensions/wiki-stack-isolation.test.ts": 3,
  "test/genesis-emission.test.ts": 15,
  "test/index-membership-f12.test.ts": 8,
  "test/ingest/markdown-block-search-pin.test.ts": 2,
  "test/ingest/markdown-html-doctype-mismatch.test.ts": 6,
  "test/ingest/markdown-unlabelled-md-path.test.ts": 9,
  "test/ingest/markdown-url-faithful.test.ts": 4,
  "test/markdown-byte-identity.test.ts": 3,
  "test/mcp/ingest-root.test.ts": 1,
  "test/okf-mcp-stdio.test.ts": 2,
  "test/post-seam-emission.test.ts": 3,
  "test/resolver-emission.test.ts": 11,
  "test/retraction-three-stores.test.ts": 1,
  "test/sdk/facade.test.ts": 1,
  "test/services/ingest-job-delete.test.ts": 4,
  "test/services/ingest-job-durable-settle.test.ts": 1,
  "test/services/ingest-job-durable-shutdown.test.ts": 1,
  "test/services/ingest-job-lint-runs.test.ts": 1,
  "test/services/ingest-job-reaper.test.ts": 6,
  "test/services/ingest-job-status-old-shape.test.ts": 2,
  "test/services/ingest/default-stack-ingest.test.ts": 1,
  "test/services/stacks/resolve-stack.test.ts": 1,
  "test/services/stacks/stack-store.test.ts": 2,
  "test/stack-selection-shared.test.ts": 2,
  "test/topology-comparison-coverage.test.ts": 3,
  "test/topology-cost-bound.test.ts": 1,
  "test/topology-node-diff.test.ts": 6,
  "test/topology-projection-diff.test.ts": 8,
  "test/topology-projection.test.ts": 5,
  "test/topology-reconcile.test.ts": 5,
  "test/viewer-pages-stack-scope.test.ts": 5,
  "test/wiki-topology-materialize-cost.test.ts": 1,
};

/** The flip's own instrument suites, which may carry no reachability gate at all. */
const NO_DATABASE_SKIP_FORBIDDEN_IN: readonly string[] = [
  "test/topology-flip-divergence.test.ts",
  "test/topology-flip-surfaces.test.ts",
  "test/topology-flip-witnesses.test.ts",
];

/** Each offending site as `file:line :: condition`, which is what a failure has to name. */
function skipOffenders(census: ReadonlyMap<string, readonly SkipSite[]>, file: string): string[] {
  return (census.get(file) ?? []).map((site) => `${file}:${site.line} :: ${site.condition}`);
}

/** Files whose site count is not the frozen one, both directions, as `file: was N, now M`. */
function skipDrift(census: ReadonlyMap<string, readonly SkipSite[]>): string[] {
  const files = new Set([...census.keys(), ...Object.keys(NO_DATABASE_SKIP_INVENTORY)]);
  const frozen = (file: string): number => NO_DATABASE_SKIP_INVENTORY[file] ?? 0;
  return [...files]
    .filter((file) => (census.get(file) ?? []).length !== frozen(file))
    .sort()
    .map((file) => `${file}: was ${frozen(file)}, now ${(census.get(file) ?? []).length}`);
}

/** The census, taken ONCE: every skip site of every collected file, keyed by that file. */
const SKIP_CENSUS: ReadonlyMap<string, readonly SkipSite[]> = censusOfCollectedTests();

describe("the no-database skip census — a test may not hide behind an absent database", () => {
  it("measures a real population and prints it, and the flip's own suites carry no site", () => {
    const sites = [...SKIP_CENSUS.values()].reduce((total, found) => total + found.length, 0);
    const report = `no-database skip census: files=${SKIP_CENSUS.size} sites=${sites}`;
    console.log(report);
    // Non-vacuity: a scan that saw nothing would make every assertion below a statement about an
    // empty population that could not have been otherwise.
    expect(SKIP_CENSUS.size, report).toBeGreaterThan(0);
    expect(sites, report).toBeGreaterThan(0);
    const forbidden = NO_DATABASE_SKIP_FORBIDDEN_IN.flatMap((file) => skipOffenders(SKIP_CENSUS, file));
    expect(forbidden, "the flip's own suites may not gate a case on the database's reachability")
      .toEqual([]);
  });

  it("refuses a site that is not in the frozen inventory, and refuses to let the inventory go stale", () => {
    const undeclared = [...SKIP_CENSUS.keys()]
      .filter((file) => NO_DATABASE_SKIP_INVENTORY[file] === undefined)
      .flatMap((file) => skipOffenders(SKIP_CENSUS, file));
    expect(
      undeclared,
      "a no-database skip in a file that never had one: convert it to requireDatabase(), not a new row",
    ).toEqual([]);
    expect(skipDrift(SKIP_CENSUS), "the frozen inventory moved: lower a count that fell, never raise one")
      .toEqual([]);
  });

  it("recognises every seen form, and never a skip that does not gate on reachability", () => {
    // The measurement's reach, exercised on the shapes that occur: a pattern that knew only the
    // literal `!harness.reachable` would report zero for the other three and pass every case above.
    // The gate is ASSEMBLED from {@link SKIP_NAME} so this file does not spell the shape it censuses:
    // a probe written literally would make the census report its own host.
    const alias = `const { db, reachable } = harness;\n${skipGateCall("!reachable")}`;
    expect(noDatabaseSkips(skipGateCall("!harness.reachable")).map((s) => s.line)).toEqual([1]);
    expect(noDatabaseSkips(skipGateCall("!env.reachable", "test")).map((s) => s.line)).toEqual([1]);
    expect(noDatabaseSkips(alias).map((s) => s.line)).toEqual([2]);
    expect(
      noDatabaseSkips(skipGateCall('!(await wikiReachable("x"))', "describe")).map((s) => s.condition),
    ).toEqual(['!(await wikiReachable("x"))']);
    // And the other direction: an unrelated gate, a prose mention, and a read of the flag are not sites.
    expect(noDatabaseSkips(skipGateCall('process.platform === "win32"'))).toEqual([]);
    expect(noDatabaseSkips(`// ${skipGateCall("!harness.reachable")}\nconst x = 1;`)).toEqual([]);
    expect(noDatabaseSkips("if (!harness.reachable) return;").map((s) => s.line)).toEqual([]);
  });
});
