/**
 * @file test/linter/links-axis.test.ts
 * @description A4 broken wikilink as an AXIS (S3 A4, S5, S1 of
 * `odd/tasks/wiki-health-lint.md`, T6): the link whose target page does not exist in
 * this Stack, reported with the population it was measured against and the target named
 * VERBATIM.
 *
 * WHY THE POPULATION IS LINKS AND NOT PAGES. A page with three dangling links is three
 * unresolved occurrences, and "0 of 3000 links" is a different fact from "0 of 3 pages".
 * So the denominator is every wikilink the run examined in concept pages, and the
 * numerator is the subset of those that resolved to nothing.
 *
 * WHY THIS SUITE REUSES THE RULE INSTEAD OF RE-DERIVING IT. Detection already exists
 * (`checkBrokenWikilinks`, `packages/wiki/src/linter/rules.ts:89`); what was missing is
 * the axis VIEW. The findings come from that rule, unchanged, and the total is counted
 * with the same extractor it uses (`findMatchesInContent`,
 * `packages/wiki/src/linter/rules-shared.ts:32`), so a second parser cannot answer
 * differently. One case below pins the agreement as a measurement rather than a comment.
 *
 * WHY THE TARGET IS VERBATIM. A link into a category that was deliberately removed must
 * be visible AS THAT TARGET, not normalised into a slug a reader cannot grep for. S3 also
 * forbids resolving intent: nothing here shops for a near match, follows a redirect or
 * rewrites a page — a finding is a name.
 *
 * WHY EVERY DEFECT IS BISECTED. An axis that only ever reports is as useless as one that
 * never reports, so each defect has a clean counterpart over a NON-EMPTY population:
 * `0` of 2 is a measurement, `0` of 0 is not.
 */
import "../fixtures/file-mode.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lint } from "../../packages/wiki/src/linter/index.js";
import { measureBrokenWikilinks } from "../../packages/wiki/src/linter/links-axis.js";
import type { LintPage } from "../../packages/wiki/src/linter/corpus.js";
import type { LintResult, LintSummary } from "../../packages/wiki/src/linter/types.js";
import type { HealthAxisReportV1 } from "../../packages/wiki/src/linter/health.js";
import { tempRootTracker } from "../temp-roots.js";

const tracker = tempRootTracker();
afterEach(() => tracker.cleanup());

/** One page a case writes, with the wikilink targets its body carries. */
interface PageSeed {
  readonly directory: "concepts" | "queries";
  readonly slug: string;
  readonly links?: readonly string[];
}

/**
 * A project root holding exactly the pages a case names.
 *
 * Every page carries a summary and a body long enough to clear the quality rules, so a
 * case reports ITS OWN defect instead of a page the linter would complain about anyway.
 *
 * @param pages - The pages to write.
 * @returns The root `lint()` is called with.
 */
async function wiki(pages: readonly PageSeed[]): Promise<string> {
  const root = await tracker.create("links-axis-");
  for (const page of pages) {
    const directory = path.join(root, "wiki", page.directory);
    await mkdir(directory, { recursive: true });
    const links = (page.links ?? []).map((target) => `See [[${target}]].`).join("\n");
    await writeFile(
      path.join(directory, `${page.slug}.md`),
      `---\ntitle: ${page.slug}\nsummary: A page.\n---\n\n` +
        `# ${page.slug}\n\nA body long enough to clear the empty-page check.\n\n${links}\n`,
      "utf8",
    );
  }
  return root;
}

/** The health block, or a failure saying the report never carried one. */
function healthOf(summary: LintSummary): NonNullable<LintSummary["health"]> {
  if (summary.health === undefined) throw new Error("lint() returned no health block");
  return summary.health;
}

/**
 * The A4 axis of one lint run.
 *
 * @param summary - What `lint()` returned.
 * @returns A4's single report entry.
 */
function a4Of(summary: LintSummary): HealthAxisReportV1 {
  const axis = healthOf(summary).axes.find((entry) => entry.axis === "A4-broken-wikilink");
  if (axis === undefined) throw new Error("the report dropped A4");
  return axis;
}

/**
 * Assert A4 measured, over the links it examined, with a label naming that population.
 *
 * @param entry - A4's report.
 * @param count - Unresolved links expected.
 * @param population - Links expected in the denominator.
 */
function expectA4Measured(entry: HealthAxisReportV1, count: number, population: number): void {
  expect({ state: entry.state, count: entry.count, population: entry.population })
    .toEqual({ state: "measured", count, population });
  for (const phrase of ["wikilinks", "concept pages", "examined"]) {
    expect(entry.populationLabel).toContain(phrase);
  }
  // One direction, so none is invented for it.
  expect(entry.direction).toBeUndefined();
}

/**
 * The `broken-wikilink` findings the existing rule reported under one directory.
 *
 * @param summary - What `lint()` returned.
 * @param directory - The directory a finding's path must name.
 * @returns The rule's findings in that directory.
 */
function brokenFindings(summary: LintSummary, directory: "concepts" | "queries"): LintResult[] {
  return summary.results.filter(
    (result) =>
      result.rule === "broken-wikilink" && result.file.includes(`${directory}${path.sep}`),
  );
}

describe("A4 broken wikilink: the defect, bisected", () => {
  it("counts the dangling link, names its target verbatim and measures it against both links", async () => {
    const root = await wiki([
      { directory: "concepts", slug: "alpha", links: ["Beta", "Ghost Page"] },
      // The resolving target: a page that exists, so the fixture is not dangling everywhere.
      { directory: "concepts", slug: "beta" },
    ]);

    const a4 = a4Of(await lint(root));

    // TWO links examined in concept pages, ONE of them unresolved. Not "1 of 0 pages".
    expectA4Measured(a4, 1, 2);
    expect(a4.items).toHaveLength(1);
    expect(a4.items[0]?.id).toBe("concepts/alpha");
    // Verbatim, as written in the page: a space survives, and nothing slugifies it.
    expect(a4.items[0]?.detail).toContain('"Ghost Page"');
    expect(a4.items[0]?.detail).not.toContain("ghost-page");
    expect(a4.items[0]?.detail).toContain("wiki/concepts/alpha.md");
  });

  it("reports a clean zero over the links it examined when every target resolves", async () => {
    const root = await wiki([
      { directory: "concepts", slug: "alpha", links: ["Beta", "Gamma"] },
      { directory: "concepts", slug: "beta" },
      { directory: "concepts", slug: "gamma" },
    ]);

    const a4 = a4Of(await lint(root));

    // Not "0 of 0": two links were examined and both resolved.
    expectA4Measured(a4, 0, 2);
    expect(a4.items).toEqual([]);
  });

  it("keeps a removed category as the exact target a reader can grep for", async () => {
    const root = await wiki([
      {
        directory: "concepts",
        slug: "alpha",
        links: ["Beta", "categories/Removed Category|that old shelf"],
      },
      { directory: "concepts", slug: "beta" },
    ]);

    const a4 = a4Of(await lint(root));

    expectA4Measured(a4, 1, 2);
    // The target string exactly as written, alias and all — no slug, no prefix, no cut.
    expect(a4.items[0]?.detail).toContain('"categories/Removed Category|that old shelf"');
  });
});

describe("A4 broken wikilink: one answer, not two", () => {
  it("agrees with the existing broken-wikilink rule on the same concept pages", async () => {
    const root = await wiki([
      { directory: "concepts", slug: "alpha", links: ["Beta", "Ghost One", "Ghost Two"] },
      { directory: "concepts", slug: "beta", links: ["Also Missing"] },
      // A query page the RULE still reports at generic scope, and the axis must not count.
      // Written to disk by `wiki()` — never through a sink, because `queries` is no longer
      // a page category, and a project compiled before the removal still holds the file.
      { directory: "queries", slug: "gamma", links: ["Missing Too"] },
    ]);

    const summary = await lint(root);
    const a4 = a4Of(summary);
    const conceptFindings = brokenFindings(summary, "concepts");
    const leftoverFindings = brokenFindings(summary, "queries");

    // Non-vacuous on the side that is MEASURED: the rule reported the concept links.
    expect(conceptFindings).toHaveLength(3);
    // THE LEFTOVER FILE CONTRIBUTES NO FINDING, asserted rather than assumed: `concepts` is
    // the only page category, so the generic rule corpus never reads `wiki/queries` — its
    // dangling link would have been reported if it did.
    expect(leftoverFindings).toHaveLength(0);
    // THE AGREEMENT: one numerator, taken two ways. Two numbers for one Stack would be
    // two truths, and the report could not say which one it meant.
    expect(a4.state).toBe("measured");
    expect(a4.count).toBe(conceptFindings.length);
    expect(a4.items).toHaveLength(conceptFindings.length);
    // Population is links, not findings: alpha's THREE links plus beta's one.
    expect(a4.population).toBe(4);
  });
});

describe("A4 broken wikilink: the view, measured without lint()", () => {
  /**
   * One page as the run hands it over: the path it was read from, and its markdown.
   *
   * No file is written: the axis is a VIEW over pages and findings, so calling it
   * directly is the only way to hand it a page no rule would ever have produced —
   * which is what a leftover file in the retired directory is.
   */
  function page(directory: string, slug: string, links: readonly string[]): LintPage {
    const filePath = path.join("wiki", directory, `${slug}.md`);
    const body = links.map((target) => `See [[${target}]].`).join("\n");
    return { filePath, content: `# ${slug}\n\n${body}\n` };
  }

  /** A `broken-wikilink` finding in the shape the rule renders it (`rules.ts:117`). */
  function broken(filePath: string, target: string): LintResult {
    return {
      rule: "broken-wikilink",
      severity: "error",
      file: filePath,
      line: 4,
      message: `Broken wikilink [[${target}]] — no matching page found`,
    };
  }

  it("counts one item per concept occurrence, excludes the leftover directory, and populates from links", () => {
    const alpha = page("concepts", "alpha", ["Beta", "Ghost One", "Ghost Two"]);
    // A concept page with NO link at all: it must contribute 0, not be skipped or refused.
    const beta = page("concepts", "beta", []);
    const leftover = page("queries", "gamma", ["Missing"]);

    const measurement = measureBrokenWikilinks(
      [alpha, beta, leftover],
      [
        broken(alpha.filePath, "Ghost One"),
        broken(alpha.filePath, "Ghost Two"),
        broken(leftover.filePath, "Missing"),
      ],
    );

    // The finding outside `concepts` is EXCLUDED, so two items, both alpha's.
    expect(measurement.items.map((item) => item.id)).toEqual(["concepts/alpha", "concepts/alpha"]);
    expect(measurement.count).toBe(2);
    // The count is derived from the items, never asserted independently.
    expect(measurement.count).toBe(measurement.items.length);
    // Population is LINKS: alpha's three, beta's zero, and nothing from the leftover file.
    expect(measurement.population).toBe(3);
    expect(measurement.populationLabel).toContain("concept pages");
    // The leftover file's finding names no item, and its target appears nowhere: the
    // population LABEL may describe the retired directory, the measurement may not carry it.
    expect(JSON.stringify(measurement.items)).not.toContain("queries");
    expect(JSON.stringify(measurement.items)).not.toContain("Missing");
  });
});

describe("A4 broken wikilink: what it refuses to guess", () => {
  it("reports an unknown, not a clean zero, when no concept page carries a link", async () => {
    const root = await wiki([{ directory: "concepts", slug: "alpha" }]);

    const a4 = a4Of(await lint(root));

    // "No link was examined" is UNKNOWN link health, never "no link is broken".
    expect(a4.state).toBe("no-verificado");
    expect(a4.count).toBe(0);
    expect(a4.population).toBe(0);
    expect(a4.items).toEqual([]);
    expect(a4.populationLabel).toBeUndefined();
    // Refused by the substrate's own empty-population invariant, not special-cased here.
    expect(a4.reason).toMatch(/population is 0/);
  });

  it("counts concept pages only: a dangling query link enters neither count nor population", async () => {
    const root = await wiki([
      { directory: "concepts", slug: "alpha", links: ["Beta"] },
      { directory: "concepts", slug: "beta" },
      { directory: "queries", slug: "gamma", links: ["Missing Too"] },
    ]);

    const summary = await lint(root);
    const a4 = a4Of(summary);

    // The leftover file in the removed directory contributes NO finding, asserted rather
    // than assumed: the link it carries is dangling, and the generic rule corpus would
    // report it if it still read `wiki/queries`. It is outside the wiki now, not unseen.
    expect(brokenFindings(summary, "queries")).toHaveLength(0);
    expect(summary.results.some((result) => result.file.includes(`queries${path.sep}`))).toBe(false);
    // ONE link examined in concept pages (alpha's, which resolves); the leftover's is out.
    expectA4Measured(a4, 0, 1);
    expect(JSON.stringify(a4)).not.toContain("queries/");
  });
});
