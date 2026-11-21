/**
 * @file test/linter/maintenance-axes-parity-corpus.test.ts
 * @description A6 (orphan concept) and A7 (missing link) over the FROZEN PARITY CORPUS
 * (`test/fixtures/parity-corpus.ts`) — the corpus whose `info` count moved from 0 to 4 in
 * `test/parity/__golden__/sdk.lint.json` when T5a wired the maintenance checks in.
 *
 * WHY THIS CASE IS NOT THE REPORT SUITE AGAIN. `maintenance-axes-report.test.ts` pins that each
 * axis is DISPATCHED and measured, over a corpus written for that purpose. What nobody had asked
 * is whether the BASELINE the golden now carries is true: it records four orphan findings and an
 * A7 zero over 25 pairs, and a baseline accepted on the author's word is a baseline nobody
 * checked. So this case re-derives those facts from the corpus PAGES and asserts the report
 * agrees with them, which is the only evidence that makes the new frozen bytes defensible.
 *
 * WHY THE CORPUS IS BUILT INSTEAD OF READ OUT OF THE GOLDEN. A test that compared the report to
 * the golden would pass while both were wrong for the same reason. The builder is the shared
 * fixture the other parity suites use, and every expected number below is derived from the pages
 * it writes — never read back out of the report under test.
 *
 * WHY A7'S ZERO NEEDS ITS DENOMINATOR STATED. "No unlinked mention" over nothing and over 25
 * examined pairs are different facts, and only the second one is a measurement; the substrate
 * would have rendered an empty population `no-verificado` rather than a clean zero.
 *
 * WHAT THIS CASE DELIBERATELY LEAVES ALONE. It asserts nothing about an axis whose population is
 * 0 (`no-verificado` in the golden): what that refusal means is a separate unit, and borrowing it
 * here would tie this case's evidence to an unrelated measurement.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWiki } from "../../packages/wiki/src/index.js";
import { CONCEPTS_DIR } from "../../packages/wiki/src/utils/constants.js";
import type { HealthAxisReportV1, HealthReportV1 } from "../../packages/wiki/src/linter/health.js";
import { linkTargetSlug, pageSlug } from "../../packages/wiki/src/linter/link-resolution.js";
import { WIKILINK_PATTERN } from "../../packages/wiki/src/linter/rules.js";
import { findMatchesInContent, readLintPages } from "../../packages/wiki/src/linter/rules-shared.js";
import type { LintSummary } from "../../packages/wiki/src/linter/types.js";
import { useFileMode } from "../fixtures/file-mode.js";
import { buildParityCorpus } from "../fixtures/parity-corpus.js";

/**
 * Every surface read below comes off DISK — the corpus is files, and that is what the golden
 * freezes — so the file's mode is the named no-database mode, declared once here.
 */
useFileMode();

/** The four pages the frozen golden reports as orphans, in the order a caller reads them. */
const REPORTED_ORPHANS = [
  "concepts/Foo Bar",
  "concepts/empty-edge",
  "concepts/orphan",
  "concepts/研究",
] as const;

/** The directory name that makes a page a concept page rather than a query page. */
const CONCEPT_DIR_NAME = path.basename(CONCEPTS_DIR);

let root = "";

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "maintenance-parity-"));
  await buildParityCorpus(root);
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

/** One corpus page, as the shared lint reader hands it over. */
interface Page {
  readonly filePath: string;
  readonly content: string;
}

/** One concept-to-concept link: the page that writes it, what it names, and its raw capture. */
interface ConceptLink {
  readonly from: string;
  readonly to: string;
  readonly captured: string;
}

/**
 * The corpus's CONCEPT pages, which is the population every maintenance axis counts over.
 *
 * Read through the shared lint reader rather than a second directory walk: the axes read their
 * pages that way, so a page this case sees and a page the axis saw cannot differ.
 *
 * @returns Every concept page of the corpus, query pages excluded.
 */
async function conceptPages(): Promise<Page[]> {
  const pages = await readLintPages(root);
  return pages.filter((page) => path.basename(path.dirname(page.filePath)) === CONCEPT_DIR_NAME);
}

/**
 * The wikilinks one page's body carries, as raw captures.
 *
 * The SHIPPED pattern, not a second one: what counts as a wikilink is `WIKILINK_PATTERN`'s
 * question, and a local regex here could disagree with the rules this case is checking.
 *
 * @param page - The page whose body to scan.
 * @returns The captured target/display text of every wikilink, in reading order.
 */
function wikilinks(page: Page): string[] {
  return findMatchesInContent(page.content, WIKILINK_PATTERN).map((match) => match.captured);
}

/**
 * Every CONCEPT-TO-CONCEPT link in the corpus, resolved the way the rules resolve one.
 *
 * Concept-to-concept only, and that is the whole point: a link naming a page nobody wrote names
 * no concept, and a page is not its own neighbour, so neither can connect an orphan to anything.
 *
 * @param pages - The corpus's concept pages.
 * @returns Each such link, with its source page, resolved target slug and raw capture.
 */
function conceptToConceptLinks(pages: readonly Page[]): ConceptLink[] {
  const slugs = new Set(pages.map((page) => pageSlug(page.filePath)));
  return pages.flatMap((page) => {
    const from = pageSlug(page.filePath);
    return wikilinks(page)
      .map((captured) => ({ from, to: linkTargetSlug(captured), captured }))
      .filter((link) => link.to !== from && slugs.has(link.to));
  });
}

/** The corpus page a report id names, or a failure that says the id is not a page. */
function pageById(pages: readonly Page[], id: string): Page {
  const page = pages.find(
    (candidate) => `concepts/${path.basename(candidate.filePath, ".md")}` === id,
  );
  if (page === undefined) throw new Error(`${id} is not a page of the parity corpus`);
  return page;
}

/** The health block of one lint run over the corpus, through the public SDK surface. */
async function health(): Promise<HealthReportV1> {
  // The SDK facade declares `lint(): Promise<unknown>`; the shape is the linter's own summary.
  const summary = (await createWiki({ root }).lint()) as LintSummary;
  if (summary.health === undefined) throw new Error("lint() returned no health block");
  return summary.health;
}

/**
 * The single report entry for one axis, with a failure naming the axis when it is absent.
 *
 * An axis that went missing has to fail AS a missing axis: `undefined?.count` would quietly
 * satisfy some of the assertions below instead of failing them.
 *
 * @param report - The run's health block.
 * @param axis - The axis id the report must carry exactly once.
 * @returns That entry.
 */
function axisEntry(report: HealthReportV1, axis: string): HealthAxisReportV1 {
  const [only, ...rest] = report.axes.filter((entry) => entry.axis === axis);
  if (only === undefined || rest.length > 0) {
    throw new Error(`${axis} must appear exactly once in the report, it appeared ${1 + rest.length} times`);
  }
  return only;
}

describe("A6 over the frozen parity corpus", () => {
  it("reports the four pages that carry no wikilink and that nothing else links to", async () => {
    const pages = await conceptPages();
    const orphan = axisEntry(await health(), "A6-orphan-concept");

    expect(orphan.state).toBe("measured");
    expect(orphan.count).toBe(4);
    expect(orphan.items.map((item) => item.id).sort()).toEqual([...REPORTED_ORPHANS].sort());

    // Re-derived from the pages, never read back from the axis: each reported page carries no
    // wikilink AT ALL, so it links nothing and reaches no neighbour through its own body.
    for (const id of REPORTED_ORPHANS) {
      expect(wikilinks(pageById(pages, id)), `${id} must carry no wikilink`).toEqual([]);
    }

    // …and the corpus holds exactly ONE concept-to-concept link, so nothing reaches the four
    // from the other side either. Its raw capture is `Beta|the beta concept`: the display half
    // must not be read as part of the target, which is what makes this link resolve to beta.
    expect(conceptToConceptLinks(pages)).toEqual([
      { from: "alpha", to: "beta", captured: "Beta|the beta concept" },
    ]);
  });
});

describe("A7 over the frozen parity corpus", () => {
  it("measures zero findings over the candidate pairs the corpus actually puts before it", async () => {
    const missing = axisEntry(await health(), "A7-missing-link");

    expect(missing.state).toBe("measured");
    expect(missing.items).toEqual([]);
    expect(missing.count).toBe(0);
    // The denominator is the point: 25 pairs were examined, so this zero is a measurement over a
    // real population and not the `no-verificado` the substrate renders over an empty one.
    expect(missing.population).toBe(25);
    // A count of (page, concept) pairs is a subset of the pairs examined, by construction.
    expect(missing.count).toBeLessThanOrEqual(missing.population);
    expect(missing.populationLabel?.trim()).not.toBe("");
  });
});
