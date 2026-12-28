/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/prose-contradiction-verifier.test.ts
 * @description Independent T6 verifier probes for the prose judgement and the finding it emits
 * (S2, S3, Q4, Q5): the 0.7/0.699 gate, the always-MEDIUM ceiling at confidence 1, the stable
 * `kgf:` id, the six-key `prose` object, one call per unique pair with a free cached second pass
 * and the per-pass cap, the English prompt with the source-language instruction, and a malformed
 * answer throwing.
 */
import { describe, expect, it } from "vitest";

import type { ProseCandidate } from "@repo/foundation/prose-candidates-port";
import { buildProseFinding, keepsProseFinding } from "./prose-findings.js";
import { assessProseCandidates, type ProseJudgementCache } from "../semantic/prose-assess.js";
import type { JevDecisionClient, JevDecisionRequest, JevDecisionResponse } from "../jev/types.js";

const QUESTION_ID = "proseCitationVerdict";

function candidate(over: Partial<ProseCandidate> = {}): ProseCandidate {
  return {
    pageSlug: "policy",
    pageLine: 1,
    pageSourceIdentity: "https://prose.test/policy",
    claimText: "The retry limit is three .",
    claimHash: "0123456789abcdef",
    citedFile: "notes.md",
    citation: "notes.md:2-3",
    lineStart: 2,
    lineEnd: 3,
    spanText: "Retry limit is five\nRetries stop there",
    citedSourceIdentity: "https://prose.test/notes",
    contentHash: "hash-1",
    ...over,
  };
}

/** One scripted vendor response carrying the prose choice answer. */
function judged(label: string, confidence: number): JevDecisionResponse {
  return {
    model: "m1",
    answers: {
      [QUESTION_ID]: {
        type: "choice",
        choice: label,
        confidence,
        probabilities: { [label]: confidence },
      },
    },
  };
}

/** One scripted client that records every request and answers with the same judgement. */
function scripted(
  label: string,
  confidence: number,
  requests: JevDecisionRequest[],
): JevDecisionClient {
  return {
    decide: async (request) => {
      requests.push(request);
      return judged(label, confidence);
    },
  };
}

/** P5: the 0.7 gate keeps only a contradicted answer; 0.699, supported and insufficient never. */
function gateCase(): void {
  it("P5 gate: 0.7 keeps only contradicted; 0.699, supported and insufficient never", () => {
    expect(keepsProseFinding({ classification: "contradicted", confidence: 0.7 })).toBe(true);
    expect(keepsProseFinding({ classification: "contradicted", confidence: 0.699 })).toBe(false);
    expect(keepsProseFinding({ classification: "supported", confidence: 1 })).toBe(false);
    expect(keepsProseFinding({ classification: "insufficient_evidence", confidence: 1 })).toBe(false);
  });
}

/** P6a: the finding shape, the six-key `prose` object and its resolved documentId. */
function findingShapeCase(): void {
  it("P6 a prose finding carries the prose shape, the six-key prose object and its documentId", () => {
    const base = buildProseFinding({
      stackId: "s1",
      candidate: candidate(),
      judgement: { classification: "contradicted", confidence: 0.95 },
      documentId: "00000000-0000-4000-8000-000000000001",
    });
    expect(base.id).toMatch(/^kgf:[0-9a-f]{16}$/);
    expect(base).toMatchObject({
      rule: "prose-contradiction",
      class: "prose",
      tier: "provider-judgement",
      threat: "MEDIUM",
      severity: "warning",
      classification: "contradicted",
      severityBand: "moderate",
      affectedRows: [],
      documentId: "00000000-0000-4000-8000-000000000001",
      prose: {
        documentId: "00000000-0000-4000-8000-000000000001",
        page: "policy",
        line: 1,
        claim: "The retry limit is three .",
        citation: "notes.md:2-3",
        fragment: "Retry limit is five\nRetries stop there",
      },
    });
    expect(Object.keys(base.prose ?? {}).sort()).toEqual([
      "citation",
      "claim",
      "documentId",
      "fragment",
      "line",
      "page",
    ]);
  });
}

/** P6b: the id ignores confidence, moves with the page line, and a null documentId stays null. */
function findingIdentityCase(): void {
  it("P6 a prose finding keeps a stable id and moves it with the page line", () => {
    const base = buildProseFinding({
      stackId: "s1",
      candidate: candidate(),
      judgement: { classification: "contradicted", confidence: 0.95 },
      documentId: "00000000-0000-4000-8000-000000000001",
    });
    const sameOtherConfidence = buildProseFinding({
      stackId: "s1",
      candidate: candidate(),
      judgement: { classification: "contradicted", confidence: 0.7 },
      documentId: null,
    });
    expect(sameOtherConfidence.id).toBe(base.id);
    expect(sameOtherConfidence.prose?.documentId).toBeNull();
    expect(sameOtherConfidence.documentId).toBeNull();
    const movedLine = buildProseFinding({
      stackId: "s1",
      candidate: candidate({ pageLine: 2 }),
      judgement: { classification: "contradicted", confidence: 0.95 },
    });
    expect(movedLine.id).not.toBe(base.id);
  });
}

/** P6c: the threat ceiling is MEDIUM and the severity warning even at confidence 1. */
function mediumCeilingCase(): void {
  it("P6 a prose finding stays MEDIUM at confidence 1", () => {
    const highConfidence = buildProseFinding({
      stackId: "s1",
      candidate: candidate(),
      judgement: { classification: "contradicted", confidence: 1 },
    });
    expect(highConfidence.threat).toBe("MEDIUM");
    expect(highConfidence.severity).toBe("warning");
  });
}

/** P7a: one call per unique pair, a free cached second pass and the per-pass cap. */
function judgementBudgetCase(): void {
  it("P7 one call per unique pair, free cached second pass and the per-pass cap", async () => {
    const requests: JevDecisionRequest[] = [];
    const client = scripted("CONTRADICTED", 0.8, requests);
    const cands = [candidate(), candidate({ pageSlug: "other", pageLine: 4 })];
    const cache: ProseJudgementCache = new Map();
    const first = await assessProseCandidates({
      stackId: "s1",
      candidates: cands,
      client,
      model: "m1",
      cache,
      documentIdBySourceIdentity: new Map([["https://prose.test/notes", "doc-1"]]),
    });
    expect(requests).toHaveLength(1);
    expect(first.judgedPairs).toBe(1);
    expect(first.findings).toHaveLength(2);
    expect(first.findings.every((f) => f.documentId === "doc-1")).toBe(true);
    const second = await assessProseCandidates({
      stackId: "s1",
      candidates: cands,
      client,
      model: "m1",
      cache,
    });
    expect(requests).toHaveLength(1);
    expect(second.judgedPairs).toBe(0);
    const capped = await assessProseCandidates({
      stackId: "s1",
      candidates: [candidate(), candidate({ claimHash: "ffffffffffffffff" })],
      client,
      model: "m1",
      maxPairs: 1,
    });
    expect(capped.judgedPairs).toBe(1);
  });
}

/** P7b: the English prompt carries the source-language instruction; nullable verdicts never keep. */
function judgementPromptCase(): void {
  it("P7 the English prompt asks to compare in the source's own language", async () => {
    const requests: JevDecisionRequest[] = [];
    await assessProseCandidates({
      stackId: "s1",
      candidates: [candidate()],
      client: scripted("CONTRADICTED", 0.8, requests),
      model: "m1",
    });
    const question = requests[0]?.questions[QUESTION_ID];
    expect(JSON.stringify(question)).toContain("source's own language");
    expect(requests[0]?.state).toContain("Retry limit is five");
    const supported = await assessProseCandidates({
      stackId: "s1",
      candidates: [candidate()],
      client: scripted("SUPPORTED", 1, []),
      model: "m1",
    });
    expect(supported.findings).toHaveLength(0);
  });
}

/** P7c: a vendor response with no prose answer rejects instead of inventing a verdict. */
function malformedAnswerCase(): void {
  it("P7 a malformed answer throws without producing a finding", async () => {
    const bad: JevDecisionClient = {
      decide: async () => ({ model: "m1", answers: {} }),
    };
    await expect(
      assessProseCandidates({
        stackId: "s1",
        candidates: [candidate()],
        client: bad,
        model: "m1",
      }),
    ).rejects.toThrow(/vendor response carried no answer/);
  });
}

describe("verifier probes — S3/S8 prose gate, finding shape and Q4/Q5 gate", () => {
  gateCase();
  findingShapeCase();
  findingIdentityCase();
  mediumCeilingCase();
  judgementBudgetCase();
  judgementPromptCase();
  malformedAnswerCase();
});
