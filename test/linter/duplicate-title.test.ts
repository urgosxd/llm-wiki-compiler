/**
 * @file test/linter/duplicate-title.test.ts
 * @description C3 duplicate title (`odd/tasks/wiki-maintenance-checks.md` S4, S5, S5a, S6, S8;
 * task T4): two pages whose titles are equal after normalization, as a deterministic rule plus
 * the axis measurement that gives its count a denominator.
 *
 * WHY EXACT EQUALITY AFTER ONE NORMALIZER, AND NOTHING WIDER. S4 defines the check as titles
 * equal after normalization and defers the semantic half — two articles explaining the same
 * concept — to a unit with a declared threshold. So the only case that reports here is
 * case-and-whitespace; a title that differs by a whole word is a DIFFERENT title, and the last
 * case pins that silence.
 *
 * WHY EVERY SILENT CASE ALSO STATES ITS POPULATION. "No finding" over nothing and "no finding"
 * over three examined pages are different facts, and only one of them is a measurement. Each
 * silent case therefore asserts the population it was examined in.
 *
 * WHY THE EMPTY-TITLE CASE ASSERTS A NUMBER RATHER THAN SILENCE. A whitespace-only title
 * normalizes to the empty string, and two such titles are "equal" — so a comparison without a
 * guard reports every un-titled pair in the corpus as a duplicate. The case therefore asserts
 * that the population itself excludes them: silence alone would also hold for a check that
 * examined nothing.
 *
 * WHY THE CROSS-DIRECTORY CASE EXISTS. The schema has no unique constraint on title
 * (`schema.sql:106` puts the primary key on `(stack_id, page_directory, slug)`), so the same
 * title in two directories is representable, and a check scoped per directory would never see
 * it. The case writes one concept page and one query page with the same normalized title and
 * expects both reported.
 */
import "../fixtures/file-mode.js";
import { describe, expect, it } from "vitest";
import {
  DUPLICATE_TITLE_AXIS_ID,
  DUPLICATE_TITLE_RULE,
  checkDuplicateTitles,
  measureDuplicateTitles,
} from "../../packages/wiki/src/linter/duplicate-title.js";
import { readLintPages } from "../../packages/wiki/src/linter/rules-shared.js";
import { normalizeForMatching } from "../../packages/wiki/src/linter/page-identity.js";
import type { HealthAxisMeasurementV1 } from "../../packages/wiki/src/linter/health.js";
import type { LintResult } from "../../packages/wiki/src/linter/types.js";
import { useLintTempRoot } from "../fixtures/lint-temp-root.js";

// The sanctioned lint fixture owns the temp root and removes it in afterEach.
const env = useLintTempRoot("duplicate-title-");

/**
 * The matcher clause every finding of this rule states, verbatim (S6).
 *
 * Written as the literal the message must carry, not imported from the module: an expectation
 * derived from the constant under test would follow the constant wherever it moved, and a
 * matcher clause that no longer says what ran is the finding lying about what produced it.
 */
const MATCHER =
  "(matcher: normalize=lowercase+trim+collapse, exact equality, " +
  "page directory not part of the comparison)";

/** One page a case writes. `title` is written verbatim, quoted, so surrounding space survives. */
interface PageSeed {
  readonly directory: "concepts" | "queries";
  readonly slug: string;
  readonly title: string;
}

/**
 * One page's markdown: a quoted title in frontmatter, a heading, then a body.
 *
 * THE TITLE IS QUOTED because an unquoted YAML scalar loses its surrounding whitespace, and
 * the whitespace is exactly what case one and the empty-title guard are about.
 *
 * @param seed - The page to render.
 * @returns Its full markdown, frontmatter block included.
 */
function pageMarkdown(seed: PageSeed): string {
  return `---\ntitle: "${seed.title}"\nsummary: A page.\n---\n\n# A heading\n\nA body.\n`;
}

/**
 * A project root holding exactly the pages a case names.
 *
 * The ROOT and its removal belong to the shared lint fixture
 * (`test/fixtures/lint-temp-root.ts`); this suite owns only the page shape.
 *
 * @param seeds - The pages to write.
 * @returns The root the rule is called with.
 */
async function wiki(seeds: readonly PageSeed[]): Promise<string> {
  for (const seed of seeds) {
    const write = seed.directory === "concepts" ? env.writeConcept : env.writeQuery;
    await write(seed.slug, pageMarkdown(seed));
  }
  return env.dir;
}

/** One run's rule output beside the measurement built from it, as T5 will call them. */
interface Examined {
  readonly findings: readonly LintResult[];
  readonly measurement: HealthAxisMeasurementV1;
}

/**
 * Run the rule and the measurement over one root, exactly as an integrated run would.
 *
 * @param root - The project root a case wrote.
 * @returns The rule's findings and the measurement over the same pages.
 */
async function examine(root: string): Promise<Examined> {
  const pages = await readLintPages(root);
  const findings = await checkDuplicateTitles(root);
  return { findings, measurement: measureDuplicateTitles(pages, findings) };
}

/**
 * Assert one run's population, its count, and that the count is the items it named.
 *
 * THE ITEMS LINK IS ASSERTED HERE, once, rather than left to case five: `count` is derived from
 * `items` in the measurement, so a case that expected a count the items do not support would
 * otherwise pass on the digits alone. Every case therefore pins both facts at once.
 *
 * @param measurement - The measurement built from this run's findings.
 * @param expected - The population examined and the finding's count.
 */
function expectMeasured(
  measurement: HealthAxisMeasurementV1,
  expected: { readonly population: number; readonly count: number },
): void {
  expect(measurement.population).toBe(expected.population);
  expect(measurement.count).toBe(expected.count);
  expect(measurement.items).toHaveLength(expected.count);
}

describe("C3 duplicate title: the finding, bisected", () => {
  it("reports a case-and-whitespace collision with its population", async () => {
    const root = await wiki([
      { directory: "concepts", slug: "transformer", title: "Transformer" },
      { directory: "concepts", slug: "transformer-two", title: "  transformer  " },
    ]);

    const { findings, measurement } = await examine(root);

    // One finding PER PAGE, not per pair: both pages carry the title.
    expect(findings).toHaveLength(2);
    expect(DUPLICATE_TITLE_RULE).toBe("duplicate-title");
    expect(DUPLICATE_TITLE_AXIS_ID).toBe("A8-duplicate-title");
    expect(findings.map((finding) => finding.rule)).toEqual(["duplicate-title", "duplicate-title"]);
    // warning, per S4: exact duplication is a defect claim, not an observation.
    expect(findings.map((finding) => finding.severity)).toEqual(["warning", "warning"]);
    // The whole message is pinned: S6 makes the matcher parameters part of the finding.
    expect(findings[0]?.message).toBe(
      `Title "transformer" is shared by 2 pages after normalization ${MATCHER}.`,
    );
    expect(findings[1]?.message).toBe(findings[0]?.message);
    // 2 of 2 pages examined, each reported.
    expectMeasured(measurement, { count: 2, population: 2 });
  });
});

describe("C3 duplicate title: a distinct corpus is silent over its population", () => {
  it("reports nothing when every title is distinct", async () => {
    const root = await wiki([
      { directory: "concepts", slug: "alpha", title: "Alpha" },
      { directory: "concepts", slug: "beta", title: "Beta" },
      { directory: "concepts", slug: "gamma", title: "Gamma" },
    ]);

    const { findings, measurement } = await examine(root);

    expect(findings).toEqual([]);
    // Not "0 of 0": three pages were examined and no two titles agree.
    expectMeasured(measurement, { count: 0, population: 3 });
  });
});

describe("C3 duplicate title: an empty normalized title is not a candidate", () => {
  it("never compares whitespace-only titles and leaves them out of the population", async () => {
    expect(normalizeForMatching("   ")).toBe("");

    const root = await wiki([
      { directory: "concepts", slug: "blank-one", title: "   " },
      { directory: "concepts", slug: "blank-two", title: " \t " },
      { directory: "concepts", slug: "graph", title: "Graph" },
    ]);

    const { findings, measurement } = await examine(root);

    // Two whitespace-only titles normalize to the same empty string; reporting them as
    // duplicates of each other is the trap, and the answer is that neither is a candidate.
    expect(findings).toEqual([]);
    // Three pages were read and only one has a title to compare: 0 of 1, not 0 of 3.
    expectMeasured(measurement, { count: 0, population: 1 });
  });
});

describe("C3 duplicate title: the comparison crosses page directories", () => {
  it("reports a collision between a concept page and a query page", async () => {
    const root = await wiki([
      { directory: "concepts", slug: "transformer", title: "Transformer" },
      { directory: "queries", slug: "transformer-notes", title: "transformer" },
    ]);

    const { findings, measurement } = await examine(root);

    expect(findings).toHaveLength(2);
    expect(findings.some((finding) => finding.file.includes("queries"))).toBe(true);
    expect(findings.some((finding) => finding.file.includes("concepts"))).toBe(true);
    expectMeasured(measurement, { count: 2, population: 2 });
    // The label states that both directories were counted, because the digits cannot.
    expect(measurement.populationLabel).toContain("concept pages");
    expect(measurement.populationLabel).toContain("query pages");
    expect(measurement.populationLabel).toContain("not empty");
  });
});

describe("C3 duplicate title: one finding per page of a group", () => {
  it("reports three findings for one shared title, each naming the other two", async () => {
    const root = await wiki([
      { directory: "concepts", slug: "attention", title: "Attention" },
      { directory: "concepts", slug: "attention-two", title: "attention" },
      { directory: "queries", slug: "attention-three", title: "Attention " },
    ]);

    const { findings, measurement } = await examine(root);

    expect(findings).toHaveLength(3);
    // ONE wording, and the group size it states is the group's, not the page's.
    const expected = `Title "attention" is shared by 3 pages after normalization ${MATCHER}.`;
    expect(findings.map((finding) => finding.message)).toEqual([expected, expected, expected]);
    expectMeasured(measurement, { count: 3, population: 3 });
    // count <= population by construction, never the other way round (S5a).
    expect(measurement.count).toBeLessThanOrEqual(measurement.population);
    // Each item names the OTHER pages of its group, in one deterministic order.
    const item = measurement.items.find((entry) => entry.id === "concepts/attention");
    expect(item?.detail).toBe(
      `wiki/concepts/attention.md — ${expected} Other pages sharing this title: ` +
        "wiki/concepts/attention-two.md, wiki/queries/attention-three.md.",
    );
  });
});

describe("C3 duplicate title: exact equality is the whole matcher", () => {
  it("does not report titles that differ by more than case and whitespace", async () => {
    const root = await wiki([
      { directory: "concepts", slug: "attention", title: "Attention" },
      { directory: "concepts", slug: "attention-mechanism", title: "Attention Mechanism" },
    ]);

    const { findings, measurement } = await examine(root);

    expect(findings).toEqual([]);
    // Two pages examined, so this silence is a measurement and not an empty run.
    expectMeasured(measurement, { count: 0, population: 2 });
  });
});
