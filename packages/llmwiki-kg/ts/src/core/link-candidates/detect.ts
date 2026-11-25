/**
 * @file packages/llmwiki-kg/ts/src/core/link-candidates/detect.ts
 * @description Slice 1's detector: the page links a Stack's stored evidence supports, scored from
 * stored structure alone, returned and never persisted.
 *
 * ## The whole algorithm, in one sentence per step
 *
 * Read the Stack's entity mentions and its relationship endpoints; fold the mentions into chunk
 * units; pair each chunk's distinct entities in both orientations; drop a pair an edge already
 * joins, and drop a target with no cached page row; score each surviving pair from how many chunks
 * mention it and how many documents those chunks span; order and bound the result.
 *
 * ## Read-only, deterministic, and vendor-free
 *
 * Every statement is a `select` (S1), so a candidate exists only in the caller's memory. Nothing is
 * embedded, no model is called and no similarity threshold is applied (S2): the score is a function
 * of two counts over rows that already exist, so the same Stack yields the same candidates on every
 * call, and `core/llm/embeddings.ts:104` — a billed call per text — is never reached from here.
 *
 * ## Why the target needs a page, and why a related pair is dropped
 *
 * `pageSlug` names a real page address, the segment `GET /aks/v1/pages/:entity_name` serves, so the
 * target must have an `entity_pages` row in the Stack; without one the candidate would name a page a
 * reader cannot open. And a pair an `ontology_relationships` row already joins needs no proposal:
 * the link the reader would be offered already exists in the graph.
 *
 * ## Why the ordering is explicit
 *
 * Score first, then page slug, then entity id, then chunk ref — every candidate has a total order,
 * so two runs over one Stack cannot disagree about the first `limit` entries a caller sees.
 */

import type { Database } from "../../db.js";
import {
  chunkUnits,
  pairBreadth,
  pairKey,
  pairsOf,
  readLinkedPairKeys,
  readMentionRows,
  type CandidatePair,
  type ChunkUnit,
  type PairBreadth,
} from "./pairs.js";
import {
  LINK_CANDIDATE_BREADTH_SATURATION,
  LINK_CANDIDATE_BREADTH_WEIGHT,
  LINK_CANDIDATE_DEFAULT_LIMIT,
  LINK_CANDIDATE_OCCURRENCE_SATURATION,
  LINK_CANDIDATE_OCCURRENCE_WEIGHT,
  type DetectLinkCandidatesOptions,
  type LinkCandidate,
} from "./types.js";

/**
 * The structural score of one pair, in `[0, 1]`.
 *
 * Both halves saturate before the blend, and the weights sum to their own total, so the result
 * cannot leave the interval however many chunks or documents mention the pair.
 *
 * @param breadth - How many chunks mention the pair, and across how many documents.
 * @returns The weighted, normalized score.
 */
function scoreOf(breadth: PairBreadth): number {
  const occurrencePart = Math.min(breadth.occurrences / LINK_CANDIDATE_OCCURRENCE_SATURATION, 1);
  const breadthPart = Math.min(breadth.documentCount / LINK_CANDIDATE_BREADTH_SATURATION, 1);
  const weighted =
    LINK_CANDIDATE_OCCURRENCE_WEIGHT * occurrencePart + LINK_CANDIDATE_BREADTH_WEIGHT * breadthPart;
  return weighted / (LINK_CANDIDATE_OCCURRENCE_WEIGHT + LINK_CANDIDATE_BREADTH_WEIGHT);
}

/**
 * The limit a call runs with, refused when it cannot be honoured.
 *
 * A caller that asks for zero or a fractional limit has made a mistake, and silently returning
 * something else would hide it, so this throws rather than clamping.
 *
 * @param limit - The requested limit, if any.
 * @returns A positive integer.
 */
function limitOf(limit: number | undefined): number {
  if (limit === undefined) return LINK_CANDIDATE_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`link-candidate limit must be a positive integer, received ${String(limit)}`);
  }
  return limit;
}

/**
 * Total order over candidates: strongest first, then by slug, id and chunk.
 *
 * @param left - One candidate.
 * @param right - The other.
 * @returns Negative when `left` sorts first.
 */
function compareCandidates(left: LinkCandidate, right: LinkCandidate): number {
  if (left.score !== right.score) return right.score - left.score;
  if (left.pageSlug !== right.pageSlug) return left.pageSlug < right.pageSlug ? -1 : 1;
  if (left.entityId !== right.entityId) return left.entityId < right.entityId ? -1 : 1;
  return left.chunkRef === right.chunkRef ? 0 : left.chunkRef < right.chunkRef ? -1 : 1;
}

/**
 * The identity of a candidate: the page it targets and the chunk it would be linked from.
 *
 * Two hosts in one chunk propose the same link from the same place, so they collapse to one
 * candidate and the stronger host's score wins.
 *
 * @param candidate - The candidate to key.
 * @returns Its identity.
 */
function candidateKey(candidate: LinkCandidate): string {
  return `${candidate.pageSlug}:${candidate.entityId}:${candidate.chunkRef}`;
}

/**
 * Absorb one oriented pair into the candidate set, or nothing when the pair cannot be proposed.
 *
 * @param into - The candidate set, keyed by {@link candidateKey}.
 * @param unit - The chunk the pair was formed inside.
 * @param pair - The oriented pair.
 * @param linked - The pair keys an edge already joins.
 * @param breadth - Occurrence and document breadth per pair key.
 */
function absorb(
  into: Map<string, LinkCandidate>,
  unit: ChunkUnit,
  pair: CandidatePair,
  linked: ReadonlySet<string>,
  breadth: ReadonlyMap<string, PairBreadth>,
): void {
  const { host, target } = pair;
  if (target.pageSlug === undefined) return;
  const key = pairKey(host.entityId, target.entityId);
  if (linked.has(key)) return;
  const counted = breadth.get(key);
  if (counted === undefined) return;
  const candidate: LinkCandidate = {
    pageSlug: target.pageSlug,
    entityId: target.entityId,
    anchorText: target.anchorText,
    chunkRef: `${unit.documentId}:${String(unit.chunkIndex)}`,
    score: scoreOf(counted),
  };
  const known = into.get(candidateKey(candidate));
  if (known === undefined || candidate.score > known.score) into.set(candidateKey(candidate), candidate);
}

/**
 * Generate the page-link candidates one Stack's stored evidence supports.
 *
 * Results only: nothing is written, no candidate is stored, and the returned array is the whole
 * output of the call (S1). An empty result is a measured silence — the Stack holds no mention that
 * could link anywhere — and not a refusal.
 *
 * @param tx - Transaction or handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack whose mentions are read. Required: no default Stack is assumed.
 * @param options - Optional bound on how many candidates are returned.
 * @returns The candidates, strongest first, at most `options.limit` of them.
 */
export async function detectLinkCandidates(
  tx: Database,
  stackId: string,
  options: DetectLinkCandidatesOptions = {},
): Promise<readonly LinkCandidate[]> {
  const limit = limitOf(options.limit);
  const units = chunkUnits(await readMentionRows(tx, stackId));
  if (units.length === 0) return [];
  const linked = await readLinkedPairKeys(tx, stackId);
  const breadth = pairBreadth(units);
  const candidates = new Map<string, LinkCandidate>();
  for (const unit of units) {
    for (const pair of pairsOf(unit)) {
      absorb(candidates, unit, pair, linked, breadth);
    }
  }
  return [...candidates.values()].sort(compareCandidates).slice(0, limit);
}
