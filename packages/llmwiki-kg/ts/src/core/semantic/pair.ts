/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/pair.ts
 * @description The canonical ordering of a claim pair. Ordering only: this module
 * mints no digest (S11).
 *
 * ## Why the pair has to be ordered at all
 *
 * A pair of claims has no natural first element. "A contradicts B" and "B
 * contradicts A" are the same disagreement, noticed in a different order — and
 * the order is an accident of ingestion, not a property of the disagreement. If
 * two sides of a comparison can produce two different pairs, everything keyed on
 * the pair (a case, a decision, a suppression) can be minted twice for one
 * disagreement, silently, and the human is asked the same question a second time.
 *
 * ## Why this is not a hash
 *
 * The repository already has exactly one pair key: `cck:` in
 * `packages/wiki/src/linter/contradiction-key.ts`, which sorts two identities and
 * digests them. Two digests for one disagreement is the failure S11 names, because
 * two implementations disagree eventually and a resolved contradiction then
 * re-reports. Copying that digest here would be that second implementation, and
 * importing it is forbidden: the lint boundary closes both directions between
 * `packages/wiki` and `packages/llmwiki-kg`.
 *
 * So this module does the half that is not a hash — it puts the pair in order —
 * and the registry that later needs a key passes the ordered pair through the
 * existing `cck:` derivation. One digest in the repository, no divergence
 * possible, and the ordering rule still lives where every consumer can share it.
 */

/**
 * Compare two ids by code unit, the same rule the `cck:` key sorts by.
 *
 * `localeCompare` is deliberately NOT used: it depends on the host's collation, so
 * two machines could order one pair differently and produce two keys for one
 * disagreement.
 *
 * @param left - One id.
 * @param right - The other.
 * @returns A negative number, zero, or a positive number, as `sort` expects.
 */
function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/**
 * The two claim ids in canonical order (S11).
 *
 * @param claimAId - One claim of the pair.
 * @param claimBId - The other claim of the pair.
 * @returns Both ids, ascending by code unit, so `(A,B)` and `(B,A)` agree.
 */
export function orderClaimPair(claimAId: string, claimBId: string): readonly [string, string] {
  return compareCodeUnits(claimAId, claimBId) <= 0 ? [claimAId, claimBId] : [claimBId, claimAId];
}
