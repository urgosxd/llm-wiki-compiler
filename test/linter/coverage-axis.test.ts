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

/**
 * The source identity the direction-2 fixtures record for a source that compiled to nothing.
 *
 * A different identity from {@link SOURCE_IDENTITY}: one source, one compile outcome, so a
 * case can tell the two directions' findings apart by name.
 */
const UNPRODUCED_SOURCE = "https://example.test/unproduced";

/** A source document that was recorded but NEVER compiled: no compile-state row at all. */
const NEVER_COMPILED_SOURCE = "https://example.test/never-compiled";

/** The source identity of a document whose only page is a QUERY page. */
const QUERY_ONLY_SOURCE = "https://example.test/query-only";

/**
 * A reference that resolves to NO document of this Stack — A3's defect.
 *
 * Deliberately long and path-shaped: the report has to name it exactly as stored, so a
 * truncation or a paraphrase anywhere in the detail fails the assertion below.
 */
const DANGLING_SOURCE =
  "https://example.test/absent/a-long/dotted/path/that/must/survive/intact/in/a3-detail.md";

/**
 * One source document a fixture records, and what its compile produced.
 *
 * `concepts: null` means the document was stored and never compiled — the state this
 * direction deliberately does not count.
 */
interface SourceFixture {
  readonly source: string;
  readonly title: string;
  readonly document: string;
  readonly concepts: readonly string[] | null;
}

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
 * `concepts` is the only accepted directory, and the parameter says so: the sink refuses
 * anything else (`page-write-sink.ts:91`) and `wiki.pages.page_directory` is CHECKed to
 * `'concepts'` (`packages/wiki/src/dimensions/wiki/schema.sql:78`). It used to accept
 * `"queries"` and fail at run time, which is how three cases in this suite kept seeding a
 * page category the wiki no longer has.
 *
 * @param stack - The Stack that owns the page.
 * @param directory - `concepts`, the wiki's only page category.
 * @param slug - The page's slug.
 */
async function seedPage(
  stack: ProbeStack,
  directory: "concepts",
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
async function recordSource(
  stack: ProbeStack,
  slug: string,
  source: string,
): Promise<void> {
  const { db, stackId } = stack.harness;
  await withTenant(db, stackId, async (tx) => {
    await tx.execute(sql`
      update wiki.pages set source_identity = ${source}
      where stack_id = ${stackId} and page_directory = 'concepts' and slug = ${slug}
    `);
  });
}

/**
 * Store the source documents a case needs, and the compile state of the ones that compiled.
 *
 * Through the production stores, in ONE state write: `writeWikiStateToRows` retires the
 * compile-state rows of every source it is not handed, so two separate writes would leave
 * only the last one's rows (and a never-compiled document would look compiled).
 *
 * @param stack - The Stack that owns the rows.
 * @param documents - The documents to store; `concepts: null` leaves one never compiled.
 */
async function recordSources(stack: ProbeStack, documents: readonly SourceFixture[]): Promise<void> {
  const { db, stackId } = stack.harness;
  for (const document of documents) await saveSourceDocument(db, stackId, document);
  const compiled = documents.filter((document) => document.concepts !== null);
  if (compiled.length === 0) return;
  await writeWikiStateToRows(db, stackId, {
    version: 1,
    indexHash: "coverage-axis",
    sources: Object.fromEntries(compiled.map((document) => [document.source, {
      hash: `${document.source}-hash`,
      concepts: [...(document.concepts ?? [])],
      compiledAt: "2024-01-01T00:00:00.000Z",
      source: document.source,
    }])),
  });
}

/**
 * Every A1 entry of one run, in report order: the PAGE-side direction first, then the
 * source-side one. Both are A1, and they are two facts over two different denominators.
 *
 * @param summary - What `lint()` returned.
 * @returns A1's entries.
 */
function a1Directions(summary: LintSummary): HealthAxisReportV1[] {
  return healthOf(summary).axes.filter((entry) => entry.axis === "A1-coverage");
}

/**
 * A1's SOURCE-side entry: a compiled source that produced no concept page.
 *
 * Index 1 because the ordering contract puts the page-side direction first.
 *
 * @param summary - What `lint()` returned.
 * @returns A1's source-side entry.
 */
function sourceSideOf(summary: LintSummary): HealthAxisReportV1 {
  const sourceSide = a1Directions(summary)[1];
  if (sourceSide === undefined) throw new Error("the report carried no A1 source-side direction");
  return sourceSide;
}

/**
 * The A3 axis of one lint run.
 *
 * A3 is a separate axis, not a direction of A1: it reports a reference that resolves to
 * nothing, which is a different defect from a page that records no source at all.
 *
 * @param summary - What `lint()` returned.
 * @returns A3's report.
 */
function a3Of(summary: LintSummary): HealthAxisReportV1 {
  const axis = healthOf(summary).axes.find((entry) => entry.axis === "A3-fake-source");
  if (axis === undefined) throw new Error("the report dropped A3");
  return axis;
}

/**
 * Assert A3 measured, over concept pages THAT NAME A SOURCE, with a label that says so.
 *
 * The exclusion is the half a reader cannot infer from the digits: a page naming no source
 * is outside this denominator by design, and that NULL belongs to A1's population — keeping
 * it here would report a deliberate NULL as a dangling reference.
 *
 * @param entry - A3's report.
 * @param count - References expected to resolve to nothing.
 * @param population - Pages naming a source, expected in the denominator.
 */
function expectA3Measured(entry: HealthAxisReportV1, count: number, population: number): void {
  expectStandsMeasured(entry, count, population);
  expect(entry.populationLabel).toMatch(/concept pages/);
  expect(entry.populationLabel).toMatch(/name a source/);
  expect(entry.populationLabel).toMatch(/not counted here/);
  expect(entry.populationLabel).toMatch(/A1/);
}

/**
 * Assert an axis entry reports the count and population a case seeded, as a measurement.
 *
 * The half every measured entry shares: a state, a numerator and its denominator. What the
 * population CONTAINS is per axis, and belongs to the caller.
 *
 * @param entry - The axis entry under test.
 * @param count - Findings expected.
 * @param population - Entries expected in the denominator.
 */
function expectStandsMeasured(entry: HealthAxisReportV1, count: number, population: number): void {
  expect(entry.state).toBe("measured");
  expect(entry.count).toBe(count);
  expect(entry.population).toBe(population);
}

/**
 * Seed one concept page that NAMES a source, plus the recorded document it resolves against.
 *
 * The document half is not decoration: A3 is unmeasurable on a Stack with no recorded source
 * rows, so a fixture that skipped it would exercise the no-recorded-sources path instead of
 * the reference-resolution one.
 *
 * @param stack - The Stack that owns the rows.
 * @param slug - The concept page's slug.
 * @param source - The identity the page records.
 */
async function seedNamedSourcePage(
  stack: ProbeStack,
  slug: string,
  source: string,
): Promise<void> {
  await seedPage(stack, "concepts", slug);
  await recordSource(stack, slug, source);
  await saveSourceDocument(stack.harness.db, stack.harness.stackId, SOURCE_DOCUMENT);
}

/**
 * Assert A1's source-side direction measured, with a label that says what it counted AND
 * what it left out.
 *
 * The label is pinned by the words the ruling requires: the population is compiled source
 * documents, and a source with no compile-state row was never compiled — a different fact
 * from compiling to nothing, and not counted here.
 *
 * @param entry - A1's source-side entry.
 * @param count - Sources expected to have produced no concept page.
 * @param population - Compiled sources expected in the denominator.
 */
function expectSourceSideMeasured(entry: HealthAxisReportV1, count: number, population: number): void {
  expectStandsMeasured(entry, count, population);
  expect(entry.direction).toMatch(/produced no concept page/);
  expect(entry.populationLabel).toMatch(/compiled source documents/);
  expect(entry.populationLabel).toMatch(/compile-state row/);
  expect(entry.populationLabel).toMatch(/never compiled/);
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
  await recordSources(stack, [{ ...SOURCE_DOCUMENT, concepts }]);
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

describe("A1 coverage, direction 2: the defect, bisected", () => {
  it("names a compiled source that produced no concept page, and leaves a never-compiled one out", async () => {
    const { stack, root } = await requireStack();
    await recordSources(stack, [
      { source: UNPRODUCED_SOURCE, title: "Unproduced", document: "---\ntitle: Unproduced\n---\n\nno pages from this.\n", concepts: [] },
      { source: NEVER_COMPILED_SOURCE, title: "Never compiled", document: "---\ntitle: Never\n---\n\nstill just a source.\n", concepts: null },
    ]);

    const sourceSide = sourceSideOf(await lint(root, stack.env()));

    // Population ONE, not two: a source no compile state mentions was never compiled,
    // and that is a different fact from compiling to nothing.
    expectSourceSideMeasured(sourceSide, 1, 1);
    expect(sourceSide.items).toEqual([{ id: UNPRODUCED_SOURCE, detail: "unproduced.md" }]);
    expect(JSON.stringify(sourceSide.items)).not.toContain(NEVER_COMPILED_SOURCE);
  });

  it("reports a clean zero over the compiled sources when each one produced a concept page", async () => {
    const { stack, root } = await requireStack();
    await seedPage(stack, "concepts", "alpha");
    await recordCompileState(stack, ["alpha"]);

    const sourceSide = sourceSideOf(await lint(root, stack.env()));

    // Not "0 of 0": there was a compiled source to find nothing wrong with.
    expectSourceSideMeasured(sourceSide, 0, 1);
    expect(sourceSide.items).toEqual([]);
  });
});

describe("A1 coverage, direction 2: what it refuses to guess", () => {
  it("reports an unknown, not a clean zero, when nothing has a compile-state row", async () => {
    const { stack, root } = await requireStack();
    // A recorded source EXISTS, so this is measured over something: it simply produced
    // no compile outcome at all.
    await recordSources(stack, [
      { source: NEVER_COMPILED_SOURCE, title: "Never compiled", document: "---\ntitle: Never\n---\n\nstill just a source.\n", concepts: null },
    ]);

    const sourceSide = sourceSideOf(await lint(root, stack.env()));

    // "Nothing was ever compiled" is UNKNOWN, never "every compiled source produced a
    // page", and the refusal comes from the substrate's own empty-population invariant.
    expect(sourceSide.state).toBe("no-verificado");
    expect(sourceSide.population).toBe(0);
    expect(sourceSide.count).toBe(0);
    expect(sourceSide.items).toEqual([]);
    expect(sourceSide.populationLabel).toBeUndefined();
    expect(sourceSide.direction).toBeUndefined();
    expect(sourceSide.reason).toMatch(/population is 0/);
  });

  it("reports a source whose compile claim resolved to no concept page as producing none", async () => {
    const { stack, root } = await requireStack();
    // THE SECOND CATEGORY IS GONE FROM THIS FIXTURE, and what replaced the `queries` seed is
    // the fact that seed stood for: a non-empty `concept_slugs` array that lands on no concept
    // page. `queries` cannot be seeded at all now — the sink refuses the directory and
    // `wiki.pages.page_directory` is CHECKed to `'concepts'` — so `beta` names a page that
    // does not exist, which is the other route this SQL takes to the same verdict.
    await recordSources(stack, [
      { source: QUERY_ONLY_SOURCE, title: "Beta", document: "---\ntitle: Beta\n---\n\nonly a compile claim, no page.\n", concepts: ["beta"] },
    ]);

    const summary = await lint(root, stack.env());
    const sourceSide = sourceSideOf(summary);

    // This direction counts SOURCES, so a slug backing no concept page produced no concept
    // page: the source is named as producing none.
    expectSourceSideMeasured(sourceSide, 1, 1);
    expect(sourceSide.items).toEqual([{ id: QUERY_ONLY_SOURCE, detail: "beta.md" }]);
    expect(JSON.stringify(a1Directions(summary))).not.toContain("queries/");
  });
});

describe("A3 fake source: the defect, bisected", () => {
  it("names the page and the reference exactly as stored, unresolvable", async () => {
    const { stack, root } = await requireStack();
    await seedNamedSourcePage(stack, "dangling", DANGLING_SOURCE);

    const a3 = a3Of(await lint(root, stack.env()));

    expectA3Measured(a3, 1, 1);
    const [item] = a3.items;
    expect(item?.id).toBe("concepts/dangling");
    // The reference VERBATIM, untruncated: a reader must be able to grep for it.
    expect(item?.detail).toContain(DANGLING_SOURCE);
    // And the page it belongs to, so the finding is actionable on its own.
    expect(item?.detail).toContain("dangling.md");
  });

  it("reports a clean zero over a population of one when the reference resolves", async () => {
    const { stack, root } = await requireStack();
    await seedNamedSourcePage(stack, "resolved", SOURCE_IDENTITY);

    const a3 = a3Of(await lint(root, stack.env()));

    // Not "0 of 0": there was a page naming a source to check.
    expectA3Measured(a3, 0, 1);
    expect(a3.items).toEqual([]);
  });
});

describe("A3 fake source: what it refuses to guess", () => {
  it("reports an unknown, not a clean zero, when no concept page names a source", async () => {
    const { stack, root } = await requireStack();
    // A page whose NULL source is DELIBERATE (authored): A1's population, never A3's,
    // because calling a page that names nothing a dangling reference is the false
    // positive S12 forbids.
    await seedPage(stack, "concepts", "authored");
    await saveSourceDocument(stack.harness.db, stack.harness.stackId, SOURCE_DOCUMENT);

    const a3 = a3Of(await lint(root, stack.env()));

    expect(a3.state).toBe("no-verificado");
    expect(a3.population).toBe(0);
    expect(a3.count).toBe(0);
    expect(a3.items).toEqual([]);
    expect(a3.populationLabel).toBeUndefined();
    // Refused by the substrate's own empty-population invariant, not special-cased here.
    expect(a3.reason).toMatch(/population is 0/);
  });

  // ONE CASE LEFT THIS SUITE WITH THE CATEGORY, and nothing repeats it: "a query page naming
  // a dead reference stays out" needed a `queries` ROW, and a second `page_directory` is now
  // unrepresentable — the sink refuses it (`page-write-sink.ts:91`, pinned by
  // `test/concepts-only-producers.test.ts` R4) and the CHECK refuses it
  // (`test/dimensions/wiki-concepts-only-migration.test.ts`). A3's exclusion is the schema's
  // guarantee rather than a filter this suite could still seed a counter-example for.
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

  it("counts concept pages only: a named slug with no page stays out", async () => {
    const { stack, root } = await requireStack();
    await seedPage(stack, "concepts", "compiled-without-source");
    // `ghost` is a slug nothing backs. The named `queries` page this case used to carry is
    // gone with the category — a second page category is unrepresentable now — so the half
    // that survives is the one the SQL actually tests: a compile state naming a slug that
    // resolves to no concept page is not a page of this axis.
    await recordCompileState(stack, ["compiled-without-source", "ghost"]);

    const a1 = a1Of(await lint(root, stack.env()));

    expectMeasured(a1, 1, 1);
    expect(a1.items.map((entry) => entry.id)).toEqual(["concepts/compiled-without-source"]);
    expect(JSON.stringify(a1.items)).not.toContain("queries/");
    expect(JSON.stringify(a1.items)).not.toContain("ghost");
  });
});
