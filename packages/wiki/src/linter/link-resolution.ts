/**
 * @file src/linter/link-resolution.ts
 * @description The ONE answer to "which page does this wikilink name?", extracted from the
 * shipped broken-wikilink rule so no second check can answer it differently
 * (`odd/tasks/wiki-maintenance-checks.md` S7, Manager ruling L5 option B).
 *
 * WHY THIS MODULE EXISTS AT ALL. S7 forbids a report in which two checks disagree about
 * what a link is. `checkBrokenWikilinks` already decides it, but with its decision spread
 * across an inline expression and a private helper in `rules.ts` — unreachable from any
 * other check. So a new check had two options, both wrong: copy the decision (two
 * implementations that can drift apart silently) or invent a second one (the defect).
 * Extracting it gives every consumer the same code, and the drift becomes impossible
 * rather than a convention.
 *
 * THE DISPLAY HALF. `WIKILINK_PATTERN` (`packages/wiki/src/linter/rules.ts`) is
 * `/\[\[([^\]]+)\]\]/g` and captures `target|display` whole, so the pattern is blind to
 * the pipe. The CONSUMER is not: {@link linkTargetSlug} cuts at the first pipe and trims
 * before slugifying, exactly as `rules.ts:102-103` did before this module existed. A
 * consumer that skips this helper — matching the captured text against page slugs
 * directly — reports `concepto|texto` as an unresolvable target while the wiki plainly
 * links `concepto`. That is why the strip lives here and not in each check.
 *
 * WHAT DID NOT MOVE. The pattern stays where it is (`rules.ts`), the set of pages a rule
 * is allowed to see stays the caller's decision, and neither function resolves intent:
 * no near-match shopping, no redirect following, no rewriting. A slug either is in the
 * set the caller built or it is not.
 *
 * REPORT ONLY. Both functions are pure: nothing is read, written or repaired here.
 */

import path from "node:path";
import { slugify } from "../utils/markdown.js";

/**
 * The slug a wikilink's captured target names — the resolution step every link-reading
 * check shares.
 *
 * Reproduces `rules.ts:102-103` exactly: split at the FIRST pipe and keep the target
 * half, TRIM, then `slugify`. What matters is that the SPLIT comes before the slugify,
 * and that is preserved: `slugify` collapses whitespace to hyphens and strips leading and
 * trailing hyphens, so a trim before or after slugifying is unobservable — `[[ beta |Beta]]`
 * yields `beta` either way — while slugifying before splitting is not, because the pipe is
 * deleted and the halves glue together: `concepto|texto` would become `conceptotexto`
 * instead of `concepto`. `slugify` (`packages/wiki/src/utils/markdown.ts:69`) is imported
 * rather than reimplemented for the same reason this module exists: one normalizer, one
 * answer.
 *
 * @param captured - The text `WIKILINK_PATTERN` captured, display half included.
 * @returns The slug a page must have to satisfy the link.
 */
export function linkTargetSlug(captured: string): string {
  return slugify(captured.split("|")[0].trim());
}

/**
 * A page's slug — the key a wikilink target is compared against.
 *
 * MOVED VERBATIM from `buildPageSlugSet` (`rules.ts:64`), semantics unchanged: a page's
 * slug is its file stem lowercased, NOT its frontmatter `slug`. Lowercasing is the whole
 * normalization applied on this side, so a page file and a link target reach the same slug
 * only through the pair of these two functions together. Changing either one changes what
 * resolves, which is exactly why both live in one file.
 *
 * Factored out of the set builder rather than repeated beside it: a consumer that must key
 * ONE page (the orphan check does, to ask which page a target names) would otherwise write
 * the same expression a second time, and the two copies could drift into a resolution that
 * agrees with itself only for whole page sets.
 *
 * @param filePath - A page's path as the lint run reports it.
 * @returns The page's slug, its file stem lowercased.
 */
export function pageSlug(filePath: string): string {
  return path.basename(filePath, ".md").toLowerCase();
}

/**
 * The slugs of a page set — what a wikilink target is compared against.
 *
 * The parameter is `readonly` because the caller decides WHICH pages a link may resolve
 * to — the shipped rule passes its whole lint scope, while a concept-to-concept check
 * passes concept pages only. Same resolution, different population, and that choice is
 * the caller's, not this function's.
 *
 * @param pages - The pages a link target may resolve to.
 * @returns The set of their slugs, from {@link pageSlug}.
 */
export function pageSlugSet(pages: readonly { filePath: string }[]): Set<string> {
  return new Set(pages.map((page) => pageSlug(page.filePath)));
}
