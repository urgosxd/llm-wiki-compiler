/**
 * @file src/linter/missing-link.ts
 * @description C2 missing link as a DETERMINISTIC RULE plus its AXIS measurement
 * (`odd/tasks/wiki-maintenance-checks.md` S3, S3a, S5, S6, S7; task T3): on a concept page, a
 * mention of ANOTHER existing concept that is not linked, reported as `info` and measured
 * against the candidate pairs it examined.
 *
 * WHY info AND NOT warning. S3's ruling: a lexical matcher over names cannot disambiguate
 * homonyms, so a hit is an observation about the corpus, not a defect claim about the page. A
 * severity chosen for its palatability would be a severity that means nothing.
 *
 * WHY THE MATCHER IS DECLARED PARAMETER BY PARAMETER, AND WHY EVERY GUARD IS LOad-BEARING.
 * "Mentions another concept" is trivially satisfiable and useless: a matcher that is not
 * fenced in reports the whole corpus. Each guard in {@link MISSING_LINK_MATCHER} stops a known
 * class of false positive, and each one has its own test:
 *
 * - `normalizeForMatching` (lowercase, trim, collapse) is applied to BOTH sides, so case
 *   differences are invisible without an `/i` flag pretending the comparison is exact.
 * - {@link MISSING_LINK_MIN_NAME_LENGTH} refuses the acronym class outright (AI, ML, API).
 *   A two-letter name that is matched at all matches everything, forever.
 * - the whole-word edge is Unicode-aware (`\p{L}`/`\p{N}`), not `\b`, because `\b` is ASCII
 *   and would place the boundary of an accented name in the wrong character: "teoría" inside
 *   "teorías" must be a non-match, and `\b` says nothing useful there.
 * - the YAML frontmatter block and fenced code blocks are not searched, because a name in a
 *   `related:` key or inside a snippet is not a mention in prose.
 *
 * AND ONE FINDING PER (page, concept) PAIR, CARRYING THE OCCURRENCE COUNT. One finding per
 * occurrence would bury a page under its most-repeated concept, and the count is the fact a
 * reader needs anyway. The count can never double-count: a concept's names are matched in ONE
 * pass over the text, longest name first, so "self attention" cannot also be counted as part
 * of "self attention mechanism".
 *
 * AND THE LINK NOTION IS NOT INVENTED HERE (S7, S3a). What the page already links is read
 * with the shipped rule's own extractor — `findMatchesInContent(content, WIKILINK_PATTERN)`
 * resolved through `linkTargetSlug` (`packages/wiki/src/linter/link-resolution.ts`) — so
 * `[[concepto|texto visible]]` counts as a link to `concepto`. Comparing the raw capture
 * would resolve it to `conceptotextovisible`, find nothing, and report a concept the page
 * plainly links: that is S3a's ruling, pinned by its own test.
 *
 * AND THE NAMES ARE DERIVED ONCE (S3's evidence table). `derivePageIdentity` supplies slug,
 * title and aliases; `normalizeForMatching` is the one normalizer. A second derivation here
 * would let this check disagree with the rest of the axes about what a page is called.
 *
 * NOT WIRED IN. The rule and the measurement are built and tested in isolation; registering
 * them in the lint dispatch and the axis union is T5's task, which is why
 * {@link MISSING_LINK_AXIS_ID} is a plain string rather than a member of the closed
 * `HealthAxisIdV1` union.
 *
 * REPORT ONLY. Nothing here reads a page to correct it: the rule inspects content it is
 * handed, the measurement formats what the rule found, and no file is ever written (S5).
 */

import path from "node:path";
import { parseFrontmatter } from "../utils/markdown.js";
import { WIKILINK_PATTERN } from "./rules.js";
import { findMatchesInContent, readLintPages, type PageScope } from "./rules-shared.js";
import { linkTargetSlug, pageSlug } from "./link-resolution.js";
import { derivePageIdentity, normalizeForMatching } from "./page-identity.js";
import type { LintPage } from "./corpus.js";
import type { LintResult } from "./types.js";
import type { HealthAxisMeasurementV1, HealthItemV1 } from "./health.js";

/** The rule id this axis reports, as the rule states it. */
export const MISSING_LINK_RULE = "missing-link";

/**
 * The axis this rule is measured on.
 *
 * A plain string, not a member of the closed `HealthAxisIdV1` union: joining that union is
 * T5's integration task, and this module is built and tested in isolation. Exported so the
 * integration binds the id from one place instead of retyping it.
 */
export const MISSING_LINK_AXIS_ID = "A7-missing-link";

/**
 * Minimum normalized concept-name length a candidate must reach to be matched at all.
 *
 * The guard against the acronym class, and the reason it is a MINIMUM rather than a
 * blocklist: a blocklist has to be maintained, and the first name nobody added is the one
 * that floods the report. Two and three character names carry no signal a lexical matcher
 * can separate from ordinary prose.
 */
export const MISSING_LINK_MIN_NAME_LENGTH = 4;

/**
 * The matcher's parameters, stated as parameters — what produced a finding (S6).
 *
 * One string, in every finding's message and never paraphrased: a reader who has to guess
 * which matcher ran cannot reproduce or dismiss a finding. `minLength` is interpolated from
 * {@link MISSING_LINK_MIN_NAME_LENGTH} so the sentence cannot drift from the code.
 */
const MISSING_LINK_MATCHER =
  "normalize=lowercase+trim+collapse, " +
  `minLength=${MISSING_LINK_MIN_NAME_LENGTH}, whole-word, frontmatter and code fences excluded`;

/**
 * Exactly what this axis's population counts, in words, including what is left out.
 *
 * IT NAMES THE UNIT, AND THE UNIT IS PAIRS, NOT PAGES. The substrate refuses a measurement
 * whose count exceeds its population (`health.ts:324-325`), and a count of (page, concept)
 * pairs can exceed a population of pages: three pages that each name the other two produce
 * six findings over three pages, and the axis would render `no-verificado` exactly when it
 * found something (S5a). Counting the candidate pairs EXAMINED makes the count a subset of
 * the population by construction, which is what the shipped A4 does with references
 * (`links-axis.ts`). The minimum length is interpolated from the constant so the sentence
 * cannot drift from the matcher.
 */
const MISSING_LINK_POPULATION_LABEL =
  "candidate pairs examined: every concept page paired with every other concept that has at " +
  `least one normalized name of ${MISSING_LINK_MIN_NAME_LENGTH} or more characters, each pair ` +
  "counted once whatever the number of mentions it carries (concepts is this wiki's only page " +
  "category, so a leftover file in the retired wiki/queries directory is not a page and is " +
  "counted nowhere)";

/** A line that could open or close a code fence: up to three spaces, then three or more. */
const FENCE_MARKER = /^ {0,3}(`{3,}|~{3,})(.*)$/u;

/** A code fence that is currently open, and what will close it. */
interface OpenFence {
  /** The fence character: a backtick or a tilde. */
  readonly char: string;
  /** How many of that character opened it; a shorter run inside cannot close it. */
  readonly length: number;
}

/**
 * Whether a marker line closes the fence that is open.
 *
 * The character must match — a tilde fence is not closed by backticks — and the run must be
 * at least as long as the one that opened it, so a nested longer fence stays content. The
 * tail must be blank: a closing fence carries no info string, and reading `` ```ts `` inside
 * a fence as its end would reopen the prose early and resume matching inside the code.
 *
 * @param marker - The marker line's capture: run first, tail second.
 * @param open - The fence currently open.
 * @returns True when this line ends the open fence.
 */
function closesFence(marker: RegExpExecArray, open: OpenFence): boolean {
  return marker[1][0] === open.char && marker[1].length >= open.length &&
    marker[2].trim() === "";
}

/**
 * The body with every fenced code block removed.
 *
 * Pure, line-oriented and deliberately small: a fence becomes invisible NOT because it is
 * reformatted but because it is never copied into the result, so nothing downstream can read
 * a name out of it. An unterminated fence runs to the end of the text, which is what the
 * markdown it imitates does — inventing a close nobody wrote would resume matching inside a
 * block that never ended.
 *
 * @param body - Markdown with the frontmatter block already removed.
 * @returns The same markdown minus its fenced blocks.
 */
function stripFencedBlocks(body: string): string {
  const kept: string[] = [];
  let open: OpenFence | undefined;
  for (const line of body.split("\n")) {
    const marker = FENCE_MARKER.exec(line);
    if (open === undefined) {
      if (marker === null) kept.push(line);
      else open = { char: marker[1][0], length: marker[1].length };
      continue;
    }
    if (marker !== null && closesFence(marker, open)) open = undefined;
  }
  return kept.join("\n");
}

/**
 * The text of one page a concept name may be matched in — both exclusions applied.
 *
 * The frontmatter half is `parseFrontmatter`'s job, not a second YAML reader: it is the parse
 * the rest of the linter already trusts, and `linter/corpus.ts` rebuilds row-backed pages
 * with `buildFrontmatter` precisely so this parse answers the same for a row as for a file.
 * Only the fence half is new, and it lives in one pure helper.
 *
 * @param content - The page's full markdown, frontmatter block included.
 * @returns The prose a name may be matched in, normalized by the CALLER, not here.
 */
export function searchableText(content: string): string {
  return stripFencedBlocks(parseFrontmatter(content).body);
}

/**
 * Whether a page is a concept page — the population this axis is measured over.
 *
 * Derived with the same expression `measureBrokenWikilinks` and the orphan check use: the
 * containing directory decides, and only `concepts` is a page category. Two axes over one
 * corpus must not disagree about which pages they are talking about.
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

/**
 * The concept pages a page list holds.
 *
 * @param pages - Every page the run examined.
 * @returns The concept pages, in the order supplied.
 */
function conceptPagesOf(pages: readonly LintPage[]): LintPage[] {
  return pages.filter((page) => isConceptPage(page.filePath));
}

/** One concept page as a candidate: the page it is, and the names it answers to. */
interface ConceptIdentity {
  /** The page's path, and the key one finding per pair is deduplicated by. */
  readonly filePath: string;
  /** Its normalized names that are long enough to be matched at all. */
  readonly names: readonly string[];
}

/**
 * How many candidate pairs this run examined — the A7 denominator.
 *
 * ONE PAIR IS ONE PAGE PAIRED WITH ONE ELIGIBLE CONCEPT, and an empty `names` list is
 * exactly the ineligible case: {@link conceptOf} has already dropped every name shorter
 * than {@link MISSING_LINK_MIN_NAME_LENGTH}, so a concept that kept no name cannot be
 * mentioned by anyone and is no one's candidate. A page is never its own candidate.
 *
 * COUNTED ONCE PER PAIR, not once per mention or per name: that is what makes `count`, which
 * is one finding per pair, a subset of this number by construction — the invariant the
 * substrate enforces (`health.ts:324-325`) and the reason the denominator is not pages.
 *
 * @param concepts - Every concept page this run may report, identities already derived.
 * @returns The number of (page, concept) pairs examined.
 */
function candidatePairsExamined(concepts: readonly ConceptIdentity[]): number {
  return concepts.reduce((total, page) => total +
    concepts.filter((concept) => concept.filePath !== page.filePath && concept.names.length > 0)
      .length, 0);
}

/**
 * The names one concept page answers to, normalized and filtered once.
 *
 * Slug, title and every alias — S3's evidence table — each normalized by the ONE normalizer
 * and deduplicated, because a page whose alias repeats its title must not be matched twice.
 * Names below {@link MISSING_LINK_MIN_NAME_LENGTH} are dropped here, so no per-occurrence
 * decision can reintroduce them.
 *
 * @param page - A concept page.
 * @returns Its path and its matchable names.
 */
function conceptOf(page: LintPage): ConceptIdentity {
  const identity = derivePageIdentity(page.filePath, page.content);
  const names = [identity.slug, identity.title, ...identity.aliases]
    .map((name) => normalizeForMatching(name))
    .filter((name) => name.length >= MISSING_LINK_MIN_NAME_LENGTH);
  return { filePath: page.filePath, names: [...new Set(names)] };
}

/** The Unicode-aware edge of a whole word: not preceded, not followed, by a letter or digit. */
const WORD_EDGE_BEFORE = "(?<![\\p{L}\\p{N}])";
const WORD_EDGE_AFTER = "(?![\\p{L}\\p{N}])";

/** Everything that has meaning inside a regular expression, so a name is matched literally. */
const REGEXP_SPECIALS = /[.*+?^${}()|[\]\\]/gu;

/**
 * ONE pattern matching any of a concept's names as a whole word.
 *
 * LONGEST NAME FIRST, and that order is load-bearing. Regex alternation is leftmost-first,
 * so with "self attention" tried before "self attention mechanism" the longer name would be
 * matched only as its prefix and the two would be counted as separate names of one concept.
 * Ordering by length makes the longest name win, and one pass over the text then counts every
 * mention exactly once — which is why a page cannot report a concept three times and claim
 * four occurrences.
 *
 * AN EMPTY NAME LIST BUILDS NO PATTERN AT ALL, and that guard is not defensive padding: with
 * no alternatives the alternation compiles to `(?:)`, which matches the empty string at every
 * word boundary in the page. A concept whose every name is shorter than the minimum — an
 * acronym-only page — therefore reported an unnamed concept as mentioned on every page that
 * said anything at all, which is the acronym false positive the minimum length exists to
 * prevent, reintroduced one layer below it. This module's own false-positive test caught it.
 *
 * @param names - The concept's normalized, filtered names; must not be empty.
 * @returns A global pattern over the normalized text, or `undefined` for no names.
 */
function conceptPattern(names: readonly string[]): RegExp | undefined {
  if (names.length === 0) return undefined;
  const alternatives = [...names]
    .sort((left, right) => right.length - left.length)
    .map((name) => name.replace(REGEXP_SPECIALS, "\\$&"))
    .join("|");
  return new RegExp(`${WORD_EDGE_BEFORE}(?:${alternatives})${WORD_EDGE_AFTER}`, "gu");
}

/** One concept's mentions on one page, as the finding reports them. */
interface Mention {
  /** The name the page actually wrote, normalized — what produced the finding (S6). */
  readonly name: string;
  /** How many times ANY of the concept's names occurs, counted once each. */
  readonly count: number;
}

/**
 * How a page mentions one concept, or `undefined` when it never does.
 *
 * The most-written name is the one reported: it is the string a reader can search for, where
 * the concept's title may never appear. Ties keep the first name seen, so the finding is
 * stable across runs. The total is every match of every name, which is the occurrence count
 * the dedup rule promises.
 *
 * @param text - The page's normalized, exclusion-filtered text.
 * @param names - The concept's normalized names.
 * @returns The reported name with its total count, or `undefined` for no mention.
 */
function mentionIn(text: string, names: readonly string[]): Mention | undefined {
  const pattern = conceptPattern(names);
  if (pattern === undefined) return undefined;
  const counts = new Map<string, number>();
  for (const match of text.matchAll(pattern)) {
    counts.set(match[0], (counts.get(match[0]) ?? 0) + 1);
  }
  let top: [string, number] | undefined;
  let total = 0;
  for (const entry of counts) {
    total += entry[1];
    if (top === undefined || entry[1] > top[1]) top = entry;
  }
  return top === undefined ? undefined : { name: top[0], count: total };
}

/**
 * The slugs a page already links to.
 *
 * Resolved through `linkTargetSlug`, not compared as raw capture text: that is S3a, and it
 * is the difference between a display half counting as a link and this check reporting a
 * concept the page links as missing one.
 *
 * @param page - The page whose links were found.
 * @returns Every slug some wikilink on the page resolves to.
 */
function linkedTargetSlugs(page: LintPage): Set<string> {
  return new Set(findMatchesInContent(page.content, WIKILINK_PATTERN)
    .map((found) => linkTargetSlug(found.captured)));
}

/**
 * One finding, for one (page, concept) pair.
 *
 * @param page - The page that mentions the concept.
 * @param mention - The name it wrote and how many times.
 * @returns The `info` finding, carrying the rule name and the count.
 */
function findingOf(page: LintPage, mention: Mention): LintResult {
  return {
    rule: MISSING_LINK_RULE,
    severity: "info",
    file: page.filePath,
    message: missingLinkMessage(mention.name, mention.count),
  };
}

/**
 * The finding message — one wording for every finding of this rule, parameters included.
 *
 * The count is stated in words that agree with it, so the sentence still reads as a sentence
 * at 1 and at 30 without a second template: `1 time`, `3 times`. Everything after the
 * parenthesis is the matcher, verbatim, because S6 makes it part of the finding rather than a
 * footnote somewhere else.
 *
 * @param name - The name the page wrote, normalized.
 * @param occurrences - How many times the concept is mentioned on the page.
 * @returns The message, pinned verbatim by this rule's tests.
 */
function missingLinkMessage(name: string, occurrences: number): string {
  const times = occurrences === 1 ? "time" : "times";
  return `Concept "${name}" is mentioned ${occurrences} ${times} on this page without a ` +
    `link (matcher: ${MISSING_LINK_MATCHER}).`;
}

/**
 * Every missing link on one page.
 *
 * A page never reports ITSELF: the candidate is dropped before the text is searched, so a
 * page that writes its own name — its heading usually does — is not a finding candidate at
 * all. A concept the page already links is dropped for the same reason (S3a).
 *
 * @param page - The concept page being read.
 * @param concepts - Every concept page this run may report.
 * @returns One finding per concept this page names without linking.
 */
function findingsOnPage(
  page: LintPage,
  concepts: readonly ConceptIdentity[],
): LintResult[] {
  const text = normalizeForMatching(searchableText(page.content));
  const linked = linkedTargetSlugs(page);
  const findings: LintResult[] = [];
  for (const concept of concepts) {
    if (concept.filePath === page.filePath) continue;
    if (linked.has(pageSlug(concept.filePath))) continue;
    const mention = mentionIn(text, concept.names);
    if (mention !== undefined) findings.push(findingOf(page, mention));
  }
  return findings;
}

/**
 * The page and the concept one finding is about, as a report item.
 *
 * The finding's own message is carried VERBATIM, so the item cannot describe the mention in
 * words the finding did not use: one sentence, one source.
 *
 * @param finding - A finding this rule produced.
 * @returns The item, naming the page file and repeating the finding.
 */
function itemOf(finding: LintResult): HealthItemV1 {
  const slug = pageSlug(finding.file);
  return {
    id: `concepts/${slug}`,
    detail: `wiki/concepts/${slug}.md — ${finding.message}`,
  };
}

/**
 * Report every concept page that names another existing concept without linking it.
 *
 * Follows the rule signature the rest of the lint family uses — `(root, scope)` reading pages
 * through {@link readLintPages} — but is NOT registered in any dispatch site: wiring rules and
 * axes into the lint run is T5's task.
 *
 * @param root - Project root directory.
 * @param scope - Which page family this run claims.
 * @returns One `info` finding per (page, concept) pair.
 */
export async function checkMissingLinks(
  root: string,
  scope: PageScope = "generic",
): Promise<LintResult[]> {
  const conceptPages = conceptPagesOf(await readLintPages(root, scope));
  const concepts = conceptPages.map((page) => conceptOf(page));
  return conceptPages.flatMap((page) => findingsOnPage(page, concepts));
}

/**
 * Measure A7 for this run: the missing links, over every concept page the run examined.
 *
 * `count` is derived from `items`, so the substrate's "a positive count must name its
 * findings" invariant cannot be satisfied by accident, and both numbers describe the same
 * run: the findings came from the rule over these pages, and the population is the candidate
 * pairs those pages put in front of it.
 *
 * THE POPULATION IS PAIRS, NOT PAGES, and that is a correction the substrate itself forced
 * (S5a, L8). `count` is one finding per (page, concept) pair, so a page count cannot bound
 * it: three pages naming each other produce six findings, and `buildHealthReportV1` refuses
 * `count > population` as `no-verificado` — an axis that goes dark precisely when it finds
 * something. Counting the pairs examined makes the numerator a subset of the denominator by
 * construction, and the same identities the rule matched against supply it, so the two
 * numbers cannot disagree about what a concept is.
 *
 * IT DOES NOT RE-MATCH ANYTHING. Each item carries the finding the rule produced, so a second
 * matching pass here could disagree with the findings it is supposed to be explaining. Same
 * division as A4 and A6: the rule decides, the axis counts the findings against its
 * denominator.
 *
 * An empty population is passed through UNTOUCHED: `buildHealthReportV1` refuses "a count over
 * nothing" as `no-verificado`, and that judgement belongs in one place.
 *
 * @param pages - Every page this run examined.
 * @param findings - This run's findings, as the rule reported them.
 * @returns A7's measurement, unlinked concepts named.
 */
export function measureMissingLinks(
  pages: readonly LintPage[],
  findings: readonly LintResult[],
): HealthAxisMeasurementV1 {
  const concepts = conceptPagesOf(pages).map((page) => conceptOf(page));
  const items = findings
    .filter((finding) => finding.rule === MISSING_LINK_RULE)
    .filter((finding) => isConceptPage(finding.file))
    .map((finding) => itemOf(finding));
  return {
    count: items.length,
    population: candidatePairsExamined(concepts),
    populationLabel: MISSING_LINK_POPULATION_LABEL,
    items,
  };
}
