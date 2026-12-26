/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/assess.test.ts
 * @description Assembling one assessment: the guards outrank the judgement, evidence
 * ids are enforced structurally, confidence is carried but never consulted, and the
 * result is invariant to the order the caller names the pair (S8, S9, S10, S11, S12).
 *
 * WHY THIS FILE EXISTS. `assessSemanticConflict` is where an opinion becomes a
 * decision somebody acts on, and the three failures worth pinning there are all
 * silent ones. A decision that rests on the model alone is S8's failure: it still
 * returns a plausible recommendation, and the fact that the structural rules were
 * skipped only shows up in the outcome nobody looked at. A filter instead of a
 * rejection is S9's: the result looks clean while an invented id is gone from it. A
 * policy that reads `confidence` is S10's: high confidence behaves like proof, and
 * every existing test still passes.
 *
 * The claims in the S8 test are DEEP-FROZEN before the call, because "opens a case,
 * never mutates" is also a statement about the caller's objects: an implementation
 * that annotated the claims would throw in strict mode here instead of quietly
 * succeeding.
 *
 * S11/L5's failure is the one that hides in the vendor's inbox rather than in the
 * result: an assessment that depended on which claim the caller named first would
 * still return a plausible answer, and the two orders would only be two requests. So
 * the order-invariance test compares the two requests' `state` strings as well as the
 * two assessments' fields (L10).
 *
 * Every test drives the scripted double (S12). Nothing here can reach the vendor, and
 * `vendor-contract.test.ts` stays the only real-vendor test.
 */

import { describe, expect, it } from "vitest";

import { ScriptedJevClient, choiceAnswer, noulAnswer, vendorResponse } from "../jev/doubles.js";
import { keepsFinding } from "../contradiction/severity.js";
import type { JevAnswer, JevDecisionResponse } from "../jev/types.js";
import { InventedEvidenceIdError } from "./evidence.js";
import { SemanticAssessmentError, assessSemanticConflict } from "./assess.js";
import type { SemanticAssessmentDeps, SemanticConflictAssessmentInput } from "./assess.js";
import type { SemanticClaim, SemanticConflictAssessment } from "./types.js";

const ASSERTED: SemanticClaim = {
  id: "claim-a",
  subjectId: "auth-service",
  predicate: "requires",
  objectId: "redis",
  statement: "AuthService requires Redis in production",
  polarity: "positive",
  modality: "asserted",
  context: { domainId: "infrastructure", environment: "production" },
  provenance: { sourceId: "source-1" },
};

const REQUIRED: SemanticClaim = {
  ...ASSERTED,
  id: "claim-b",
  statement: "AuthService must require Redis in production",
  modality: "required",
  provenance: { sourceId: "source-2" },
};

const DENIED: SemanticClaim = {
  ...ASSERTED,
  id: "claim-b",
  statement: "AuthService does not require Redis in production",
  polarity: "negative",
  provenance: { sourceId: "source-2" },
};

const USES_REDIS: SemanticClaim = { ...ASSERTED, id: "claim-c", predicate: "uses", statement: "AuthService uses Redis" };
const USES_POSTGRES: SemanticClaim = {
  ...ASSERTED,
  id: "claim-d",
  predicate: "uses",
  objectId: "postgres",
  statement: "AuthService uses PostgreSQL",
};

const PROVIDED_EVIDENCE = ["evidence-2", "evidence-1"] as const;

/**
 * The three answers a well-formed response carries, before a test varies one of them.
 *
 * The classification is `compatible` with a `moderate` band and ample sufficiency, so
 * a test that changes nothing gets `no_action` and a test that changes one thing is
 * readable against that.
 *
 * @returns Question id to answer.
 */
function defaultAnswers(): Record<string, JevAnswer> {
  return {
    classification: choiceAnswer("compatible", { compatible: 0.7, equivalent: 0.3 }, 0.8),
    severity: choiceAnswer("moderate", { moderate: 0.6, low: 0.4 }, 0.7),
    sufficiency: noulAnswer(0.9),
  };
}

/**
 * Builds a vendor-shaped response, with named answers replaced or removed.
 *
 * @param patch - Answers to replace; an explicit `undefined` removes one entirely.
 * @returns The scripted response.
 */
function respond(patch: Readonly<Record<string, JevAnswer | undefined>> = {}): JevDecisionResponse {
  const answers = defaultAnswers();
  for (const [questionId, answer] of Object.entries(patch)) {
    if (answer === undefined) delete answers[questionId];
    else answers[questionId] = answer;
  }
  return vendorResponse(answers);
}

/** What one test wants to vary about the call itself. */
interface CallOptions {
  readonly claims?: readonly [SemanticClaim, SemanticClaim];
  readonly evidenceIds?: readonly string[];
  readonly exclusivePredicates?: readonly string[];
  readonly multiValuedPredicates?: readonly string[];
  readonly selectEvidence?: (providedEvidenceIds: readonly string[]) => readonly string[];
}

/**
 * Runs one assessment against one scripted response.
 *
 * @param response - The scripted vendor payload.
 * @param options - The claim pair, evidence and selector this test varies.
 * @returns The assessment and the client, so a test can inspect what was asked.
 */
async function assess(
  response: JevDecisionResponse,
  options: CallOptions = {},
): Promise<{ assessment: SemanticConflictAssessment; client: ScriptedJevClient }> {
  const client = new ScriptedJevClient([response]);
  const [claimA, claimB] = options.claims ?? [ASSERTED, REQUIRED];
  const input: SemanticConflictAssessmentInput = {
    claimA,
    claimB,
    evidenceIds: options.evidenceIds ?? PROVIDED_EVIDENCE,
    ...(options.exclusivePredicates === undefined ? {} : { exclusivePredicates: options.exclusivePredicates }),
    ...(options.multiValuedPredicates === undefined
      ? {}
      : { multiValuedPredicates: options.multiValuedPredicates }),
  };
  const deps: SemanticAssessmentDeps = {
    client,
    model: "jev-test",
    ...(options.selectEvidence === undefined ? {} : { selectEvidence: options.selectEvidence }),
  };
  return { assessment: await assessSemanticConflict(input, deps), client };
}

/**
 * Freezes a value and everything reachable from it.
 *
 * @param value - The value to freeze in place.
 * @returns The same value, frozen.
 */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

describe("assessSemanticConflict: the guards outrank the judgement (S8)", () => {
  it("reports human_review for a structurally decided contradiction, never a mutation of a row", async () => {
    const contradicted = respond({ classification: choiceAnswer("compatible", { compatible: 0.9 }, 0.95) });

    const { assessment } = await assess(contradicted, { claims: [ASSERTED, DENIED] });

    expect(assessment.classification).toBe("direct_contradiction");
    expect(assessment.recommendation).toBe("human_review");
    expect(assessment.recommendation).not.toBe("propose_supersession");
    expect(assessment.recommendation).not.toBe("no_action");
  });

  it("leaves the caller's claims and evidence untouched and names both claims the caller gave", async () => {
    const claimA = deepFreeze(structuredClone(ASSERTED));
    const claimB = deepFreeze(structuredClone(DENIED));
    const evidenceIds = deepFreeze(["evidence-2", "evidence-1"]);
    const client = new ScriptedJevClient([respond()]);

    const assessment = await assessSemanticConflict(
      { claimA, claimB, evidenceIds },
      { client, model: "jev-test" },
    );

    expect(assessment.claimAId).toBe("claim-a");
    expect(assessment.claimBId).toBe("claim-b");
    expect(assessment.evidenceIds).toEqual(["evidence-2", "evidence-1"]);
  });
});

describe("assessSemanticConflict: evidence selection is structural (S9)", () => {
  it("returns exactly the provided ids when no selector is injected", async () => {
    const { assessment } = await assess(respond());

    expect(assessment.evidenceIds).toEqual(["evidence-2", "evidence-1"]);
  });

  it("accepts an injected selector that stays inside the provided set", async () => {
    const selector = (provided: readonly string[]): readonly string[] => provided.slice(0, 1);
    const { assessment } = await assess(respond(), { selectEvidence: selector });

    expect(assessment.evidenceIds).toEqual(["evidence-2"]);
  });

  it("rejects the assessment when an injected selector names an id nobody validated", async () => {
    const selector = (): readonly string[] => ["evidence-1", "evidence-invented"];

    await expect(assess(respond(), { selectEvidence: selector })).rejects.toBeInstanceOf(InventedEvidenceIdError);
  });

  it("throws before asking the vendor, so an invented id reaches no assessment at all", async () => {
    const client = new ScriptedJevClient([respond()]);
    const selector = (): readonly string[] => ["evidence-invented"];

    await expect(
      assessSemanticConflict(
        { claimA: ASSERTED, claimB: REQUIRED, evidenceIds: PROVIDED_EVIDENCE },
        { client, model: "jev-test", selectEvidence: selector },
      ),
    ).rejects.toBeInstanceOf(InventedEvidenceIdError);
    expect(client.requests).toHaveLength(0);
  });
});

describe("assessSemanticConflict: confidence is carried, never consulted (S10)", () => {
  it("carries the classification answer's confidence verbatim", async () => {
    const { assessment } = await assess(respond({ classification: choiceAnswer("partial_conflict", { partial_conflict: 0.6 }, 0.37) }));

    expect(assessment.confidence).toBe(0.37);
  });

  it("recommends the same thing for two runs differing only in classification confidence", async () => {
    const doubtful = await assess(respond({ classification: choiceAnswer("partial_conflict", { partial_conflict: 0.6 }, 0.01) }));
    const certain = await assess(respond({ classification: choiceAnswer("partial_conflict", { partial_conflict: 0.6 }, 0.99) }));

    expect(doubtful.assessment.recommendation).toBe(certain.assessment.recommendation);
    expect(doubtful.assessment.recommendation).toBe("investigate");
    expect(doubtful.assessment.confidence).not.toBe(certain.assessment.confidence);
  });
});

describe("assessSemanticConflict: the state declares predicate cardinality (S1)", () => {
  const divergentPair: readonly [SemanticClaim, SemanticClaim] = [USES_REDIS, USES_POSTGRES];

  /** Parses the one request state a call sent. */
  function stateOf(client: ScriptedJevClient): Record<string, unknown> {
    return JSON.parse(client.requests[0]?.state ?? "{}") as Record<string, unknown>;
  }

  it("declares single_valued for a declared exclusive predicate, identically in both orders", async () => {
    const forward = await assess(respond(), { claims: divergentPair, exclusivePredicates: ["uses"] });
    const reversed = await assess(respond(), { claims: [USES_POSTGRES, USES_REDIS], exclusivePredicates: ["uses"] });

    expect(stateOf(forward.client)["predicateCardinality"]).toBe("single_valued");
    expect(reversed.client.requests[0]?.state).toBe(forward.client.requests[0]?.state);
  });

  it("declares multi_valued when the caller declares the predicate multi-valued", async () => {
    const { client } = await assess(respond(), { claims: divergentPair, multiValuedPredicates: ["uses"] });

    expect(stateOf(client)["predicateCardinality"]).toBe("multi_valued");
  });

  it("declares unknown with a fixed key order when neither list names the predicate", async () => {
    const forward = await assess(respond(), { claims: divergentPair });
    const reversed = await assess(respond(), { claims: [USES_POSTGRES, USES_REDIS] });
    const state = stateOf(forward.client);

    expect(state["predicateCardinality"]).toBe("unknown");
    expect(Object.keys(state)).toEqual(["untrustedDataNotice", "predicateCardinality", "claims", "evidenceIds"]);
    expect(reversed.client.requests[0]?.state).toBe(forward.client.requests[0]?.state);
  });
});

describe("assessSemanticConflict: a partial_conflict band is clamped to moderate (S1)", () => {
  const divergence: CallOptions = { claims: [USES_REDIS, USES_POSTGRES], exclusivePredicates: ["uses"] };

  it("clamps a severe or critical band to moderate and reports it at 0.8", async () => {
    for (const band of ["severe", "critical"] as const) {
      const response = respond({
        classification: choiceAnswer("partial_conflict", { partial_conflict: 0.9 }, 0.8),
        severity: choiceAnswer(band, { [band]: 0.9 }, 0.8),
      });
      const { assessment } = await assess(response, divergence);

      expect(assessment.classification).toBe("partial_conflict");
      expect(assessment.severityBand).toBe("moderate");
      expect(keepsFinding(assessment)).toBe(true);
    }
  });

  it("does not report a partial_conflict at 0.48 even when its band was clamped", async () => {
    const response = respond({
      classification: choiceAnswer("partial_conflict", { partial_conflict: 0.9 }, 0.48),
      severity: choiceAnswer("severe", { severe: 0.9 }, 0.8),
    });
    const { assessment } = await assess(response, divergence);

    expect(assessment.severityBand).toBe("moderate");
    expect(keepsFinding(assessment)).toBe(false);
  });
});

describe("assessSemanticConflict: the guard reconciliation (S8)", () => {
  const exclusiveOptions: CallOptions = {
    claims: [USES_REDIS, USES_POSTGRES],
    exclusivePredicates: ["uses"],
  };

  it("turns a model choice the guards excluded into insufficient_information for review", async () => {
    const { assessment } = await assess(respond({ classification: choiceAnswer("compatible", { compatible: 0.8 }, 0.9) }), exclusiveOptions);

    expect(assessment.classification).toBe("insufficient_information");
    expect(assessment.recommendation).toBe("human_review");
  });

  it("keeps the model choice when the guards left the pair open without excluding it", async () => {
    const { assessment } = await assess(respond({ classification: choiceAnswer("partial_conflict", { partial_conflict: 0.8 }, 0.9) }), exclusiveOptions);

    expect(assessment.classification).toBe("partial_conflict");
    expect(assessment.recommendation).toBe("investigate");
  });

  it("keeps the model's contradiction for an undeclared two-object pair (S15)", async () => {
    const chosen = respond({ classification: choiceAnswer("direct_contradiction", { direct_contradiction: 0.8 }, 0.9) });

    const { assessment } = await assess(chosen, { claims: [USES_REDIS, USES_POSTGRES] });

    // Unknown cardinality is not a decided compatibility any more: the pair is open,
    // the model's answer is not among the excluded readings, and it stands.
    expect(assessment.classification).toBe("direct_contradiction");
    expect(assessment.recommendation).toBe("human_review");
  });
});

describe("assessSemanticConflict: a malformed response is a fault (S8)", () => {
  const MALFORMED: readonly (readonly [string, Readonly<Record<string, JevAnswer | undefined>>])[] = [
    ["the classification answer is missing", { classification: undefined }],
    ["the severity answer is missing", { severity: undefined }],
    ["the sufficiency answer is missing", { sufficiency: undefined }],
    ["the classification answer is a noul answer", { classification: noulAnswer(0.7) }],
    ["the severity answer is a noul answer", { severity: noulAnswer(0.7) }],
    ["the sufficiency answer is a choice answer", { sufficiency: choiceAnswer("true", { true: 0.9 }, 0.9) }],
    ["the classification label is outside the eight arms", { classification: choiceAnswer("probably_fine", { probably_fine: 0.9 }, 0.9) }],
    ["the severity band is off the declared scale", { severity: choiceAnswer("catastrophic", { catastrophic: 0.9 }, 0.9) }],
  ];

  it.each(MALFORMED)("throws SemanticAssessmentError when %s", async (_description, patch) => {
    await expect(assess(respond(patch))).rejects.toBeInstanceOf(SemanticAssessmentError);
  });
});

describe("assessSemanticConflict: the assessment is order-invariant (S11, L5, L10)", () => {
  /**
   * Assesses ONE pair twice, once in each caller order, over one scripted client.
   *
   * Both scripted responses are identical, so nothing but the order the caller named
   * the claims can make the two assessments differ. The pair is the deep-frozen S8
   * contradiction, so the guards decide it and the policy has a recommendation to
   * compare.
   *
   * @returns Both assessments and the client, so a test can inspect what was asked.
   */
  async function assessBothOrders(): Promise<{
    forward: SemanticConflictAssessment;
    reversed: SemanticConflictAssessment;
    client: ScriptedJevClient;
  }> {
    const client = new ScriptedJevClient([respond(), respond()]);
    const deps: SemanticAssessmentDeps = { client, model: "jev-test" };
    const forward = await assessSemanticConflict(
      { claimA: ASSERTED, claimB: DENIED, evidenceIds: PROVIDED_EVIDENCE },
      deps,
    );
    const reversed = await assessSemanticConflict(
      { claimA: DENIED, claimB: ASSERTED, evidenceIds: PROVIDED_EVIDENCE },
      deps,
    );
    return { forward, reversed, client };
  }

  it("agrees field by field whichever way the caller names the pair, except the two id fields", async () => {
    const { forward, reversed } = await assessBothOrders();

    expect(forward.classification).toBe(reversed.classification);
    expect(forward.confidence).toBe(reversed.confidence);
    expect(forward.evidenceIds).toEqual(reversed.evidenceIds);
    expect(forward.recommendation).toBe(reversed.recommendation);
    expect(forward.explanation).toBe(reversed.explanation);
    expect(forward).toEqual({ ...reversed, claimAId: "claim-a", claimBId: "claim-b" });
    expect(reversed).toEqual({ ...forward, claimAId: "claim-b", claimBId: "claim-a" });
  });

  it("sends one identical state for both caller orders, which is what makes the agreement structural", async () => {
    const { client } = await assessBothOrders();

    expect(client.requests).toHaveLength(2);
    expect(client.requests[0]?.state).toBe(client.requests[1]?.state);
  });
});

describe("assessSemanticConflict: one request over the scripted double (S12)", () => {
  it("asks exactly one request carrying the three question ids", async () => {
    const { client, assessment } = await assess(respond());

    expect(client.requests).toHaveLength(1);
    expect(Object.keys(client.requests[0]?.questions ?? {})).toEqual(["classification", "severity", "sufficiency"]);
    expect(assessment.explanation).toContain("compatible");
  });
});
