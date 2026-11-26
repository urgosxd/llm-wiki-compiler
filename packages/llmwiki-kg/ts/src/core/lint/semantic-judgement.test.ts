/**
 * @file packages/llmwiki-kg/ts/src/core/lint/semantic-judgement.test.ts
 * @description S3: the threat follows the judgement. A judged contradiction's severity is derived
 * from the model's own severity band, and only a top-band contradiction the model was confident
 * about reaches `HIGH` — the tier that makes `lintVerdict` answer `review`.
 *
 * ## Why the mapping is pinned one band at a time
 *
 * `threat: "HIGH"` was written unconditionally before this unit, so the value carried no
 * information: every judged contradiction blocked an ingest at 409 whether the model called it a
 * `critical` impossibility or a `low` wording difference. The five bands are therefore walked by
 * name — no index arithmetic in the assertions — because a mapping that slipped one band would
 * still produce three distinct values and a test that checked only "some severity" would pass.
 *
 * ## Why the threshold is exercised on both sides of its boundary
 *
 * `HIGH` is the only value in this axis that can refuse a document, so the boundary is where a
 * rounding or a `>` against `>=` costs a false refusal. The engine-level case below is the gate
 * itself, not the predicate: 0.69 must produce no finding and 0.70 exactly one, or "the candidate
 * was dropped" and "the graph disagreed nowhere" are the same observation again.
 *
 * Every engine case drives `ScriptedJevClient`, so nothing here can reach a vendor.
 */
import { describe, expect, it } from "vitest";

import {
  FIXTURE_MODEL,
  changeFor,
  classified,
  fixedEdgeSource,
  usagePair,
} from "../contradiction/contradiction-test-fixtures.js";
import { DEFAULT_REPORTED_CONFIDENCE_THRESHOLD } from "../contradiction/severity.js";
import { parseContradictionEngineConfig } from "../contradiction/engine-config.js";
import { runContradictionEngine } from "../contradiction/evaluate.js";
import { scriptedJevClient } from "../jev/doubles.js";
import { judgedThreat } from "./semantic-judgement.js";

/** The compile's change set for a single colliding pair. */
const CHANGE = changeFor(["ent-ada"]);

describe("S3 — the threat follows the judgement", () => {
  it("makes a confident top-band contradiction an error with a HIGH threat", () => {
    // The two top bands, at the threshold and above it.
    expect(judgedThreat({ severityBand: "severe", confidence: 0.9 })).toEqual({
      severity: "error",
      threat: "HIGH",
    });
    expect(judgedThreat({ severityBand: "critical", confidence: 1 })).toEqual({
      severity: "error",
      threat: "HIGH",
    });
  });

  it("reads the middle band as a warning, which never blocks", () => {
    expect(judgedThreat({ severityBand: "moderate", confidence: 0.99 })).toEqual({
      severity: "warning",
      threat: "MEDIUM",
    });
  });

  it("withholds HIGH from a top-band contradiction under the confidence threshold", () => {
    const below = DEFAULT_REPORTED_CONFIDENCE_THRESHOLD - 0.01;
    expect(judgedThreat({ severityBand: "critical", confidence: below })).toEqual({
      severity: "error",
      threat: "MEDIUM",
    });
  });

  it("reads the two bottom bands as info, and never as LOW", () => {
    // LOW would read as "this cannot matter"; a contradiction the model still called a
    // contradiction is reported, so the weakest reading this axis may give it is MEDIUM.
    expect(judgedThreat({ severityBand: "low", confidence: 1 })).toEqual({
      severity: "info",
      threat: "MEDIUM",
    });
    expect(judgedThreat({ severityBand: "none", confidence: 1 })).toEqual({
      severity: "info",
      threat: "MEDIUM",
    });
  });
});

describe("S3 — the confidence floor admits the boundary and rejects what sits under it", () => {
  it("produces no finding below the floor, and one exactly at it", async () => {
    const at = DEFAULT_REPORTED_CONFIDENCE_THRESHOLD;
    expect((await runAt(at - 0.01)).assessments).toEqual([]);
    expect((await runAt(at - 0.01)).severity.droppedFindings).toBe(1);
    expect((await runAt(at)).assessments).toHaveLength(1);
  });
});

/**
 * One engine run over the shared collision, answered with a top-band contradiction.
 *
 * @param confidence - The vendor confidence the scripted answer carries.
 * @returns The run result, whose findings the severity gate decided.
 */
async function runAt(confidence: number) {
  return await runContradictionEngine(
    { change: CHANGE, source: fixedEdgeSource(usagePair()) },
    {
      config: parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" }),
      client: scriptedJevClient([classified("direct_contradiction", confidence, "severe")]),
      model: FIXTURE_MODEL,
    },
  );
}
