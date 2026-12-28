/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/prose-assess.test.ts
 * @description S2, S3, Q3, Q4, Q5: the prose judgement end to end on the scripted JEV double — one
 * English question per unique claim x span pair, the three-way answer, the 0.7 contradicted gate,
 * the in-pass cache and the per-pass pair ceiling.
 *
 * WHY THE CALL COUNT IS THE ASSERTION. Every case reads `client.requests`, so the budget is
 * measured rather than inferred from the output: one call per unique pair, zero on a second pass
 * over the same cache key, and never more than the per-pass ceiling. No vendor is called; the
 * scripted double implements the same `JevDecisionClient` interface the HTTP adapter does.
 */
import { describe, expect, it } from "vitest";

import type { ProseCandidate } from "@repo/foundation/prose-candidates-port";
import { proseCandidateClaimHash } from "@repo/foundation/prose-candidates-port";
import { DEFAULT_MAX_CANDIDATE_PAIRS } from "../contradiction/candidates.js";
import type { ProseJudgement } from "../contradiction/prose-findings.js";
import { ScriptedJevClient, choiceAnswer, vendorResponse } from "../jev/doubles.js";
import type { JevDecisionResponse } from "../jev/types.js";
import {
  PROSE_JUDGEMENT_LABELS,
  PROSE_JUDGEMENT_QUESTION_ID,
  ProseAssessmentError,
  assessProseCandidates,
} from "./prose-assess.js";
import type { ProseAssessmentInput } from "./prose-assess.js";

/**
 * One candidate with its pair fingerprint derived from the two texts, as the wiki reader mints it.
 *
 * @param overrides - Fields this case changes.
 * @returns The candidate fixture.
 */
function candidate(overrides: Partial<ProseCandidate> = {}): ProseCandidate {
  const claimText = overrides.claimText ?? "The rule holds.";
  const spanText = overrides.spanText ?? "alpha\nbeta";
  return {
    pageSlug: "policy",
    pageLine: 7,
    pageSourceIdentity: null,
    claimText,
    claimHash: proseCandidateClaimHash(claimText, spanText),
    citedFile: "notes.md",
    citation: "notes.md:5-6",
    lineStart: 5,
    lineEnd: 6,
    spanText,
    citedSourceIdentity: "https://prose.test/notes",
    contentHash: "hash-notes",
    ...overrides,
  };
}

/**
 * One scripted vendor response answering the prose question with `label` and `confidence`.
 *
 * @param label - The choice label the vendor picked.
 * @param confidence - The vendor confidence value.
 * @returns The response envelope.
 */
function answer(label: string, confidence: number): JevDecisionResponse {
  const probabilities: Record<string, number> = {};
  for (const entry of PROSE_JUDGEMENT_LABELS) probabilities[entry] = 0.1;
  probabilities[label] = confidence;
  return vendorResponse(
    { [PROSE_JUDGEMENT_QUESTION_ID]: choiceAnswer(label, probabilities, confidence) },
    "jev-latest",
  );
}

/**
 * Run the prose pass with the fixture Stack and model filled in.
 *
 * @param client - The scripted decision client under test.
 * @param candidates - The candidates to judge.
 * @param extra - Input overrides (cap, cache, map, floor).
 * @returns The assessment outcome.
 */
function assess(
  client: ScriptedJevClient,
  candidates: readonly ProseCandidate[],
  extra: Partial<ProseAssessmentInput> = {},
) {
  return assessProseCandidates({
    stackId: "stack-1",
    candidates,
    client,
    model: "jev-latest",
    ...extra,
  });
}

/**
 * Judge the one fixture candidate with a scripted answer.
 *
 * @param label - The scripted choice label.
 * @param confidence - The scripted confidence.
 * @param extra - Input overrides.
 * @returns The scripted client (for its request list) and the outcome.
 */
async function judgeOne(
  label: string,
  confidence: number,
  extra: Partial<ProseAssessmentInput> = {},
) {
  const client = new ScriptedJevClient([answer(label, confidence)]);
  const outcome = await assess(client, [candidate()], extra);
  return { client, outcome };
}

it("judges CONTRADICTED at >= 0.7 once and emits one MEDIUM prose finding", async () => {
  const { client, outcome } = await judgeOne("CONTRADICTED", 0.86);

  expect(client.requests).toHaveLength(1);
  expect(outcome.judgedPairs).toBe(1);
  expect(outcome.findings).toHaveLength(1);
  expect(outcome.findings[0]).toMatchObject({
    rule: "prose-contradiction",
    class: "prose",
    tier: "provider-judgement",
    threat: "MEDIUM",
    classification: "contradicted",
    severityBand: "moderate",
    confidence: 0.86,
    affectedRows: [],
  });
});

it("asks one English choice question with the three labels and the source-language instruction", async () => {
  const { client } = await judgeOne("CONTRADICTED", 0.86);

  const [request] = client.requests;
  expect(request?.model).toBe("jev-latest");
  const entries = Object.entries(request?.questions ?? {});
  expect(entries).toHaveLength(1);
  const [questionId, question] = entries[0] ?? [];
  expect(questionId).toBe(PROSE_JUDGEMENT_QUESTION_ID);
  if (question?.type !== "choice") throw new Error("the prose question must be a choice");
  expect(Object.keys(question.criteria)).toEqual([
    "SUPPORTED",
    "CONTRADICTED",
    "INSUFFICIENT_EVIDENCE",
  ]);
  expect(question.instructions).toContain("source's own language");
  const state = JSON.parse(request?.state ?? "{}") as Record<string, unknown>;
  expect(state).toMatchObject({
    claim: { page: "policy", line: 7, text: "The rule holds." },
    citedSpan: { file: "notes.md", lineStart: 5, lineEnd: 6, text: "alpha\nbeta" },
  });
});

it("emits no finding for SUPPORTED or INSUFFICIENT_EVIDENCE", async () => {
  for (const label of ["SUPPORTED", "INSUFFICIENT_EVIDENCE"]) {
    const { client, outcome } = await judgeOne(label, 0.99);
    expect(client.requests).toHaveLength(1);
    expect(outcome.judgedPairs).toBe(1);
    expect(outcome.findings).toEqual([]);
  }
});

it("emits no finding for a contradicted answer below the 0.7 floor", async () => {
  const { outcome } = await judgeOne("CONTRADICTED", 0.69);

  expect(outcome.judgedPairs).toBe(1);
  expect(outcome.findings).toEqual([]);
});

it("refuses a label outside the three or a missing answer and emits no finding", async () => {
  const unknown = new ScriptedJevClient([answer("MAYBE", 0.9)]);
  await expect(assess(unknown, [candidate()])).rejects.toThrow(ProseAssessmentError);
  const silent = new ScriptedJevClient([vendorResponse({})]);
  await expect(assess(silent, [candidate()])).rejects.toThrow(ProseAssessmentError);
});

it("dedupes by claimHash: two page occurrences bill once and each gets its own finding", async () => {
  const first = candidate();
  const twin = candidate({ pageSlug: "other", pageLine: 2 });
  const client = new ScriptedJevClient([answer("CONTRADICTED", 0.9)]);
  const outcome = await assess(client, [first, twin]);

  expect(client.requests).toHaveLength(1);
  expect(outcome.judgedPairs).toBe(1);
  expect(outcome.findings.map((finding) => finding.prose?.page)).toEqual(["policy", "other"]);
  expect(new Set(outcome.findings.map((finding) => finding.id)).size).toBe(2);
});

it("reuses the injected cache keyed by claimHash, contentHash and model", async () => {
  const cache = new Map<string, ProseJudgement>();
  const client = new ScriptedJevClient([answer("CONTRADICTED", 0.9), answer("SUPPORTED", 0.8)]);

  const firstPass = await assess(client, [candidate()], { cache });
  expect(client.requests).toHaveLength(1);
  expect(firstPass.findings).toHaveLength(1);
  const secondPass = await assess(client, [candidate()], { cache });
  expect(client.requests).toHaveLength(1);
  expect(secondPass.judgedPairs).toBe(0);
  expect(secondPass.findings).toHaveLength(1);
  const changed = await assess(client, [candidate({ contentHash: "hash-other" })], { cache });
  expect(client.requests).toHaveLength(2);
  expect(changed.judgedPairs).toBe(1);
  expect(changed.findings).toEqual([]);
  expect(cache.size).toBe(2);
});

describe("the per-pass pair ceiling", () => {
  it("bounds the pairs judged at maxPairs", async () => {
    const candidates = ["one", "two", "three"].map((claimText) => candidate({ claimText }));
    const client = new ScriptedJevClient([answer("CONTRADICTED", 0.9), answer("CONTRADICTED", 0.9)]);
    const outcome = await assess(client, candidates, { maxPairs: 2 });

    expect(client.requests).toHaveLength(2);
    expect(outcome.judgedPairs).toBe(2);
    expect(outcome.findings).toHaveLength(2);
  });
});

describe("the per-pass pair ceiling default", () => {
  it("defaults to DEFAULT_MAX_CANDIDATE_PAIRS", async () => {
    const candidates = Array.from({ length: DEFAULT_MAX_CANDIDATE_PAIRS + 1 }, (_, index) =>
      candidate({ claimText: `claim ${String(index)}` }),
    );
    const steps = Array.from({ length: DEFAULT_MAX_CANDIDATE_PAIRS }, () =>
      answer("CONTRADICTED", 0.9),
    );
    const client = new ScriptedJevClient(steps);
    const outcome = await assess(client, candidates);

    expect(client.requests).toHaveLength(DEFAULT_MAX_CANDIDATE_PAIRS);
    expect(outcome.judgedPairs).toBe(DEFAULT_MAX_CANDIDATE_PAIRS);
  });
});

describe("the documentId a prose finding carries", () => {
  it("takes the resolved id from the source-identity map and answers null when absent", async () => {
    const resolved = candidate({ citedSourceIdentity: "src-a" });
    const missing = candidate({ claimText: "Another rule holds.", citedSourceIdentity: "src-b" });
    const client = new ScriptedJevClient([answer("CONTRADICTED", 0.9), answer("CONTRADICTED", 0.9)]);
    const outcome = await assess(client, [resolved, missing], {
      documentIdBySourceIdentity: new Map([["src-a", "doc-uuid"]]),
    });

    expect(outcome.findings.map((finding) => finding.prose?.documentId)).toEqual([
      "doc-uuid",
      null,
    ]);
    expect(outcome.findings.map((finding) => finding.documentId)).toEqual(["doc-uuid", null]);
  });
});
