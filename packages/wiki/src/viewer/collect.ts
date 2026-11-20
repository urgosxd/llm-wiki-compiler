/**
 * Viewer-facing page collector.
 *
 * Consumes the structural records produced by `src/wiki/collect.ts` and
 * decorates each one with the fields the HTTP server needs:
 *   - namespaced `id` (`concepts/<slug>` or `queries/<slug>`)
 *   - `outgoingLinks` resolved against the in-memory page list using the
 *     bare-slug precedence rule (concepts win over queries)
 *   - `citations` extracted via `extractClaimCitations`
 *   - stable `ViewerWarning` objects derived from `parseStatus` flags
 *
 * Unlike the export collector, this layer never drops a page: pages with
 * missing or malformed frontmatter are retained with a warning so users
 * can navigate to them and see what is wrong.
 *
 * A NON-DEFAULT profile's typed entity pages go through
 * {@link decorateEntityPages} instead, which reuses the SAME decoration
 * primitives over the shared `collectEntityPages` output rather than opening a
 * second collector.
 */

import { collectRawWikiPages, extractWikilinkSlugs, extractWikilinkTargets } from "../wiki/collect.js";
import type { PageContentSeam } from "../dimensions/wiki/page-content-seam.js";
import type { RawWikiPage } from "../wiki/collect.js";
import { extractClaimCitations, slugify } from "../utils/markdown.js";
import { parseQualifiedPageId } from "../utils/page-id.js";
import type { DefaultViewerPage, PageId, ViewerPage, ViewerPageId, ViewerWarning } from "./types.js";
import type { PageDirectory } from "../export/types.js";
import type { EntityPage } from "../profile/types.js";
import type { PageFreshness } from "../freshness/types.js";

/**
 * Minimal page shape `resolveBareSlug` needs to find a target. Accepts the
 * widened `ViewerPageId`/directory so the whole snapshot page list can be passed
 * without filtering; only `concepts` entries are ever matched, and
 * {@link defaultPageId} re-narrows a match to its concrete `PageId`.
 */
type PageIndexEntry = {
  /**
   * The entry's own identity, carried for the caller and never read here: every
   * match is re-identified by {@link defaultPageId} from the directory and slug.
   *
   * Typed `string` rather than {@link ViewerPageId} so a caller can pass the ANSWER
   * CITATION index, whose retained ids may still name a published `queries/<slug>`
   * while the saved-answer destination is an open decision
   * (`odd/tasks/wiki-concepts-only.md`, S6). Widening the caller's id type instead
   * would put the removed category back into `PageId`.
   */
  id: string;
  pageDirectory: ViewerPage["pageDirectory"];
  slug: string;
  /** Declared frontmatter aliases, used as a resolution fallback after exact slug. */
  aliases?: readonly string[];
};

/**
 * Build the decorated page list for a project root. Each `ViewerPage`
 * carries its namespaced id, resolved outgoing links, citations, and any
 * `ViewerWarning` objects derived from the underlying `parseStatus` flags.
 * Returns pages in collector order (concepts then queries).
 *
 * @param root - Project root the DISK backend walks.
 * @param seam - What the caller's `withPageContentSeam` resolved, reduced to the seam's
 *   `collect` projection: this collector projects the whole corpus and so can use nothing
 *   else. Omitted, the caller resolved no seam and the FILE backend answers
 *   (`eval/graph-health.ts` is the last such caller on this side); see the read below.
 */
export async function collectViewerPages(
  root: string,
  seam?: Pick<PageContentSeam, "collect">,
): Promise<DefaultViewerPage[]> {
  // ONE read, through the seam, so which backend answered is the seam's decision and never
  // this function's. The absent arm is not a decision taken here either: the legacy adapters
  // (`withRawPageSource`, `withPageSource`) answer `undefined` for the FILE backend, so a
  // caller handing nothing has already had its backend resolved for it and this leg is that
  // answer. It disappears with the last caller that still passes nothing.
  const raw = seam === undefined ? await collectRawWikiPages(root) : await seam.collect();
  return decoratePages(raw);
}


/**
 * Resolve a wikilink target to a namespaced `PageId`. The same logic is used for
 * both per-page outgoing links and `/api/index` link resolution; exporting it here
 * keeps callers from re-implementing the rule and accidentally diverging.
 *
 * `target` is a tokenizer-normalized wikilink target: either a bare slug or a
 * qualified `<namespace>/<slug>` id. A qualified id resolves ONLY inside its own
 * namespace (an explicit namespace is never second-guessed), and a bare slug is
 * resolved in the wiki's one page directory.
 */
export function resolveBareSlug(
  target: string,
  pages: ReadonlyArray<PageIndexEntry>,
): PageId | null {
  const qualified = parseQualifiedPageId(target);
  if (!qualified) return resolveUnqualifiedSlug(target, pages);
  return resolveQualifiedSlug(qualified.namespace, slugify(qualified.pagePart), pages);
}

/** Resolve a qualified id inside its own namespace, rejecting other namespaces. */
function resolveQualifiedSlug(
  namespace: string,
  pagePartSlug: string,
  pages: ReadonlyArray<PageIndexEntry>,
): PageId | null {
  // Typed entity pages are never bare-slug resolution targets either, so only
  // the DEFAULT namespace is addressable here.
  if (namespace !== "concepts") return null;
  if (pagePartSlug.length === 0) return null;
  const page = findPageInDirectory(pages, namespace, pagePartSlug);
  return page ? defaultPageId(namespace, page) : null;
}

/** Resolve a bare slug using the exact-then-alias order. */
function resolveUnqualifiedSlug(
  slug: string,
  pages: ReadonlyArray<PageIndexEntry>,
): PageId | null {
  if (slug.length === 0) return null;
  const concept = findPageInDirectory(pages, "concepts", slug);
  if (concept) return defaultPageId("concepts", concept);
  // Alias fallback: a page whose declared aliases slugify to this target. An
  // exact slug match always wins (above) so a real page is never shadowed by
  // another page's alias.
  const conceptAlias = pages.find((p) => p.pageDirectory === "concepts" && hasAliasSlug(p, slug));
  if (conceptAlias) return defaultPageId("concepts", conceptAlias);
  return null;
}

/**
 * Find the page in `directory` that `target` addresses, EXACT stem match first.
 *
 * A page's `slug` is its RAW filename stem (`wiki/collect.ts` keeps it verbatim,
 * deliberately), while a wikilink target is slugified, so both directions must be
 * compared to reach a title-shaped stem (`7. Subdominios DDD`) by the slug a
 * citation of it produces (`7-subdominios-ddd`).
 *
 * The two passes make that deterministic: when BOTH a page named exactly
 * `7-subdominios-ddd` and a page named `7. Subdominios DDD` exist, the target names
 * the first one literally, so it wins. A single combined pass would return
 * whichever page the scan yielded first, making the resolved identity depend on
 * directory read order.
 */
function findPageInDirectory(
  pages: ReadonlyArray<PageIndexEntry>,
  directory: "concepts" | "queries",
  target: string,
): PageIndexEntry | undefined {
  const candidates = pages.filter((p) => p.pageDirectory === directory);
  return candidates.find((p) => p.slug === target)
    ?? candidates.find((p) => slugify(p.slug) === target);
}

/**
 * The concrete `PageId` of a matched DEFAULT page. `directory` is the literal
 * the caller just matched on, so this composes the SAME string
 * {@link buildPageShell} minted for `entry.id` — it just carries the narrow
 * `PageId` type that the widened index entry has given up.
 */
function defaultPageId(directory: PageDirectory, entry: PageIndexEntry): PageId {
  return `${directory}/${entry.slug}`;
}

/** True when any of the page's declared aliases slugifies to `slug`. */
function hasAliasSlug(page: PageIndexEntry, slug: string): boolean {
  return (page.aliases ?? []).some((alias) => slugify(alias) === slug);
}

/**
 * Resolve a list of bare-slug wikilink targets against an in-memory page
 * index and deduplicate the resulting `PageId`s while preserving first-
 * occurrence order. Unresolved targets are dropped.
 */
export function resolveBareSlugList(
  targets: string[],
  pages: ReadonlyArray<PageIndexEntry>,
): PageId[] {
  const seen = new Set<PageId>();
  const ordered: PageId[] = [];
  for (const target of targets) {
    const resolved = resolveBareSlug(target, pages);
    if (resolved && !seen.has(resolved)) {
      seen.add(resolved);
      ordered.push(resolved);
    }
  }
  return ordered;
}

/**
 * Two-pass decoration: build the namespaced id/title/warnings shell for
 * every page first, then resolve wikilink targets against the completed
 * shell. Single-pass would let a page miss links to pages later in the
 * list; the index has to be complete before resolution begins.
 */
function decoratePages(raw: RawWikiPage[]): DefaultViewerPage[] {
  const shells = raw.map(buildPageShell);
  for (const page of shells) {
    const slugTargets = extractWikilinkSlugs(page.body);
    const richTargets = extractWikilinkTargets(page.body);
    page.outgoingLinks = resolveBareSlugList(slugTargets, shells);
    page.danglingLinks = collectDanglingLinks(richTargets, shells);
  }
  return shells;
}

/**
 * Return targets from `targets` that `resolveBareSlug` could not find,
 * deduplicated by slug and in first-occurrence order.
 */
function collectDanglingLinks(
  targets: { slug: string; display: string }[],
  pages: ReadonlyArray<PageIndexEntry>,
): { slug: string; display: string }[] {
  const seen = new Set<string>();
  const dangling: { slug: string; display: string }[] = [];
  for (const t of targets) {
    if (resolveBareSlug(t.slug, pages) === null && !seen.has(t.slug)) {
      seen.add(t.slug);
      dangling.push(t);
    }
  }
  return dangling;
}

/**
 * Build the parts of a `ViewerPage` that do not need cross-page resolution
 * (id, title, citations, warnings). `outgoingLinks` starts empty and is
 * filled in once every shell is built.
 */
function buildPageShell(page: RawWikiPage): DefaultViewerPage {
  const id: PageId = `${page.pageDirectory}/${page.slug}`;
  return {
    id,
    slug: page.slug,
    pageDirectory: page.pageDirectory,
    title: page.title ?? page.slug,
    filePath: page.filePath,
    frontmatter: page.frontmatter,
    body: page.body,
    aliases: readAliases(page.frontmatter),
    outgoingLinks: [],
    citations: extractClaimCitations(page.body),
    warnings: warningsFromParseStatus(page),
    // Placeholder: overwritten by attachFreshness() in buildViewerSnapshot.
    freshness: UNVERIFIED_FRESHNESS,
  };
}

/**
 * Build the `ViewerPage` shell for one typed entity page. `outgoingLinks` starts
 * empty and is filled by {@link decorateEntityPages} once the index is known.
 *
 * Three decorations a default page gets are deliberately NOT emitted here, in
 * each case because the underlying signal does not exist for a typed page rather
 * than because it was overlooked:
 *
 *   - `aliases` — a typed page is never a wikilink resolution target (see
 *     {@link resolveBareSlug}), so declaring aliases on it would resolve
 *     nothing; emitting the field would imply a path that does not exist.
 *   - `warnings` from `parseStatus` — `missing_frontmatter` / `missing_title`
 *     ask whether the page met the DEFAULT profile's frontmatter expectations.
 *     A typed page is bound by its profile's declared field contract instead,
 *     and a violation of THAT is already surfaced authoritatively as a
 *     `field-violation` problem (which also excludes the page). Re-deriving the
 *     default expectation would report a contract the page was never under.
 *     Body-level citation warnings ARE still appended, in `snapshot.ts`, since
 *     those are contract-independent. The starting list is empty rather than
 *     absent so every page carries the same array shape.
 *   - `danglingLinks` — that field exists only to synthesise wikilink ghost
 *     nodes, and typed pages reach the graph as typed nodes/relation edges, not
 *     through the wikilink graph.
 */
function buildEntityPageShell(page: EntityPage): ViewerPage {
  return {
    id: page.id,
    slug: page.slug,
    pageDirectory: page.entityType,
    entityType: page.entityType,
    title: page.title ?? page.slug,
    filePath: page.filePath,
    frontmatter: page.frontmatter,
    body: page.body,
    outgoingLinks: [],
    citations: extractClaimCitations(page.body),
    warnings: [],
    // Placeholder: overwritten by attachFreshness() in buildViewerSnapshot.
    freshness: UNVERIFIED_FRESHNESS,
  };
}

/** Default freshness placeholder — overwritten in the snapshot build. */
const UNVERIFIED_FRESHNESS: PageFreshness = {
  freshnessStatus: "unverified",
  contradicted: false,
  archived: false,
};

/** Read the `aliases` frontmatter field as a string list (empty when absent/malformed). */
function readAliases(frontmatter: Record<string, unknown>): string[] {
  const raw = frontmatter.aliases;
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is string => typeof entry === "string");
}

/**
 * Map the structural `parseStatus` flags from `src/wiki/collect.ts` into
 * stable viewer warnings. Multiple conditions on one page produce
 * multiple warnings; the order here is the order they appear on the
 * page's `warnings[]`.
 */
function warningsFromParseStatus(page: RawWikiPage): ViewerWarning[] {
  const warnings: ViewerWarning[] = [];
  if (!page.parseStatus.hasFrontmatterBlock) {
    warnings.push({
      code: "missing_frontmatter",
      message: `Page "${page.slug}" has no frontmatter block.`,
    });
  } else if (page.parseStatus.malformedFrontmatter) {
    warnings.push({
      code: "malformed_frontmatter",
      message: `Page "${page.slug}" has malformed YAML frontmatter.`,
    });
  }
  if (!page.parseStatus.hasTitle) {
    warnings.push({
      code: "missing_title",
      message: `Page "${page.slug}" has no frontmatter title; displaying slug.`,
    });
  }
  return warnings;
}

