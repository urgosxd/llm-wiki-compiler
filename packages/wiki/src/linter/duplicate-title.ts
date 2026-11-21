/**
 * @file src/linter/duplicate-title.ts
 * @description C3 duplicate title as a DETERMINISTIC RULE plus its AXIS measurement
 * (`odd/tasks/wiki-maintenance-checks.md` S4, S5, S5a, S6; task T4): two pages whose titles are
 * equal after normalization, reported as `warning` and measured against the pages whose title
 * could be compared at all.
 *
 * WHY BY TITLE AND NOT BY SLUG. `packages/wiki/src/dimensions/wiki/schema.sql:106` puts the
 * primary key on `(stack_id, page_directory, slug)`, so a duplicate slug is impossible by
 * construction and a slug check could never fire. There is no unique constraint and no unique
 * index on title (`grep 'UNIQUE' schema.sql` returns nothing), so a title collision is
 * representable — which leaves title comparison as the only exact duplication this repository
 * can have. Nothing slug-shaped is built here.
 *
 * WHY EXACT EQUALITY AND NOTHING WIDER. S4 defers the semantic half — two articles explaining
 * essentially the same concept — to a unit that would need a signal this repository does not have
 * plus a threshold nobody can defend. So nothing but one normalizer plus `===` lives here: the
 * file compares two strings, and says so.
 *
 * WHY ONE NORMALIZER AND NOT A SECOND ONE. `normalizeForMatching` (`page-identity.ts`) is the
 * normalizer every axis in this feature shares: Unicode lowercase, trim, and internal whitespace
 * runs collapsed to one space. That is slightly WIDER than S4's "case and surrounding
 * whitespace" — two titles differing only in the NUMBER of internal spaces also collide — and the
 * widening is deliberate: a second normalizer would let the same pair of titles be duplicates in
 * one report and distinct in the next. The finding states the normalization it used, so no reader
 * has to infer which one ran.
 *
 * WHY THIS IS NOT THE ERROR-LEVEL RULE, AND DOES NOT REPLACE IT. A shipped rule already reports a
 * collision in this class: `duplicate-concept` (`packages/wiki/src/linter/rules.ts:193-224`,
 * severity `error`) fails on a VERBATIM title collision — it compares `title.toLowerCase().trim()`
 * and nothing else. C3 is therefore STRICTLY LESS SEVERE than shipped behavior, and adds exactly
 * one half: the shared normalizer also collapses internal whitespace runs, so `Shared Title` and
 * `Shared  Title` collide here and do not collide there. C3 never fires INSTEAD of that error
 * rule — both run in the same report, and a verbatim collision is reported by both (an `error`
 * from `duplicate-concept`, a `warning` from `duplicate-title`) — so this is not the discovery of
 * a new category, it is a wider normalizer BESIDE a shipped error. The severity is the Manager's
 * ruling and is not changed here; the relation is recorded in
 * `odd/tasks/wiki-maintenance-checks.md` L11.
 *
 * AND A PAGE WHOSE NORMALIZED TITLE IS EMPTY IS NOT A CANDIDATE. A whitespace-only title
 * normalizes to `""`, and every such title equals every other — so an unguarded comparison
 * reports every un-titled pair in the corpus as a duplicate of itself. The guard therefore
 * removes those pages BEFORE grouping and BEFORE counting: they are never compared, and they are
 * not in the population, because a page that declares no comparable title was not examined by
 * this check at all.
 *
 * WHY THE COMPARISON CROSSES PAGE DIRECTORIES, AND WHY THE LABEL SAYS SO. The schema allows the
 * same title in two directories, so one concept page and one query page carrying that title ARE
 * a duplicate, and a comparison scoped per directory would hide exactly the collision the schema
 * permits. Two runs printing the same digits mean different things depending on which directories
 * they covered, so {@link DUPLICATE_TITLE_POPULATION_LABEL} names both in words.
 *
 * ONE FINDING PER COLLIDING PAGE, NOT PER PAIR. `count` is derived from `items`, one item per page
 * whose title group holds at least one other page, so the count cannot exceed the population by
 * construction (S5a): every finding is a page the population already counted.
 *
 * NOT WIRED IN. The rule and the measurement are built and tested in isolation; registering them
 * in the lint dispatch and the axis union is T5's task, which is why
 * {@link DUPLICATE_TITLE_AXIS_ID} is a plain string rather than a member of the closed
 * `HealthAxisIdV1` union.
 *
 * REPORT ONLY. Nothing here reads a page to correct it: the rule inspects content it is handed,
 * the measurement formats what the rule found, and no file is ever written (S5).
 */

import path from "node:path";
import { readLintPages, type PageScope } from "./rules-shared.js";
import { pageSlug } from "./link-resolution.js";
import { derivePageIdentity, normalizeForMatching } from "./page-identity.js";
import type { LintPage } from "./corpus.js";
import type { LintResult } from "./types.js";
import type { HealthAxisMeasurementV1, HealthItemV1 } from "./health.js";

/** The rule id this axis reports, as the rule states it. */
export const DUPLICATE_TITLE_RULE = "duplicate-title";

/**
 * The axis this rule is measured on.
 *
 * A plain string, not a member of the closed `HealthAxisIdV1` union: joining that union is T5's
 * integration task, and this module is built and tested in isolation. Exported so the
 * integration binds the id from one place instead of retyping it.
 */
export const DUPLICATE_TITLE_AXIS_ID = "A8-duplicate-title";

/**
 * The matcher's parameters, stated as parameters — what produced a finding (S6).
 *
 * One string, in every finding's message and never paraphrased: a reader who has to guess which
 * matcher ran cannot reproduce or dismiss a finding. It names the normalizer, that comparison is
 * exact equality, and that the page directory is not part of it — the three things that decide
 * what counts as a duplicate here.
 */
const DUPLICATE_TITLE_MATCHER =
  "normalize=lowercase+trim+collapse, exact equality, " +
  "page directory not part of the comparison";

/**
 * Exactly what this axis's population counts, in words, including what is left out.
 *
 * IT NAMES BOTH DIRECTORY FAMILIES AND THE GUARD. "pages examined" alone would leave open whether
 * query pages are in, and whether a page with no comparable title was counted; both are stated,
 * because a population label nobody can check is the same lie as no label at all.
 */
const DUPLICATE_TITLE_POPULATION_LABEL =
  "pages examined: every page the run read, concept pages and query pages together, whose title " +
  "is not empty after normalization, each page counted once whatever the number of pages that " +
  "share its title (a page whose title normalizes to an empty string is not a candidate and is " +
  "not counted here)";

/** One page this check could compare: it exists in the population by definition. */
interface TitledPage {
  /** The page's path as the lint run reports it, and the key its finding is filed under. */
  readonly filePath: string;
  /** Its title, normalized — the value two pages have to share to collide. */
  readonly title: string;
}

/** Every page that declares the same normalized title. */
interface TitleGroup {
  /** The normalized title they share; the string every finding quotes. */
  readonly title: string;
  /** Its pages, in path order, so a finding and its item are stable across runs. */
  readonly pages: readonly TitledPage[];
}

/**
 * A page's title, normalized, or nothing when it has no comparable title.
 *
 * `derivePageIdentity` supplies the title — frontmatter `title`, else the slug — so this check
 * never re-derives what a page is called, and `normalizeForMatching` supplies the one
 * normalization. The empty result is the guard: a whitespace-only title lands here as `""` and is
 * dropped, which is what keeps two un-titled pages from being reported as duplicates of each
 * other.
 *
 * @param pages - Every page the run examined.
 * @returns One entry per page with a non-empty normalized title, in the order supplied.
 */
function titledPagesOf(pages: readonly LintPage[]): TitledPage[] {
  return pages
    .map((page) => ({
      filePath: page.filePath,
      title: normalizeForMatching(derivePageIdentity(page.filePath, page.content).title),
    }))
    .filter((page) => page.title !== "");
}

/**
 * The pages in path order.
 *
 * Deterministic order is part of the report: an item that lists its group's other pages must list
 * them in the same order on every run, whatever order the directory walk returned.
 *
 * @param pages - The group's pages.
 * @returns A sorted copy, never the input.
 */
function sortByPath(pages: readonly TitledPage[]): TitledPage[] {
  return [...pages].sort((left, right) => left.filePath.localeCompare(right.filePath));
}

/**
 * Every comparable page, grouped by its normalized title.
 *
 * ONE grouping, consumed by both the rule and the measurement, so the findings and the numbers
 * explaining them cannot disagree about which pages share a title.
 *
 * @param pages - Every page the run examined.
 * @returns One group per distinct normalized title, pages in path order.
 */
function titleGroupsOf(pages: readonly LintPage[]): TitleGroup[] {
  const byTitle = new Map<string, TitledPage[]>();
  for (const page of titledPagesOf(pages)) {
    const group = byTitle.get(page.title);
    if (group === undefined) byTitle.set(page.title, [page]);
    else group.push(page);
  }
  return [...byTitle].map(([title, group]) => ({ title, pages: sortByPath(group) }));
}

/**
 * Every member of every group, keyed by page path.
 *
 * @param groups - The groups a run built.
 * @returns The page a group belongs to, for each page in it.
 */
function groupIndex(groups: readonly TitleGroup[]): Map<string, TitleGroup> {
  const byPath = new Map<string, TitleGroup>();
  for (const group of groups) for (const page of group.pages) byPath.set(page.filePath, group);
  return byPath;
}

/**
 * The message — one wording for every finding of this rule, parameters included.
 *
 * The group size is stated because "shared" alone does not say whether the reader is looking at a
 * pair or at the fifth copy of one title, and everything after the parenthesis is the matcher
 * verbatim (S6).
 *
 * @param title - The normalized title the group shares.
 * @param groupSize - How many pages carry it.
 * @returns The message, pinned verbatim by this rule's tests.
 */
function duplicateTitleMessage(title: string, groupSize: number): string {
  return `Title "${title}" is shared by ${groupSize} pages after normalization ` +
    `(matcher: ${DUPLICATE_TITLE_MATCHER}).`;
}

/**
 * One page's finding, for the group it is in.
 *
 * @param page - The page carrying the shared title.
 * @param group - The group of pages carrying it.
 * @returns The `warning` finding, carrying the rule name and the matcher parameters.
 */
function findingOf(page: TitledPage, group: TitleGroup): LintResult {
  return {
    rule: DUPLICATE_TITLE_RULE,
    severity: "warning",
    file: page.filePath,
    message: duplicateTitleMessage(group.title, group.pages.length),
  };
}

/**
 * One finding per colliding page, in path order.
 *
 * A group of one is not a collision: one page carrying a title nobody else carries is exactly the
 * clean corpus, and a finding there would report the absence of a duplicate as one.
 *
 * @param groups - Every group the run built.
 * @returns The findings, sorted by page path.
 */
function findingsOf(groups: readonly TitleGroup[]): LintResult[] {
  return groups
    .filter((group) => group.pages.length > 1)
    .flatMap((group) => group.pages.map((page) => findingOf(page, group)))
    .sort((left, right) => left.file.localeCompare(right.file));
}

/**
 * A page's path as the report spells it: directory family, then file name.
 *
 * Derived from the path rather than hardcoded to `concepts/`, because this check reads BOTH
 * directory families and an item naming the wrong one would point a reader at a file that does no
 * such thing.
 *
 * @param filePath - A page's path as the lint run reports it.
 * @returns The report-relative path, for example `wiki/queries/notes.md`.
 */
function reportPath(filePath: string): string {
  return `wiki/${path.basename(path.dirname(filePath))}/${path.basename(filePath)}`;
}

/**
 * One colliding page, as a report item.
 *
 * The finding's own message is carried VERBATIM, so the item cannot describe the collision in
 * words the finding did not use — one sentence, one source. The item then names the OTHER pages of
 * the group, which is the fact a reader acts on: the finding says a title is shared, the item says
 * with whom.
 *
 * @param finding - A finding this rule produced.
 * @param group - The group the finding's page belongs to.
 * @returns The item, naming the page and every other page sharing its title.
 */
function itemOf(finding: LintResult, group: TitleGroup): HealthItemV1 {
  const others = group.pages
    .filter((page) => page.filePath !== finding.file)
    .map((page) => reportPath(page.filePath));
  return {
    id: `${path.basename(path.dirname(finding.file))}/${pageSlug(finding.file)}`,
    detail: `${reportPath(finding.file)} — ${finding.message} ` +
      `Other pages sharing this title: ${others.join(", ")}.`,
  };
}

/**
 * Report every page whose normalized title another page also carries.
 *
 * Follows the rule signature the rest of the lint family uses — `(root, scope)` reading pages
 * through {@link readLintPages} — but is NOT registered in any dispatch site: wiring rules and
 * axes into the lint run is T5's task.
 *
 * @param root - Project root directory.
 * @param scope - Which page family this run claims.
 * @returns One `warning` finding per page in a group of two or more.
 */
export async function checkDuplicateTitles(
  root: string,
  scope: PageScope = "generic",
): Promise<LintResult[]> {
  return findingsOf(titleGroupsOf(await readLintPages(root, scope)));
}

/**
 * Measure A8 for this run: the duplicate titles, over every paragraph this run could compare.
 *
 * `count` is derived from `items`, so the substrate's "a positive count must name its findings"
 * invariant cannot be satisfied by accident, and the population is the number of pages the guard
 * kept — every page with a comparable title, each counted once. Both numbers describe the same
 * run: the findings came from the rule over these pages, and the population is the pages those
 * findings had to come from, which is why `count <= population` holds by construction (S5a).
 *
 * IT DOES NOT RE-MATCH ANYTHING beyond the one grouping the rule also used: each item carries the
 * finding the rule produced, so a second comparison here could disagree with the findings it is
 * supposed to be explaining. Same division as A4, A6 and A7: the rule decides, the axis counts the
 * findings against its denominator.
 *
 * An empty population is passed through UNTOUCHED: `buildHealthReportV1` refuses "a count over
 * nothing" as `no-verificado`, and that judgement belongs in one place.
 *
 * @param pages - Every page this run examined.
 * @param findings - This run's findings, as the rule reported them.
 * @returns A8's measurement, colliding pages named with their partners.
 */
export function measureDuplicateTitles(
  pages: readonly LintPage[],
  findings: readonly LintResult[],
): HealthAxisMeasurementV1 {
  const groups = titleGroupsOf(pages);
  const byPath = groupIndex(groups);
  const items = findings
    .filter((finding) => finding.rule === DUPLICATE_TITLE_RULE)
    .flatMap((finding) => {
      const group = byPath.get(finding.file);
      return group === undefined ? [] : [itemOf(finding, group)];
    });
  return {
    count: items.length,
    population: groups.reduce((total, group) => total + group.pages.length, 0),
    populationLabel: DUPLICATE_TITLE_POPULATION_LABEL,
    items,
  };
}
