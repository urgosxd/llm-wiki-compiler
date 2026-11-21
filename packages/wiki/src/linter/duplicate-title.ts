/**
 * @file src/linter/duplicate-title.ts
 * @description A8 duplicate title as an AXIS over the findings of the shipped
 * `duplicate-concept` rule (`odd/tasks/wiki-maintenance-checks.md` S4, S5, S5a, L14; task T4):
 * the duplicate findings this run already produced, counted against every page the run examined.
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
 * THE POPULATION CARRIES NO TITLE FILTER OF ANY KIND (L14). It used to exclude pages whose title
 * normalizes to `""`, which was a leftover of the detector this module no longer contains: back
 * then the axis needed a per-page guard so two empty titles could not be grouped as duplicates
 * of each other. The comparison belongs to the shipped rule now, and that rule GROUPS exactly
 * those pages and reports them as errors — so the filter did not protect this measurement, it
 * made the axis contradict the report it rides in: two whitespace-only titles were reported as
 * errors by the rule and simultaneously refused a place in the population that measures them,
 * which rendered A8 `no-verificado` on a run carrying errors.
 *
 * So the population is every page the run examined — the same scope the other axes are handed —
 * each page counted once. No title is read here for any purpose: not to
 * compare, and not to admit or refuse a page. An axis measures what the report found; deciding
 * whether a finding "deserves" measuring is the second judgement the ruling deleted.
 *
 * ONE ITEM PER PAGE, COUNTED FROM ITEMS. The rule already emits one finding per implicated page
 * (`for (const file of files)`, `rules.ts:213`) rather than one per colliding pair, so no
 * collapsing is needed; the item list is deduplicated by page anyway, so a future rule that
 * reported the same page twice would still produce one item and the count could not inflate.
 * The rule emits AT MOST one finding per page and every item names a distinct page, so
 * `count <= population` holds by construction over a population of pages read (S5a) — the
 * substrate refuses a numerator that outgrows its denominator, and an axis that tripped that
 * refusal would go dark exactly when it found something.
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
 * IT NAMES THE POPULATION AND SAYS THAT NOTHING IS EXCLUDED BY ITS TITLE. "pages examined"
 * alone would leave open whether a leftover file is in and whether a page with an empty
 * normalized title was counted, so both are stated: the second one is precisely the fact this
 * axis used to get wrong (L14), and a population label nobody can check against the digits is
 * the same lie as no label at all.
 */
const DUPLICATE_TITLE_POPULATION_LABEL =
  "pages examined: every page the run read, each page counted once whatever the number of " +
  "pages that share its title (concepts is this wiki's only page category, so a leftover file " +
  "in the retired wiki/queries directory is not a page; no page is filtered out by its title " +
  "here: a page whose title normalizes to an empty string is reported by the shipped rule like " +
  "any other and is counted and measured on this axis like any other)";

/**
 * A page's path as the report spells it: directory family, then file name.
 *
 * Derived from the path rather than hardcoded to `concepts/`, because a `wiki-wide` run can
 * hand this axis a file from any directory under `wiki/` and an item naming the wrong one would
 * point a reader at a file that does no such thing.
 *
 * @param filePath - A page's path as the lint run reports it.
 * @returns The report-relative path, for example `wiki/concepts/delta.md`.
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
 * Measure A8 for this run: the pages `duplicate-concept` reported, over every page this run
 * examined.
 *
 * The population reads no title: it is the corpus the run was handed, counted once per page, so
 * the axis cannot disagree with the rule about whether a reported page existed and was examined
 * (L14). `count` is derived from `items`, so the substrate's "a positive count must name its
 * findings" invariant cannot be satisfied by accident, and both numbers describe the same run:
 * the findings came from a rule this run executed, and the population from the pages that run
 * read. Each item is a page the population counted, which is why `count <= population` holds by
 * construction (S5a).
 *
 * An empty corpus is still `no-verificado`: the population is 0, and `buildHealthReportV1`
 * refuses "a count over nothing", which is the judgement that belongs in one place.
 *
 * @param pages - Every page this run examined.
 * @param findings - This run's findings, as the existing rules reported them.
 * @returns A8's measurement, the reported pages named.
 */
export function measureDuplicateTitles(
  pages: readonly LintPage[],
  findings: readonly LintResult[],
): HealthAxisMeasurementV1 {
  const counted = new Set(pages.map((page) => page.filePath));
  const items: HealthItemV1[] = [];
  const named = new Set<string>();
  for (const finding of findings) {
    if (finding.rule !== DUPLICATE_CONCEPT_RULE) continue;
    // A finding on a page this run did not read is outside the corpus this axis measured, so it
    // is not reported here; the run's own severity totals still carry it. That guard is about the
    // corpus alone: this axis reads no title, so it cannot refuse a page for the one it carries
    // (L14).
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
