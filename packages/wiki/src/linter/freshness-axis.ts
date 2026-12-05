/**
 * @file src/linter/freshness-axis.ts
 * @description A2 freshness as an AXIS (`odd/tasks/wiki-health-lint.md` T5, S3 A2,
 * S5, S1): the page compiled from content its source no longer has, reported with the
 * population it was measured against and the pages named.
 *
 * THIS FILE MEASURES NOTHING NEW, AND THAT IS THE POINT. Freshness detection already
 * exists — `checkStalePages` (`packages/wiki/src/linter/rules.ts:157`) delegates to
 * {@link computeFreshness}, whose comparison is `currentHash !== recordedHash`
 * (`packages/wiki/src/freshness/index.ts:55`) — so what was missing was not a check but a
 * VIEW of it: a numerator beside its denominator, and the pages named instead of only
 * counted. Every verdict below comes from that same {@link computeFreshness} call, over the
 * SAME `FreshnessSnapshot` object the rule consumed in the same run (built once in
 * `collectGroupsInScope`). A second comparison written here would be a second truth about
 * the same pages, and two answers for one run is the defect this repository already fixed
 * once for `env`.
 *
 * WHAT "COMPARED" MEANS, AND WHY IT IS NOT "EVERY CONCEPT PAGE". A page is in the
 * population when the snapshot actually judged it against a source: at least one recorded
 * source names it as its own output, and at least one of those sources still exists, so
 * there is a current hash to compare with the recorded one. Everything else is a
 * DIFFERENT FACT, and the label names each case:
 *
 *  - a page nothing produced (hand-authored, or migrated without frontmatter) was never
 *    compared, so counting it would report an authored page as stale-or-fresh at random;
 *  - a page whose every source was deleted is `orphaned`, which the existing rule reports
 *    under its own rule id and message — A2 is "stale but real", A3 "does not exist", and
 *    a dropped source is neither;
 *  - a leftover file in the retired `wiki/queries` directory is not a page of this wiki
 *    (S2), so it is outside every axis (S1): no axis counts it and the existing rules do
 *    not read it.
 *
 * WHY BOTH NUMBERS COME FROM THE SAME CALL. `population` counts the pages whose status is
 * `fresh` or `stale` — exactly the pages the hash comparison judged — and `count` counts
 * the subset that came out `stale`. Deriving the denominator from a second pass over
 * `wiki.pages` would let the two numbers describe different page sets the first time
 * either changed.
 *
 * REPORT ONLY. Nothing here reads a file, writes a page or corrects a source: the snapshot
 * is passed in already built, and this module formats what it says (S2).
 */

import path from "node:path";
import { parseFrontmatter } from "../utils/markdown.js";
import { computeFreshness } from "../freshness/index.js";
import type { FreshnessSnapshot } from "../freshness/types.js";
import type { LintPage } from "./corpus.js";
import type { PageDirectory } from "../export/types.js";
import type { HealthAxisMeasurementV1 } from "./health.js";

/**
 * Exactly what this axis's population counts, in words — including every exclusion.
 *
 * IT NAMES THE COMPARISON, not the intuition. "Concept pages" would leave a reader unable
 * to see why an authored page, an orphaned one, or a leftover file outside `wiki/concepts`
 * is outside the denominator, and "0 of 300" over two different page sets wears the same
 * digits.
 */
const FRESHNESS_POPULATION_LABEL =
  "concept pages this run compared against the sources that produced them: pages under " +
  "wiki/concepts that at least one recorded source of this Stack names in its compile " +
  "state, where at least one of those sources still exists and its recorded and current " +
  "content hashes were compared (a page nothing produced and a page whose every source " +
  "was deleted are outside this denominator; concept pages are every page of this wiki, " +
  "so a leftover file in the retired wiki/queries directory is not a page and is compared " +
  "nowhere — the existing rules do not read it either)";

/** One page the comparison judged, and what it came out as. */
interface JudgedPage {
  readonly slug: string;
  readonly status: string;
}

/**
 * The wiki directory a page belongs to, derived EXACTLY as `checkStalePages` derives it.
 *
 * Deliberately not a second notion of "which directory is this": the rule decides with this
 * expression (`packages/wiki/src/linter/rules.ts:170`), and a page the rule calls a concept
 * page must be a page this axis measures, or the two would disagree about the population
 * while agreeing about the defect.
 *
 * @param page - One page the run may inspect.
 * @returns `"concepts"` for a page of this wiki, `undefined` for a leftover file in a
 *   directory that is no longer a page category.
 */
function pageDirectoryOf(page: LintPage): PageDirectory | undefined {
  // THE COMPARISON SURVIVES THE CATEGORY'S REMOVAL ON PURPOSE. `concepts` is the only page
  // category (`odd/tasks/wiki-concepts-only.md`, S2), yet a `wiki-wide` run walks every
  // directory under `wiki/`, so a project compiled before the removal can still present a
  // `wiki/queries/*.md` file. Such a file is not a page of this wiki: it enters neither the
  // count nor the population, exactly as it did when that directory was still a category.
  return path.basename(path.dirname(page.filePath)) === "queries" ? undefined : "concepts";
}

/**
 * Judge one concept page against the snapshot, the way the rule judges it.
 *
 * `orphaned: true` frontmatter is not special-cased here: `computeFreshness` already
 * answers `orphaned` for it, which is what leaves it out of the population — the same page
 * the rule hands to `checkOrphanedPages` instead of reporting it stale.
 *
 * @param page - One page under `wiki/concepts`.
 * @param snapshot - The run's freshness snapshot, shared with the rule.
 * @returns The page's slug and the freshness status of the comparison.
 */
function judgePage(page: LintPage, snapshot: FreshnessSnapshot): JudgedPage {
  const slug = path.basename(page.filePath, ".md");
  const { meta } = parseFrontmatter(page.content);
  const { freshnessStatus } = computeFreshness(
    { slug, pageDirectory: "concepts", frontmatter: meta },
    snapshot,
  );
  return { slug, status: freshnessStatus };
}

/**
 * Measure A2 for this run: the stale concept pages, over the pages actually compared.
 *
 * A measurement is returned even when the population is empty, and it is passed through
 * UNTOUCHED for the same reason A1's directions are: `buildHealthReportV1` refuses "a count
 * over nothing" as `no-verificado`, and that judgement belongs in one place. Returning
 * `undefined` here instead would report the axis as having no check at all, which would be
 * false — the check ran and found nothing it could compare.
 *
 * @param snapshot - The run's freshness snapshot, the same object the stale rule consumed.
 * @param pages - Every page this run may inspect.
 * @returns A2's measurement, findings named, with the population it was measured against.
 */
export function measureFreshness(
  snapshot: FreshnessSnapshot,
  pages: readonly LintPage[],
): HealthAxisMeasurementV1 {
  const compared = pages
    .filter((page) => pageDirectoryOf(page) === "concepts")
    .map((page) => judgePage(page, snapshot))
    // `fresh` and `stale` are the only answers the HASH COMPARISON gives; `orphaned`,
    // `unverified` and `unowned` mean the page was never compared, so none belongs in
    // either number — `unowned` being "no owner recorded", not "never owned".
    .filter((judged) => judged.status === "fresh" || judged.status === "stale");
  const items = compared
    .filter((judged) => judged.status === "stale")
    .map(({ slug }) => ({ id: `concepts/${slug}`, detail: `wiki/concepts/${slug}.md` }));
  return {
    count: items.length,
    population: compared.length,
    populationLabel: FRESHNESS_POPULATION_LABEL,
    items,
  };
}
