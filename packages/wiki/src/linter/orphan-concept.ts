/**
 * @file src/linter/orphan-concept.ts
 * @description C1 orphan concept as a DETERMINISTIC RULE plus its AXIS measurement
 * (`odd/tasks/wiki-maintenance-checks.md` S2, S5, S7, T2): a concept page connected to no
 * other concept page, reported as `info` and measured against the pages it was examined in.
 *
 * NOT AN ERROR, AND NOT A DEFECT. Campaign ruling, verbatim: "Esta campaña ya decidió que
 * huérfano NO es un defecto" — Wikipedia is full of orphan articles. So the severity is
 * `info` and the lint gate never fails on this rule; an orphan is a maintenance observation.
 *
 * A CONNECTION HAS TWO DIRECTIONS, AND BOTH COUNT. S2 defines it as an outgoing wikilink to
 * another concept page OR an incoming one from another concept page. Walking only outgoing
 * links would call every spoke of a hub an orphan, and walking only incoming ones would call
 * the hub one. Both directions are therefore resolved here, over the same page set.
 *
 * AND THE LINK NOTION IS NOT INVENTED HERE (S7). Detection reads links exactly as the
 * shipped `checkBrokenWikilinks` does: `findMatchesInContent(content, WIKILINK_PATTERN)`
 * from `rules-shared.ts`/`rules.ts`, resolved with `linkTargetSlug` and `pageSlugSet` from
 * `link-resolution.ts` — the functions extracted from that very rule. One notion of a link
 * in one report, because a second resolution is the defect this campaign keeps finding.
 *
 * WHAT IS NOT A CONNECTION. A target that resolves to no page in the population names a
 * string, not a concept: a link to a page nobody wrote leaves the page orphaned, because
 * counting it would let a typo hide an orphan. A page never connects to itself.
 *
 * CONCEPT PAGES ONLY, AND THE REPORT SAYS SO. `concepts` is this wiki's only page category, so
 * the corpus a lint run reads is concept pages; a `wiki-wide` run can still hand this axis a
 * leftover file in the retired `wiki/queries` directory, whose links belong to no axis. Both
 * the population and the graph are restricted to concept pages, and
 * {@link ORPHAN_CONCEPT_POPULATION_LABEL} states that in words so the digits cannot be read as
 * something they do not count.
 *
 * REPORT ONLY. Nothing here reads a page to correct it: the rule inspects content it is
 * handed, the measurement formats what the rule found, and no file is ever written (S2).
 */

import path from "node:path";
import { WIKILINK_PATTERN } from "./rules.js";
import { findMatchesInContent, readLintPages, type PageScope } from "./rules-shared.js";
import { linkTargetSlug, pageSlug, pageSlugSet } from "./link-resolution.js";
import type { LintPage } from "./corpus.js";
import type { LintResult } from "./types.js";
import type { HealthAxisMeasurementV1, HealthItemV1 } from "./health.js";

/** The rule id this axis reports, as the rule states it. */
export const ORPHAN_CONCEPT_RULE = "orphan-concept";

/**
 * The axis this rule is measured on.
 *
 * A plain string, not a member of the closed `HealthAxisIdV1` union: joining that union is
 * T5's integration task, and this module is built and tested in isolation. Exported so the
 * integration binds the id from one place instead of retyping it.
 */
export const ORPHAN_CONCEPT_AXIS_ID = "A6-orphan-concept";

/** The finding's message: what is missing, in both directions. */
const ORPHAN_CONCEPT_MESSAGE =
  "Orphan concept — no wikilink to another concept page, and no other concept page links to it.";

/**
 * Exactly what this axis's population counts, in words, including what is left out.
 *
 * IT NAMES THE UNIT. "Concept pages" alone would leave open whether a page counts once or
 * once per link, and whether a leftover file is in; both are stated, because a population
 * label nobody can check is the same lie as no label at all.
 */
const ORPHAN_CONCEPT_POPULATION_LABEL =
  "concept pages examined: every page of this wiki, each counted once whatever the number of " +
  "links it carries in either direction (concepts is its only page category, so a leftover " +
  "file in the retired wiki/queries directory is not a page and is counted nowhere)";

/**
 * Whether a page is a concept page — the population this axis, and its graph, are limited to.
 *
 * Derived with the same expression `measureBrokenWikilinks` uses
 * (`packages/wiki/src/linter/links-axis.ts:78`): the containing directory decides, and only
 * `concepts` is a page category. Two axes over one corpus must not disagree about which pages
 * they are talking about.
 *
 * THE COMPARISON SURVIVES THE CATEGORY'S REMOVAL ON PURPOSE. `concepts` is the only page
 * category (`odd/tasks/wiki-concepts-only.md`, S2), yet a `wiki-wide` run walks every directory
 * under `wiki/`, so a project compiled before the removal can still present a
 * `wiki/queries/*.md` file. Such a file is not a page of this wiki: it enters neither the count
 * nor the population, exactly as it did when that directory was still a category. The
 * expression is kept verbatim, rather than narrowed to `=== "concepts"`, so this axis still
 * agrees with `measureBrokenWikilinks` about every file a wide run hands it.
 *
 * @param filePath - A page's or a finding's path.
 * @returns True when the page is not in the retired directory.
 */
function isConceptPage(filePath: string): boolean {
  return path.basename(path.dirname(filePath)) !== "queries";
}

/** One concept page's resolved connections, in both directions. */
interface ConceptRow {
  /** The page as the run reports it. */
  readonly page: LintPage;
  /** Its slug, the key a wikilink target is compared against. */
  readonly slug: string;
  /** True when it links to at least one OTHER concept page that exists. */
  readonly namesOthers: boolean;
  /** True when at least one OTHER concept page links to it. */
  readonly named: boolean;
}

/**
 * The targets in one page that name another existing concept page.
 *
 * The two filters are the whole notion of a connection: a target equal to the page's own
 * slug is a self-reference, not a connection, and a target absent from `slugs` resolves to
 * no page at all. Everything else about "what a link is" happened in `link-resolution.ts`.
 *
 * @param page - The page whose links were found.
 * @param slug - That page's own slug.
 * @param slugs - Every concept page slug a target may resolve to.
 * @returns The resolving targets that name someone else.
 */
function otherConceptTargets(
  page: LintPage,
  slug: string,
  slugs: ReadonlySet<string>,
): string[] {
  return findMatchesInContent(page.content, WIKILINK_PATTERN)
    .map(({ captured }) => linkTargetSlug(captured))
    .filter((target) => target !== slug && slugs.has(target));
}

/**
 * Every concept page's connections, both directions at once.
 *
 * Built in two passes on purpose: outgoing is per page, incoming is a fact about the WHOLE
 * page set, so the set of named slugs is collected first and each page is then asked whether
 * it is in it. A single pass that decided both would need the target-to-page map before the
 * pages were read.
 *
 * @param conceptPages - The pages this run examined.
 * @returns One row per page, in the order supplied.
 */
function conceptRows(conceptPages: readonly LintPage[]): ConceptRow[] {
  const slugs = pageSlugSet(conceptPages);
  const rows = conceptPages.map((page) => {
    const slug = pageSlug(page.filePath);
    return { page, slug, targets: otherConceptTargets(page, slug, slugs) };
  });
  const named = new Set(rows.flatMap((row) => row.targets));
  return rows.map(({ page, slug, targets }) => ({
    page,
    slug,
    namesOthers: targets.length > 0,
    named: named.has(slug),
  }));
}

/**
 * The concept pages a page list holds.
 *
 * @param pages - Every page the run examined.
 * @returns The concept pages, in the order supplied.
 */
function conceptPagesOf(pages: readonly LintPage[]): LintPage[] {
  return pages.filter((page) => isConceptPage(page.filePath));
}

/**
 * One orphan's finding.
 *
 * @param row - A concept page with no connection in either direction.
 * @returns The `info` finding, naming the page it is about.
 */
function findingOf(row: ConceptRow): LintResult {
  return {
    rule: ORPHAN_CONCEPT_RULE,
    severity: "info",
    file: row.page.filePath,
    message: ORPHAN_CONCEPT_MESSAGE,
  };
}

/**
 * The pages in one orphan finding, as a report item.
 *
 * @param finding - A finding this rule produced.
 * @returns The item, carrying the page identity and the path that opens it.
 */
function itemOf(finding: LintResult): HealthItemV1 {
  const slug = path.basename(finding.file, ".md");
  return {
    id: `concepts/${slug}`,
    detail: `wiki/concepts/${slug}.md is connected to no other concept page in this Stack`,
  };
}

/**
 * Report every concept page connected to no other concept page.
 *
 * Follows the rule signature the rest of the lint family uses — `(root, scope)` reading
 * pages through {@link readLintPages} — but is NOT registered in any dispatch site: wiring
 * rules and axes into the lint run is T5's task.
 *
 * @param root - Project root directory.
 * @param scope - Which page family this run claims.
 * @returns One `info` finding per orphan concept page.
 */
export async function checkOrphanConcepts(
  root: string,
  scope: PageScope = "generic",
): Promise<LintResult[]> {
  const pages = await readLintPages(root, scope);
  return conceptRows(conceptPagesOf(pages))
    .filter((row) => !row.namesOthers && !row.named)
    .map(findingOf);
}

/**
 * Measure A6 for this run: the orphans, over every concept page the run examined.
 *
 * `count` is derived from `items`, so the substrate's "a positive count must name its
 * findings" invariant cannot be satisfied by accident, and both numbers describe the same
 * run: the findings came from the rule over these pages, and the population is those pages.
 *
 * IT DOES NOT RE-WALK THE GRAPH. The connections are computed once, by the rule; a second
 * traversal here could disagree with the findings it is supposed to be explaining. Same
 * division as A4: the rule decides, the axis counts the findings against its denominator.
 *
 * An empty population is passed through UNTOUCHED: `buildHealthReportV1` refuses "a count
 * over nothing" as `no-verificado`, and that judgement belongs in one place.
 *
 * @param pages - Every page this run examined.
 * @param findings - This run's findings, as the rule reported them.
 * @returns A6's measurement, orphan pages named.
 */
export function measureOrphanConcepts(
  pages: readonly LintPage[],
  findings: readonly LintResult[],
): HealthAxisMeasurementV1 {
  const items = findings
    .filter((finding) => finding.rule === ORPHAN_CONCEPT_RULE)
    .filter((finding) => isConceptPage(finding.file))
    .map(itemOf);
  return {
    count: items.length,
    population: conceptPagesOf(pages).length,
    populationLabel: ORPHAN_CONCEPT_POPULATION_LABEL,
    items,
  };
}
