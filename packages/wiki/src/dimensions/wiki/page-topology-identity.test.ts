/**
 * @file S5 of `odd/tasks/wiki-event-sourced-topology.md`: a wiki node's identity is canonicalised
 * BEFORE any event is emitted, so one concept reached through two of its folded-away names yields
 * ONE stream key rather than two.
 *
 * ## Why the declarations carry DISPLAY names
 *
 * `wiki.pages.aliases` holds the names a merge folded away, spelled as they were extracted
 * (`foldedNamesByGroupSlug`), not as slugs — so `"Network Science"` is what a page declares, and the
 * identity it designates is the page's OWN slug. A fixture that declared aliases already slugified
 * would pass through an exact-match shortcut and never exercise the repository's slug rule, which
 * is the half of the derivation that can silently disagree with the stored page slug.
 *
 * ## Why the keys are asserted against their encoded bytes
 *
 * A test that only compared two derived keys with each other would pass by returning a constant, or
 * by returning every queried name unchanged whenever the two happen to coincide. The keys are
 * therefore also pinned to the encoded tuple the store's unique
 * `(stack_id, graph_kind, stream_kind, stream_key, stream_version)` constraint partitions on.
 *
 * ## Why the cycle case asserts the walked path
 *
 * "It terminates" is not observable on its own: the failure this guards is a compile that hangs, and
 * vitest would report a timeout rather than telling a reader what the corrupted data was. The typed
 * error names the slugs it walked, which is at once the proof that the walk stopped, the diagnostic
 * an operator needs, and the boundary that keeps a corrupt alias set from becoming a log of two
 * half-histories.
 */
import { describe, expect, it } from "vitest";

import { InvalidStreamKeyError } from "@repo/foundation/graph-events";

import {
  WIKI_LINK_EDGE_TYPE,
  WIKI_PAGE_DIRECTORY,
  WikiIdentityCycleError,
  canonicalWikiNodeStreamKey,
  canonicalWikiSlug,
  wikiEdgeStreamKey,
  wikiNodeStreamKey,
  wikiPageId,
  type WikiPageAliasDeclaration,
} from "./page-topology-identity.js";

/** One page whose merge folded two display names away, exactly as `wiki.pages.aliases` holds them. */
const NETWORKS: readonly WikiPageAliasDeclaration[] = [
  { slug: "networks", aliases: ["Networks", "Network Science"] },
];

/** A second, independent concept, so a shared key cannot be mistaken for a constant. */
const DISTRIBUTED: readonly WikiPageAliasDeclaration[] = [
  { slug: "distributed-systems", aliases: ["Distributed Systems"] },
];

/** Both concepts in one declaration set: what a real compile passes. */
const BOTH: readonly WikiPageAliasDeclaration[] = [...NETWORKS, ...DISTRIBUTED];

/**
 * Corrupt data: page `graph-theory` claims `networks` as a folded-away name while page `networks`
 * exists. The own rule must win, because a page is its own identity.
 */
const CLAIMED_ELSEWHERE: readonly WikiPageAliasDeclaration[] = [
  { slug: "graph-theory", aliases: ["Networks"] },
  { slug: "networks", aliases: [] },
];

/**
 * Corrupt data of the other kind: two pages each declare the other's name as folded away, and a
 * third name designates the ring. Following designations would never terminate without a bound.
 */
const MUTUAL: readonly WikiPageAliasDeclaration[] = [
  { slug: "alpha", aliases: ["Beta", "First Name"] },
  { slug: "beta", aliases: ["Alpha"] },
];

/**
 * A display name two DIFFERENT pages claim: `uniqueTitleMap` resolves that to nothing, because a
 * wrong target is worse than a visibly unresolved one, and because the page set arrives in backend
 * order — whichever page came first must not decide the identity.
 *
 * The two pages spell the name differently and that is the ordinary case, not a curve ball: the
 * compiler forms slugs, so `Shared Name` and `Shared-Name` are ONE name claimed twice.
 */
const CLAIMED_TWICE: readonly WikiPageAliasDeclaration[] = [
  { slug: "alpha", aliases: ["Shared Name"] },
  { slug: "beta", aliases: ["Shared-Name"] },
];

/** The SAME two declarations, passed in the opposite order. */
const CLAIMED_TWICE_REVERSED: readonly WikiPageAliasDeclaration[] = [
  { slug: "beta", aliases: ["Shared-Name"] },
  { slug: "alpha", aliases: ["Shared Name"] },
];

/** One page claiming a name twice — as a repeated alias, and as a repeated declaration. */
const REPEATED_BY_ONE: readonly WikiPageAliasDeclaration[] = [
  { slug: "gamma", aliases: ["Repeated Name", "Repeated Name"] },
  { slug: "gamma", aliases: ["Repeated Name"] },
];

/** `First` designates page `alpha`, whose display name `Alpha` is claimed by `beta` as well. */
const CHAIN_INTO_AMBIGUOUS: readonly WikiPageAliasDeclaration[] = [
  { slug: "alpha", aliases: ["Alpha", "First"] },
  { slug: "beta", aliases: ["Alpha"] },
];

describe("canonicalisation of the wiki node identity", () => {
  it("keys one concept reached through either folded-away name to ONE node stream", () => {
    const own = canonicalWikiNodeStreamKey("networks", NETWORKS);
    const throughDisplayAlias = canonicalWikiNodeStreamKey("Networks", NETWORKS);
    const throughOtherAlias = canonicalWikiNodeStreamKey("Network Science", NETWORKS);

    expect(throughDisplayAlias).toBe(own);
    expect(throughOtherAlias).toBe(own);
    expect(throughOtherAlias).toBe('["concepts/networks"]');
  });

  it("keys a second concept separately, so the shared key above is not a constant", () => {
    const networks = canonicalWikiNodeStreamKey("Network Science", BOTH);
    const distributed = canonicalWikiNodeStreamKey("Distributed Systems", BOTH);

    expect(distributed).toBe('["concepts/distributed-systems"]');
    expect(distributed).not.toBe(networks);
  });

  it("resolves a page's own slug to itself even when another page declares it", () => {
    expect(canonicalWikiSlug("networks", CLAIMED_ELSEWHERE)).toBe("networks");
    expect(canonicalWikiSlug("Networks", CLAIMED_ELSEWHERE)).toBe("networks");
    expect(canonicalWikiNodeStreamKey("networks", CLAIMED_ELSEWHERE)).toBe('["concepts/networks"]');
  });
});

describe("refusals around the wiki node identity", () => {
  it("refuses a cycle in stored aliases, naming the slugs it walked", () => {
    let refused: unknown;
    try {
      canonicalWikiSlug("First Name", MUTUAL);
    } catch (error) {
      refused = error;
    }

    expect(refused).toBeInstanceOf(WikiIdentityCycleError);
    expect((refused as WikiIdentityCycleError).slugs).toEqual([
      "first-name",
      "alpha",
      "beta",
      "alpha",
    ]);
  });

  it("returns null for a name nothing declares", () => {
    expect(canonicalWikiSlug("postgres", BOTH)).toBeNull();
    expect(canonicalWikiNodeStreamKey("postgres", BOTH)).toBeNull();
  });

  it("keeps a display name the same page claims more than once", () => {
    expect(canonicalWikiSlug("Repeated Name", REPEATED_BY_ONE)).toBe("gamma");
    expect(canonicalWikiNodeStreamKey("Repeated Name", REPEATED_BY_ONE)).toBe(
      '["concepts/gamma"]',
    );
  });
});

describe("ambiguity in the declared names", () => {
  it("designates nothing for a name two different pages claim, in either order", () => {
    expect(canonicalWikiSlug("Shared Name", CLAIMED_TWICE)).toBeNull();
    expect(canonicalWikiSlug("Shared Name", CLAIMED_TWICE_REVERSED)).toBeNull();
    expect(canonicalWikiNodeStreamKey("Shared Name", CLAIMED_TWICE_REVERSED)).toBeNull();
  });

  it("resolves nothing when a chain runs INTO a name two pages claim", () => {
    expect(canonicalWikiSlug("First", CHAIN_INTO_AMBIGUOUS)).toBeNull();
    expect(canonicalWikiNodeStreamKey("First", CHAIN_INTO_AMBIGUOUS)).toBeNull();
  });
});

describe("the node of a page whose name is disputed", () => {
  it("keeps each claimant's own node key, in either declaration order", () => {
    for (const declarations of [CLAIMED_TWICE, CLAIMED_TWICE_REVERSED]) {
      expect(canonicalWikiNodeStreamKey("alpha", declarations)).toBe('["concepts/alpha"]');
      expect(canonicalWikiNodeStreamKey("beta", declarations)).toBe('["concepts/beta"]');
    }
  });

  it("never derives a key from the disputed name, in any spelling", () => {
    const spellings = ["Shared Name", "shared-name", "Shared-Name"];
    const derivedFromName = spellings.map((spelling) =>
      canonicalWikiNodeStreamKey(spelling, CLAIMED_TWICE),
    );
    const ownPageKeys = ["alpha", "beta"].map((slug) =>
      canonicalWikiNodeStreamKey(slug, CLAIMED_TWICE),
    );

    expect(spellings.map((spelling) => canonicalWikiSlug(spelling, CLAIMED_TWICE))).toEqual([
      null,
      null,
      null,
    ]);
    expect(derivedFromName).toEqual([null, null, null]);
    expect(ownPageKeys).toEqual(['["concepts/alpha"]', '["concepts/beta"]']);
    expect(ownPageKeys.some((key) => key !== null && derivedFromName.includes(key))).toBe(false);
  });
});

describe("stream keys of the wiki topology", () => {
  it("pins the one page directory and the qualified id it spells", () => {
    expect(WIKI_PAGE_DIRECTORY).toBe("concepts");
    expect(wikiPageId("networks")).toBe("concepts/networks");
    expect(WIKI_LINK_EDGE_TYPE).toBe("links-to");
  });

  it("keeps the two ends of a link edge distinct and the key stable", () => {
    const forward = wikiEdgeStreamKey("a", "b");
    const backward = wikiEdgeStreamKey("b", "a");

    expect(forward).toBe(JSON.stringify(["concepts/a", "concepts/b", WIKI_LINK_EDGE_TYPE, null, null]));
    expect(forward).not.toBe(backward);
    expect(wikiEdgeStreamKey("a", "b")).toBe(forward);
  });

  it("refuses a nameless slug through the stream-key layer instead of keying it", () => {
    expect(() => wikiNodeStreamKey("")).toThrow(InvalidStreamKeyError);
    expect(() => wikiNodeStreamKey("   ")).toThrow(InvalidStreamKeyError);
    expect(() => wikiEdgeStreamKey("a", "  ")).toThrow(InvalidStreamKeyError);
  });
});
