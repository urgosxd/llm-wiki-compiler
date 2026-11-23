/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/semantic-test-fixtures.ts
 * @description The claims the semantic suite shares: one complete claim builder, plus
 * the S4 pair and the request input that the `guards`, `questions` and `pair` tests
 * all reference.
 *
 * WHY THIS MODULE EXISTS. Three test files each spelled out the same
 * `AuthService requires Redis in production` claim field for field, so a change to the
 * vocabulary S2 declares had to be made in three places, and drift between the copies
 * was invisible: every file still passed against its own private claim. One builder
 * fills EVERY field, so each test overrides exactly the field its rule is about and no
 * test passes because of a default it did not name.
 *
 * Fixtures only. Nothing here is imported by a non-test module, and nothing here
 * asserts anything.
 */

import type { SemanticConflictRequestInput } from "./questions.js";
import type { SemanticClaim } from "./types.js";

/**
 * A claim with every field filled, so each test overrides exactly the field its rule
 * is about and no test passes because of a default it did not name.
 *
 * @param overrides - The fields this test varies.
 * @returns A complete claim.
 */
export function semanticClaim(overrides: Partial<SemanticClaim> = {}): SemanticClaim {
  return {
    id: "claim-a",
    subjectId: "auth-service",
    predicate: "requires",
    objectId: "redis",
    statement: "AuthService requires Redis in production",
    polarity: "positive",
    modality: "required",
    context: { domainId: "infrastructure", environment: "production" },
    provenance: { sourceId: "source-1" },
    ...overrides,
  };
}

/** S4's positive half under the id the `questions` tests use, `claim-1`. */
export const REDIS_REQUIRED: SemanticClaim = semanticClaim({ id: "claim-1" });

/**
 * S4's negative half under the id the `questions` tests use, `claim-2`, forbidden
 * rather than merely negated, so the pair is one the guards decide AND one a policy
 * turns into a case opened for review.
 */
export const REDIS_NOT_REQUIRED: SemanticClaim = semanticClaim({
  id: "claim-2",
  statement: "AuthService does not require Redis in production",
  polarity: "negative",
  modality: "prohibited",
  provenance: { sourceId: "source-2" },
});

/**
 * The one request the `questions` tests build: the S4 pair, evidence named out of
 * order so a sorted result is visible, and a model id no test resolves.
 */
export const SEMANTIC_PAIR_REQUEST: SemanticConflictRequestInput = {
  claimA: REDIS_REQUIRED,
  claimB: REDIS_NOT_REQUIRED,
  evidenceIds: ["evidence-2", "evidence-1"],
  model: "jev-test",
};
