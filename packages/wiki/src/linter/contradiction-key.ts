/**
 * @file packages/wiki/src/linter/contradiction-key.ts
 * @description S7 and S10: the key a CONTRADICTION is resolved by, and the fingerprint that decides
 * whether that resolution is still true. Two derivations, both pure, both over strings the report
 * already carries.
 *
 * ## Why the key must be order-free
 *
 * A contradiction is reported by whichever source arrived second, and "second" is not a property of
 * the disagreement: the same two assertions disagree just as much when B is ingested before A. So
 * the key hashes the two side identities SORTED, and A-then-B lands on exactly the key B-then-A
 * landed on. An order-dependent key fails in two directions, and both are silent:
 *
 * - **A duplicate re-report.** The human justifies the disagreement seen as A-then-B; later B-then-A
 *   mints a different key, no acceptance matches it, and the ingest is blocked again for a decision
 *   that was already taken. Nothing errors — the human is simply asked twice about one thing.
 * - **A false "already resolved".** The same defect with the sides swapped in the other direction:
 *   a key computed over the wrong arrangement cannot match the acceptance it should, and the
 *   suppression is announced as stale or as resolved when it is neither, with no trace of which.
 *
 * Sorting is the whole fix, and it has to happen over the identities rather than over the sides: a
 * side carries evidence that grows, and sorting on a growing field would silently reorder the pair
 * mid-life. `compareIdentities` is a plain code-unit comparison on purpose — `localeCompare` would
 * make the key depend on the host's collation and two machines would disagree about a key.
 *
 * ## Why this is NOT the finding id
 *
 * The finding id (`./finding-id.js`, S6) is per-OCCURRENCE: it names one row of one report, and it
 * exists so a human can point at a finding. The thing the human decides about is not the row. It is
 * the disagreement itself, which outlives any single compilation and may be reported by sources
 * that have never heard of each other. Resolution therefore keys on this contradiction key, and
 * `resolutionKey` states that binding in one place instead of leaving each caller to choose.
 *
 * The fallback is not an afterthought (S1 — the user is ALWAYS asked): a `HIGH` that is not a
 * contradiction is still blocked, still resolvable, and resolves on the finding id it already has.
 * The two families are told apart by their prefix — `cck:` never equals a `wf:` id — so a caller
 * holding a key can say which kind of decision it is holding without a flag beside it.
 *
 * ## What the key deliberately does NOT cover
 *
 * Evidence. The sides' evidence is the population that grows as sources accumulate, and a key that
 * moved with it would make every new source a new disagreement, which is the opposite of S5. Its
 * CHANGE is what staleness means, so it gets its own derivation: `evidenceFingerprint` hashes the
 * sorted, deduped union of both sides' evidence identities, so the fingerprint depends on which
 * evidence exists and not on which side listed what or in what order. An acceptance records the
 * fingerprint it covered; when the fingerprint moves, the acceptance is stale and the finding
 * re-reports (S10). This module only DERIVES it — persisting it belongs to the acceptance store.
 *
 * Pure and deterministic (S11): `node:crypto` and nothing else. No filesystem, no network, no
 * database, no import across the `wiki` <-> `kg` boundary. This module writes nothing.
 */
import { createHash } from "node:crypto";

import { deriveLintFindingId } from "./finding-id.js";
import type { Contradiction, ContradictionSide, LintResult } from "./types.js";

/** The prefix every contradiction key carries, so a key is recognisable out of context. */
export const CONTRADICTION_KEY_PREFIX = "cck:";

/** How many hex characters of the digest a contradiction key keeps. */
export const CONTRADICTION_KEY_HEX_LENGTH = 16;

/** The prefix every evidence fingerprint carries, kept distinct from the key it qualifies. */
export const EVIDENCE_FINGERPRINT_PREFIX = "ev1:";

/** How many hex characters of the digest an evidence fingerprint keeps. */
export const EVIDENCE_FINGERPRINT_HEX_LENGTH = 16;

/**
 * Compare two identities by code unit, so the ordering does not depend on the host's collation.
 *
 * @param left - One identity.
 * @param right - The other.
 * @returns A negative number, zero, or a positive number, as `Array.prototype.sort` expects.
 */
function compareIdentities(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/**
 * The first characters of the sha256 over a canonical string.
 *
 * @param input - The exact string to hash; the canonical serialisation is the caller's job.
 * @param hexLength - How many hex characters to keep.
 * @returns Lowercase hex, truncated.
 */
function shortDigest(input: string, hexLength: number): string {
  return createHash("sha256").update(input, "utf8").digest("hex").slice(0, hexLength);
}

/**
 * The two side identities, sorted, as the key's canonical hash input.
 *
 * Sorted, so the arrangement the report happened to use cannot reach the digest.
 *
 * @param contradiction - The disagreement being named.
 * @returns Both identities, in code-unit order.
 */
function sortedIdentities(contradiction: Contradiction): readonly string[] {
  return [contradiction.sides[0].identity, contradiction.sides[1].identity].sort(compareIdentities);
}

/**
 * The key one contradiction is resolved by (S7).
 *
 * @param contradiction - The disagreement, whose sides are hashed SORTED.
 * @returns `cck:` and the first sixteen hex characters of the sha256 over the sorted identities.
 */
export function contradictionKey(contradiction: Contradiction): string {
  const digest = shortDigest(JSON.stringify(sortedIdentities(contradiction)), CONTRADICTION_KEY_HEX_LENGTH);
  return `${CONTRADICTION_KEY_PREFIX}${digest}`;
}

/**
 * The key a pending record and an acceptance are keyed on (S7, with the S1 fallback).
 *
 * A finding carrying a contradiction resolves on the contradiction key, so the same disagreement
 * detected by another source finds the decision already taken. A finding without one still
 * resolves — on its own stable finding id — because the user is always asked, and a `HIGH` that is
 * not a contradiction must not become an unresolvable dead end. The `occurrence` is therefore used
 * only on that fallback: it tells two indistinguishable report rows apart, which is meaningless for
 * a contradiction that has no row of its own.
 *
 * @param stackId - The Stack the report was composed for; used by the fallback only.
 * @param finding - The finding being resolved. It carries no id of its own.
 * @param occurrence - Its 0-based ordinal among findings with an identical content tuple.
 * @returns The `cck:` key when the finding names a contradiction, else its `wf:` finding id.
 */
export function resolutionKey(stackId: string, finding: LintResult, occurrence: number): string {
  if (finding.contradiction !== undefined) return contradictionKey(finding.contradiction);
  return deriveLintFindingId(stackId, finding, occurrence);
}

/**
 * Every evidence identity behind a contradiction, deduped and sorted.
 *
 * The union across both sides, so which side listed an identity is not part of the fingerprint, and
 * a Set before the sort, so an identity listed twice — or by both sides — counts once. That is what
 * keeps a duplicated listing from reading as new evidence: the fingerprint must move when the
 * evidence POPULATION moves, and by nothing else.
 *
 * @param contradiction - The disagreement whose sides are being fingerprinted.
 * @returns The union, in code-unit order.
 */
function evidenceUnion(contradiction: Contradiction): readonly string[] {
  const union = new Set<string>();
  for (const sideIdentity of contradiction.sides as readonly ContradictionSide[]) {
    for (const evidenceIdentity of sideIdentity.evidence) union.add(evidenceIdentity);
  }
  return [...union].sort(compareIdentities);
}

/**
 * The fingerprint of the evidence a contradiction stands on (S10).
 *
 * An acceptance records this value at the moment it is taken. If a later compilation of another
 * source changes the evidence population, the fingerprint changes with it, the recorded acceptance
 * no longer covers the contradiction, and the finding re-reports. One accept therefore cannot
 * silence a contradiction that keeps growing behind it.
 *
 * @param contradiction - The disagreement whose evidence population is fingerprinted.
 * @returns `ev1:` and the first sixteen hex characters of the sha256 over the sorted union.
 */
export function evidenceFingerprint(contradiction: Contradiction): string {
  const digest = shortDigest(JSON.stringify(evidenceUnion(contradiction)), EVIDENCE_FINGERPRINT_HEX_LENGTH);
  return `${EVIDENCE_FINGERPRINT_PREFIX}${digest}`;
}
