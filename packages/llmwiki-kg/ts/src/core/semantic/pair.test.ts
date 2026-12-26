/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/pair.test.ts
 * @description The canonical pair ordering (S11), and that the S2 vocabulary is
 * usable exactly as declared.
 *
 * WHY THIS FILE EXISTS. The order of a pair of claims is an accident of ingestion,
 * and the whole value of a canonical pair is that the accident cannot reach the
 * value: `(A,B)` and `(B,A)` have to be the SAME pair, or one disagreement can be
 * keyed twice and a resolved contradiction re-reports. That property is asserted
 * verbatim in both directions, and the ascending rule is pinned on ids where a
 * collation-aware comparison would order them the other way, because
 * `localeCompare` would make the pair depend on the host.
 *
 * There is no digest test here, and none may be added: this module mints no hash
 * at all. The one pair key in the repository is `cck:` in the linter, derived from
 * the ordered pair this module returns.
 *
 * WHY THE EXHAUSTIVE SWITCH IS A NAMED FUNCTION. It was inline in the S2 test, which
 * made that test two assertions in one body: "these literals satisfy the declared
 * types" and "the union is closed". Naming the switch keeps both — the function is
 * the narrowing assertion, since it compiles only while every declared arm has one —
 * and lets the test read as the one thing it checks.
 */

import { describe, expect, it } from "vitest";

import { orderClaimPair } from "./pair.js";
import type { SemanticClaim, SemanticClassification, SemanticConflictAssessment } from "./types.js";

/**
 * Mutually assignable in both directions, which is what makes a key union EXACT: a
 * missing member fails one direction and an added one fails the other.
 */
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/** A compile-time assertion: the argument must be the literal type `true`. */
type Assert<T extends true> = T;

/**
 * The field list of the assessment, pinned EXACTLY.
 *
 * Compile-time on purpose: the previous `Object.keys` pin enumerated a test-built literal, so it
 * could not see an added OPTIONAL field.
 *
 * It pins a LIST and not a closed door, and it has been widened twice, deliberately: `severityBand`
 * was added by the engine-honesty unit (S3), because a finding's severity is now DERIVED from the
 * band the model answered (`core/lint/semantic-judgement.ts`) and the band survived only inside
 * `explanation`, as prose no consumer may key on; `sufficiency` was added by the same unit's third
 * clause, because the vendor's own sufficiency answer was paid for, decided the recommendation, and
 * reached no stored row — the sibling verdict table now writes it. Every other S2 field is
 * unchanged, and adding a field still stops this file compiling until someone edits this line —
 * which is the whole point of writing the list out.
 */
export type _AssessmentKeysAreExact = Assert<
  Exact<
    keyof SemanticConflictAssessment,
    | "claimAId"
    | "claimBId"
    | "classification"
    | "confidence"
    | "evidenceIds"
    | "explanation"
    | "recommendation"
    | "severityBand"
    | "sufficiency"
  >
>;

/** The same pin for the claim declaration, and the same meaning on failure. */
export type _ClaimKeysAreExact = Assert<
  Exact<
    keyof SemanticClaim,
    | "id"
    | "subjectId"
    | "predicate"
    | "objectId"
    | "statement"
    | "polarity"
    | "modality"
    | "context"
    | "provenance"
  >
>;

/**
 * States in words what one arm of the classification union means.
 *
 * A closed union narrows: the switch has no `default`, and its declared return type
 * is `string`, so a classification added to S2 without an arm here fails to compile
 * with "not all code paths return a value". That is the property the test below
 * relies on, and it is why this function exists at all.
 *
 * @param classification - The classification to describe.
 * @returns The meaning S2 assigns it.
 */
function describeClassification(classification: SemanticClassification): string {
  switch (classification) {
    case "compatible":
      return "both can hold";
    case "equivalent":
      return "same statement";
    case "direct_contradiction":
      return "opposite polarity";
    case "temporal_change":
      return "one supersedes the other";
    case "context_mismatch":
      return "different contexts";
    case "partial_conflict":
      return "overlap without opposition";
    case "inverted_ordering":
      return "antisymmetric relation asserted in opposite directions";
    case "insufficient_information":
      return "not enough material";
  }
}

describe("orderClaimPair", () => {
  it("returns the same pair whichever claim is named first", () => {
    expect(orderClaimPair("claim-a", "claim-b")).toEqual(["claim-a", "claim-b"]);
    expect(orderClaimPair("claim-b", "claim-a")).toEqual(["claim-a", "claim-b"]);
  });

  it("returns the pair ascending by code unit, not by the host's collation", () => {
    const [first, second] = orderClaimPair("claim-b", "claim-a");
    expect(first < second).toBe(true);
    // Uppercase sorts before lowercase by code unit; localeCompare would invert it.
    expect(orderClaimPair("alpha", "Zeta")).toEqual(["Zeta", "alpha"]);
    // Ten sorts before nine by code unit; a numeric comparison would invert it.
    expect(orderClaimPair("claim-9", "claim-10")).toEqual(["claim-10", "claim-9"]);
  });

  it("returns the same id twice when both claims are the same claim", () => {
    expect(orderClaimPair("claim-a", "claim-a")).toEqual(["claim-a", "claim-a"]);
  });
});

describe("the S2 vocabulary", () => {
  it("accepts a claim, an assessment and a classification exactly as declared", () => {
    const claim: SemanticClaim = {
      id: "claim-a",
      subjectId: "auth-service",
      predicate: "requires",
      objectId: "redis",
      statement: "AuthService requires Redis in production",
      polarity: "positive",
      modality: "required",
      context: { domainId: "infrastructure", environment: "production" },
      provenance: { sourceId: "source-1" },
    };
    const assessment: SemanticConflictAssessment = {
      claimAId: claim.id,
      claimBId: "claim-b",
      classification: "direct_contradiction",
      confidence: 0.82,
      evidenceIds: [],
      recommendation: "human_review",
    };

    expect(describeClassification(assessment.classification)).toBe("opposite polarity");
    expect(assessment.confidence).toBeCloseTo(0.82);
  });
});

describe("the S2 declarations hold exactly their declared keys", () => {
  it("pins both declarations at the type level, so an added or removed field fails", () => {
    // The assertion is the exported `_AssessmentKeysAreExact` / `_ClaimKeysAreExact`
    // types above: they are `true` only while each keyof exactly matches S2's list, in
    // both directions. This test exists so the pin is discoverable from the suite, and
    // it re-states the runtime half — the example values still satisfy the types.
    const assessment: SemanticConflictAssessment = {
      claimAId: "claim-a",
      claimBId: "claim-b",
      classification: "compatible",
      confidence: 0.5,
      evidenceIds: [],
      explanation: "both can hold",
      recommendation: "no_action",
    };

    expect(assessment.recommendation).toBe("no_action");
  });
});
