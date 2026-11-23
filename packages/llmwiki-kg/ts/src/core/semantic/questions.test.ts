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
 * and fails only on wording. The last test is the S12 one: it scripts ONE response
 * holding all three answers and proves the client saw exactly one request.
 */

import { describe, expect, it } from "vitest";

import { requestDecision } from "../jev/client.js";
import { ScriptedJevClient, choiceAnswer, noulAnswer, vendorResponse } from "../jev/doubles.js";
import { SEVERITY_BANDS, buildSemanticConflictRequest } from "./questions.js";
import type { SemanticClaim } from "./types.js";

const REDIS_REQUIRED: SemanticClaim = {
  id: "claim-1",
  subjectId: "auth-service",
  predicate: "requires",
  objectId: "redis",
  statement: "AuthService requires Redis in production",
  polarity: "positive",
  modality: "required",
  context: { domainId: "infrastructure", environment: "production" },
  provenance: { sourceId: "source-1" },
};

const REDIS_NOT_REQUIRED: SemanticClaim = {
  id: "claim-2",
  subjectId: "auth-service",
  predicate: "requires",
  objectId: "redis",
  statement: "AuthService does not require Redis in production",
  polarity: "negative",
  modality: "prohibited",
  context: { domainId: "infrastructure", environment: "production" },
  provenance: { sourceId: "source-2" },
};

const INPUT = {
  claimA: REDIS_REQUIRED,
  claimB: REDIS_NOT_REQUIRED,
  evidenceIds: ["evidence-2", "evidence-1"],
  model: "jev-test",
} as const;

describe("buildSemanticConflictRequest", () => {
  it("asks exactly three questions, keyed classification, severity and sufficiency", () => {
    const request = buildSemanticConflictRequest(INPUT);
    expect(Object.keys(request.questions)).toHaveLength(3);
    expect(Object.keys(request.questions).sort()).toEqual(["classification", "severity", "sufficiency"]);
    expect(request.model).toBe("jev-test");
  });

  it("offers exactly the seven S2 classifications as the only classification options", () => {
    const question = buildSemanticConflictRequest(INPUT).questions["classification"];
    expect(question?.type).toBe("choice");
    const options = Object.keys(question?.type === "choice" ? question.criteria : {});
    expect(options).toHaveLength(7);
    expect(options.sort()).toEqual([
      "compatible",
      "context_mismatch",
      "direct_contradiction",
      "equivalent",
      "insufficient_information",
      "partial_conflict",
      "temporal_change",
    ]);
  });

  it("asks severity as a choice whose criteria band SEVERITY_BANDS in ascending order", () => {
    const question = buildSemanticConflictRequest(INPUT).questions["severity"];
    expect(question?.type).toBe("choice");
    if (question?.type !== "choice") throw new Error("severity must be a choice question");
    expect(Object.keys(question.criteria)).toEqual([...SEVERITY_BANDS]);
    for (const band of SEVERITY_BANDS) {
      expect(question.criteria[band]?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it("asks sufficiency as a noul with both criteria stated", () => {
    const question = buildSemanticConflictRequest(INPUT).questions["sufficiency"];
    expect(question?.type).toBe("noul");
    if (question?.type !== "noul") throw new Error("sufficiency must be a noul question");
    expect(Object.keys(question.criteria)).toEqual(["true", "false"]);
    expect(question.criteria.true.length).toBeGreaterThan(0);
    expect(question.criteria.false.length).toBeGreaterThan(0);
  });

  it("renders byte-identical state whichever claim the caller names first", () => {
    const forward = buildSemanticConflictRequest(INPUT);
    const reversed = buildSemanticConflictRequest({ ...INPUT, claimA: REDIS_NOT_REQUIRED, claimB: REDIS_REQUIRED });
    expect(reversed.state).toBe(forward.state);
    expect(JSON.parse(reversed.state)).toEqual(JSON.parse(forward.state));
  });

  it("carries both claims' polarity, modality and context as fields, plus sorted evidence ids", () => {
    const state = JSON.parse(buildSemanticConflictRequest(INPUT).state) as {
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

  it("S12: collects all three answers from ONE scripted request, never a chain of calls", async () => {
    const client = new ScriptedJevClient([
      vendorResponse({
        classification: choiceAnswer("direct_contradiction", { direct_contradiction: 0.9 }, 0.8),
        severity: choiceAnswer("severe", { severe: 0.7 }, 0.4),
        sufficiency: noulAnswer(0.8),
      }),
    ]);
    const outcome = await requestDecision(client, buildSemanticConflictRequest(INPUT));
    expect(client.requests).toHaveLength(1);
    expect(outcome.status).toBe("answered");
    const answers = outcome.status === "answered" ? outcome.response.answers : {};
    expect(Object.keys(answers).sort()).toEqual(["classification", "severity", "sufficiency"]);
    expect(answers["classification"]).toEqual(choiceAnswer("direct_contradiction", { direct_contradiction: 0.9 }, 0.8));
    expect(answers["sufficiency"]).toEqual(noulAnswer(0.8));
  });
});
