/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/prose-candidates.ts
 * @description The KG side's acceptance of prose candidates: the dedupe key, the cache key
 * material and the finding identity tuple the semantic engine's caller needs — and nothing that
 * emits a finding or calls a client.
 *
 * ## Why candidates arrive as a parameter
 *
 * `core/semantic/assess.ts` states the boundary: the engine decides one pair and "pairs come from
 * the caller". It has no pair source of its own, and this module does not become one: it defines
 * the value the caller hands over after the wiki-side reader (`@repo/foundation/prose-candidates-
 * port`) produced the candidates. Nothing here queries `wiki.pages`, opens a connection or reaches
 * a vendor client; the JEV call belongs to the later judgement step, one call per pair.
 *
 * ## Why the candidate types live in `@repo/foundation`
 *
 * The wiki reader mints the candidate and this package consumes it, and `kg -> wiki` is forbidden
 * (`eslint.config.mjs`, `scripts/eslint-rules/dimension-boundary.mjs`). `@repo/foundation` is the
 * one package both sides may import, so the value, its request and its change-set gate are
 * declared there (`@repo/foundation/prose-candidates-port`) and KG callers name them from that
 * subpath. This module adds only the KG-side decisions:
 *
 * 1. **Dedupe by `claimHash`** — one vendor call per (claim × span) pair, while every page
 *    occurrence stays attached to the pair so a later finding can still name its own page and
 *    line. The fingerprint itself is derived once in the foundation module the wiki side mints
 *    with; this file never recomputes it.
 * 2. **Cache key material** — the cited document's `contentHash`, the model id and the pair's
 *    `claimHash`. Any missing part would serve a stale verdict: a changed source changes the
 *    content hash, another model is another opinion, and one document holds many pairs that must
 *    never share a verdict.
 * 3. **Identity tuple for `deriveFindingId`** — the page slug, page line, cited filename, line
 *    range and `claimHash`. `deriveFindingId` hashes an explicit array including rule and class
 *    (`core/lint/finding-id.ts`), so the rules and class are exported beside the tuple and the
 *    canonical subject string pins the order. No id is minted and no finding object is built here.
 *
 * Pure and deterministic: `node:crypto` and nothing else. No database, no filesystem, no network.
 */
import { createHash } from "node:crypto";

import type { ProseCandidate } from "@repo/foundation/prose-candidates-port";

/** The `rule` a prose contradiction finding names; the discriminator the consumer reads. */
export const PROSE_CONTRADICTION_RULE = "prose-contradiction";

/** The `class` a prose contradiction finding carries, distinct from the KG entity/relationship rows. */
export const PROSE_CONTRADICTION_CLASS = "prose";

/** Hex characters kept from the sha256 digest of the cache key material. */
const CACHE_KEY_HEX_LENGTH = 16;

/**
 * One unique claim × span pair, with every page occurrence that states it.
 *
 * `candidate` is the first occurrence in the reader's order: it stands for the pair, while
 * `occurrences` keeps every page that stated the same pair so no page's finding is lost to the
 * dedupe.
 */
export interface ProseCandidatePair {
  /** The pair fingerprint every occurrence shares. */
  readonly claimHash: string;
  /** The first occurrence in input order, representing the pair. */
  readonly candidate: ProseCandidate;
  /** Every occurrence of the pair, in input order. */
  readonly occurrences: readonly ProseCandidate[];
}

/** What one prose pass hands the semantic engine's caller: the Stack and its deduped pairs. */
export interface ProseCandidateAcceptance {
  /** The Stack the candidates were read for. */
  readonly stackId: string;
  /** The unique pairs, first-occurrence order. */
  readonly pairs: readonly ProseCandidatePair[];
}

/**
 * The identity tuple a prose finding's id is derived from.
 *
 * `deriveFindingId` hashes `[stackId, rule, class, subject, message, occurrence]`, so the tuple
 * carries the rule and class beside the five content fields. Every field is stable for one claim
 * at one page line; the page-specific fields stay in it so two pages stating the same claim yield
 * two findings, not one.
 */
export interface ProseFindingIdentity {
  /** The prose rule id (`PROSE_CONTRADICTION_RULE`). */
  readonly rule: typeof PROSE_CONTRADICTION_RULE;
  /** The prose finding class (`PROSE_CONTRADICTION_CLASS`). */
  readonly class: typeof PROSE_CONTRADICTION_CLASS;
  /** The page slug the claim came from. */
  readonly pageSlug: string;
  /** 1-based line of the claim paragraph in the page body. */
  readonly pageLine: number;
  /** The cited filename. */
  readonly citedFile: string;
  /** 1-based first line of the cited span. */
  readonly lineStart: number;
  /** 1-based last line of the cited span. */
  readonly lineEnd: number;
  /** The pair fingerprint of the claim × span pair. */
  readonly claimHash: string;
}

/**
 * Collapse candidates into unique claim × span pairs by `claimHash`.
 *
 * First-occurrence order is kept, so two runs over the same ordered read produce the same list and
 * a caller counting vendor calls counts one per pair, not one per page occurrence.
 *
 * @param candidates - The candidates the wiki reader returned.
 * @returns One pair per distinct `claimHash`, in first-occurrence order.
 */
export function proseCandidatePairs(
  candidates: readonly ProseCandidate[],
): readonly ProseCandidatePair[] {
  const grouped = new Map<string, { candidate: ProseCandidate; occurrences: ProseCandidate[] }>();
  for (const candidate of candidates) {
    const entry = grouped.get(candidate.claimHash);
    if (entry === undefined) {
      grouped.set(candidate.claimHash, { candidate, occurrences: [candidate] });
    } else {
      entry.occurrences.push(candidate);
    }
  }
  return [...grouped.values()].map((entry) => ({
    claimHash: entry.candidate.claimHash,
    candidate: entry.candidate,
    occurrences: entry.occurrences,
  }));
}

/**
 * Wrap the deduped pairs with the Stack they belong to.
 *
 * @param stackId - The Stack the candidates were read for.
 * @param candidates - The candidates the wiki reader returned.
 * @returns The acceptance value the semantic engine's caller holds.
 */
export function acceptProseCandidates(
  stackId: string,
  candidates: readonly ProseCandidate[],
): ProseCandidateAcceptance {
  return { stackId, pairs: proseCandidatePairs(candidates) };
}

/**
 * Derive the cache key of one candidate for one model.
 *
 * The key material is `[claimHash, contentHash, model]`, hashed with sha256 and cut to sixteen hex
 * characters like the citation-support judge's cache key. `contentHash` invalidates the entry when
 * the cited source changes, `model` separates opinions, and `claimHash` keeps two pairs of one
 * document from sharing a verdict.
 *
 * @param candidate - The candidate whose pair is cached.
 * @param model - The model id the vendor request will carry.
 * @returns The sixteen-hex cache key.
 */
export function proseCandidateCacheKey(candidate: ProseCandidate, model: string): string {
  const material = [candidate.claimHash, candidate.contentHash, model];
  return createHash("sha256")
    .update(JSON.stringify(material), "utf8")
    .digest("hex")
    .slice(0, CACHE_KEY_HEX_LENGTH);
}

/**
 * Build the identity tuple of one candidate.
 *
 * @param candidate - The candidate the finding would name.
 * @returns The immutable tuple `deriveFindingId` will fold into `kgf:<16hex>`.
 */
export function proseFindingIdentity(candidate: ProseCandidate): ProseFindingIdentity {
  return {
    rule: PROSE_CONTRADICTION_RULE,
    class: PROSE_CONTRADICTION_CLASS,
    pageSlug: candidate.pageSlug,
    pageLine: candidate.pageLine,
    citedFile: candidate.citedFile,
    lineStart: candidate.lineStart,
    lineEnd: candidate.lineEnd,
    claimHash: candidate.claimHash,
  };
}

/**
 * Serialise the identity tuple as the canonical subject string a finding carries.
 *
 * A JSON array, for the reason `finding-id.ts` gives for its own hash input: key order cannot
 * reach the digest, and the array's own quoting separates adjacent fields.
 *
 * @param identity - The identity tuple.
 * @returns The canonical string.
 */
export function proseFindingSubject(identity: ProseFindingIdentity): string {
  return JSON.stringify([
    identity.pageSlug,
    identity.pageLine,
    identity.citedFile,
    identity.lineStart,
    identity.lineEnd,
    identity.claimHash,
  ]);
}
