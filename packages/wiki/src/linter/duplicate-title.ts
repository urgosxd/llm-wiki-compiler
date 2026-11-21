/**
 * @file src/linter/duplicate-title.ts
 * @description A8 duplicate title as an AXIS over the findings of the shipped
 * `duplicate-concept` rule (`odd/tasks/wiki-maintenance-checks.md` S4, S5, S5a; task T4): the
 * duplicate findings this run already produced, counted against the pages whose title could be
 * compared at all.
 *
 * THIS FILE DETECTS NOTHING, AND IT COMPARES NO TITLES. That is the owner's ruling (L12),
 * verbatim: "delete C3's rule entirely. C3 becomes an axis over duplicate-concept's findings, the
 * same way A4 is an axis over checkBrokenWikilinks's. One detector, one severity, one set of
 * findings, one measurement." Detection already exists —
 * `checkDuplicateConcepts` (`packages/wiki/src/linter/rules.ts:193-224`, severity `error`) — and a
 * second detector beside it was the defect: two normalizations of the same field could disagree
 * about what "the same title" means, in one report, with no test able to say which was right.
 * What was missing was not a check but a VIEW of that rule: a numerator beside its denominator,
 * and the pages named instead of only counted.
 *
 * SO THE COMPARISON SEMANTICS STAY WHERE THEY LIVED. The rule lowercases and trims; that is the
 * only title comparison in this feature, it is the rule's to make, and this module inherits
 * whatever it decides. Widening it (collapsing internal whitespace runs) is a change to the RULE,
 * not to this axis, and it is the second commit of this unit precisely because it changes what an
 * existing error rule reports (L12, L13).
 *
 * THE POPULATION IS STILL A MEASUREMENT OF ITS OWN, AND STILL NEEDS ONE DERIVATION. Counting "the
 * pages whose title could be compared at all" needs each page's title, so this module derives it
 * through `derivePageIdentity` (the one derivation every axis in this feature shares) and asks
 * `normalizeForMatching` whether anything is left. That is a per-page emptiness guard, not a
 * comparison: no title in this file is ever compared to another title, which is the whole point
 * of the ruling. A whitespace-only title normalizes to `""` and is excluded, because a page that
 * declares no comparable title was not examined by this measurement.
 *
 * ONE ITEM PER PAGE, COUNTED FROM ITEMS. The rule already emits one finding per implicated page
 * (`for (const file of files)`, `rules.ts:213`) rather than one per colliding pair, so no
 * collapsing is needed; the item list is deduplicated by page anyway, so a future rule that
 * reported the same page twice would still produce one item and the count could not inflate.
 * Every item is a page the population counted, so `count <= population` holds by construction
 * (S5a) — the substrate refuses a numerator that outgrows its denominator, and an axis that
 * tripped that refusal would go dark exactly when it found something.
 *
 * THE FINDING IS CARRIED VERBATIM. An item quotes the rule's own message, which names the title
 * the rule normalized and the other pages it collided with in the paths the rule wrote. One
 * sentence, one source: an item that re-worded the collision could disagree with the finding it
 * is explaining.
 *
 * REPORT ONLY. Nothing here reads a file, writes a page or repairs a title: the pages and the
 * findings are handed in already collected, and this module formats what they say (S5).
 */

import path from "node:path";
import { derivePageIdentity, normalizeForMatching } from "./page-identity.js";
import type { LintPage } from "./corpus.js";
import type { LintResult } from "./types.js";
import type { HealthAxisMeasurementV1, HealthItemV1 } from "./health.js";

/** The shipped rule whose findings this axis reports, as `rules.ts:213` spells it. */
const DUPLICATE_CONCEPT_RULE = "duplicate-concept";

/**
 * The axis these findings are measured on is `A8-duplicate-title`, a member of the closed
 * `HealthAxisIdV1` union (`packages/wiki/src/linter/health.ts:64`) and dispatched by
 * `packages/wiki/src/linter/index.ts`. This module exports no id constant of its own: a second
 * spelling of the same string is a second place for it to drift, and nothing would consume it.
 */

/**
 * Exactly what this axis's population counts, in words, including what is left out.
 *
 * IT NAMES BOTH DIRECTORY FAMILIES AND THE GUARD. "pages examined" alone would leave open
 * whether query pages are in, and whether a page with no comparable title was counted; both are
 * stated, because a population label nobody can check is the same lie as no label at all.
 */
const DUPLICATE_TITLE_POPULATION_LABEL =
  "pages examined: every page the run read, concept pages and query pages together, whose title " +
  "is not empty after normalization, each page counted once whatever the number of pages that " +
  "share its title (a page whose title normalizes to an empty string is not a candidate and is " +
  "not counted here)";

/**
 * Whether a page declares a title this measurement could count.
 *
 * The title comes from `derivePageIdentity` (frontmatter `title`, else the slug) and the guard is
 * `normalizeForMatching`, so a whitespace-only title lands as `""` and is excluded. Nothing is
 * compared here: one page's title is read on its own.
 *
 * @param page - One page this run examined.
 * @returns True when the page has a title left after normalization.
 */
function hasComparableTitle(page: LintPage): boolean {
  return normalizeForMatching(derivePageIdentity(page.filePath, page.content).title) !== "";
}

/**
 * A page's path as the report spells it: directory family, then file name.
 *
 * Derived from the path rather than hardcoded to `concepts/`, because this axis reads BOTH
 * directory families and an item naming the wrong one would point a reader at a file that does
 * no such thing.
 *
 * @param filePath - A page's path as the lint run reports it.
 * @returns The report-relative path, for example `wiki/queries/delta.md`.
 */
function reportPath(filePath: string): string {
  return `wiki/${path.basename(path.dirname(filePath))}/${path.basename(filePath)}`;
}

/**
 * One reported page, as a report item.
 *
 * The rule's own message is carried VERBATIM, so the item cannot describe the collision in words
 * the finding did not use — including the pages it names as the other half, in the paths the rule
 * wrote.
 *
 * @param finding - A `duplicate-concept` finding this run produced.
 * @returns The item, naming the page and quoting the finding.
 */
function itemOf(finding: LintResult): HealthItemV1 {
  return {
    id: `${path.basename(path.dirname(finding.file))}/${path.basename(finding.file, ".md")}`,
    detail: `${reportPath(finding.file)} — ${finding.message}`,
  };
}

/**
 * Measure A8 for this run: the pages `duplicate-concept` reported, over every page whose title
 * this run could compare.
 *
 * `count` is derived from `items`, so the substrate's "a positive count must name its findings"
 * invariant cannot be satisfied by accident, and both numbers describe the same run: the findings
 * came from a rule this run executed, and the population from the pages that run read. Each item
 * is a page the population counted, which is why `count <= population` holds by construction
 * (S5a).
 *
 * An empty population (no page carries a comparable title) is passed through UNTOUCHED:
 * `buildHealthReportV1` refuses "a count over nothing" as `no-verificado`, and that judgement
 * belongs in one place.
 *
 * @param pages - Every page this run examined.
 * @param findings - This run's findings, as the existing rules reported them.
 * @returns A8's measurement, the reported pages named.
 */
export function measureDuplicateTitles(
  pages: readonly LintPage[],
  findings: readonly LintResult[],
): HealthAxisMeasurementV1 {
  const counted = new Set(pages.filter(hasComparableTitle).map((page) => page.filePath));
  const items: HealthItemV1[] = [];
  const named = new Set<string>();
  for (const finding of findings) {
    if (finding.rule !== DUPLICATE_CONCEPT_RULE) continue;
    // A finding on a page this population did not count is outside what this axis measured, so
    // it is not reported here; the run's own severity totals still carry it.
    if (!counted.has(finding.file) || named.has(finding.file)) continue;
    named.add(finding.file);
    items.push(itemOf(finding));
  }
  return {
    count: items.length,
    population: counted.size,
    populationLabel: DUPLICATE_TITLE_POPULATION_LABEL,
    items,
  };
}
