/**
 * @file test/linter/duplicate-title.test.ts
 * @description A8 duplicate title as an AXIS over the shipped `duplicate-concept` findings
 * (`odd/tasks/wiki-maintenance-checks.md` S4, S5, S5a; task T4): the axis reports what that rule
 * reported, over the pages whose title could be compared at all.
 *
 * WHY THIS SUITE READS THE PUBLIC REPORT AND NOT THE MODULE. The axis used to have a detector of
 * its own, and a suite that called that detector directly could not tell the difference between
 * "the axis detects duplicates" and "the axis measures the findings an existing rule produced".
 * The owner's ruling deleted the second detector, so every case here drives `lint()` and reads
 * the health block a caller receives. A measurement that never reaches the report is a check
 * nobody runs, and a measurement that re-detectecd would still pass a module-level test.
 *
 * WHY NO CASE COMPARES TITLES ITSELF. The comparison belongs to the rule, not to this axis: case
 * one writes two titles that differ only in case, because the SHIPPED rule lowercases and trims,
 * and asserts that the axis reported those pages. Nothing here asserts that `"Transformer"` and
 * `"transformer"` are equal, or that any other pair is — an axis that normalizes nothing cannot
 * be pinned by a normalization it does not perform.
 *
 * WHY EVERY SILENT CASE ALSO STATES ITS POPULATION. "0 duplicates" over nothing and "0
 * duplicates" over three examined pages are different facts, and only one of them is a
 * measurement.
 */
import "../fixtures/file-mode.js";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { lint } from "../../packages/wiki/src/linter/index.js";
import type { HealthAxisReportV1 } from "../../packages/wiki/src/linter/health.js";
import type { LintSummary } from "../../packages/wiki/src/linter/types.js";
import { useLintTempRoot } from "../fixtures/lint-temp-root.js";

// The sanctioned lint fixture owns the temp root and removes it in afterEach.
const env = useLintTempRoot("duplicate-title-");

/** One page a case writes. `title` is written verbatim, quoted, so surrounding space survives. */
interface PageSeed {
  readonly directory: "concepts" | "queries";
  readonly slug: string;
  readonly title: string;
}

/**
 * One page's markdown: a quoted title in frontmatter, a heading, then a body long enough that
 * the empty-page rule stays quiet about every page in these cases.
 *
 * @param seed - The page to render.
 * @returns Its full markdown, frontmatter block included.
 */
function pageMarkdown(seed: PageSeed): string {
  return `---\ntitle: "${seed.title}"\nsummary: A page.\n---\n\n# A heading\n\n` +
    "A body long enough that the empty-page rule has nothing to report about it.\n";
}

/**
 * A project root holding exactly the pages a case names, linted through the public entry point.
 *
 * @param seeds - The pages to write.
 * @returns The summary `lint` produced over them.
 */
async function lintWiki(seeds: readonly PageSeed[]): Promise<LintSummary> {
  for (const seed of seeds) {
    const write = seed.directory === "concepts" ? env.writeConcept : env.writeQuery;
    await write(seed.slug, pageMarkdown(seed));
  }
  return await lint(env.dir);
}

/**
 * A8's single entry in the report, with a failure naming the axis when it is absent.
 *
 * @param summary - What `lint` returned.
 * @returns A8's report entry.
 */
function a8Of(summary: LintSummary): HealthAxisReportV1 {
  const entries = (summary.health?.axes ?? []).filter((entry) => entry.axis === "A8-duplicate-title");
  expect(entries, "A8 must appear exactly once").toHaveLength(1);
  const [entry] = entries;
  if (entry === undefined) throw new Error("A8 is missing from the report");
  return entry;
}

/**
 * The report-relative path of every page the shipped `duplicate-concept` rule reported.
 *
 * Read from the same public summary the axis rides in, so the comparison below is between two
 * views of ONE run rather than between the axis and a fixture's author.
 *
 * @param summary - What `lint` returned.
 * @returns For example `concepts/transformer`, one per finding.
 */
function reportedByTheRule(summary: LintSummary): string[] {
  return summary.results
    .filter((finding) => finding.rule === "duplicate-concept")
    .map((finding) => `${path.basename(path.dirname(finding.file))}/${path.basename(finding.file, ".md")}`)
    .sort();
}

describe("A8 measures the duplicate-concept findings", () => {
  it("reports the pages the shipped rule collided, over a non-empty population", async () => {
    const summary = await lintWiki([
      { directory: "concepts", slug: "transformer", title: "Transformer" },
      { directory: "queries", slug: "transformer-notes", title: "transformer" },
      { directory: "concepts", slug: "graph", title: "Graph" },
    ]);

    const entry = a8Of(summary);

    // (i) a verbatim collision is reported, and the population is a real denominator.
    expect(entry.state).toBe("measured");
    expect(entry.count).toBeGreaterThanOrEqual(1);
    expect(entry.population).toBeGreaterThan(0);
    // (iii) the count can never exceed the population it was measured against (S5a).
    expect(entry.count).toBeLessThanOrEqual(entry.population);
    // (iv) the items name exactly the pages the rule reported — not the page that only shares
    // the corpus, and not a page invented from a title comparison of the axis's own.
    expect([...entry.items.map((item) => item.id)].sort()).toEqual(reportedByTheRule(summary));
    expect(entry.items.map((item) => item.id).sort())
      .toEqual(["concepts/transformer", "queries/transformer-notes"]);
  });

  it("reports nothing, over the same non-empty population, when every title is distinct", async () => {
    const summary = await lintWiki([
      { directory: "concepts", slug: "alpha", title: "Alpha" },
      { directory: "queries", slug: "beta-notes", title: "Beta" },
      { directory: "concepts", slug: "graph", title: "Graph" },
    ]);

    const entry = a8Of(summary);

    expect(entry.state).toBe("measured");
    expect(entry.count).toBe(0);
    // Not "0 of 0": three pages were examined and no two titles agree.
    expect(entry.population).toBe(3);
    expect(entry.items).toEqual([]);
    expect(reportedByTheRule(summary)).toEqual([]);
  });
});
