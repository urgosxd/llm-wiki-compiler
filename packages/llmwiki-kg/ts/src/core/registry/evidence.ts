/**
 * @file packages/llmwiki-kg/ts/src/core/registry/evidence.ts
 * @description The ONE place the registry turns a caller's evidence identities into the canonical
 * set it stores and the `ev1:` fingerprint it decides staleness by — both from the single published
 * derivation in `@repo/foundation`, never from a hash of its own.
 *
 * ## Why the stored set and the fingerprint are produced together
 *
 * S4 says an acceptance records the set of evidence identities it covered, and `acceptanceStateOf`
 * decides `live` or `stale` by comparing the fingerprint that set derives. If the two were produced
 * separately, one caller could store `[b,a,a]` and fingerprint `[a,b]` — two statements about one
 * decision — and the row would then disagree with itself the first time anyone read it. So
 * {@link evidenceSetOf} returns both halves from one canonicalisation, and nothing else in the
 * registry builds either by hand.
 *
 * ## Why the canonical form is sorted and deduped
 *
 * The same evidence arrives from more than one side and in more than one order: a source lists it,
 * then another source lists it again, then a compilation re-derives it. Without canonicalisation,
 * `[b,a,a]` and `[a,b]` are two different stored arrays for one decision, and a later reader
 * comparing arrays byte for byte (or a caller displaying "what was covered") sees a change that is
 * not a change. Sorted and deduped, the stored set depends on WHICH evidence exists and on nothing
 * else.
 *
 * The comparison is by CODE UNIT, the same rule `@repo/foundation`'s key and fingerprint sort by:
 * `localeCompare` would make the stored order depend on the host's collation, so two machines would
 * store different arrays for one decision.
 *
 * ## Why the fingerprint is not derived here
 *
 * It is called, not re-implemented: `evidenceFingerprintOfIdentities` hashes the sorted deduped
 * union and is the same function the wiki resolution store compares a decision against. A second
 * derivation is the silent failure this feature exists to prevent — a stale acceptance whose
 * fingerprint moved for a reason of the consumer's own making, with nothing to report it.
 *
 * Pure: no database, no filesystem, no clock. This module writes nothing.
 */
import { evidenceFingerprintOfIdentities } from "@repo/foundation";

/** An evidence population as the registry stores it, plus the fingerprint that decides staleness. */
export interface EvidenceIdentitySet {
  /** The canonical set: deduped, ascending by code unit. */
  readonly evidenceIds: readonly string[];
  /** The `ev1:` fingerprint `@repo/foundation` derives from exactly that set. */
  readonly evidenceFingerprint: string;
}

/** What moved between the evidence an acceptance recorded and the evidence a case stands on now. */
export interface EvidenceChange {
  /** Identities present now and absent from the acceptance, ascending. */
  readonly added: readonly string[];
  /** Identities the acceptance covered that are absent now, ascending. */
  readonly removed: readonly string[];
}

/**
 * Compare two identities by code unit, so canonical order does not depend on the host's collation.
 *
 * @param left - One identity.
 * @param right - The other.
 * @returns A negative number, zero, or a positive number, as `Array.prototype.sort` expects.
 */
function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/**
 * The canonical set of evidence identities: each one once, ascending by code unit.
 *
 * Module-private on purpose: `evidenceSetOf` publishes both halves of a decision at once, and a
 * caller holding only the list would be a caller able to fingerprint a set the store never stored.
 *
 * @param identities - Whatever the caller listed, in whatever order, with whatever repeats.
 * @returns A new array; the caller's input is not mutated.
 */
function canonicalEvidenceIds(identities: readonly string[]): readonly string[] {
  return [...new Set(identities)].sort(compareCodeUnits);
}

/**
 * The canonical set an acceptance stores and the fingerprint it is judged by.
 *
 * @param identities - Every evidence identity behind the disagreement, from either side.
 * @returns Both halves of the recorded decision, derived from one canonicalisation.
 */
export function evidenceSetOf(identities: readonly string[]): EvidenceIdentitySet {
  const evidenceIds = canonicalEvidenceIds(identities);
  return { evidenceIds, evidenceFingerprint: evidenceFingerprintOfIdentities(evidenceIds) };
}

/**
 * What the current evidence has that the recorded evidence did not, and the reverse.
 *
 * Both sides are canonicalised first, so a repeat or a reordering is not a change.
 *
 * @param recorded - The identities the acceptance covered, as stored.
 * @param current - The identities the case stands on now.
 * @returns The identities added and removed, each ascending.
 */
export function evidenceChangeOf(
  recorded: readonly string[],
  current: readonly string[],
): EvidenceChange {
  const before = new Set(canonicalEvidenceIds(recorded));
  const after = canonicalEvidenceIds(current);
  return {
    added: after.filter((identity) => !before.has(identity)),
    removed: [...before].filter((identity) => !after.includes(identity)).sort(compareCodeUnits),
  };
}

/**
 * How many identities of one kind moved, with the identities themselves named.
 *
 * A bare count would leave a human reading the case history unable to tell WHICH evidence arrived,
 * which is the only thing that lets them judge whether the decision should hold.
 *
 * @param identities - The identities that moved, ascending.
 * @param verb - `added` or `removed`.
 * @returns One clause, e.g. `1 identity added (evidence-three)`.
 */
function countedIdentities(identities: readonly string[], verb: string): string {
  const noun = identities.length === 1 ? "identity" : "identities";
  return `${identities.length} ${noun} ${verb} (${identities.join(", ")})`;
}

/**
 * The reason a reopening records: what changed about the evidence, in one line.
 *
 * @param change - What moved between the recorded set and the current one.
 * @returns The text a human reads off the case history.
 */
export function evidenceChangeReason(change: EvidenceChange): string {
  const parts: string[] = [];
  if (change.added.length > 0) parts.push(countedIdentities(change.added, "added"));
  if (change.removed.length > 0) parts.push(countedIdentities(change.removed, "removed"));
  if (parts.length === 0) return "the evidence set changed since the acceptance";
  return `the evidence set changed since the acceptance: ${parts.join(", ")}`;
}
