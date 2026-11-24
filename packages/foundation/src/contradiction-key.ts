/**
 * @file packages/foundation/src/contradiction-key.ts
 * @description The one contradiction-key derivation in the tree: the `cck:` key a disagreement is
 * resolved by, and the `ev1:` fingerprint that decides whether that resolution is still true.
 *
 * ## Why the derivation lives at the bottom layer
 *
 * It used to live in `packages/wiki/src/linter/contradiction-key.ts`, which was correct while the
 * wiki linter was the only minter. The conflict registry ends that: it runs in the KG dimension,
 * persists cases keyed on the same `cck:`, and the topology forbids `wiki <-> kg` in both
 * directions, so the KG side cannot import the wiki module that holds the derivation. Copying it
 * over is the alternative this project has already refused, and the refusal is not stylistic. Two
 * implementations of "the same" hash do not stay the same: the suppression match is an equality on
 * a string, so a second derivation that differs by one byte does not fail loudly — it re-reports a
 * contradiction the human already ruled on, or announces a suppression that does not exist, and
 * says nothing either way.
 *
 * `@repo/foundation` is the one package both dimensions may import and that imports neither of them,
 * which is exactly the requirement: {@link contradictionKeyOfIdentities} is published here once, the
 * wiki module delegates to it, and the registry calls the same function. One hash, two callers.
 *
 * ## Why the key is order-free
 *
 * A contradiction is reported by whichever source arrived second, and "second" is not a property of
 * the disagreement: the same two assertions disagree just as much when B is ingested before A. So the
 * key hashes the two identities SORTED, and A-then-B lands on the key B-then-A landed on. An
 * order-dependent key fails in two directions, both silent: a duplicate re-report of a decision
 * already taken, and a false "already resolved" for one never taken.
 *
 * The comparison is by CODE UNIT on purpose. `localeCompare` would make the key depend on the host's
 * collation, and then two machines computing "one" key would disagree about which arrangement they
 * hashed.
 *
 * ## Why evidence gets its own derivation
 *
 * Evidence is the population that grows as sources accumulate, and a key that moved with it would
 * make every new source a new disagreement. Its CHANGE is what staleness means, so it gets a second
 * value: {@link evidenceFingerprintOfIdentities} hashes the sorted, deduped union, so the fingerprint
 * depends on which evidence exists and not on which side listed it or in what order. An acceptance
 * records the fingerprint it covered; when it moves, the acceptance is stale and the finding
 * re-reports. This module only DERIVES that value — persisting it belongs to the acceptance store.
 *
 * Pure and deterministic: `node:crypto` and nothing else. No filesystem, no network, no database, and
 * no import from either dimension — which is what keeps this file the bottom layer rather than the
 * first step back up it. It writes nothing.
 */
import { createHash } from "node:crypto";

/** The prefix every contradiction key carries, so a key is recognisable out of context. */
export const CONTRADICTION_KEY_PREFIX = "cck:";

/** How many hex characters of the digest a contradiction key keeps. */
export const CONTRADICTION_KEY_HEX_LENGTH = 16;

/** The prefix every evidence fingerprint carries, kept distinct from the key it qualifies. */
export const EVIDENCE_FINGERPRINT_PREFIX = "ev1:";

/** How many hex characters of the digest an evidence fingerprint keeps. */
export const EVIDENCE_FINGERPRINT_HEX_LENGTH = 16;

/**
 * Compare two strings by code unit, so the ordering does not depend on the host's collation.
 *
 * @param left - One string.
 * @param right - The other.
 * @returns A negative number, zero, or a positive number, as `Array.prototype.sort` expects.
 */
function compareCodeUnits(left: string, right: string): number {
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
 * The key one disagreement is resolved by.
 *
 * The two identities are SORTED before hashing, so the arrangement the report happened to use cannot
 * reach the digest: A-then-B and B-then-A are one key, which is what lets an acceptance taken in one
 * ingest suppress the same disagreement detected in the other.
 *
 * @param left - One side's identity.
 * @param right - The other side's identity.
 * @returns `cck:` and the first sixteen hex characters of the sha256 over the sorted pair.
 */
export function contradictionKeyOfIdentities(left: string, right: string): string {
  // @cite-anchor: contradiction-key-of-identities
  const sorted = [left, right].sort(compareCodeUnits);
  return `${CONTRADICTION_KEY_PREFIX}${shortDigest(JSON.stringify(sorted), CONTRADICTION_KEY_HEX_LENGTH)}`;
}

/**
 * The fingerprint of the evidence population a disagreement stands on.
 *
 * A Set before the sort, so an identity listed twice — or by both sides — counts once: a duplicated
 * listing must not read as new evidence. Sorted, so the fingerprint depends on which evidence EXISTS
 * and by nothing else. An acceptance records this value; when a later compilation changes the
 * population, the fingerprint moves with it and the acceptance no longer covers the disagreement.
 *
 * @param identities - Every evidence identity behind the disagreement, from either side.
 * @returns `ev1:` and the first sixteen hex characters of the sha256 over the sorted union.
 */
export function evidenceFingerprintOfIdentities(identities: readonly string[]): string {
  const union = [...new Set(identities)].sort(compareCodeUnits);
  return `${EVIDENCE_FINGERPRINT_PREFIX}${shortDigest(
    JSON.stringify(union),
    EVIDENCE_FINGERPRINT_HEX_LENGTH,
  )}`;
}
