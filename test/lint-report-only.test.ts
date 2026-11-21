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
 * AND THE `queries` CASE IS DURABLE. Scope is concept pages only (S1, S10): a LEFTOVER file
 * in the retired `wiki/queries` directory must produce no finding and no count in any axis.
 * It is written straight to disk, because `queries` is no longer a page category — and it is
 * read by NO rule, which is the second half of the same fact. The assertion is not "the axis
 * measured nothing" — that would only hold while no axis is measured — it is "no rule reports
 * a file under `wiki/queries`, and no axis item may name one", which must keep holding when
 * the axes start reporting.
 *
 * AND IT PINS THE COUNT HALF IN THE SAME PIN. "No finding and no count" has two halves,
 * and an items-only assertion covers the first: a numerator could count a query page's
 * contribution while naming no item for it, and every item assertion would still pass.
 * So the serialised health block is also asserted to carry no `queries/` substring — the
 * count, the population and the label of every axis are inside that string.
 *
 * AND THE ALL-THREE-CONDITIONS FIXTURE IS THE NON-VACUOUS FORM OF THE SAME PIN
 * (`odd/tasks/wiki-maintenance-checks.md` S8, task T5b). A read-only pin over a wiki that
 * triggers nothing still passes if a `--fix` rewrites every finding it produced, because it
 * produced none. So the pin also runs over `test/fixtures/maintenance-checks.ts`, which
 * carries an unconnected concept page, an unlinked mention and a title collision at once,
 * and asserts that those three axes actually fired before claiming the run left the tree
 * and the rows byte-identical. The negative control beside it proves the pin still has
 * teeth: a run that writes one page must fail this very comparison.
 */
import { usePerCaseFileMode, withFileMode } from "./fixtures/file-mode.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lint, lintBothViews, lintByTier } from "../packages/wiki/src/linter/index.js";
import type { LintSummary } from "../packages/wiki/src/linter/types.js";
import type { HealthAxisIdV1, HealthAxisReportV1, HealthReportV1 } from "../packages/wiki/src/linter/health.js";
import { createPageWriteSink } from "../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { saveSourceDocument } from "../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import { writeWikiStateToRows } from "../packages/wiki/src/dimensions/wiki/wiki-state-source.js";
import { createProbeStack } from "./dimensions/harness-lifecycle.js";
import type { ProbeStack } from "./dimensions/harness-lifecycle.js";
import type { KgPostgresHarness } from "./fixtures/kg-postgres.js";
import { expectLintWritesNothing } from "./fixtures/report-only.js";
import {
  CONDITION_COUNTS,
  seedMaintenancePages,
  writeMaintenanceWiki,
} from "./fixtures/maintenance-checks.js";
import { tempRootTracker } from "./temp-roots.js";

// The file-backed cases assert a `wiki/` tree and the Stack cases assert rows, so the
// mode is declared per case rather than for the file.
usePerCaseFileMode();

const tracker = tempRootTracker();
afterEach(() => tracker.cleanup());

/** A concept page body long enough to clear the empty-page rule. */
const CONCEPT_BODY =
  "---\ntitle: Alpha\nsummary: A page.\n---\n\nAlpha explains things well enough to pass the empty-page check.\n";

/** A leftover query-file body: short enough that a rule WOULD report its dangling link. */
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
  await seedSourceRows(harness);
}

/**
 * Seed the recorded-source half of the row pin: the documents and the compile state.
 *
 * Split out from {@link seedLintStack} because the pin needs `wiki.source_documents` and
 * `wiki.source_compile_state` populated for EVERY row-backed case — an empty table would
 * make its half of the comparison vacuous — while the PAGES differ per case.
 *
 * @param harness - The Stack that owns the rows.
 */
async function seedSourceRows(harness: KgPostgresHarness): Promise<void> {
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

describe("a leftover query file is silent in every axis", () => {
  /** A wiki carrying one concept page AND one leftover file in the retired category. */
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

        // THE FIXTURE IS NOT INERT, AND THE RULE IS NOT BLIND TO IT: the body's link is
        // dangling, so a rule that read this file WOULD report it. No rule does, because the
        // generic corpus walks `wiki/concepts` only (rules-shared.ts:116-117) — so the
        // silence below is a fact about scope, asserted positively rather than assumed.
        expect(summary.results.some((result) => result.file.includes("queries/"))).toBe(false);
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

/**
 * One axis entry from a summary's health block.
 *
 * @param summary - What a lint entry point returned.
 * @param axis - Which axis to read.
 * @returns The entry, or undefined when the report carries none for that id.
 */
function axisOf(summary: LintSummary, axis: HealthAxisIdV1): HealthAxisReportV1 | undefined {
  return healthOf(summary).axes.find((entry) => entry.axis === axis);
}

/**
 * The axes this pin pins, with the counts the fixture is built to produce.
 *
 * One table, used by BOTH cases below, because the file backend and the row backend read
 * the same pages: a file case that measured three orphans and a row case that measured zero
 * would be two different corpora, and only one of them would be the pin this task asked for.
 */
const CONDITION_AXES = [
  ["A6-orphan-concept", () => CONDITION_COUNTS.orphans],
  ["A7-missing-link", () => CONDITION_COUNTS.missingLinks],
  ["A8-duplicate-title", () => CONDITION_COUNTS.duplicateTitles],
] as const;

/**
 * Assert the fixture is LIVE: each condition was MEASURED, with its count and its population.
 *
 * This is what makes the byte-identical claim mean something. A report-only pin over a wiki
 * that carries none of the three conditions still passes if a `--fix` rewrites every finding
 * it produced, because it produced none — the green-that-proves-nothing this repository keeps
 * finding. If the fixture ever stops triggering a condition, these assertions fail first.
 *
 * @param summary - What the pinned run returned.
 */
function expectConditionsMeasured(summary: LintSummary): void {
  for (const [axis, expected] of CONDITION_AXES) {
    const entry = axisOf(summary, axis);
    expect({ axis, state: entry?.state, count: entry?.count, population: entry?.population })
      .toEqual({ axis, state: "measured", ...expected() });
  }
}

/**
 * The file half: the condition fixture linted on disk, with every page byte-identical after.
 *
 * The summary is captured through the pin's own thunk rather than by running lint twice: a
 * second run would be a second subject, and the counts would describe the run nobody pinned.
 *
 * @returns Resolves when the pin and the fixture-is-live assertions both hold.
 */
async function pinConditionsOnDisk(): Promise<void> {
  await withFileMode(async () => {
    const root = await tracker.create("lint-report-only-conditions-");
    await writeMaintenanceWiki(root);
    let summary: LintSummary | undefined;
    await expectLintWritesNothing({ root }, async () => {
      summary = await lint(root);
    });
    if (summary === undefined) throw new Error("the pinned run returned no summary");
    expectConditionsMeasured(summary);
  });
}

/**
 * The row half: the same corpus stored as rows, with every stored row byte-identical after.
 *
 * A page is a FILE on one backend and a ROW on the other, so a correction on the row backend
 * would leave every byte on disk untouched and this is the only half that would notice.
 *
 * @param stack - The Stack that owns the rows.
 * @returns Resolves when the pin and the fixture-is-live assertions both hold.
 */
async function pinConditionsInRows(stack: ProbeStack): Promise<void> {
  // A skip here would report "report-only" for a backend this run never touched.
  expect(stack.harness.reachable, "the Stack-backed pin needs a reachable test database").toBe(true);
  await seedMaintenancePages(stack.harness.db, stack.harness.stackId);
  await seedSourceRows(stack.harness);
  const root = await stackProject();
  let summary: LintSummary | undefined;
  await expectLintWritesNothing({ root, stack: stack.harness }, async () => {
    summary = await lint(root, stack.env());
  });
  if (summary === undefined) throw new Error("the pinned run returned no summary");
  expectConditionsMeasured(summary);
}

/**
 * The negative control: a run that writes one page must FAIL the very comparison above.
 *
 * Without it, "the tree is byte-identical" is a green nobody has ever seen turn red, and a
 * pin that cannot fail is the same as no pin at all.
 *
 * @returns Resolves when the pin rejects a run that rewrote a page.
 */
async function pinFailsOnAWrite(): Promise<void> {
  await withFileMode(async () => {
    const root = await fileBackedWiki();
    await expect(expectLintWritesNothing({ root }, async () => {
      await lint(root);
      await writeFile(path.join(root, "wiki", "concepts", "alpha.md"), `${CONCEPT_BODY}rewritten\n`, "utf8");
    })).rejects.toThrow("changed during the lint run");
  });
}

describe("lint never writes over a wiki carrying all three maintenance conditions", () => {
  let stack: ProbeStack;

  beforeEach(async () => {
    stack = await createProbeStack("lint-report-only-conditions");
  });

  afterEach(async () => {
    await stack.harness.cleanup();
  });

  it("leaves every page byte-identical while the three axes report their findings", pinConditionsOnDisk);

  it("leaves every stored row byte-identical on the same corpus read from rows", async () => {
    await pinConditionsInRows(stack);
  });

  it("fails when the pinned run writes one page — the control that proves the pin has teeth", pinFailsOnAWrite);
});
