/**
 * @file test/lint-report-only.test.ts
 * @description The report-only pin (S2, S7 of `odd/tasks/wiki-health-lint.md`): the
 * whole lint surface runs over a file-backed wiki and over a Stack-backed one, and
 * every on-disk page and every stored row is byte-identical afterwards.
 *
 * WHY THIS SUITE EXISTS. S2 says lint reports and never corrects, and until now
 * nothing checked it: only a comment at `packages/wiki/src/linter/index.ts:244-245`
 * claimed lint is read-only. A comment cannot fail. This can — it is the test a
 * future `--fix` smuggled onto the lint path has to get past.
 *
 * THE WHOLE SURFACE, not one entry point. `lint`, `lintByTier` and `lintBothViews`
 * are three spellings of one run and each of them could grow its own write; the pin
 * therefore iterates them rather than naming `lint` and reasoning about the siblings.
 *
 * BOTH BACKENDS, because a page is a FILE on one and a ROW on the other. A correction
 * on a Stack leaves every byte on disk untouched, so the file snapshot alone would
 * report a clean run for the corpus that actually changed.
 *
 * AND THE `queries` CASE IS DURABLE. Scope is concept pages only (S1, S10): a query
 * page present in the fixture must produce no finding and no count in any axis. The
 * assertion is not "the axis measured nothing" — that would only hold while no axis
 * is measured — it is "no axis item may name a page under `wiki/queries/`", which
 * must keep holding when the axes start reporting.
 *
 * AND IT PINS THE COUNT HALF IN THE SAME PIN. "No finding and no count" has two halves,
 * and an items-only assertion covers the first: a numerator could count a query page's
 * contribution while naming no item for it, and every item assertion would still pass.
 * So the serialised health block is also asserted to carry no `queries/` substring — the
 * count, the population and the label of every axis are inside that string.
 */
import { usePerCaseFileMode, withFileMode } from "./fixtures/file-mode.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lint, lintBothViews, lintByTier } from "../packages/wiki/src/linter/index.js";
import type { LintSummary } from "../packages/wiki/src/linter/types.js";
import type { HealthReportV1 } from "../packages/wiki/src/linter/health.js";
import { createPageWriteSink } from "../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { saveSourceDocument } from "../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import { writeWikiStateToRows } from "../packages/wiki/src/dimensions/wiki/wiki-state-source.js";
import { createProbeStack } from "./dimensions/harness-lifecycle.js";
import type { ProbeStack } from "./dimensions/harness-lifecycle.js";
import type { KgPostgresHarness } from "./fixtures/kg-postgres.js";
import { expectLintWritesNothing } from "./fixtures/report-only.js";
import { tempRootTracker } from "./temp-roots.js";

// The file-backed cases assert a `wiki/` tree and the Stack cases assert rows, so the
// mode is declared per case rather than for the file.
usePerCaseFileMode();

const tracker = tempRootTracker();
afterEach(() => tracker.cleanup());

/** A concept page body long enough to clear the empty-page rule. */
const CONCEPT_BODY =
  "---\ntitle: Alpha\nsummary: A page.\n---\n\nAlpha explains things well enough to pass the empty-page check.\n";

/** A query page body SHORT enough that the existing rules do see it, with a dangling link. */
const QUERY_BODY = "---\ntitle: Beta\nsummary: q\n---\n\nq [[Nope]]\n";

/** The source identity the Stack fixture records, in both documents and state. */
const SOURCE_IDENTITY = "https://example.test/alpha";

/** Every lint entry point, so the pin covers the surface and not only `lint`. */
const LINT_SURFACE = [
  { name: "lint", run: (root: string, env: NodeJS.ProcessEnv) => lint(root, env) },
  { name: "lintByTier", run: (root: string, env: NodeJS.ProcessEnv) => lintByTier(root, env) },
  { name: "lintBothViews", run: (root: string, env: NodeJS.ProcessEnv) => lintBothViews(root, "generic", env) },
] as const;

/**
 * A file-backed wiki: one concept page, no database configured.
 *
 * @returns The project root.
 */
async function fileBackedWiki(): Promise<string> {
  const root = await tracker.create("lint-report-only-");
  await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
  await writeFile(path.join(root, "wiki", "concepts", "alpha.md"), CONCEPT_BODY, "utf8");
  return root;
}

/**
 * A project root for a Stack-backed run, carrying one on-disk page as a decoy.
 *
 * The decoy is what makes the file half non-vacuous here: a Stack has no page files,
 * and a run that fell back to writing on disk would rewrite exactly this one.
 *
 * @returns The project root.
 */
async function stackProject(): Promise<string> {
  const root = await tracker.create("lint-report-only-stack-");
  await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
  await writeFile(path.join(root, "wiki", "concepts", "alpha.md"), CONCEPT_BODY, "utf8");
  return root;
}

/**
 * Seed the three tables the linter reads, through the stores the product uses.
 *
 * Written as ROWS through `createPageWriteSink`, `saveSourceDocument` and
 * `writeWikiStateToRows` rather than with hand-written SQL, so a seeded row cannot
 * differ in shape from one the compile wrote.
 *
 * @param harness - The Stack that owns the rows.
 */
async function seedLintStack(harness: KgPostgresHarness): Promise<void> {
  await createPageWriteSink(harness.db, harness.stackId)({ directory: "concepts", slug: "alpha", body: CONCEPT_BODY });
  await saveSourceDocument(harness.db, harness.stackId, {
    title: "Alpha",
    document: "---\ntitle: Alpha\n---\n\nAlpha source.\n",
    source: SOURCE_IDENTITY,
  });
  await writeWikiStateToRows(harness.db, harness.stackId, {
    version: 1,
    indexHash: "seed",
    sources: {
      [SOURCE_IDENTITY]: {
        hash: "seed-hash",
        concepts: ["alpha"],
        compiledAt: "2024-01-01T00:00:00.000Z",
        source: SOURCE_IDENTITY,
      },
    },
  });
}

describe("lint never writes to a file-backed wiki", () => {
  for (const entry of LINT_SURFACE) {
    it(`${entry.name} leaves every page byte-identical and creates none`, async () => {
      await withFileMode(async () => {
        const root = await fileBackedWiki();
        await expectLintWritesNothing({ root }, async () => await entry.run(root, process.env));
      });
    });
  }
});

describe("lint never writes to a Stack-backed wiki", () => {
  let stack: ProbeStack;

  beforeEach(async () => {
    stack = await createProbeStack("lint-report-only");
  });

  afterEach(async () => {
    await stack.harness.cleanup();
  });

  for (const entry of LINT_SURFACE) {
    it(`${entry.name} leaves every stored row and every file byte-identical`, async () => {
      // A skip here would report "report-only" for a backend this run never touched,
      // which is the green-that-proves-nothing this whole deliverable exists to end.
      expect(stack.harness.reachable, "the Stack-backed pin needs a reachable test database").toBe(true);
      await seedLintStack(stack.harness);
      const root = await stackProject();
      await expectLintWritesNothing({ root, stack: stack.harness }, async () => await entry.run(root, stack.env()));
    });
  }
});

/**
 * The entry points that STATE the axes.
 *
 * `lintByTier` is left out deliberately: it carries no health block, so a report
 * that names no axis cannot name a query page in one either.
 */
const HEALTH_SURFACE = [
  { name: "lint", summary: async (root: string) => await lint(root) },
  { name: "lintBothViews", summary: async (root: string) => (await lintBothViews(root)).summary },
] as const;

/** Health items that name a page under `wiki/queries/`, which no axis may report. */
function axisItemsNamingQueries(health: HealthReportV1): string[] {
  return health.axes.flatMap((axis) => axis.items
    .filter((item) => `${item.id} ${item.detail}`.includes("queries/"))
    .map((item) => `${axis.axis}: ${item.id} — ${item.detail}`));
}

/**
 * The health block of a summary, or a failure saying the report never carried one.
 *
 * @param summary - What a lint entry point returned.
 * @returns Its health block.
 */
function healthOf(summary: LintSummary): HealthReportV1 {
  if (summary.health === undefined) throw new Error("lint() returned no health block");
  return summary.health;
}

describe("a query page is silent in every axis", () => {
  /** A wiki carrying one concept page AND one query page. */
  async function wikiWithQueryPage(): Promise<string> {
    const root = await fileBackedWiki();
    await mkdir(path.join(root, "wiki", "queries"), { recursive: true });
    await writeFile(path.join(root, "wiki", "queries", "beta.md"), QUERY_BODY, "utf8");
    return root;
  }

  for (const entry of HEALTH_SURFACE) {
    it(`${entry.name} reports no axis item naming it, and no count over it`, async () => {
      await withFileMode(async () => {
        const root = await wikiWithQueryPage();
        const summary = await entry.summary(root);

        // The fixture is not inert: the EXISTING rules do read the query page, so the
        // silence below is a scope decision and not a page nothing ever looked at.
        expect(summary.results.some((result) => result.file.includes("queries/"))).toBe(true);
        // The durable rule, and it has to keep holding once the axes start measuring.
        expect(axisItemsNamingQueries(healthOf(summary))).toEqual([]);
        // The count half, pinned in this same pin: `count`, `population` and
        // `populationLabel` all live in the serialised block, so a query page entering
        // ANY of them shows up here even when no item names it.
        expect(JSON.stringify(healthOf(summary))).not.toContain("queries/");
        // And the NUMBER, because that substring cannot catch a leak that adds no name:
        // the query page's dangling link IS read by the rules, and A4's denominator counts
        // concept-page links only, so a leak there would move it from 0 to 1.
        const a4 = healthOf(summary).axes.find((axis) => axis.axis === "A4-broken-wikilink");
        expect({ state: a4?.state, count: a4?.count, population: a4?.population })
          .toEqual({ state: "no-verificado", count: 0, population: 0 });
        for (const axis of healthOf(summary).axes) expect(["measured", "no-verificado"]).toContain(axis.state);
      });
    });
  }
});
