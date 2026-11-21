/**
 * @file test/linter/missing-link.test.ts
 * @description C2 missing link (`odd/tasks/wiki-maintenance-checks.md` S3, S3a, S6, S8; task
 * T3): a concept page that names ANOTHER existing concept without linking it, as a
 * deterministic rule plus the axis measurement that gives its count a denominator.
 *
 * WHY EVERY SILENT CASE ALSO ASSERTS ITS POPULATION. "No finding" over nothing and "no
 * finding" over four examined pages are different facts, and only one of them is a
 * measurement. Every case that expects silence therefore states the population it was
 * examined in, so silence can never be read as an empty run.
 *
 * WHY THE FALSE-POSITIVE CASE IS THE ONE THAT DECIDES THIS RULE. A lexical matcher over
 * concept names fires on everything unless it is fenced in: an acronym-length name would
 * report every page in the corpus, and a name that is a common word would report every page
 * that uses the word inside a longer one. S3 declares the two guards — a minimum normalized
 * name length and a whole-word boundary — and each guard gets its own case here, asserting
 * the ABSENCE of a finding over a non-zero population.
 *
 * WHY THE LINK NOTION IS NOT RESTATED HERE. The rule resolves links with the shared
 * `findMatchesInContent` + `WIKILINK_PATTERN` + `linkTargetSlug` that the shipped
 * broken-wikilink rule uses (S7), which is what makes `[[concepto|texto visible]]` count as a
 * link to `concepto`. The S3a case pins that consequence rather than the mechanism: it fails
 * the moment a raw capture is compared instead of the resolved slug.
 *
 * WHY THE FINDING MESSAGE IS PINNED VERBATIM. S6 requires every finding to carry what
 * produced it — the rule name on the finding, the matcher parameters in its message — so the
 * message is a contract, not decoration: both wordings this rule can produce (one occurrence,
 * several) are asserted as exact strings, and `MATCHER_SUFFIX` is written once.
 */
import "../fixtures/file-mode.js";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MISSING_LINK_AXIS_ID,
  MISSING_LINK_MIN_NAME_LENGTH,
  MISSING_LINK_RULE,
  checkMissingLinks,
  measureMissingLinks,
  searchableText,
} from "../../packages/wiki/src/linter/missing-link.js";
import { readLintPages } from "../../packages/wiki/src/linter/rules-shared.js";
import type { HealthAxisMeasurementV1 } from "../../packages/wiki/src/linter/health.js";
import type { LintResult } from "../../packages/wiki/src/linter/types.js";
import { useLintTempRoot } from "../fixtures/lint-temp-root.js";

// The sanctioned lint fixture owns the temp root and removes it in afterEach.
const env = useLintTempRoot("missing-link-");

/** The matcher parameters every finding of this rule states, verbatim (S3, S6). */
/**
 * The matcher parameters every finding of this rule states, verbatim (S3, S6).
 *
 * THE MINIMUM LENGTH IS INTERPOLATED, not restated. Written as a literal `4` beside code
 * that derives its length from `MISSING_LINK_MIN_NAME_LENGTH`, this expectation would keep
 * passing after the constant moved — and a message saying `4` while the matcher used `5` is
 * the finding lying about what produced it, which is what S6 forbids. Derived, a hard-coded
 * message plus a bumped constant goes red.
 */
const MATCHER_SUFFIX =
  "(matcher: normalize=lowercase+trim+collapse, " +
  `minLength=${MISSING_LINK_MIN_NAME_LENGTH}, whole-word, ` +
  "frontmatter and code fences excluded)";

/** One page a case writes. `body` is prose; the rest shapes its frontmatter. */
interface PageSeed {
  readonly slug: string;
  readonly title?: string;
  readonly body: string;
  readonly frontmatter?: string;
}

/**
 * One page's markdown: frontmatter, a heading, then the body.
 *
 * The heading repeats the title on purpose — it is the most ordinary page shape there is,
 * and it must not produce a finding, because a page never reports itself.
 *
 * @param seed - The page to render.
 * @returns Its full markdown, frontmatter block included.
 */
function markdown(seed: PageSeed): string {
  const title = seed.title ?? seed.slug;
  return `---\ntitle: ${title}\n${seed.frontmatter ?? ""}---\n\n# ${title}\n\n${seed.body}\n`;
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
 * (`test/fixtures/lint-temp-root.ts`); this suite owns only the page shape.
 *
 * @param seeds - The concept pages to write.
 * @returns The root the rule is called with.
 */
async function wiki(seeds: readonly PageSeed[]): Promise<string> {
  for (const seed of seeds) await env.writeConcept(seed.slug, markdown(seed));
  return env.dir;
}

/**
 * Run the rule and the measurement over one root, exactly as an integrated run would.
 *
 * @param root - The project root a case wrote.
 * @returns The rule's findings and the measurement over the same pages.
 */
async function examine(root: string): Promise<Examined> {
  const pages = await readLintPages(root);
  const findings = await checkMissingLinks(root);
  return { findings, measurement: measureMissingLinks(pages, findings) };
}

/**
 * Assert one run examined every page the fixture wrote and reported the given counts.
 *
 * @param measurement - The measurement built from this run's findings.
 * @param expected - The population examined and the finding's count.
 */
function expectMeasured(
  measurement: HealthAxisMeasurementV1,
  expected: { readonly population: number; readonly count: number },
): void {
  expect({ count: measurement.count, population: measurement.population }).toEqual(expected);
}

/**
 * Assert one fixture produces NO finding over the population it was examined in.
 *
 * Five cases in this suite expect silence, and the assertion they need is identical in each:
 * the absence of findings BESIDE a non-zero population. Written once, the population argument
 * is the only thing a case states, so a case cannot accidentally pin silence over nothing —
 * and the suite cannot grow five copies of one expectation that drift apart.
 *
 * @param seeds - The concept pages to write.
 * @param population - How many candidate pairs that fixture holds, not how many pages.
 */
async function expectSilentRun(seeds: readonly PageSeed[], population: number): Promise<void> {
  const { findings, measurement } = await examine(await wiki(seeds));
  expect(findings).toEqual([]);
  expectMeasured(measurement, { count: 0, population });
}

/** A concept page nothing in these fixtures links: the candidate every case names or avoids. */
const GRAPH: PageSeed = { slug: "graph", title: "Graph", body: "Nodes and edges." };

describe("C2 missing link: the finding, bisected", () => {
  it("reports an unlinked mention of another concept with its population", async () => {
    const root = await wiki([
      { slug: "self-attention", title: "Self Attention", body: "Attention is a mechanism." },
      { slug: "notes", body: "Self attention is the core idea." },
    ]);

    const { findings, measurement } = await examine(root);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.rule).toBe("missing-link");
    expect(MISSING_LINK_RULE).toBe("missing-link");
    expect(MISSING_LINK_AXIS_ID).toBe("A7-missing-link");
    // info, per S3: a lexical matcher cannot disambiguate homonyms, so a hit is an
    // observation rather than a defect claim.
    expect(findings[0]?.severity).toBe("info");
    expect(findings[0]?.file.endsWith(path.join("concepts", "notes.md"))).toBe(true);
    // The whole message is pinned: S6 makes the matcher parameters part of the finding.
    expect(findings[0]?.message).toBe(
      `Concept "self attention" is mentioned 1 time on this page without a link ${MATCHER_SUFFIX}.`,
    );
    // 1 of 2 candidate pairs examined (each of the two pages against the other concept),
    // not 1 of 1.
    expectMeasured(measurement, { count: 1, population: 2 });
    expect(measurement.items[0]?.detail).toContain("wiki/concepts/notes.md");
    expect(measurement.populationLabel).toContain("candidate pairs examined");
  });

  it("reports silence over the same non-zero population when every mention is linked", async () => {
    // Not "0 of 0": two concept pages were examined and the only concept named is linked.
    await expectSilentRun([
      { slug: "alpha-beta", title: "Alpha Beta", body: "A page." },
      { slug: "notes", body: "See [[Alpha Beta]] first. Alpha Beta again." },
    ], 2);
  });
});

describe("C2 missing link: the declared matcher refuses the known false positives", () => {
  it("never matches a normalized name shorter than the declared minimum length", async () => {
    // "ai" is two characters, so the acronym class is never matched at all (S3).
    expect(MISSING_LINK_MIN_NAME_LENGTH).toBe(4);
    // A non-zero population, so that silence is a measurement and not an empty run: four
    // pages, and the three that kept a long enough name are candidates for every other page
    // (3 pairs from "ai" plus 2 from each of the three notes pages = 9).
    await expectSilentRun([
      { slug: "ai", title: "AI", body: "The umbrella term." },
      { slug: "notes-one", body: "Our AI work matters." },
      { slug: "notes-two", body: "An AI pipeline, end to end." },
      { slug: "notes-three", body: "AI in production." },
    ], 9);
  });

  it("does not match a name that only occurs inside a longer word", async () => {
    // "graph" sits inside "paragraph", and a whole-word boundary is what refuses it.
    await expectSilentRun([GRAPH, { slug: "notes", body: "This paragraph covers structure." }], 2);
  });

  it("does not match an accented name that only occurs inside a longer word", async () => {
    // The boundary that matters is Unicode-aware: "áreas" inside "subáreas" is preceded by
    // "b", a letter. An ASCII `\b` reads "á" as a non-word character, so it would place the
    // boundary BETWEEN "b" and "á" and report this concept — the accented half of the
    // false-positive class the whole-word edge exists to refuse.
    await expectSilentRun([
      { slug: "areas", title: "Áreas", body: "Una rama del saber." },
      { slug: "notes", body: "El conocimiento de una subáreas del saber." },
    ], 2);
  });

  it("does not search the frontmatter block or a fenced code block", async () => {
    const seed: PageSeed = {
      slug: "notes",
      body: "Visible prose stays.\n\n```ts\nconst graph = 1;\n```",
      frontmatter: "related: graph\n",
    };

    // Both exclusions, asserted on the helper and on the rule's silence.
    expect(searchableText(markdown(seed))).toContain("Visible prose stays.");
    expect(searchableText(markdown(seed))).not.toContain("graph");
    await expectSilentRun([GRAPH, seed], 2);
  });
});

describe("C2 missing link: S3a, a linked concept is never a missing link", () => {
  it("does not report a concept the page links through a display half", async () => {
    // The raw capture is "concepto|texto visible"; only the resolved target "concepto"
    // matches the page, so an unsplit comparison here would report a missing link.
    await expectSilentRun([
      { slug: "concepto", title: "Concepto", body: "Un concepto." },
      { slug: "notes", body: "See [[concepto|texto visible]] for the idea." },
    ], 2);
  });
});

describe("C2 missing link: one finding per page and concept pair", () => {
  it("reports the pair once, carrying the occurrence count rather than one finding each", async () => {
    const root = await wiki([
      { slug: "self-attention", title: "Self Attention", body: "Attention is a mechanism." },
      {
        slug: "notes",
        body: "Self attention first. Self attention second. Self attention third.",
      },
    ]);

    const { findings } = await examine(root);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toBe(
      `Concept "self attention" is mentioned 3 times on this page without a link ` +
        `${MATCHER_SUFFIX}.`,
    );
  });

  it("reports nothing for a page that mentions only names no concept answers to", async () => {
    await expectSilentRun([
      GRAPH,
      { slug: "notes", body: "Bertrand Russell wrote about logic and vagueness." },
    ], 2);
  });
});

describe("C2 missing link: the exclusion helper is pure and covers every declared fence", () => {
  // One body, three fence shapes: each row changes only the fence, so the table is the
  // declared matcher's fence rule and not three unrelated cases (S3).
  it.each([
    { fence: "a backtick fence with a language tag", body: "```ts\nconst graph = 1;\n```" },
    { fence: "a tilde fence", body: "~~~\nconst graph = 1;\n~~~" },
    { fence: "a fence closed by a longer run", body: "```\nconst graph = 1;\n`````" },
  ])("does not search a mention inside $fence", ({ body }) => {
    expect(searchableText(markdown({ slug: "notes", body }))).not.toContain("graph");
  });

  it("does not resume searching when a fence is documented inside a fence", async () => {
    // The inner run is SHORTER than the one that opened, so it cannot close it, and the
    // outer close carries no info string: reading "```ts" as an end would reopen the prose
    // in the middle of the code and put "graph" in the searchable text.
    const seed: PageSeed = {
      slug: "notes",
      body: ["````markdown", "```ts", "const graph = 1;", "```", "````"].join("\n"),
    };

    expect(searchableText(markdown(seed))).not.toContain("graph");
    await expectSilentRun([GRAPH, seed], 2);
  });
});

describe("C2 missing link: count is a subset of its population by construction", () => {
  it("stays a real measurement when every page names the other two", async () => {
    // The case the invariant is for: three concept pages, each naming the other two. Six
    // (page, concept) pairs produce six findings, so a population counted in PAGES would be 3
    // against a count of 6 — and the substrate refuses `count > population`, rendering
    // `no-verificado` exactly when the axis found something (S5a). Counted in candidate pairs
    // examined, the denominator is 6.
    const root = await wiki([
      { slug: "alpha", title: "Alpha", body: "Beta and Gamma are related ideas." },
      { slug: "beta", title: "Beta", body: "Alpha and Gamma are related ideas." },
      { slug: "gamma", title: "Gamma", body: "Alpha and Beta are related ideas." },
    ]);

    const { findings, measurement } = await examine(root);

    expect(findings).toHaveLength(6);
    // 6 of 6 candidate pairs examined: three pages, each paired with the two other concepts.
    expectMeasured(measurement, { count: 6, population: 6 });
    expect(measurement.count).toBeLessThanOrEqual(measurement.population);
  });
});
