/**
 * @file test/linter/orphan-concept.test.ts
 * @description C1 orphan concept (`odd/tasks/wiki-maintenance-checks.md` S2, S5, S7, T2): a
 * concept page connected to no other concept page, as a deterministic rule PLUS the axis
 * measurement that gives its count a denominator.
 *
 * WHY A COUNT ALONE WOULD BE A LIE HERE. "0 orphans" over three concept pages is a different
 * fact from 0 over three hundred, so every case below asserts the population beside the
 * count — and the clean case asserts a NON-ZERO population, because silence over nothing is
 * not silence, it is an unmeasured axis.
 *
 * WHY THE CONNECTION IS BOTH DIRECTIONS, ONE CASE EACH. S2 defines a connection as an
 * outgoing wikilink to another concept OR an incoming one from another concept, so a check
 * that only walked outgoing links would call a whole hub's spokes orphans. Each direction
 * gets its own fixture with one genuine orphan left in it, so the silence each case asserts
 * is a measurement rather than an empty run.
 *
 * WHY AN UNRESOLVABLE TARGET IS NOT A CONNECTION. A page that links to a page nobody wrote
 * mentions a name, not a concept: counting it would let a typo hide an orphan, so a link
 * whose target resolves to no page in the population leaves the page orphaned.
 *
 * WHY A SELF-LINK IS NOT ONE EITHER. A page is not a neighbour of itself, so a target equal to
 * the page's own slug is dropped before the graph is built; without that guard a page that
 * only links to itself would look connected and disappear from the report while still
 * counting in the population — the exact shape the shared body below pins.
 *
 * WHY THE LINK NOTION IS NOT RESTATED HERE. The rule reads links exactly as
 * `checkBrokenWikilinks` does — `findMatchesInContent(content, WIKILINK_PATTERN)` plus the
 * shared `linkTargetSlug`/`pageSlugSet` (`packages/wiki/src/linter/link-resolution.ts`) — so
 * the two checks cannot disagree about what a link is (S7). Nothing in this suite
 * re-implements a resolution: the fixtures are pages, and the check is asked.
 *
 * WHY THE EMPTY CASE GOES THROUGH THE SUBSTRATE. `no-verificado` is `health.ts`'s judgement
 * over an empty population, never a zero this module invents. Registering A6 there is T5's
 * task, so the case carries the measurement through a registered single-direction axis to
 * observe the refusal itself; the invariant it fails is the same one, named by the report.
 */
import "../fixtures/file-mode.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ORPHAN_CONCEPT_AXIS_ID,
  ORPHAN_CONCEPT_RULE,
  checkOrphanConcepts,
  measureOrphanConcepts,
} from "../../packages/wiki/src/linter/orphan-concept.js";
import { readLintPages } from "../../packages/wiki/src/linter/rules-shared.js";
import { buildHealthReportV1 } from "../../packages/wiki/src/linter/health.js";
import type {
  HealthAxisMeasurementV1,
  HealthAxisReportV1,
} from "../../packages/wiki/src/linter/health.js";
import type { LintResult } from "../../packages/wiki/src/linter/types.js";
import { useLintTempRoot } from "../fixtures/lint-temp-root.js";

// The sanctioned lint fixture owns the temp root and removes it in afterEach, so no root can
// leak from this suite and the page-writing mechanics are not a second copy of them.
const env = useLintTempRoot("orphan-concept-");

/** One page a case writes, with the wikilink targets its body carries. */
interface PageSeed {
  /**
   * `concepts` is a page of this wiki; `queries` is a LEFTOVER FILE in the retired directory,
   * which the fixture must write straight to disk because the write sink refuses the category.
   */
  readonly directory: "concepts" | "queries";
  readonly slug: string;
  readonly links?: readonly string[];
}

/** One run's rule output beside the measurement built from it, as T5 will call them. */
interface Examined {
  readonly findings: readonly LintResult[];
  readonly measurement: HealthAxisMeasurementV1;
}

/**
 * A project root holding exactly the pages a case names.
 *
 * The ROOT and its removal belong to the shared lint fixture
 * (`test/fixtures/lint-temp-root.ts`); what this suite owns is the page SHAPE — a title that
 * matches its slug, a summary, and one `See [[target]].` sentence per declared link, which
 * is what the rules read.
 *
 * @param pages - The pages to write.
 * @returns The root the rule is called with.
 */
async function wiki(pages: readonly PageSeed[]): Promise<string> {
  for (const page of pages) {
    // A `queries` SEED IS A LEFTOVER FILE, NOT A PAGE. `concepts` is this wiki's only page
    // category (`odd/tasks/wiki-concepts-only.md`, S2), so the sanctioned fixture refuses to
    // write one. This is what a project compiled BEFORE the removal holds: the bytes are on
    // disk under `wiki/queries/`, and no axis reads them.
    if (page.directory === "queries") {
      const leftover = path.join(env.dir, "wiki", "queries");
      await mkdir(leftover, { recursive: true });
      await writeFile(path.join(leftover, `${page.slug}.md`), pageMarkdown(page), "utf8");
      continue;
    }
    await env.writeConcept(page.slug, pageMarkdown(page));
  }
  return env.dir;
}

/** One page's markdown: frontmatter, a heading, then one link sentence per target. */
function pageMarkdown(page: PageSeed): string {
  const links = (page.links ?? []).map((target) => `See [[${target}]].`).join("\n");
  return `---\ntitle: ${page.slug}\nsummary: A page.\n---\n\n# ${page.slug}\n\n${links}\n`;
}

/**
 * Run the rule and the measurement over one root, exactly as an integrated run would.
 *
 * @param root - The project root a case wrote.
 * @returns The rule's findings and the measurement over the same pages.
 */
async function examine(root: string): Promise<Examined> {
  const pages = await readLintPages(root);
  const findings = await checkOrphanConcepts(root);
  return { findings, measurement: measureOrphanConcepts(pages, findings) };
}

/** The pages a measurement named, as report ids. */
function orphanIds(measurement: HealthAxisMeasurementV1): string[] {
  return measurement.items.map((item) => item.id);
}

/**
 * Assert one run's measurement: the population it examined and the pages it left orphaned.
 *
 * COUNT IS DERIVED FROM THE IDS rather than passed beside them. The substrate's invariant is
 * that a positive count must name its findings, so deriving it here asserts that
 * relationship once instead of restating a number in every case, where a copy-paste could
 * leave it stale and still green.
 *
 * @param measurement - The measurement built from this run's findings.
 * @param expected - The population examined and the pages reported as orphans.
 */
function expectOrphans(
  measurement: HealthAxisMeasurementV1,
  expected: { readonly population: number; readonly orphans: readonly string[] },
): void {
  expect({ count: measurement.count, population: measurement.population })
    .toEqual({ count: expected.orphans.length, population: expected.population });
  expect(orphanIds(measurement)).toEqual(expected.orphans);
}

/**
 * The report entry the substrate produces for one measurement.
 *
 * A4 carries it only because A6 is not in `HEALTH_AXIS_IDS` yet — registering it is T5, and
 * `health.ts` is outside T2's edit surface. The refusal is not id-dependent: the measurement
 * below reaches the same empty-population invariant, and the only line T5 changes is which
 * axis key carries it.
 *
 * @param measurement - A measurement this suite's rule and axis produced.
 * @returns The entry the substrate rendered for it.
 */
function substrateEntry(measurement: HealthAxisMeasurementV1): HealthAxisReportV1 {
  const report = buildHealthReportV1({
    hasRecordedSources: true,
    measured: { "A4-broken-wikilink": measurement },
  });
  const entry = report.axes.find((axis) => axis.axis === "A4-broken-wikilink");
  if (entry === undefined) throw new Error("the report dropped A4");
  return entry;
}

describe("C1 orphan concept: the finding, bisected", () => {
  it("reports the orphan with its severity, rule id and the whole population", async () => {
    const root = await wiki([
      { directory: "concepts", slug: "alpha" },
      { directory: "concepts", slug: "beta", links: ["Gamma"] },
      { directory: "concepts", slug: "gamma", links: ["Beta"] },
    ]);

    const { findings, measurement } = await examine(root);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.rule).toBe("orphan-concept");
    expect(ORPHAN_CONCEPT_RULE).toBe("orphan-concept");
    expect(ORPHAN_CONCEPT_AXIS_ID).toBe("A6-orphan-concept");
    // info, per S2: a maintenance observation, never something the lint gate fails on.
    expect(findings[0]?.severity).toBe("info");
    expect(findings[0]?.file.endsWith(path.join("concepts", "alpha.md"))).toBe(true);
    // The denominator is every concept page examined — 1 of 3, not 1 of 1.
    expectOrphans(measurement, { population: 3, orphans: ["concepts/alpha"] });
    expect(measurement.items[0]?.detail).toContain("wiki/concepts/alpha.md");
    expect(measurement.populationLabel).toContain("concept pages");
  });

  it("reports silence over the same non-zero population when every concept is linked", async () => {
    const root = await wiki([
      { directory: "concepts", slug: "alpha", links: ["Beta"] },
      { directory: "concepts", slug: "beta", links: ["Gamma"] },
      { directory: "concepts", slug: "gamma", links: ["Alpha"] },
    ]);

    const { findings, measurement } = await examine(root);

    expect(findings).toEqual([]);
    // Not "0 of 0": three concept pages were examined and each one is connected.
    expectOrphans(measurement, { population: 3, orphans: [] });
  });
});

describe("C1 orphan concept: either direction is a connection", () => {
  it("does not report a concept that is only linked FROM another concept page", async () => {
    const root = await wiki([
      { directory: "concepts", slug: "hub", links: ["Spoke One", "Spoke Two"] },
      { directory: "concepts", slug: "spoke-one" },
      { directory: "concepts", slug: "spoke-two" },
      { directory: "concepts", slug: "loner" },
    ]);

    const { measurement } = await examine(root);

    // One real orphan in the fixture, so the spokes' silence is a measurement.
    expectOrphans(measurement, { population: 4, orphans: ["concepts/loner"] });
    // Nothing links FROM a spoke; the incoming link is what keeps it off the list.
    expect(orphanIds(measurement)).not.toContain("concepts/spoke-one");
  });

  it("does not report a concept that only links OUT to another concept page", async () => {
    const root = await wiki([
      { directory: "concepts", slug: "alpha", links: ["Beta"] },
      { directory: "concepts", slug: "beta", links: ["Gamma"] },
      { directory: "concepts", slug: "gamma", links: ["Beta"] },
      { directory: "concepts", slug: "delta" },
    ]);

    const { measurement } = await examine(root);

    expectOrphans(measurement, { population: 4, orphans: ["concepts/delta"] });
    // No page names alpha; its OUTGOING link is what keeps it off the list.
    expect(orphanIds(measurement)).not.toContain("concepts/alpha");
  });
});

describe("C1 orphan concept: what it refuses to call a connection", () => {
  // Two ways a link names nobody else, sharing ONE body: a page nobody wrote, and the page
  // itself. They differ only in the target, and they are the only cases in the suite where
  // the population is one page, so a copy per target would be the same assertion twice.
  it.each([
    // A name nobody wrote is not a page: counting it would let a typo hide an orphan.
    { reason: "names a page that does not exist", link: "Ghost Concept" },
    // A page is not a neighbour of itself, and it still counts in the population examined.
    { reason: "points at the page itself", link: "Alpha" },
  ])("still reports the concept whose only link $reason", async ({ link }) => {
    const root = await wiki([{ directory: "concepts", slug: "alpha", links: [link] }]);

    const { findings, measurement } = await examine(root);

    // One concept examined, one orphan: neither an unwritten name nor the page's own name
    // is a connection, and the page stays inside the population it was examined in.
    expectOrphans(measurement, { population: 1, orphans: ["concepts/alpha"] });
    expect(findings.map((finding) => finding.rule)).toEqual(["orphan-concept"]);
  });

  it("reports an unknown, not a clean zero, when there is no concept page to examine", async () => {
    const root = await wiki([{ directory: "queries", slug: "gamma", links: ["Alpha"] }]);

    const { measurement } = await examine(root);

    // A leftover file in the retired wiki/queries directory is not a page of this wiki
    // (`concepts` is its only page category), so this run examined nothing.
    expectOrphans(measurement, { population: 0, orphans: [] });
    // The state is the substrate's: it refuses a count over nothing, and says why.
    const entry = substrateEntry(measurement);
    expect(entry.state).toBe("no-verificado");
    expect(entry.count).toBe(0);
    expect(entry.population).toBe(0);
    expect(entry.populationLabel).toBeUndefined();
    expect(entry.reason).toMatch(/population is 0/);
  });
});
