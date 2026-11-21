/**
 * @file test/linter/maintenance-axes-report.test.ts
 * @description The three maintenance checks as AXES OF THE ORDINARY LINT REPORT
 * (`odd/tasks/wiki-maintenance-checks.md` S5, S6, S8; task T5a).
 *
 * WHY THIS CASE EXISTS AT ALL. Each of the three checks is already pinned on its own, against
 * its rule and its measurement called directly. What none of those suites can prove is that the
 * measurement REACHES A CALLER: an axis function that nothing dispatches is a check nobody runs,
 * and it would keep passing its own tests forever. So this case drives the public entry point
 * (`lint`) and reads the report a caller receives — never the measurement function, never
 * internal storage.
 *
 * WHY THE SILENT FIXTURE ALSO STATES ITS POPULATION. "0 orphans" over nothing and "0 orphans"
 * over two connected concept pages are different facts, and only one of them is a measurement.
 * A silence that came from an empty population would be the green-that-proves-nothing this
 * campaign exists to end, so the clean case asserts a NON-ZERO population beside every zero.
 *
 * WHY THE NUMBERS ARE EXACT. A wiring that dispatched the wrong measurement under the right id
 * would satisfy "measured, positive count" while reporting a denominator nobody checked. The
 * expected population and count of each axis are therefore written as numbers, derived from the
 * fixture below, not read back from the report.
 */
import "../fixtures/file-mode.js";
import { describe, expect, it } from "vitest";
import { lint } from "../../packages/wiki/src/linter/index.js";
import type { HealthAxisReportV1, HealthReportV1 } from "../../packages/wiki/src/linter/health.js";
import type { LintSummary } from "../../packages/wiki/src/linter/types.js";
import { useLintTempRoot } from "../fixtures/lint-temp-root.js";

// The sanctioned lint fixture owns the temp root and removes it in afterEach.
const env = useLintTempRoot("maintenance-axes-");

/**
 * The three axis ids this task wired, in the order the report documents them.
 *
 * Written as literals rather than imported from the checks: an expectation derived from the
 * constant under test follows it wherever it moves, and these three strings are the contract a
 * consumer reads out of the report.
 */
const MAINTENANCE_AXES = ["A6-orphan-concept", "A7-missing-link", "A8-duplicate-title"] as const;

/** One page a case writes. */
interface PageSeed {
  readonly slug: string;
  readonly title: string;
  readonly body: string;
}

/**
 * What a case expects one measured axis to say.
 *
 * `ids` is the exact set of findings, so a case that expected the right NUMBER of findings over
 * the wrong pages would not pass on the digits alone.
 */
interface ExpectedAxis {
  readonly count: number;
  readonly population: number;
  readonly ids: readonly string[];
}

/**
 * One page's markdown: frontmatter, a heading named after the page, then the body a case chose.
 *
 * The title is QUOTED so the frontmatter parse returns it verbatim, which is what the name
 * matching of A7 and the collision of A8 read.
 *
 * @param seed - The page to render.
 * @returns Its full markdown, frontmatter block included.
 */
function pageMarkdown(seed: PageSeed): string {
  return `---\ntitle: "${seed.title}"\nsummary: A page.\n---\n\n# ${seed.title}\n\n${seed.body}\n`;
}

/**
 * A project root holding exactly the pages a case names.
 *
 * @param seeds - The concept pages to write.
 * @returns The root `lint` is called with.
 */
async function wiki(seeds: readonly PageSeed[]): Promise<string> {
  for (const seed of seeds) await env.writeConcept(seed.slug, pageMarkdown(seed));
  return env.dir;
}

/** The health block, or a failure that says the report never carried one. */
function healthOf(summary: LintSummary): HealthReportV1 {
  if (summary.health === undefined) throw new Error("lint() returned no health block");
  return summary.health;
}

/**
 * The single report entry for one axis id, with a failure naming the axis when it is absent.
 *
 * One helper rather than the same three lines in every case: an axis that went missing has to
 * fail as a MISSING axis, and `undefined?.state` would quietly satisfy several assertions below
 * instead of failing them.
 *
 * @param health - The report's health block.
 * @param axis - The axis id the report must carry exactly once.
 * @returns That entry.
 */
function singleEntry(health: HealthReportV1, axis: string): HealthAxisReportV1 {
  const entries = health.axes.filter((entry) => entry.axis === axis);
  expect(entries, `${axis} must appear exactly once`).toHaveLength(1);
  const [entry] = entries;
  if (entry === undefined) throw new Error(`${axis} is missing from the report`);
  return entry;
}

/**
 * Assert one axis is present, measured, and carries exactly the findings and denominator expected.
 *
 * @param health - The report's health block.
 * @param axis - The axis id the report must carry.
 * @param expected - The count, population and finding ids the fixture produces.
 */
function expectMeasuredAxis(health: HealthReportV1, axis: string, expected: ExpectedAxis): void {
  const entry = singleEntry(health, axis);

  expect(entry.state).toBe("measured");
  expect(entry.count).toBe(expected.count);
  expect(entry.population).toBe(expected.population);
  // The denominator is real: a count over nothing would have been reported `no-verificado`.
  expect(entry.population).toBeGreaterThan(0);
  expect(entry.populationLabel?.trim()).not.toBe("");
  // The three checks carry no direction: one measurement, one denominator.
  expect(entry.direction).toBeUndefined();
  expect(entry.items.map((item) => item.id).sort()).toEqual([...expected.ids].sort());
}

/**
 * A corpus carrying all three conditions at once.
 *
 * - `alpha-subject` NAMES `beta-subject` in prose and links it nowhere (A7).
 * - `beta-subject` links back, so neither of the two is an orphan (A6).
 * - `twin-one` and `twin-two` are connected to nothing and carry the same title after
 *   normalization (A6 and A8).
 *
 * @returns The root of the written corpus.
 */
async function allThreeConditions(): Promise<string> {
  return await wiki([
    {
      slug: "alpha-subject",
      title: "Alpha Subject",
      body: "Alpha Subject covers the ground. Beta Subject is discussed here without a link.",
    },
    {
      slug: "beta-subject",
      title: "Beta Subject",
      body: "Beta Subject links back to [[alpha-subject]].",
    },
    { slug: "twin-one", title: "Twin Concept", body: "The first of two." },
    { slug: "twin-two", title: "Twin Concept", body: "The second of two." },
  ]);
}

/**
 * A corpus in which all three checks are SILENT while examining something.
 *
 * Two concept pages that link each other, under two distinct titles: no orphan, no unlinked
 * mention, no collision — and a non-empty population for every one of the three.
 *
 * @returns The root of the written corpus.
 */
async function cleanCorpus(): Promise<string> {
  return await wiki([
    {
      slug: "alpha-concept",
      title: "Alpha Concept",
      body: "Alpha Concept links to [[beta-concept]] and nothing else.",
    },
    {
      slug: "beta-concept",
      title: "Beta Concept",
      body: "Beta Concept links back to [[alpha-concept]] and nothing else.",
    },
  ]);
}

describe("the ordinary lint report carries the three maintenance axes", () => {
  it("reports each of them measured, with its findings and a non-empty population", async () => {
    const health = healthOf(await lint(await allThreeConditions()));

    // A6: the two unconnected pages, over every concept page in the corpus.
    expectMeasuredAxis(health, "A6-orphan-concept", {
      count: 2,
      population: 4,
      ids: ["concepts/twin-one", "concepts/twin-two"],
    });
    // A7: the three prose mentions that link nothing, over the pairs examined.
    expectMeasuredAxis(health, "A7-missing-link", {
      count: 3,
      population: 12,
      ids: ["concepts/alpha-subject", "concepts/twin-one", "concepts/twin-two"],
    });
    // A8: both halves of the collision, over every page with a comparable title.
    expectMeasuredAxis(health, "A8-duplicate-title", {
      count: 2,
      population: 4,
      ids: ["concepts/twin-one", "concepts/twin-two"],
    });
  });

  it("does not report a mention the page links", async () => {
    const health = healthOf(await lint(await allThreeConditions()));
    const missing = singleEntry(health, "A7-missing-link");

    // `beta-subject` links `[[alpha-subject]]`, so the name it writes is a link and not a
    // missing one. Without the link resolution this finding would exist and the count above
    // would be four.
    expect(missing.items.some((item) => item.detail.includes('"alpha subject"'))).toBe(false);
  });

  it("keeps a clean corpus silent without emptying any population", async () => {
    const health = healthOf(await lint(await cleanCorpus()));

    for (const axis of MAINTENANCE_AXES) {
      const entry = singleEntry(health, axis);
      expect(entry.state).toBe("measured");
      expect(entry.count).toBe(0);
      // NON-ZERO, and that is the whole point: silence measured over nothing is not a
      // measurement, and the substrate would have said `no-verificado` instead.
      expect(entry.population).toBe(2);
      expect(entry.items).toEqual([]);
    }
  });
});
