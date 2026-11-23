/**
 * @file packages/llmwiki-kg/ts/src/core/registry/case-key.ts
 * @description The registry's ONE key derivation: the `cck:` a case is identified by, minted by
 * passing the canonically ordered claim pair to the derivation published from `@repo/foundation`.
 *
 * ## Why this file exists at all
 *
 * The registry is the first production minter of a `cck:` key outside the wiki linter, and a mint is
 * a convention: every later caller — the cache in iteration 2, the resolver in iteration 3 — will
 * key on whatever this function produces. So the convention lives in one file with one line in it,
 * and nothing else in the registry hashes anything.
 *
 * ## Why the boundary is not crossed
 *
 * `packages/wiki` and `packages/llmwiki-kg` may not import each other in either direction, so the kg
 * side cannot call the wiki linter's minter. Copying it is the rival key this project has already
 * refused: two implementations of "the same" hash do not stay the same, and the mismatch is silent —
 * a resolved contradiction re-reports, or a suppression announces itself for a disagreement nobody
 * ruled on. T1 published the derivation from `@repo/foundation`, the one package both dimensions may
 * import and that imports neither of them, and this file calls it. One hash, two callers.
 *
 * ## Why ordering happens before hashing and never inside it
 *
 * `orderClaimPair` is the kg side's half of the convention and mints no digest; the derivation is the
 * foundation's half and sorts again, by the same code-unit rule. Calling them in that order means
 * the `claim_a_id`/`claim_b_id` a case STORES and the key it is IDENTIFIED by come from one
 * arrangement, so the row is identical whichever direction the caller handed the pair over in (S2).
 */
import { contradictionKeyOfIdentities } from "@repo/foundation";

import { orderClaimPair } from "../semantic/pair.js";

/** The three things one claim pair decides: the canonical pair, and the key it mints. */
export interface CaseIdentity {
  /** The first claim, in canonical order. */
  readonly claimAId: string;
  /** The second claim, in canonical order. */
  readonly claimBId: string;
  /** The `cck:` key over the canonical pair. */
  readonly contradictionKey: string;
}

/**
 * The `cck:` key for a pair of claim identities.
 *
 * @param claimAId - One claim of the pair, in whatever order the caller has it.
 * @param claimBId - The other claim of the pair.
 * @returns `cck:` and sixteen hex characters over the code-unit-sorted pair.
 */
export function contradictionKeyForPair(claimAId: string, claimBId: string): string {
  return contradictionKeyOfIdentities(...orderClaimPair(claimAId, claimBId));
}

/**
 * The canonical pair and the key it mints, from the caller's unordered pair.
 *
 * @param claimAId - One claim of the pair, in whatever order the caller has it.
 * @param claimBId - The other claim of the pair.
 * @returns Both ids in canonical order, plus the key over exactly that pair.
 */
export function caseIdentityOf(claimAId: string, claimBId: string): CaseIdentity {
  const [orderedA, orderedB] = orderClaimPair(claimAId, claimBId);
  return {
    claimAId: orderedA,
    claimBId: orderedB,
    contradictionKey: contradictionKeyForPair(orderedA, orderedB),
  };
}
