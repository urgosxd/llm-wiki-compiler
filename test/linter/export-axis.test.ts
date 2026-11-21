/**
 * @file test/linter/export-axis.test.ts
 * @description A5 link-graph integrity as an AXIS (S9, S3 A5, S5, S1 of
 * `odd/tasks/wiki-health-lint.md`, T7): a derived view that disagrees with what it derives
 * from, reported over the population it was measured against and with the offending IRI
 * named VERBATIM.
 *
 * WHY THE DOCUMENT AND NOT THE PAGES. Every other axis asks a question about the store; A5
 * asks whether the ARTIFACT agrees with itself, and the artifact is what a JSON-LD consumer
 * receives. `packages/wiki/src/export/qualified-link-targets.test.ts:116-123` passes because
 * its fixture is clean, not because a real project is — a test that runs in CI is not a check
 * a user can run against their own export.
 *
 * WHY THE DOCUMENT IS BUILT BY THE REAL EXPORTER. The documents below are never written by
 * hand: `lint()` collects the export with `collectExportPages` and serialises it with
 * `buildJsonLd`, so every `@id` under test was minted by the code that mints it in
 * production. A hand-mangled fixture would prove nothing about the exporter.
 *
 * WHY EVERY CASE IS BISECTED. An axis that only ever reports is as useless as one that never
 * reports, so the defect has a clean counterpart over a NON-EMPTY population: `0` of 1 is a
 * measurement, `0` of 0 is not.
 *
 * WHY ONE DIRECTION IS `no-verificado` AND NOT A ZERO. A5 in S3 also names colliding node ids.
 * This repository's exporter cannot produce one — a node's `@id` is minted from
 * `<page_directory>/<slug>` and a page is keyed by `(stack_id, page_directory, slug)` — so the
 * direction states that it is unreachable instead of reporting a clean zero that would be a
 * green proving nothing. The sentence is pinned character for character below.
 */
import "../fixtures/file-mode.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lint } from "../../packages/wiki/src/linter/index.js";
import type { LintSummary } from "../../packages/wiki/src/linter/types.js";
import { DUPLICATE_NODE_ID_REASON } from "../../packages/wiki/src/linter/export-axis.js";
import type { HealthAxisReportV1 } from "../../packages/wiki/src/linter/health.js";
import { tempRootTracker } from "../temp-roots.js";

const tracker = tempRootTracker();
afterEach(() => tracker.cleanup());

/** The wiki directory a page is written under. */
type Directory = "concepts" | "queries";

/**
 * A throwaway project root, empty until a case writes its pages into it.
 *
 * @returns The root `lint()` is called with.
 */
async function emptyWiki(): Promise<string> {
  return await tracker.create("export-axis-");
}

/**
 * Write ONE page, in the shape the exporter keeps.
 *
 * A title and a summary are not decoration: the exporter drops an untitled page and the
 * deduplicated export drops an orphaned one, and a dropped page would silently empty the
 * population this suite is measuring. The body is long enough to clear the empty-page check so
 * a case reports ITS OWN defect.
 *
 * @param root - The project root.
 * @param directory - Which wiki directory the page belongs to.
 * @param slug - The page's filename stem.
 * @param links - Wikilink targets its body carries, in order.
 */
async function writePage(
  root: string,
  directory: Directory,
  slug: string,
  links: readonly string[] = [],
): Promise<void> {
  const dir = path.join(root, "wiki", directory);
  await mkdir(dir, { recursive: true });
  const paragraphs = [
    `# ${slug}`,
    "A body long enough to clear the empty-page check.",
    ...links.map((target) => `See [[${target}]].`),
  ];
  await writeFile(
    path.join(dir, `${slug}.md`),
    `---\ntitle: ${slug}\nsummary: A page.\n---\n\n${paragraphs.join("\n\n")}\n`,
    "utf8",
  );
}

/**
 * A5's report entries, in the order the report emitted them.
 *
 * @param summary - What `lint()` returned.
 * @returns A5's two entries: the measured direction, then the one that states its absence.
 */
function a5Entries(summary: LintSummary): [HealthAxisReportV1, HealthAxisReportV1] {
  const health = summary.health;
  if (health === undefined) throw new Error("lint() returned no health block");
  const entries = health.axes.filter((entry) => entry.axis === "A5-link-graph");
  if (entries.length !== 2) {
    throw new Error(`the report emitted ${entries.length} A5 entries, not two directions`);
  }
  return [entries[0] as HealthAxisReportV1, entries[1] as HealthAxisReportV1];
}

/**
 * Assert the entry measured over the references it examined, with a label naming them.
 *
 * @param entry - A5's measured entry.
 * @param count - Undeclared references expected.
 * @param population - References expected in the denominator.
 */
function expectMeasured(entry: HealthAxisReportV1, count: number, population: number): void {
  expect({ state: entry.state, count: entry.count, population: entry.population })
    .toEqual({ state: "measured", count, population });
  // The direction is stated, because the axis reports two entries and the id alone no
  // longer says which population the digits describe.
  expect(entry.direction).toBe("undeclared-iri");
  for (const phrase of ["IRIs", "export document", "concept pages", "mentions"]) {
    expect(entry.populationLabel).toContain(phrase);
  }
}

describe("A5 link-graph integrity: the defect, bisected", () => {
  it("reports a clean zero over the references it examined when every IRI is declared", async () => {
    const root = await emptyWiki();
    await writePage(root, "concepts", "alpha", ["beta"]);
    await writePage(root, "concepts", "beta");

    const [measured] = a5Entries(await lint(root));

    // Not "0 of 0": one reference was examined and its target is declared by this document.
    expectMeasured(measured, 0, 1);
    expect(measured.items).toEqual([]);
  });

  it("names the IRI the export references and does not declare, verbatim", async () => {
    const root = await emptyWiki();
    // One resolving link and one into nothing, so the case is bisected inside one page.
    await writePage(root, "concepts", "alpha", ["beta", "Ghost Page"]);
    await writePage(root, "concepts", "beta");

    const [measured] = a5Entries(await lint(root));

    expectMeasured(measured, 1, 2);
    expect(measured.items).toHaveLength(1);
    // The exact IRI the document mints for the missing target — the string a consumer would
    // follow into nothing, not a page name and not a paraphrase.
    expect(measured.items[0]?.id).toBe("urn:llmwiki:ghost-page");
    // It names who points at it, so the finding is actionable.
    expect(measured.items[0]?.detail).toContain("urn:llmwiki:concepts/alpha");
    expect(measured.items[0]?.detail).toContain("declared by no node in this export document");
  });
});

describe("A5 link-graph integrity: the direction this repository cannot produce", () => {
  it("states the duplicate-node-id direction is unreachable instead of reporting a zero", async () => {
    const root = await emptyWiki();
    await writePage(root, "concepts", "alpha", ["beta"]);
    await writePage(root, "concepts", "beta");

    const [measured, unavailable] = a5Entries(await lint(root));

    // The measured direction is not erased by the one beside it.
    expect(measured.state).toBe("measured");
    // Not "0 of 2": a clean zero over a state the exporter cannot reach would be a green
    // that proves nothing, so the direction says so in words instead.
    expect(unavailable.state).toBe("no-verificado");
    expect(unavailable.reason).toBe(DUPLICATE_NODE_ID_REASON);
    expect(unavailable.count).toBe(0);
    expect(unavailable.population).toBe(0);
    expect(unavailable.populationLabel).toBeUndefined();
    // The reason names the direction, the invariant that makes it unreachable, and what a
    // zero would have meant.
    for (const phrase of ["duplicate-node-id", "(page_directory, slug)", "green that proves nothing"]) {
      expect(unavailable.reason).toContain(phrase);
    }
  });
});

describe("A5 link-graph integrity: what it refuses to guess", () => {
  it("counts concept pages only: a leftover query file's undeclared mention enters neither number", async () => {
    const root = await emptyWiki();
    await writePage(root, "concepts", "alpha", ["beta"]);
    await writePage(root, "concepts", "beta");
    // A LEFTOVER FILE, written straight to disk — what a project compiled before the category
    // was removed still holds. Nothing reads it: the export collector walks `wiki/concepts`
    // only (`packages/wiki/src/wiki/collect.ts` `collectRawWikiPages`), so the document
    // declares no node for it, and the generic rule corpus walks `wiki/concepts` only
    // (`packages/wiki/src/linter/rules-shared.ts:116-117`), so its dangling `[[Ghost Page]]`
    // is reported by no rule either.
    await writePage(root, "queries", "gamma", ["Ghost Page"]);

    const summary = await lint(root);
    const [measured] = a5Entries(summary);

    // THE RULE IS SILENT FOR TWO REASONS, and both are asserted rather than assumed. The first
    // is a fact about this fixture: alpha's only link resolves to `beta`, so the concept side
    // has nothing to report — the zero below is not the rule being vacuous.
    expect(summary.results.filter((result) => result.rule === "broken-wikilink")).toHaveLength(0);
    // The second is the claim this case makes: the leftover file's DANGLING link produces no
    // finding, and the run names nothing under that directory at all. `concepts` is the only
    // page category, so `wiki/queries` is outside the wiki rather than unexamined.
    expect(summary.results.filter((result) => result.file.includes(`queries${path.sep}`)))
      .toHaveLength(0);
    // ONE reference examined, from the concept page; the leftover file's is out of both numbers.
    expectMeasured(measured, 0, 1);
    expect(JSON.stringify(measured)).not.toContain("urn:llmwiki:queries");
    expect(JSON.stringify(measured)).not.toContain("ghost-page");
  });

  it("reports an unknown, not a clean zero, when no concept page references anything", async () => {
    const root = await emptyWiki();
    await writePage(root, "concepts", "alpha");

    const [measured] = a5Entries(await lint(root));

    // "No reference was examined" is UNKNOWN link-graph health, never "no reference is broken".
    expect(measured.state).toBe("no-verificado");
    expect(measured.count).toBe(0);
    expect(measured.population).toBe(0);
    expect(measured.items).toEqual([]);
    expect(measured.populationLabel).toBeUndefined();
    // Refused by the substrate's own empty-population invariant, not special-cased here.
    expect(measured.reason).toMatch(/population is 0/);
  });
});
