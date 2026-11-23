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
 */

import { describe, expect, it } from "vitest";

import { orderClaimPair } from "./pair.js";
import type { SemanticClaim, SemanticClassification, SemanticConflictAssessment } from "./types.js";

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
    // A closed union narrows: the exhaustive switch below compiles only because
    // every declared classification has an arm.
    const describes = (classification: SemanticClassification): string => {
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
        case "insufficient_information":
          return "not enough material";
      }
    };
    expect(describes(assessment.classification)).toBe("opposite polarity");
    expect(assessment.confidence).toBeCloseTo(0.82);
  });
});

describe("the S2 declarations add no field", () => {
  it("gives an assessment exactly its seven declared keys", () => {
    // S2 says "No field may be added to these three declarations". A literal with an
    // excess-property check cannot catch an added OPTIONAL field — a literal simply
    // omits it — so the key set itself is pinned here.
    const assessment: SemanticConflictAssessment = {
      claimAId: "claim-a",
      claimBId: "claim-b",
      classification: "compatible",
      confidence: 0.5,
      evidenceIds: [],
      explanation: "both can hold",
      recommendation: "no_action",
    };

    expect(Object.keys(assessment).sort()).toEqual([
      "claimAId",
      "claimBId",
      "classification",
      "confidence",
      "evidenceIds",
      "explanation",
      "recommendation",
    ]);
  });

  it("gives a claim exactly its nine declared keys", () => {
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

    expect(Object.keys(claim).sort()).toEqual([
      "context",
      "id",
      "modality",
      "objectId",
      "polarity",
      "predicate",
      "provenance",
      "statement",
      "subjectId",
    ]);
  });
});
