/**
 * @file The wiki's ONE rule for which of a body's links are EDGES: the extraction `pages.links`
 * is filled with, narrowed to the pages this wiki actually holds.
 *
 * ## Why this is a module and not two private functions in the resolver
 *
 * It used to live inside `resolver.ts`, where its only reader was the resolution seam. The
 * post-seam stages (`link-repair`, the reference review) rewrite a page AFTER that seam, so they
 * have no resolved link set to hand the topology port — they must derive one, and the emitter that
 * receives their two bodies is a different module. Copying the rule there would be the second
 * answer to one question, which is the defect this feature is built to avoid: it is not enough for
 * both to be roughly right, because a mention one calls an edge and the other does not is a diff
 * that closes on the next run and never says why.
 *
 * ## What the rule is, and what it refuses
 *
 * A target is kept only when the caller's `known` set holds the page it names (S6), and a target
 * qualified by any namespace but {@link WIKI_PAGE_DIRECTORY} names no page here at all: the wiki
 * holds its pages in ONE directory, which is the same decision `isWikiPageDirectory` enforces at
 * the write boundary. An unresolved mention is not an edge — it is a promise to a page that does
 * not exist, and it would put a node in the log that this wiki's topology does not have. The DROP
 * is a second line of defence rather than the rule itself: the final link gate has already demoted
 * every target that resolves to nothing (`unresolved-target`). What it actually catches is the
 * residue the gate legitimately keeps and a slug lookup cannot answer — a link typed as a page
 * TITLE whose slug differs — which stays in the body and stays out of the log.
 */
import { extractWikilinkSlugs } from "../wiki/collect.js";
import { WIKI_PAGE_DIRECTORY } from "../dimensions/wiki/page-topology-identity.js";

/**
 * The page slugs a body links to, as the ROW WRITER would record them.
 *
 * The extraction is {@link extractWikilinkSlugs}, the very function `buildPage` populates
 * `pages.links` with, so anything derived here is a comparison of two `pages.links` values rather
 * than a second interpretation of the markdown.
 *
 * @param body - The body to read, frontmatter already stripped.
 * @param known - The slugs the caller's page set holds.
 * @returns The resolved target slugs, deduplicated by the extractor.
 */
export function resolvedTargets(body: string, known: ReadonlySet<string>): ReadonlySet<string> {
  const slugs = extractWikilinkSlugs(body).map(pageSlugOfTarget);
  return new Set(slugs.filter((slug): slug is string => slug !== null && known.has(slug)));
}

/**
 * The page slug a link target names, or null when it names another namespace.
 *
 * `[[networks]]` is a bare slug and `[[concepts/networks]]` is a page id; a target qualified by
 * any other namespace names no wiki page, because the wiki holds its pages in ONE directory.
 *
 * @param target - A normalized wikilink target, as the extractor produced it.
 * @returns The page's bare slug, or null.
 */
function pageSlugOfTarget(target: string): string | null {
  const separator = target.lastIndexOf("/");
  if (separator === -1) return target;
  return target.slice(0, separator) === WIKI_PAGE_DIRECTORY ? target.slice(separator + 1) : null;
}
