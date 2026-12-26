/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/questions.test.ts
 * @description The one semantic conflict request: three independent questions over
 * one structured state (S3), driven through the scripted double and never the
 * vendor (S12).
 *
 * WHY THIS FILE EXISTS. S3 is a shape requirement, and a shape is exactly what a
 * later refactor erases: a builder that grows a fourth question, or one that starts
 * asking the severity question only after reading the classification answer, would
 * still classify claims correctly while destroying the property S3 exists for. So
 * the tests below pin the count, the ids, the option vocabulary, the band order,
 * the determinism of the shared state, and the single call.
 *
 * The state is asserted through `JSON.parse`, never by searching the rendered text
 * for a substring: the point of T3 is that polarity, modality and context travel as
 * FIELDS, and a substring assertion would pass on a blob that carries none of them
 * and fails only on wording. The last describe is the S12 one: it scripts ONE
 * response holding all three answers and proves the client saw exactly one request.
 *
 * The describes are split by question — count and classification options, the other
 * two questions, the shared state, the single call — so a failure names which part of
 * the shape moved instead of pointing at one 80-line block that covers all of S3.
 * The pair and the request input come from `semantic-test-fixtures.ts`.
 */

import { describe, expect, it } from "vitest";

import { requestDecision } from "../jev/client.js";
import { ScriptedJevClient, choiceAnswer, noulAnswer, vendorResponse } from "../jev/doubles.js";
import { SEVERITY_BANDS, buildSemanticConflictRequest } from "./questions.js";
import type { SemanticConflictRequestInput } from "./questions.js";
import { REDIS_NOT_REQUIRED, REDIS_REQUIRED, SEMANTIC_PAIR_REQUEST, semanticClaim } from "./semantic-test-fixtures.js";

describe("buildSemanticConflictRequest: three questions, keyed as S3 declares", () => {
  it("asks exactly three questions, keyed classification, severity and sufficiency", () => {
    const request = buildSemanticConflictRequest(SEMANTIC_PAIR_REQUEST);
    expect(Object.keys(request.questions)).toHaveLength(3);
    expect(Object.keys(request.questions).sort()).toEqual(["classification", "severity", "sufficiency"]);
    expect(request.model).toBe("jev-test");
  });

  it("offers exactly the eight S2 classifications as the only classification options", () => {
    const question = buildSemanticConflictRequest(SEMANTIC_PAIR_REQUEST).questions["classification"];
    expect(question?.type).toBe("choice");
    const options = Object.keys(question?.type === "choice" ? question.criteria : {});
    expect(options).toHaveLength(8);
    expect(options.sort()).toEqual([
      "compatible",
      "context_mismatch",
      "direct_contradiction",
      "equivalent",
      "insufficient_information",
      "inverted_ordering",
      "partial_conflict",
      "temporal_change",
    ]);
  });
});

describe("buildSemanticConflictRequest: the severity and sufficiency questions (S3)", () => {
  it("asks severity as a choice whose criteria band SEVERITY_BANDS in ascending order", () => {
    const question = buildSemanticConflictRequest(SEMANTIC_PAIR_REQUEST).questions["severity"];
    expect(question?.type).toBe("choice");
    if (question?.type !== "choice") throw new Error("severity must be a choice question");
    expect(Object.keys(question.criteria)).toEqual([...SEVERITY_BANDS]);
    for (const band of SEVERITY_BANDS) {
      expect(question.criteria[band]?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it("asks sufficiency as a noul with both criteria stated", () => {
    const question = buildSemanticConflictRequest(SEMANTIC_PAIR_REQUEST).questions["sufficiency"];
    expect(question?.type).toBe("noul");
    if (question?.type !== "noul") throw new Error("sufficiency must be a noul question");
    expect(Object.keys(question.criteria)).toEqual(["true", "false"]);
    expect(question.criteria.true.length).toBeGreaterThan(0);
    expect(question.criteria.false.length).toBeGreaterThan(0);
  });
});

describe("buildSemanticConflictRequest: the shared state (S3, T3)", () => {
  it("renders byte-identical state whichever claim the caller names first", () => {
    const forward = buildSemanticConflictRequest(SEMANTIC_PAIR_REQUEST);
    const reversed = buildSemanticConflictRequest({
      ...SEMANTIC_PAIR_REQUEST,
      claimA: REDIS_NOT_REQUIRED,
      claimB: REDIS_REQUIRED,
    });
    expect(reversed.state).toBe(forward.state);
    expect(JSON.parse(reversed.state)).toEqual(JSON.parse(forward.state));
  });

  it("carries both claims' polarity, modality and context as fields, plus sorted evidence ids", () => {
    const state = JSON.parse(buildSemanticConflictRequest(SEMANTIC_PAIR_REQUEST).state) as {
      claims: readonly {
        polarity: string;
        modality: string;
        context: { domainId: string; environment: string | null; version: string | null };
        statement: string;
      }[];
      evidenceIds: readonly string[];
    };
    expect(state.claims).toHaveLength(2);
    expect(state.claims.map((claim) => [claim.polarity, claim.modality, claim.context.environment])).toEqual([
      ["positive", "required", "production"],
      ["negative", "prohibited", "production"],
    ]);
    expect(state.claims.map((claim) => claim.context.domainId)).toEqual(["infrastructure", "infrastructure"]);
    expect(state.claims.map((claim) => claim.statement)).toEqual([
      "AuthService requires Redis in production",
      "AuthService does not require Redis in production",
    ]);
    expect(state.evidenceIds).toEqual(["evidence-1", "evidence-2"]);
  });
});

/**
 * The measured C2 shape: one subject and predicate, two different objects, and no
 * declaration lists at all — so the state reports `predicateCardinality: "unknown"`.
 */
const C2_PAIR_REQUEST: SemanticConflictRequestInput = {
  claimA: semanticClaim({
    id: "claim-1",
    subjectId: "promotion",
    predicate: "IS_A",
    objectId: "change of role and remuneration band",
    statement: "promotion is a change of role and remuneration band",
  }),
  claimB: semanticClaim({
    id: "claim-2",
    subjectId: "promotion",
    predicate: "IS_A",
    objectId: "change of remuneration band",
    statement: "promotion is a change of remuneration band",
    provenance: { sourceId: "source-2" },
  }),
  evidenceIds: ["evidence-1"],
  model: "jev-test",
};

/**
 * The classification criteria map the model actually receives, for one request input.
 *
 * @param input - The pair the request is built from.
 * @returns The eight option descriptions, keyed by arm.
 */
function classificationCriteriaOf(input: SemanticConflictRequestInput): Readonly<Record<string, string | null>> {
  const question = buildSemanticConflictRequest(input).questions["classification"];
  if (question?.type !== "choice") throw new Error("classification must be a choice question");
  return question.criteria;
}

describe("buildSemanticConflictRequest: classification criteria scope (S4)", () => {
  it("admits distinct values of one predicate as partial_conflict under unknown cardinality", () => {
    const arm = classificationCriteriaOf(C2_PAIR_REQUEST)["partial_conflict"] ?? "";
    expect(arm).toMatch(/does not by itself rule this arm out/i);
    expect(arm).toMatch(/values or definitions/i);
    expect(arm).not.toMatch(/requires the objects themselves to be mutually exclusive/i);
  });

  it("keeps single_valued as a divergence arm and still excludes multi_valued", () => {
    const arm = classificationCriteriaOf({ ...C2_PAIR_REQUEST, exclusivePredicates: ["IS_A"] })["partial_conflict"] ?? "";
    expect(arm).toMatch(/`single_valued` supports a divergence over the object's value/i);
    expect(arm).toMatch(/`multi_valued` means different objects can coexist and is NOT this arm/i);
  });

  it("scopes compatible away from the distinct-object collision and keeps its true cases", () => {
    const arm = classificationCriteriaOf(C2_PAIR_REQUEST)["compatible"] ?? "";
    expect(arm).not.toMatch(/unless something asserts/i);
    expect(arm).toMatch(/Different subjectIds or predicates are compatible/i);
    expect(arm).toMatch(/`multi_valued`/);
    expect(arm).toMatch(/uses PostgreSQL/);
    expect(arm).toMatch(/uses Redis/);
    expect(arm).toMatch(/`possible` claim is compatible with a negated `required` claim/i);
    expect(arm).toMatch(/`single_valued` or `unknown`[^.]*partial_conflict/i);
  });

  it("keeps the eight classification option keys unchanged", () => {
    expect(Object.keys(classificationCriteriaOf(C2_PAIR_REQUEST)).sort()).toEqual([
      "compatible",
      "context_mismatch",
      "direct_contradiction",
      "equivalent",
      "insufficient_information",
      "inverted_ordering",
      "partial_conflict",
      "temporal_change",
    ]);
  });
});

describe("buildSemanticConflictRequest: the inverted_ordering arm (S2)", () => {
  it("describes it as an antisymmetric relation asserted in opposite directions", () => {
    const arm = classificationCriteriaOf(C2_PAIR_REQUEST)["inverted_ordering"] ?? "";
    expect(arm).toMatch(/antisymmetric/i);
    expect(arm).toMatch(/opposite directions/i);
  });
});

describe("buildSemanticConflictRequest: one request, all three answers (S12)", () => {
  it("collects all three answers from ONE scripted request, never a chain of calls", async () => {
    const client = new ScriptedJevClient([
      vendorResponse({
        classification: choiceAnswer("direct_contradiction", { direct_contradiction: 0.9 }, 0.8),
        severity: choiceAnswer("severe", { severe: 0.7 }, 0.4),
        sufficiency: noulAnswer(0.8),
      }),
    ]);
    const outcome = await requestDecision(client, buildSemanticConflictRequest(SEMANTIC_PAIR_REQUEST));
    expect(client.requests).toHaveLength(1);
    expect(outcome.status).toBe("answered");
    const answers = outcome.status === "answered" ? outcome.response.answers : {};
    expect(Object.keys(answers).sort()).toEqual(["classification", "severity", "sufficiency"]);
    expect(answers["classification"]).toEqual(choiceAnswer("direct_contradiction", { direct_contradiction: 0.9 }, 0.8));
    expect(answers["sufficiency"]).toEqual(noulAnswer(0.8));
  });
});
