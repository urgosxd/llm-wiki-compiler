/**
 * @file test/linter/coverage-axis.test.ts
 * @description A1 coverage, direction 1 (S3 A1, S12, S1 of
 * `odd/tasks/wiki-health-lint.md`, T2): a concept page a COMPILE NAMED as its own
 * output that records no source, told apart from an authored page whose NULL source
 * is deliberate.
 *
 * WHY THE POPULATION IS NOT "CONCEPT PAGES". `wiki.pages.source_identity IS NULL` is
 * meaningful and documented (`packages/wiki/src/dimensions/wiki/schema.sql:87`): a
 * page created outside an ingest — authored by hand, or migrated from the filesystem
 * without frontmatter — has no known source. Counting those would flag every authored
 * page as a defect, which is the false-positive machine S12 forbids. So the population
 * is the pages a compile state NAMES in `concept_slugs`, the record of which pages each
 * source produced (`schema.sql:332`).
 *
 * WHY EACH CASE IS BISECTED. An axis that only ever reports is as useless as one that
 * never reports, so every fixture below is a pair: a Stack carrying the defect produces
 * the finding, and a clean Stack produces silence over a population of one.
 *
 * WHY "NOTHING COMPILED" IS ITS OWN CASE. An empty population and a clean population
 * are different facts, and the substrate must not render the first as the second: with
 * no compile state at all the axis reports `no-verificado` — an unknown — instead of
 * "0 of 0". The reason comes from the builder's own invariants, not from a special case
 * inside the check.
 *
 * These cases drive `lint()` — the same entry point the SDK facade and the `lint_wiki`
 * MCP tool call — and read the health block a caller receives.
 */
import "../fixtures/file-mode.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { lint } from "../../packages/wiki/src/linter/index.js";
import type { LintSummary } from "../../packages/wiki/src/linter/types.js";
import type { HealthAxisReportV1 } from "../../packages/wiki/src/linter/health.js";
import { createPageWriteSink } from "../../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { withTenant } from "../../packages/wiki/src/dimensions/wiki/page-store.js";
import { saveSourceDocument } from "../../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import { writeWikiStateToRows } from "../../packages/wiki/src/dimensions/wiki/wiki-state-source.js";
import { createProbeStack } from "../dimensions/harness-lifecycle.js";
import type { ProbeStack } from "../dimensions/harness-lifecycle.js";
import { tempRootTracker } from "../temp-roots.js";

const tracker = tempRootTracker();
afterEach(() => tracker.cleanup());

/** A concept page body long enough to clear the empty-page rule. */
const CONCEPT_BODY =
  "---\ntitle: Alpha\nsummary: A page.\n---\n\nAlpha explains things well enough to pass the empty-page check.\n";

/** The source identity this suite records, in both the document and the compile state. */
const SOURCE_IDENTITY = "https://example.test/alpha";

/** The one source document these fixtures record. */
const SOURCE_DOCUMENT = {
  title: "Alpha",
  document: "---\ntitle: Alpha\n---\n\nAlpha source.\n",
  source: SOURCE_IDENTITY,
};

/** The health block, or a failure saying the report never carried one. */
function healthOf(summary: LintSummary): NonNullable<LintSummary["health"]> {
  if (summary.health === undefined) throw new Error("lint() returned no health block");
  return summary.health;
}

/**
 * The A1 axis of one lint run.
 *
 * @param summary - What `lint()` returned.
 * @returns A1's report.
 */
function a1Of(summary: LintSummary): HealthAxisReportV1 {
  const axis = healthOf(summary).axes.find((entry) => entry.axis === "A1-coverage");
  if (axis === undefined) throw new Error("the report dropped A1");
  return axis;
}

/**
 * Assert A1 reports a MEASUREMENT, over the joined population, with a label that names it.
 *
 * The label is pinned by the words the ruling requires, not by a copied sentence: it
 * has to name the JOIN (`concept_slugs`, "compile state"), because a reader must be
 * able to see why an authored page is outside the denominator — nothing recorded it as
 * produced by a compile.
 *
 * @param a1 - A1's report.
 * @param count - Findings expected.
 * @param population - Pages expected in the denominator.
 */
function expectMeasured(a1: HealthAxisReportV1, count: number, population: number): void {
  expect(a1.state).toBe("measured");
  expect(a1.count).toBe(count);
  expect(a1.population).toBe(population);
  expect(a1.populationLabel).toMatch(/compile state/);
  expect(a1.populationLabel).toMatch(/concept_slugs/);
  expect(a1.populationLabel).toMatch(/authored/);
}

/**
 * Store one page as a ROW, through the sink the compile itself uses.
 *
 * @param stack - The Stack that owns the page.
 * @param directory - `concepts` or `queries`.
 * @param slug - The page's slug.
 */
async function seedPage(
  stack: ProbeStack,
  directory: "concepts" | "queries",
  slug: string,
): Promise<void> {
  await createPageWriteSink(stack.harness.db, stack.harness.stackId)({
    directory,
    slug,
    body: CONCEPT_BODY,
  });
}

/**
 * Record the source a page was compiled from.
 *
 * A DIRECT UPDATE, and the only direct write in this suite. No store on the COMPILE
 * path writes `wiki.pages.source_identity`: a `PageWriteRequest` carries a directory, a
 * slug and markdown, `Page` (`packages/wiki/src/pages/list.ts:43-78`) has no source
 * field, and `page-store`'s upsert names no such column — so every row the compile sink
 * writes has it NULL, and only the INGEST store fills it
 * (`packages/wiki/src/dimensions/wiki/store-dimension.ts:338`). A fixture that needs a
 * compiled page WITH a source therefore has to set the column itself; reusing the ingest
 * path would pull provider-facing compile machinery in for one column.
 *
 * @param stack - The Stack that owns the page.
 * @param slug - The concept page whose source is being recorded.
 * @param source - The source identity to record.
 */
async function recordSource(stack: ProbeStack, slug: string, source: string): Promise<void> {
  const { db, stackId } = stack.harness;
  await withTenant(db, stackId, async (tx) => {
    await tx.execute(sql`
      update wiki.pages set source_identity = ${source}
      where stack_id = ${stackId} and page_directory = 'concepts' and slug = ${slug}
    `);
  });
}

/**
 * Record the source document AND the compile state saying which pages it produced.
 *
 * Both halves, because a compile state exists only for a source that was recorded: with
 * no source rows the axis is unmeasurable by design, so a fixture that skipped the
 * document would exercise the no-recorded-sources path instead of the coverage one.
 *
 * Through the production stores, so `concept_slugs` lands exactly as a compile writes
 * it (`packages/wiki/src/dimensions/wiki/wiki-state-source.ts:177-197`).
 *
 * @param stack - The Stack that owns the rows.
 * @param concepts - The slugs this source's compile claims it produced.
 */
async function recordCompileState(stack: ProbeStack, concepts: readonly string[]): Promise<void> {
  await saveSourceDocument(stack.harness.db, stack.harness.stackId, SOURCE_DOCUMENT);
  await writeWikiStateToRows(stack.harness.db, stack.harness.stackId, {
    version: 1,
    indexHash: "coverage-axis",
    sources: {
      [SOURCE_IDENTITY]: {
        hash: "coverage-axis-hash",
        concepts: [...concepts],
        compiledAt: "2024-01-01T00:00:00.000Z",
        source: SOURCE_IDENTITY,
      },
    },
  });
}

/** Every Stack this file created, cleaned up once at the end of each case. */
const stacks: ProbeStack[] = [];

afterEach(async () => {
  await Promise.all(stacks.splice(0).map(async (stack) => await stack.harness.cleanup()));
  tracker.cleanup();
});

/**
 * A reachable Stack plus a project root for one case.
 *
 * Fails rather than skipping: a skip here would report coverage for a Stack this run
 * never read, which is the green-that-proves-nothing the deliverable exists to end.
 *
 * @returns The Stack and the root `lint()` is called with.
 */
async function requireStack(): Promise<{ stack: ProbeStack; root: string }> {
  const stack = await createProbeStack("coverage-axis");
  stacks.push(stack);
  const root = await tracker.create("coverage-axis-");
  expect(stack.harness.reachable, "this axis needs a reachable test database").toBe(true);
  return { stack, root };
}

describe("A1 coverage, direction 1: the defect, bisected", () => {
  it("names the compiled page with no source, and leaves an authored page out", async () => {
    const { stack, root } = await requireStack();
    await seedPage(stack, "concepts", "compiled-without-source");
    // An AUTHORED page: NULL source, and no compile names it. Its NULL is deliberate,
    // so it is neither a finding nor part of the denominator.
    await seedPage(stack, "concepts", "authored");
    await recordCompileState(stack, ["compiled-without-source"]);

    const a1 = a1Of(await lint(root, stack.env()));

    expectMeasured(a1, 1, 1);
    const [item] = a1.items;
    expect(item).toEqual({
      id: "concepts/compiled-without-source",
      detail: "wiki/concepts/compiled-without-source.md",
    });
    expect(a1.items.some((entry) => `${entry.id} ${entry.detail}`.includes("authored"))).toBe(false);
  });

  it("reports a clean zero over a population of one when the page records its source", async () => {
    const { stack, root } = await requireStack();
    await seedPage(stack, "concepts", "compiled-with-source");
    await recordSource(stack, "compiled-with-source", SOURCE_IDENTITY);
    await recordCompileState(stack, ["compiled-with-source"]);

    const a1 = a1Of(await lint(root, stack.env()));

    // Not "0 of 0": there was a page to find nothing in.
    expectMeasured(a1, 0, 1);
    expect(a1.items).toEqual([]);
  });
});

describe("A1 coverage, direction 1: what stays out", () => {
  it("reports an unknown, not a clean zero, when no compile state names a page", async () => {
    const { stack, root } = await requireStack();
    await seedPage(stack, "concepts", "compiled-without-source");
    // A recorded source EXISTS, so this is not the no-recorded-sources case: the run
    // did measure coverage, and found nothing to measure it over.
    await saveSourceDocument(stack.harness.db, stack.harness.stackId, SOURCE_DOCUMENT);

    const a1 = a1Of(await lint(root, stack.env()));

    // "We compiled nothing" and "everything is well sourced" are different facts.
    expect(a1.state).toBe("no-verificado");
    expect(a1.population).toBe(0);
    expect(a1.count).toBe(0);
    expect(a1.items).toEqual([]);
    expect(a1.populationLabel).toBeUndefined();
    // Refused by the substrate's own empty-population invariant, not special-cased here.
    expect(a1.reason).toMatch(/population is 0/);
  });

  it("counts concept pages only: a named query page and a named slug with no page stay out", async () => {
    const { stack, root } = await requireStack();
    await seedPage(stack, "concepts", "compiled-without-source");
    await seedPage(stack, "queries", "query-page");
    // `query-page` is a real page, but a QUERY one; `ghost` is a slug nothing backs.
    // Both are named by a compile state and neither belongs to this axis.
    await recordCompileState(stack, ["compiled-without-source", "query-page", "ghost"]);

    const a1 = a1Of(await lint(root, stack.env()));

    expectMeasured(a1, 1, 1);
    expect(a1.items.map((entry) => entry.id)).toEqual(["concepts/compiled-without-source"]);
    expect(JSON.stringify(a1.items)).not.toContain("queries/");
    expect(JSON.stringify(a1.items)).not.toContain("ghost");
  });
});
