/**
 * @file test/linter/freshness-axis.test.ts
 * @description A2 freshness as an AXIS (S3 A2, S5, S1 of
 * `odd/tasks/wiki-health-lint.md`, T5): the page that looks healthy and answers
 * confidently with content its source no longer has.
 *
 * WHY THIS SUITE REUSES THE RULE INSTEAD OF RE-DERIVING STALENESS. A2 detection already
 * exists: `checkStalePages` (`packages/wiki/src/linter/rules.ts:157`) delegates to
 * `computeFreshness`, whose comparison is `currentHash !== recordedHash`
 * (`packages/wiki/src/freshness/index.ts:55`). What was missing is the axis VIEW — a
 * population the count was measured against, and the pages named. A second comparison
 * written here would be a second truth about the same pages, so the axis and the rule
 * consume the SAME snapshot object and one of these cases pins that they agree.
 *
 * WHY AGREEMENT IS A TEST AND NOT A COMMENT. If the axis ever counts 1 while the rule
 * reports 2 for the same concept pages, the report is claiming two different truths about
 * one Stack, and a reader has no way to tell which is the defect. That case is what
 * forbids it.
 *
 * WHY EVERY CASE IS BISECTED. An axis that only ever reports is as useless as one that
 * never reports, so each defect has a clean counterpart over a non-empty population:
 * `0` of 2 is a measurement, `0` of 0 is not.
 *
 * These cases drive `lint()` — the same entry point the SDK facade and the `lint_wiki`
 * MCP tool call — and read the health block a caller receives.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { lint } from "../../packages/wiki/src/linter/index.js";
import type { LintSummary } from "../../packages/wiki/src/linter/types.js";
import type { HealthAxisReportV1 } from "../../packages/wiki/src/linter/health.js";
import { createPageWriteSink } from "../../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import {
  listSourceDocuments,
  saveSourceDocument,
} from "../../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import { createProbeStack } from "../dimensions/harness-lifecycle.js";
import type { ProbeStack } from "../dimensions/harness-lifecycle.js";
import { writeWikiStateToRows } from "../../packages/wiki/src/dimensions/wiki/wiki-state-source.js";
import { tempRootTracker } from "../temp-roots.js";

const tracker = tempRootTracker();
afterEach(() => tracker.cleanup());

/** The Stack one case works against. Created before it, torn down after it. */
let stack: ProbeStack;

beforeEach(async () => {
  stack = await createProbeStack("freshness-axis");
});

afterEach(async () => {
  await stack.harness.cleanup();
});

/**
 * A page body long enough to clear the empty-page rule.
 *
 * Deliberate: a case must report ITS OWN defect, not a page the quality rules would
 * complain about anyway.
 */
const PAGE_BODY =
  "---\ntitle: A page\nsummary: Long enough to clear the empty-page rule.\n---\n\n" +
  "A body long enough to pass the empty-page check, carrying no other rule's defect.\n";

/** A query page body SHORT enough that the existing rules do see the page. */
const QUERY_BODY = "---\ntitle: Gamma\nsummary: q\n---\n\nq\n";

/** The source whose recorded hash no longer matches the document it compiled from. */
const STALE_SOURCE = "https://example.test/alpha";

/** The source whose recorded hash still matches, so its page came out fresh. */
const FRESH_SOURCE = "https://example.test/beta";

/** A source that produced a QUERY page, which no axis may count. */
const QUERY_SOURCE = "https://example.test/gamma";

/**
 * One recorded source document, and whether its page is stale.
 *
 * `stale: true` records a compiled hash the document's current content no longer
 * matches — the exact condition `computeFreshness` compares, not a timestamp.
 */
interface SourceSeed {
  readonly source: string;
  readonly title: string;
  readonly concepts: readonly string[];
  readonly stale: boolean;
}

/**
 * A project root for this case, and the guarantee that the Stack is reachable.
 *
 * Fails rather than skipping: a skip would report freshness for a Stack this run never
 * read, which is the green-that-proves-nothing the deliverable exists to end.
 *
 * @returns The root `lint()` is called with.
 */
async function projectRoot(): Promise<string> {
  expect(stack.harness.reachable, "this axis needs a reachable test database").toBe(true);
  return await tracker.create("freshness-axis-");
}

/** The health block, or a failure saying the report never carried one. */
function healthOf(summary: LintSummary): NonNullable<LintSummary["health"]> {
  if (summary.health === undefined) throw new Error("lint() returned no health block");
  return summary.health;
}

/**
 * The A2 axis of one lint run.
 *
 * @param summary - What `lint()` returned.
 * @returns A2's report.
 */
function a2Of(summary: LintSummary): HealthAxisReportV1 {
  const axis = healthOf(summary).axes.find((entry) => entry.axis === "A2-freshness");
  if (axis === undefined) throw new Error("the report dropped A2");
  return axis;
}

/**
 * Assert A2 measured, over the pages the snapshot actually compared, with a label saying so.
 *
 * The label is pinned by the words the requirement uses: the population is the pages
 * COMPARED — the ones carrying both a recorded and a current hash — so a page nothing
 * compared is outside the denominator rather than silently counted as fresh.
 *
 * @param entry - A2's report.
 * @param count - Pages expected to be stale.
 * @param population - Pages expected in the denominator.
 */
function expectA2Measured(entry: HealthAxisReportV1, count: number, population: number): void {
  expect({ state: entry.state, count: entry.count, population: entry.population })
    .toEqual({ state: "measured", count, population });
  for (const phrase of ["concept pages", "compared", "recorded", "current"]) {
    expect(entry.populationLabel).toContain(phrase);
  }
  // One direction, so none is invented for it.
  expect(entry.direction).toBeUndefined();
}

/**
 * Store the pages a case needs, through the sink the compile itself uses.
 *
 * `concepts` is the only directory this can seed: the sink REFUSES anything else, which is
 * the point of S2. A case that needs a leftover `wiki/queries/` FILE writes it to disk
 * instead, because a project compiled before the removal holds bytes no producer writes now.
 *
 * @param pages - Slugs, in the order they should be written.
 */
async function seedPages(
  pages: ReadonlyArray<{ directory: "concepts"; slug: string; body?: string }>,
): Promise<void> {
  const write = createPageWriteSink(stack.harness.db, stack.harness.stackId);
  for (const page of pages) {
    await write({ directory: page.directory, slug: page.slug, body: page.body ?? PAGE_BODY });
  }
}

/** The hash the Stack stores for one source's CURRENT content. */
async function currentHashOf(source: string): Promise<string> {
  const stored = await listSourceDocuments(stack.harness.db, stack.harness.stackId);
  const document = stored.find((entry) => entry.sourceIdentity === source);
  if (document === undefined) throw new Error(`no stored document for ${source}`);
  return document.contentHash;
}

/**
 * Record the source documents AND the compile state that compares against them.
 *
 * Through the production stores, so the snapshot reads exactly what a real compile wrote:
 * the document supplies `currentHash` (`wiki.source_documents.content_hash`), and the
 * compile state supplies `recordedHash` (`wiki.source_compile_state.compiled_hash`). A
 * stale page records a hash the current content does not have; a fresh one records the
 * hash of the bytes on the row.
 *
 * ONE state write for all seeds, because `writeWikiStateToRows` retires the compile-state
 * rows of every source it is not handed.
 *
 * @param seeds - The documents to store, and whether each one's page is stale.
 */
async function recordStaleness(seeds: readonly SourceSeed[]): Promise<void> {
  const { db, stackId } = stack.harness;
  for (const seed of seeds) {
    await saveSourceDocument(db, stackId, {
      title: seed.title,
      document: `---\ntitle: ${seed.title}\n---\n\n${seed.title} source.\n`,
      source: seed.source,
    });
  }
  const hashes = new Map<string, string>();
  for (const seed of seeds) hashes.set(seed.source, await currentHashOf(seed.source));
  await writeWikiStateToRows(db, stackId, {
    version: 1,
    indexHash: "freshness-axis",
    sources: Object.fromEntries(seeds.map((seed) => {
      const live = hashes.get(seed.source) ?? "";
      return [seed.source, {
        // A superseded hash is what a compile recorded before the source changed.
        hash: seed.stale ? `${live}-superseded` : live,
        concepts: [...seed.concepts],
        compiledAt: "2024-01-01T00:00:00.000Z",
        source: seed.source,
      }];
    })),
  });
}

/** One stale concept page and one fresh one, over the same recorded corpus. */
async function staleAndFreshPages(): Promise<void> {
  await seedPages([
    { directory: "concepts", slug: "alpha" },
    { directory: "concepts", slug: "beta" },
  ]);
  await recordStaleness([
    { source: STALE_SOURCE, title: "Alpha", concepts: ["alpha"], stale: true },
    { source: FRESH_SOURCE, title: "Beta", concepts: ["beta"], stale: false },
  ]);
}

/**
 * The `stale-page` findings the existing rule reported for pages under one directory.
 *
 * @param summary - What `lint()` returned.
 * @param directory - The directory a finding's path must name.
 * @returns The rule's findings in that directory.
 */
function staleRuleFindings(summary: LintSummary, directory: "concepts" | "queries") {
  return summary.results.filter(
    (result) => result.rule === "stale-page" && result.file.includes(`${directory}${path.sep}`),
  );
}

describe("A2 freshness: the defect, bisected", () => {
  it("names the stale concept page and leaves the fresh one out of the count", async () => {
    await staleAndFreshPages();

    const a2 = a2Of(await lint(await projectRoot(), stack.env()));

    // Population TWO: both pages were compared, and one of them is stale. A count alone
    // could not tell this from "1 stale out of 300".
    expectA2Measured(a2, 1, 2);
    expect(a2.items).toEqual([{ id: "concepts/alpha", detail: "wiki/concepts/alpha.md" }]);
  });

  it("reports a clean zero over a compared population when every page is fresh", async () => {
    await seedPages([{ directory: "concepts", slug: "beta" }]);
    await recordStaleness([
      { source: FRESH_SOURCE, title: "Beta", concepts: ["beta"], stale: false },
    ]);

    const a2 = a2Of(await lint(await projectRoot(), stack.env()));

    // Not "0 of 0": there was a page whose hashes were compared.
    expectA2Measured(a2, 0, 1);
    expect(a2.items).toEqual([]);
  });
});

describe("A2 freshness: one answer, not two", () => {
  it("agrees with the existing stale-page rule on the same concept pages", async () => {
    await staleAndFreshPages();

    const summary = await lint(await projectRoot(), stack.env());
    const a2 = a2Of(summary);
    const reported = staleRuleFindings(summary, "concepts");

    // The rule is not silent here, or "they agree" would agree on nothing.
    expect(reported.map((result) => path.basename(result.file))).toEqual(["alpha.md"]);
    expect(reported[0]?.file).toContain("concepts/alpha.md");
    // THE AGREEMENT: one numerator, taken two ways through the same snapshot. Two numbers
    // for one Stack would be two truths, and the report could not say which it meant.
    expect(a2.state).toBe("measured");
    expect(a2.count).toBe(reported.length);
    expect(a2.population).toBe(2);
    expect(a2.items.map((item) => item.id)).toEqual(["concepts/alpha"]);
  });
});

describe("A2 freshness: what it refuses to guess", () => {
  it("reports an unknown, not a clean zero, when no page was compared", async () => {
    // A page exists and a source was recorded, but the compile state names no page: the
    // snapshot has nothing to compare that page against.
    await seedPages([{ directory: "concepts", slug: "unowned" }]);
    await recordStaleness([
      { source: FRESH_SOURCE, title: "Beta", concepts: [], stale: false },
    ]);

    const a2 = a2Of(await lint(await projectRoot(), stack.env()));

    // "Nothing was compared" is UNKNOWN coverage of freshness, never "nothing is stale".
    expect(a2.state).toBe("no-verificado");
    expect(a2.population).toBe(0);
    expect(a2.count).toBe(0);
    expect(a2.items).toEqual([]);
    expect(a2.populationLabel).toBeUndefined();
    // Refused by the substrate's own empty-population invariant, not special-cased here.
    expect(a2.reason).toMatch(/population is 0/);
  });

  it("counts concept pages only: a stale query page stays out of count and population", async () => {
    const root = await projectRoot();
    await seedPages([
      { directory: "concepts", slug: "alpha" },
      { directory: "concepts", slug: "beta" },
    ]);
    // THE LEFTOVER FILE IS WRITTEN STRAIGHT TO DISK. `queries` is not a page category, so
    // the write sink refuses to seed one — and a project compiled before the removal still
    // holds the file. Its body is short enough that the EXISTING rules would report it, so
    // the silence asserted below is a scope decision and not a page nothing ever looked at.
    const leftover = path.join(root, "wiki", "queries");
    await mkdir(leftover, { recursive: true });
    await writeFile(path.join(leftover, "gamma.md"), QUERY_BODY, "utf8");
    await recordStaleness([
      { source: STALE_SOURCE, title: "Alpha", concepts: ["alpha"], stale: true },
      { source: FRESH_SOURCE, title: "Beta", concepts: ["beta"], stale: false },
      { source: QUERY_SOURCE, title: "Gamma", concepts: ["gamma"], stale: true },
    ]);

    const summary = await lint(root, stack.env());
    const a2 = a2Of(summary);

    // The leftover file contributes NO finding, asserted rather than assumed: `concepts` is
    // the only page category, so no rule reads `wiki/queries` — the file is on disk and
    // nowhere in this run's report, and it entered no stored corpus either, which is why the
    // sink above refuses it.
    expect(staleRuleFindings(summary, "queries")).toHaveLength(0);
    expect(summary.results.some((result) => result.file.includes(`queries${path.sep}`))).toBe(false);
    // One finding over two compared pages, not two over three: the leftover file enters
    // neither number.
    expectA2Measured(a2, 1, 2);
    expect(a2.items.map((item) => item.id)).toEqual(["concepts/alpha"]);
    expect(JSON.stringify(a2)).not.toContain("queries/");
  });
});
