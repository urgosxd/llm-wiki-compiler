/**
 * @file The ONE derivation of the resolver's INDEX MEMBERSHIP: which pages a wikilink mention can
 * resolve to at all.
 *
 * ## Why this is a module, and why it is the port's to apply and not a caller's to supply
 *
 * `resolvedTargets` keeps a target only when the caller's `known` set holds the page it names, so
 * every fact this feature states is filtered by a MEMBERSHIP SET. Two sites once supplied one from
 * their own listing: the resolver from its index (`buildTitleIndex`) and the post-seam stages from
 * the page SCAN (`page-scan-source.ts`), which keeps ORPHANED rows on purpose because its other
 * consumers classify them rather than hide them. Those two sets agreed by coincidence and not by
 * construction, and the day they stopped agreeing the emitter would state an edge the index does
 * not hold while every count still balanced — the exact defect class this feature exists to make
 * impossible.
 *
 * So the rule lives here, once, and it is applied in two places only: where the INDEX is built
 * (`indexFromSource`, `buildTitleIndex`) and where the PORT derives the membership a post-seam
 * `rewrite` is judged against (`createIndexMembershipSource`). No compile stage passes a set: a
 * site that cannot see a membership cannot supply a different one.
 *
 * ## What the rule is
 *
 * A page is a member when it can be a wikilink TARGET, which is the eligibility the resolver has
 * always applied to its own corpus: it carries a title (an untitled page can be linked from
 * nowhere without a slug) and it is not ORPHANED. Orphaning is how this wiki retires an identity
 * that was merged away (D3), so an orphaned page is absent from the index by design, and a mention
 * naming one resolves to nothing — it is not an edge (S6).
 */

/** The fields the membership rule reads: the two that decide, and the identity it is keyed by. */
export interface IndexMemberCandidate {
  /** The page's bare slug, the key every edge and node stream is stated under. */
  readonly slug: string;
  /** The page's title. An empty title is a page no mention can name. */
  readonly title: string;
  /** Whether the identity was retired. Absent reads as false, which is what the rows mean. */
  readonly orphaned?: boolean;
}

/**
 * Whether a page is a member of the resolver's index — the rule, stated once.
 *
 * @param page - The page's title and retirement state.
 * @returns True when a mention of this page can resolve to an edge.
 */
export function isIndexMember(page: IndexMemberCandidate): boolean {
  return page.title.length > 0 && page.orphaned !== true;
}

/**
 * The slugs of the pages that ARE the resolver's index.
 *
 * This is the value `resolvedTargets` must be narrowed by, at every site that resolves a body
 * outside the resolution seam: the same rule the index itself is filtered with, over the same
 * corpus, so the two cannot describe different wikis.
 *
 * @param pages - The corpus, as the caller's source reported it, orphans included.
 * @returns The slugs a mention can resolve to.
 */
export function indexMembershipOf(pages: readonly IndexMemberCandidate[]): ReadonlySet<string> {
  return new Set(pages.filter(isIndexMember).map((page) => page.slug));
}
