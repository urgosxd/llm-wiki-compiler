/**
 * @file src/linter/links-axis.ts
 * @description A4 broken wikilink as an AXIS (`odd/tasks/wiki-health-lint.md` T6, S3 A4,
 * S5, S1): a link whose target page does not exist in this Stack, reported with the
 * population it was measured against and the target named VERBATIM.
 *
 * THIS FILE MEASURES NOTHING NEW, AND THAT IS THE POINT. Detection already exists —
 * `checkBrokenWikilinks` (`packages/wiki/src/linter/rules.ts:89`, tier `deterministic`,
 * severity `error`) — so what was missing was not a check but a VIEW of it: a numerator
 * beside its denominator, and the targets named instead of only counted. The findings
 * come from that rule unchanged; nothing here decides whether a target resolves.
 *
 * AND THE DENOMINATOR COMES FROM THE RULE'S OWN EXTRACTOR. The rule walks a page's links
 * with `findMatchesInContent(page.content, WIKILINK_PATTERN)`
 * (`packages/wiki/src/linter/rules-shared.ts:32`), so the total below is counted with that
 * same helper, over the same pages, with the SAME PATTERN. A second link parser written
 * here would be a second answer to "how many links are there", and the two could disagree
 * without any test noticing — exactly the two-truths defect this report exists to remove.
 * So the pattern is not restated here: `packages/wiki/src/linter/rules.ts:58` exports it and
 * this file imports that one constant, which is why a change to what counts as a wikilink
 * cannot land on one side only.
 *
 * WHY THE POPULATION IS LINKS AND NOT PAGES. A page with three dangling links is three
 * unresolved occurrences, and "0 of 3000 links" is the fact a reader needs; "0 of 3
 * pages" would hide both the scale and the concentration.
 *
 * WHY THE TARGET IS READ BACK FROM THE FINDING. The rule's message embeds the target
 * exactly as the page wrote it (`Broken wikilink [[${captured}]] — no matching page
 * found`, `rules.ts:117`), so recovering it with the SAME extractor keeps the string
 * verbatim without a second idea of what a wikilink looks like: no slug, no normalisation,
 * no truncation. A link into a category that was deliberately removed stays visible as
 * that exact target, which is what S5 requires — and S3 forbids resolving intent, so
 * nothing here shops for a near match, follows a redirect or rewrites a page.
 *
 * REPORT ONLY. Nothing here reads a file, writes a page or repairs a link: the pages and
 * the findings are handed in already collected, and this module formats what they say
 * (S2).
 */

import path from "node:path";
import { findMatchesInContent } from "./rules-shared.js";
import { WIKILINK_PATTERN } from "./rules.js";
import type { LintPage } from "./corpus.js";
import type { PageDirectory } from "../export/types.js";
import type { LintResult } from "./types.js";
import type { HealthAxisMeasurementV1 } from "./health.js";

/** The rule id whose findings this axis reports, as `rules.ts:114` spells it. */
const BROKEN_WIKILINK_RULE = "broken-wikilink";

/**
 * Exactly what this axis's population counts, in words — including what is left out.
 *
 * IT NAMES THE UNIT, not the intuition. "Concept pages" would be a different denominator
 * wearing the same digits, and concept pages ARE every page of this wiki (S2): a leftover
 * file in the retired `wiki/queries` directory is not a page, so its links are counted
 * nowhere — and the existing rule does not read it either.
 */
const LINKS_POPULATION_LABEL =
  "wikilinks examined in concept pages: every [[target]] occurrence in the bodies of " +
  "pages under wiki/concepts, counted once per occurrence (a page with three links " +
  "contributes three; concept pages are every page of this wiki, so a leftover file in " +
  "the retired wiki/queries directory is not a page and its links are counted nowhere — " +
  "the existing rules do not read it either)";

/**
 * The wiki directory a page belongs to, derived EXACTLY as `checkStalePages` derives it.
 *
 * Deliberately not a second notion of "which directory is this": the rule decides with this
 * expression (`packages/wiki/src/linter/rules.ts:170`), so a page the rule calls a concept
 * page is a page this axis measures — otherwise the two would disagree about the population
 * while agreeing about the defect.
 *
 * @param filePath - A page's or a finding's path.
 * @returns `"concepts"` for a page of this wiki, `undefined` for a leftover file in a
 *   directory that is no longer a page category.
 */
function pageDirectoryOf(filePath: string): PageDirectory | undefined {
  // THE COMPARISON SURVIVES THE CATEGORY'S REMOVAL ON PURPOSE. `concepts` is the only page
  // category (`odd/tasks/wiki-concepts-only.md`, S2), yet a `wiki-wide` run walks every
  // directory under `wiki/`, so a project compiled before the removal can still present a
  // `wiki/queries/*.md` file — and a finding naming it. Such a file is not a page of this
  // wiki: it enters neither the count nor the population, exactly as it did when that
  // directory was still a category.
  return path.basename(path.dirname(filePath)) === "queries" ? undefined : "concepts";
}

/**
 * The target a broken-link finding names, verbatim, or `undefined` when its message
 * carries no bracketed link.
 *
 * Read with the same extractor the population uses, so the recovered string is the one the
 * page wrote. `undefined` is returned rather than a made-up placeholder: an item whose
 * target nobody could read must not claim one.
 *
 * @param message - The finding's own message, as the rule rendered it.
 * @returns The captured target text, exactly as the page wrote it.
 */
function targetOf(message: string): string | undefined {
  return findMatchesInContent(message, WIKILINK_PATTERN)[0]?.captured;
}

/**
 * How many wikilinks one page contributes to the denominator.
 *
 * @param page - One page this run examined.
 * @returns The number of link occurrences in its body, one per occurrence.
 */
function linksIn(page: LintPage): number {
  return findMatchesInContent(page.content, WIKILINK_PATTERN).length;
}

/**
 * A page's slug, from the path the run reports it under.
 *
 * @param filePath - The page's or finding's path.
 * @returns Its file stem, without the extension.
 */
function slugOf(filePath: string): string {
  return path.basename(filePath, ".md");
}

/**
 * One named finding: the page an unresolved link sits in, and the target it names.
 *
 * @param finding - The rule's `broken-wikilink` finding.
 * @returns The report item, with the target verbatim when its message carries one.
 */
function itemOf(finding: LintResult): { id: string; detail: string } {
  const slug = slugOf(finding.file);
  const line = finding.line === undefined ? "" : `:${finding.line}`;
  const target = targetOf(finding.message);
  const named = target === undefined ? "an unrecoverable target" : `"${target}"`;
  return {
    id: `concepts/${slug}`,
    detail: `wiki/concepts/${slug}.md${line} links to ${named}, ` +
      "which resolves to no page in this Stack",
  };
}

/**
 * Measure A4 for this run: the unresolved links, over every link the run examined.
 *
 * `count` is derived from `items`, so the substrate's "a positive count must name its
 * findings" invariant cannot be satisfied by accident, and both numbers describe the same
 * run: the findings came from the rule this run executed, and the population from the pages
 * that run inspected. One item per unresolved occurrence, so a page with three dangling
 * links appears three times rather than once with a number.
 *
 * An empty population (no concept page carries a link) is passed through UNTOUCHED:
 * `buildHealthReportV1` refuses "a count over nothing" as `no-verificado`, and that
 * judgement belongs in one place.
 *
 * @param pages - Every page this run examined.
 * @param findings - This run's findings, as the existing rules reported them.
 * @returns A4's measurement, unresolved targets named.
 */
export function measureBrokenWikilinks(
  pages: readonly LintPage[],
  findings: readonly LintResult[],
): HealthAxisMeasurementV1 {
  const conceptPages = pages.filter((page) => pageDirectoryOf(page.filePath) === "concepts");
  const items = findings
    .filter((finding) => finding.rule === BROKEN_WIKILINK_RULE)
    .filter((finding) => pageDirectoryOf(finding.file) === "concepts")
    .map(itemOf);
  return {
    count: items.length,
    population: conceptPages.reduce((total, page) => total + linksIn(page), 0),
    populationLabel: LINKS_POPULATION_LABEL,
    items,
  };
}
