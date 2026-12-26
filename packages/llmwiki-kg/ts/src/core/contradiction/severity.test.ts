/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/severity.test.ts
 * @description The severity gate: which findings are reported, what the gate admits at
 * its default, and what it says it removed (S17).
 *
 * WHY THIS FILE EXISTS. "Only the most severe, for now" is a REPORTING decision, and a
 * reporting decision that is wrong in one direction is invisible: dropping a real
 * contradiction looks exactly like a graph that holds none, which is the confusion the
 * three-state guard (S15) was built to end. So the gate is pinned from both sides — the
 * truth table of what it keeps, and the count it returns for what it removed — and its
 * DEFAULT is pinned to the reported-confidence threshold, which is what it is now:
 * zero admitted a zero-confidence answer, which is the one thing a reporting floor may not
 * do. What the default must still never do is HIDE a drop: the last case proves a
 * withheld contradiction is counted.
 *
 * The engine-level cases run the whole run result path, not the predicate alone: a gate
 * applied in the wrong place (before the budget, or not at all) would satisfy a unit
 * test of the predicate and still report the wrong findings.
 *
 * Every engine case drives `ScriptedJevClient`, so nothing here can reach a vendor (S12).
 */

import { describe, expect, it } from "vitest";

import { changeFor, classified, contradictionAnswer, fixedEdgeSource, usagePair } from "./contradiction-test-fixtures.js";
import { FIXTURE_MODEL } from "./contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { runContradictionEngine } from "./evaluate.js";
import {
  CONTRADICTORY_CLASSIFICATIONS,
  DEFAULT_MIN_REPORTED_CONFIDENCE,
  DEFAULT_REPORTED_CONFIDENCE_THRESHOLD,
  keepsFinding,
} from "./severity.js";
import { scriptedJevClient } from "../jev/doubles.js";
import type { JevDecisionResponse } from "../jev/types.js";
import type { SemanticSeverityBand } from "../semantic/questions.js";
import type { SemanticClassification, SemanticConflictAssessment } from "../semantic/types.js";

/** The compile's change set for a single colliding pair. */
const CHANGE = changeFor(["ent-ada"]);

/** The classifications the gate does NOT report as contradictions, enumerated rather than sampled. */
const NON_CONTRADICTORY: readonly SemanticClassification[] = [
  "compatible",
  "equivalent",
  "temporal_change",
  "context_mismatch",
  "insufficient_information",
];

/**
 * An assessment with only the fields the gate reads made explicit.
 *
 * The gate is a predicate over `classification` and `confidence`, so a builder that
 * filled every field would let a test pass on a default it never named.
 *
 * @param classification - The classification the gate reads.
 * @param confidence - The confidence the gate reads.
 * @returns A complete assessment.
 */
function assessment(
  classification: SemanticClassification,
  confidence: number,
  severityBand?: SemanticSeverityBand,
): SemanticConflictAssessment {
  return {
    claimAId: "claim-a",
    claimBId: "claim-b",
    classification,
    confidence,
    ...(severityBand === undefined ? {} : { severityBand }),
    evidenceIds: [],
    recommendation: "investigate",
  };
}

/** The engine configuration with the switch on and nothing else set. */
function enabledConfig() {
  return parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" });
}

/**
 * One engine run over the shared collision, with the given scripted answer.
 *
 * @param answer - The vendor-shaped response to replay.
 * @param minReportedConfidence - The floor to request; omitted means the house default.
 * @returns The run result.
 */
function runOnce(answer: JevDecisionResponse = contradictionAnswer(), minReportedConfidence?: number) {
  return runContradictionEngine(
    { change: CHANGE, source: fixedEdgeSource(usagePair()) },
    {
      config: enabledConfig(),
      client: scriptedJevClient([answer]),
      model: FIXTURE_MODEL,
      ...(minReportedConfidence === undefined ? {} : { minReportedConfidence }),
    },
  );
}

describe("keepsFinding: the truth table (S17)", () => {
  it("keeps a contradiction at the floor and above it", () => {
    expect(keepsFinding(assessment("direct_contradiction", 0.5), 0.5)).toBe(true);
    expect(keepsFinding(assessment("direct_contradiction", 0.9), 0.5)).toBe(true);
  });

  it("drops a contradiction below the floor", () => {
    expect(keepsFinding(assessment("direct_contradiction", 0.49), 0.5)).toBe(false);
  });

  it("keeps a direct_contradiction at the default floor and drops it below", () => {
    expect(keepsFinding(assessment("direct_contradiction", 0.7))).toBe(true);
    expect(keepsFinding(assessment("direct_contradiction", 0.69))).toBe(false);
  });

  it("keeps an inverted_ordering at the default floor and drops it below", () => {
    expect(CONTRADICTORY_CLASSIFICATIONS).toContain("inverted_ordering");
    expect(CONTRADICTORY_CLASSIFICATIONS).toContain("direct_contradiction");
    expect(keepsFinding(assessment("inverted_ordering", 0.7))).toBe(true);
    expect(keepsFinding(assessment("inverted_ordering", 0.69))).toBe(false);
  });

  it("drops every other classification whatever its confidence", () => {
    for (const classification of NON_CONTRADICTORY) {
      expect(keepsFinding(assessment(classification, 1), 0)).toBe(false);
    }
  });
});

describe("keepsFinding: partial_conflict has its own lower gate (S1, S17)", () => {
  it("keeps a partial_conflict at the explicit threshold with a band strictly below severe", () => {
    expect(keepsFinding(assessment("partial_conflict", 0.7, "moderate"))).toBe(true);
    expect(keepsFinding(assessment("partial_conflict", 0.9, "low"))).toBe(true);
  });

  it("drops a partial_conflict below the explicit threshold even with a tolerable band", () => {
    expect(keepsFinding(assessment("partial_conflict", 0.69, "moderate"))).toBe(false);
    expect(keepsFinding(assessment("partial_conflict", 0.48, "moderate"))).toBe(false);
  });

  it("drops a hand-built partial_conflict whose band reaches severe or critical", () => {
    expect(keepsFinding(assessment("partial_conflict", 0.99, "severe"))).toBe(false);
    expect(keepsFinding(assessment("partial_conflict", 0.99, "critical"))).toBe(false);
  });

  it("drops a partial_conflict with an undefined band, fail-closed", () => {
    expect(keepsFinding(assessment("partial_conflict", 0.99))).toBe(false);
  });

  it("holds the explicit partial_conflict threshold at the 0.7 boundary under the default floor", () => {
    expect(keepsFinding(assessment("partial_conflict", 0.7, "low"))).toBe(true);
    expect(keepsFinding(assessment("partial_conflict", 0.69, "low"))).toBe(false);
  });
});

describe("the floor is applied in the run result path and reported (S17)", () => {
  it("keeps the contradiction when it sits at or above the floor", async () => {
    const result = await runOnce(contradictionAnswer(), 0.8);

    expect(result.assessments.map((row) => row.assessment.classification)).toEqual(["direct_contradiction"]);
    expect(result.severity).toEqual({
      minConfidence: 0.8,
      assessedFindings: 1,
      keptFindings: 1,
      droppedFindings: 0,
    });
  });

  it("drops the contradiction below the floor, and reports the drop instead of hiding it", async () => {
    const result = await runOnce(contradictionAnswer(), 0.95);

    expect(result.assessments).toEqual([]);
    expect(result.severity).toEqual({
      minConfidence: 0.95,
      assessedFindings: 1,
      keptFindings: 0,
      droppedFindings: 1,
    });
  });

  it("drops a partial_conflict below its explicit threshold at the default floor", async () => {
    const result = await runOnce(classified("partial_conflict", 0.48));

    expect(result.assessments).toEqual([]);
    expect(result.severity.droppedFindings).toBe(1);
  });

  it("keeps a partial_conflict at its explicit threshold with a band below severe", async () => {
    const result = await runOnce(classified("partial_conflict", 0.8, "moderate"));

    expect(result.assessments.map((row) => row.assessment.classification)).toEqual(["partial_conflict"]);
    expect(result.severity.keptFindings).toBe(1);
  });
});

describe("the default floor is the reported-confidence threshold (S17, S3)", () => {
  it("is the threshold the threat composition reads, so one number decides both", () => {
    expect(DEFAULT_MIN_REPORTED_CONFIDENCE).toBe(DEFAULT_REPORTED_CONFIDENCE_THRESHOLD);
    expect(DEFAULT_MIN_REPORTED_CONFIDENCE).toBe(0.7);
  });

  it("withholds a contradiction the classifier is unsure about, and counts it", async () => {
    // The floor was 0 and admitted this answer, so the gate advertised a number that could not
    // withhold anything. The drop is REPORTED, which is what keeps it from reading as a clean graph.
    const result = await runOnce(contradictionAnswer(0.13));

    expect(result.severity.minConfidence).toBe(DEFAULT_MIN_REPORTED_CONFIDENCE);
    expect(result.assessments).toEqual([]);
    expect(result.severity).toEqual({
      minConfidence: DEFAULT_MIN_REPORTED_CONFIDENCE,
      assessedFindings: 1,
      keptFindings: 0,
      droppedFindings: 1,
    });
  });
});
