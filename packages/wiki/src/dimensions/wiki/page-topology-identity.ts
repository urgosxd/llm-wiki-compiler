/**
 * @file The ONE derivation of wiki topology identity: a page's qualified id, its node stream key,
 * the wiki link edge's stream key, and the canonicalisation that decides which page owns a name.
 *
 * ## Why this exists as its own pure module
 *
 * Spec S5 is blocking: if two folded-away names of one concept mint two identities, the log holds
 * two half-histories that each look complete, and no projection diff can see it — the duplication is
 * already in the key. So the identity is derived once, here, before T3 emits anything, and it takes
 * its inputs by argument: no database handle, no file, and nothing from `wiki.concept_aliases` (a
 * dead table — `migration_wiki_db_parity.sql:76`). The declarations are the page-side alias facts
 * (`wiki.pages.aliases`), passed in by the caller.
 *
 * ## Why the page id comes from the shared helper instead of a template literal
 *
 * `wiki.curated_links.source_page_id`/`target_page_id` already carry `concepts/<slug>`
 * (`curated-links-row-store.ts:49-51`), so a second spelling of that grammar would be a second
 * definition of the same identity, free to drift. `qualifiedPageId` is the repository's one
 * qualified-page-id definition, and `WIKI_PAGE_DIRECTORY` is read off `CONCEPTS_DIR` rather than
 * re-typed, for the same reason. `WIKI_PAGE_DIRECTORY` is a constant and never a parameter: this
 * feature versions the concepts directory, and a caller that could choose another directory would
 * need its own identity decision.
 *
 * ## Why ONE edge type, with both claim axes absent
 *
 * Spec S3 declares one authoritative edge for the whole wiki link graph, and both stored shapes —
 * `wiki.pages.links` and `wiki.curated_links` — are projections of it. A mention and a curated link
 * to the same target are therefore the SAME edge, not two: `polarity` and `modality` are `null`
 * because a link states no claim force, and the identity is exactly
 * `(from, to, WIKI_LINK_EDGE_TYPE, null, null)`. Encoding that tuple through the store's
 * `edgeStreamKey` is what keeps both projections pointing at one stream.
 *
 * ## Why canonicalisation is inherited rather than invented
 *
 * D3: a merged-away name never reaches a page of its own — `bindConceptsToCanonicalNames` rewrites
 * the run's extractions to the canonical name before any page is written, the loser page is
 * ORPHANED rather than deleted, and the resolver's row source filters orphaned pages out. The
 * surviving page carries the folded names in `wiki.pages.aliases`. Canonicalising from those facts
 * is reusing the decision the compile already took; inventing a second rule (a similarity score, a
 * merge tier) would be a product decision this feature may not make, which is why
 * `canonicalConceptKey` is deliberately not used here: deciding that two names are one concept is a
 * different question from deciding which page owns a name.
 *
 * Alias matching uses the repository's slug rule (`slugify`) on the alias DISPLAY name, because the
 * stored aliases are display names (`"Network Science"`), not slugs, and the page slug beside them is
 * slug-shaped. One matcher, the same one the compiler uses to form the slug in the first place.
 *
 * ## Why the own rule wins, and what the walk refuses
 *
 * A page is its own identity: when a name is both a page's own slug and another page's folded-away
 * name, the page wins, because the other page's alias list is describing a merge that the compile
 * did not take. That precedence is asserted for the queried name, and it is why a corrupted alias
 * list cannot take a real page's identity away from it.
 *
 * A declaration that designates another PAGE that itself designates a third is followed, as the spec
 * requires, and the walk is bounded by the names it has already seen: re-entering one is a cycle in
 * stored aliases, i.e. data corruption, and it is REFUSED with {@link WikiIdentityCycleError} naming
 * the slugs walked rather than looping. A compile that hangs is worse than a compile that reports
 * corrupt aliases, and a repeated name can never be a legitimate canonical answer — it has two.
 * A page that designates ITSELF is not a hop at all: it resolves to itself.
 *
 * ## Why a name two pages claim designates nothing, and why that rule is inherited
 *
 * The page set arrives in BACKEND order (`listStoredPagesUnfiltered`, `readdir`), and a replay must
 * derive the same key from the same log, so no part of this module may depend on which declaration
 * was read first. Two different pages claiming one display name is therefore a name that
 * designates NOTHING: {@link canonicalWikiSlug} returns `null` for it rather than picking a
 * claimant. This is not a policy invented here — it is `uniqueTitleMap`
 * (`compiler/link-anchoring.ts:225-242`), the repository's own rule for exactly this shape: a title
 * two pages both declare is left OUT, "because a wrong target is worse than a visibly unresolved
 * one". The same page claiming a name more than once is not a conflict: it keeps its own name.
 * The two cases stay distinct — an ambiguity is a legitimate state that resolves to nothing, while a
 * ring is corrupt data and is refused.
 *
 * Ambiguity suppresses the DESIGNATION, never the NODE. A page that exists is a node in the log
 * whether or not any display name can unambiguously designate it; only the OUTGOING link resolves to
 * nothing, and a link that did not resolve is not an edge (S6). A claimant's own slug is therefore
 * unaffected: the own rule below answers before the alias walk is even consulted.
 *
 * ## Why the nameless-slug refusal lives here
 *
 * A node's identity is ONE composite component (`concepts/<slug>`), so the store's own emptiness
 * test cannot see an empty page-part behind the directory prefix: `""` and `"   "` would both key to
 * `["concepts/"]`, silently minting a node that names nothing. The same refusal is therefore applied
 * to the page-part — with the store's own error type and component name, and never caught here — so
 * the rejected identity surfaces as the layer's typed error instead of a keyed nameless node.
 */
import path from "node:path";

import { InvalidStreamKeyError, edgeStreamKey, nodeStreamKey } from "@repo/foundation/graph-events";

import { CONCEPTS_DIR } from "../../utils/constants.js";
import { slugify } from "../../utils/markdown.js";
import { qualifiedPageId } from "../../utils/page-id.js";

/** The one directory wiki concept pages live in, as the qualified page id spells it. */
export const WIKI_PAGE_DIRECTORY: string = path.basename(CONCEPTS_DIR);

/**
 * The relation type of every wiki link edge.
 *
 * One type for the whole link graph (S3): a mention and a curated link to the same target are the
 * same edge, so neither shape may state a type of its own.
 */
export const WIKI_LINK_EDGE_TYPE = "links-to";

/**
 * One page's alias facts, as `wiki.pages.aliases` holds them.
 *
 * `aliases` are the folded-away DISPLAY names the page carries, not slugs.
 */
export interface WikiPageAliasDeclaration {
  /** The page's own slug, already slug-shaped. */
  readonly slug: string;
  /** The display names a merge folded into this page. */
  readonly aliases: readonly string[];
}

/**
 * Refused resolution: the alias declarations designate each other in a ring.
 *
 * Typed rather than a bare `Error` because the caller acts on it: a compile that meets this must
 * report corrupt alias data, and {@link slugs} is what it names.
 */
export class WikiIdentityCycleError extends Error {
  /** The slugs walked, in order, ending with the one that closed the ring. */
  readonly slugs: readonly string[];

  /**
   * @param slugs - The slugs walked, ending with the name that was re-entered.
   */
  constructor(slugs: readonly string[]) {
    super(`wiki identity cycle: ${slugs.join(" -> ")}`);
    this.name = "WikiIdentityCycleError";
    this.slugs = [...slugs];
  }
}

/**
 * Build the qualified page id of a concept page.
 *
 * @param slug - The page's slug.
 * @returns `concepts/<slug>`, as the curated-links rows spell it.
 */
export function wikiPageId(slug: string): string {
  return qualifiedPageId(WIKI_PAGE_DIRECTORY, slug);
}

/**
 * Refuse a slug that names no page.
 *
 * @param slug - The caller's slug.
 * @param component - Which identity component it is, named in the refusal.
 * @throws InvalidStreamKeyError when the slug is empty or whitespace-only.
 */
function refuseNamelessSlug(slug: string, component: string): void {
  if (slug.trim().length === 0) throw new InvalidStreamKeyError(component, "empty-component");
}

/**
 * The node stream key of one concept page: its qualified id, as the store encodes a node.
 *
 * @param slug - The page's own slug.
 * @returns The stream key, e.g. `["concepts/networks"]`.
 * @throws InvalidStreamKeyError when the slug names no page.
 */
export function wikiNodeStreamKey(slug: string): string {
  refuseNamelessSlug(slug, "identityKey");
  return nodeStreamKey(wikiPageId(slug));
}

/**
 * The stream key of the wiki link edge between two pages, in the stated direction.
 *
 * `from` and `to` are distinct components of the identity, so `a -> b` and `b -> a` are two edges.
 *
 * @param fromSlug - The linking page's slug.
 * @param toSlug - The linked page's slug.
 * @returns The stream key of `(from, to, WIKI_LINK_EDGE_TYPE, null, null)`.
 * @throws InvalidStreamKeyError when either slug names no page.
 */
export function wikiEdgeStreamKey(fromSlug: string, toSlug: string): string {
  refuseNamelessSlug(fromSlug, "from");
  refuseNamelessSlug(toSlug, "to");
  return edgeStreamKey({
    from: wikiPageId(fromSlug),
    to: wikiPageId(toSlug),
    type: WIKI_LINK_EDGE_TYPE,
    polarity: null,
    modality: null,
  });
}

/**
 * The declared display names, split by whether they name one page.
 *
 * `owners` holds the names exactly one page declares, and `ambiguous` the names two different pages
 * declare — kept as a separate set rather than as a sentinel value so a caller cannot accidentally
 * treat "two claimants" as a page id.
 */
interface AliasDesignations {
  /** Slugified display name → the one page that declares it. */
  readonly owners: ReadonlyMap<string, string>;
  /** Slugified display names two different pages declare, and which therefore designate nothing. */
  readonly ambiguous: ReadonlySet<string>;
}

/**
 * Index the declarations by the slug their folded-away names match.
 *
 * A name two DIFFERENT pages declare is deleted and never re-admitted, exactly as `uniqueTitleMap`
 * (`compiler/link-anchoring.ts:225-242`) does for titles: the caller cannot tell which page the name
 * meant, and the page set arrives in backend order, so any winner here would be an artefact of read
 * order. The same page declaring a name twice is not a conflict and keeps its name. A display name
 * that slugs to nothing designates nothing and is skipped: it could only ever match a query that
 * names no page.
 *
 * @param declarations - The canonical declaration set.
 * @returns The names that designate one page, and the names that designate none because two claim
 *   them.
 */
function aliasesByDisplayName(
  declarations: readonly WikiPageAliasDeclaration[],
): AliasDesignations {
  const owners = new Map<string, string>();
  const ambiguous = new Set<string>();

  for (const declaration of declarations) {
    for (const alias of declaration.aliases) {
      const displaySlug = slugify(alias);
      if (displaySlug.length === 0 || ambiguous.has(displaySlug)) continue;
      const seen = owners.get(displaySlug);
      if (seen !== undefined && seen !== declaration.slug) {
        owners.delete(displaySlug);
        ambiguous.add(displaySlug);
        continue;
      }
      owners.set(displaySlug, declaration.slug);
    }
  }

  return { owners, ambiguous };
}

/**
 * Follow alias designations from one name until the walk settles.
 *
 * @param start - The slugified name to start from.
 * @param designations - The declared names, split by whether they designate one page.
 * @returns The designated slug, or `null` when nothing designates the start, or when the walk ends
 *   at a name two pages claim.
 * @throws WikiIdentityCycleError when the walk re-enters a name it has already visited.
 */
function walkAliasDesignations(start: string, designations: AliasDesignations): string | null {
  const walked: string[] = [start];
  let current = start;

  for (
    let next = designations.owners.get(current);
    next !== undefined;
    next = designations.owners.get(current)
  ) {
    if (next === current) return current;
    if (walked.includes(next)) throw new WikiIdentityCycleError([...walked, next]);
    walked.push(next);
    current = next;
  }

  if (walked.length === 1 || designations.ambiguous.has(current)) return null;
  return current;
}

/**
 * Resolve one name to the slug of the page that owns it.
 *
 * A page's own slug resolves to itself, whatever aliases it or another page declare. The own rule is
 * checked on the name AS GIVEN and on the slug it forms, so a page's identity does not depend on
 * which of the two spellings a caller happened to pass: `networks` and `Networks` resolve to the page
 * `networks`, never to a page whose alias list claims that display name. Anything else is an alias
 * designation, matched with the repository's slug rule on the display name and followed through the
 * declaration set while the walk keeps producing new names.
 *
 * A name two different pages claim designates NOTHING, in either declaration order — the rule
 * `uniqueTitleMap` already applies to titles. Ambiguity suppresses the designation only: this page's
 * own slug never depends on it, because the own rule answers first.
 *
 * @param slug - The slug, or display name, to resolve.
 * @param declarations - The canonical declaration set the resolver sees.
 * @returns The canonical slug, or `null` when nothing declares the name and when two pages claim
 *   it.
 * @throws WikiIdentityCycleError when stored aliases designate a ring.
 */
export function canonicalWikiSlug(
  slug: string,
  declarations: readonly WikiPageAliasDeclaration[],
): string | null {
  const ownSlugs = new Set(declarations.map((declaration) => declaration.slug));
  if (ownSlugs.has(slug)) return slug;
  const asSlug = slugify(slug);
  if (ownSlugs.has(asSlug)) return asSlug;
  return walkAliasDesignations(asSlug, aliasesByDisplayName(declarations));
}

/**
 * The node stream key of the page that canonically owns a name.
 *
 * @param slug - The slug, or display name, to resolve.
 * @param declarations - The canonical declaration set the resolver sees.
 * @returns The canonical node stream key, or `null` when nothing declares the name and when two
 *   pages claim it.
 * @throws WikiIdentityCycleError when stored aliases designate a ring.
 */
export function canonicalWikiNodeStreamKey(
  slug: string,
  declarations: readonly WikiPageAliasDeclaration[],
): string | null {
  const canonical = canonicalWikiSlug(slug, declarations);
  return canonical === null ? null : wikiNodeStreamKey(canonical);
}
