/**
 * @file src/linter/page-identity.ts
 * @description Page identity for the deterministic maintenance axes (S3, S7 of
 * `odd/tasks/wiki-maintenance-checks.md`, T1): what a page is CALLED, derived from the
 * two things the linter already holds — its path and its raw markdown — plus the ONE
 * normalizer every string comparison in those axes goes through.
 *
 * ## Why one derivation instead of one per axis
 *
 * C2 matches concept names against page bodies and C3 compares titles across the corpus.
 * Each one needs "the names this page answers to". Deriving that inside each axis would
 * let the two disagree about what a page is called while both report on the same corpus —
 * the same two-truths defect S7 forbids for links, one field over. So the derivation is a
 * single pure function here, and the axes consume its output.
 *
 * ## Why the frontmatter reader is not re-implemented
 *
 * `parseFrontmatter` (`packages/wiki/src/utils/markdown.ts`) is the parse the rest of the
 * linter already trusts, and `linter/corpus.ts` rebuilds row-backed pages with
 * `buildFrontmatter` precisely so this parse yields the same fields a file would. A second
 * YAML reader here would answer differently for row pages than for files, silently.
 *
 * ## Every fallback is stated, none is a guess
 *
 * A page with no frontmatter still has an identity: the slug comes from the path, and the
 * title falls back to the slug. Nothing is synthesized from a body heading, because a
 * heading is prose and this module reports names, not interpretations (S1).
 *
 * ## Report only
 *
 * Both exports are pure: no file is read, nothing is written, and the page this module
 * describes is unchanged by describing it.
 */

import path from "node:path";
import { parseFrontmatter } from "../utils/markdown.js";

/**
 * A page's identity as the maintenance axes address it.
 *
 * `aliases` is always an array — never `undefined` — so a consumer iterating names needs
 * no branch, and an absent alias list and an empty one mean the same thing: no extra names.
 */
export interface PageIdentity {
  /** The page's slug: frontmatter `slug`, else its file stem. */
  readonly slug: string;
  /** The page's title: frontmatter `title`, else the slug. */
  readonly title: string;
  /** Every additional name frontmatter declares, strings only, empty when absent. */
  readonly aliases: readonly string[];
}

/**
 * A frontmatter value as a usable name, or `undefined` when it is not one.
 *
 * "Non-empty string" is exactly that: a string of length greater than zero. No trimming
 * and no other coercion happens here, because a value this module returns is what the
 * page DECLARED; surrounding whitespace is a comparison concern, and comparisons belong to
 * {@link normalizeForMatching}, which every matcher calls.
 *
 * @param value - A raw frontmatter entry, of any type.
 * @returns The string when it is non-empty, `undefined` otherwise.
 */
function nameOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * The alias names a frontmatter `aliases` entry declares.
 *
 * A non-array value yields no aliases rather than a single-string alias: `aliases: foo` is
 * a malformed declaration, and reading it as one alias would let a typo quietly widen what
 * C2 matches. Non-string and empty entries inside a valid array are dropped for the same
 * reason — they name nothing.
 *
 * @param value - The raw `aliases` frontmatter entry.
 * @returns The declared names, in declaration order, strings only.
 */
function aliasesOf(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(nameOrUndefined)
    .filter((alias): alias is string => alias !== undefined);
}

/**
 * Derive a page's slug, title and aliases from what the linter already has.
 *
 * Pure: same inputs, same identity, nothing read or written.
 *
 * The slug is frontmatter `slug` when that is a non-empty string, else the file basename
 * without its extension — the same stem `links-axis.ts` reports a page under, derived here
 * once so no axis invents its own. The title is frontmatter `title` when that is a
 * non-empty string, else the slug, so every page answers to at least one name.
 *
 * @param filePath - The page's path as the lint run reports it.
 * @param content - The page's full markdown, frontmatter block included.
 * @returns The page's identity, aliases always an array.
 */
export function derivePageIdentity(filePath: string, content: string): PageIdentity {
  const { meta } = parseFrontmatter(content);
  const slug = nameOrUndefined(meta.slug) ?? path.basename(filePath, ".md");
  const title = nameOrUndefined(meta.title) ?? slug;
  return { slug, title, aliases: aliasesOf(meta.aliases) };
}

/**
 * The ONE normalization every name comparison in the maintenance axes goes through.
 *
 * Three convergences and no others: Unicode lowercase, trim, and internal whitespace runs
 * collapsed to a single space. C2 and C3 share it so a name that matches in one check
 * matches in the other — two normalizers would let the same pair of strings be "the same
 * name" in one report and different in the next.
 *
 * WHAT IS DELIBERATELY ABSENT, and must stay absent: no accent stripping, no punctuation
 * removal, no slugification. Each of those would widen every comparison silently, turning
 * a declared exact matcher into a fuzzy one nobody declared or measured, and an axis whose
 * matching rule is not the one it states is worse than no axis.
 *
 * @param value - Any string: a page name, a title, or a body.
 * @returns The value normalized for exact comparison.
 */
export function normalizeForMatching(value: string): string {
  return value.toLowerCase().replace(/\s+/gu, " ").trim();
}
