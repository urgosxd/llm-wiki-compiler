/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/default-config-proof.test.ts
 * @description The human's acceptance criterion, as an executable check: at default
 * configuration, an UNKNOWN-cardinality functional collision reaches the model and
 * produces a contradiction that survives to the output (S15, S17).
 *
 * WHY THIS FILE EXISTS, AND WHY IT IS SEPARATE. Every other suite in this directory
 * tests one mechanism; this one tests the DELIVERABLE. The human's priority change was
 * blunt about what "done" means — the guard, not the tuning — and the failure it names
 * is the failure that shipped: a pair with nothing declared was decided `compatible`
 * AFTER the model had already been asked and billed, so its contradiction was discarded
 * and the engine spent money to report nothing while looking perfectly healthy. A
 * regression to that state can satisfy any test that names a threshold, a
 * declaration or a configuration knob, so this file names NONE of them: it parses the
 * house defaults, switches the engine on, and asserts the outcome only.
 *
 * "Default configuration" is read strictly here, and the strictness is asserted rather
 * than assumed:
 *
 * - the only setting supplied is `LLMWIKI_CONTRADICTION_ENGINE=1`, which is the
 *   reachability switch, not a bound or a threshold;
 * - `exclusivePredicates` is empty and `multiValuedPredicates` is undefined, so the
 *   cardinality under test is UNKNOWN, which is the shipped state;
 * - the pair budget is the house default, untouched;
 * - the severity floor is the house default, untouched — and the default is now the
 *   reported-confidence threshold (0.7), which this answer's 0.83 clears. The number is
 *   asserted rather than assumed so a later floor change has to say so here.
 * - the claim pair is exactly the shape retrieval emits — one subject, one predicate,
 *   two different objects.
 *
 * If this test ever needs a lowered threshold or a seeded declaration to pass, the
 * numbers it would need are the evidence that the guard is broken: restore them and
 * report, never tune them.
 *
 * Every request goes to `ScriptedJevClient`, so nothing here can reach a vendor (S12).
 */

import { describe, expect, it } from "vitest";

import { DEFAULT_MAX_CANDIDATE_PAIRS } from "./candidates.js";
import { FIXTURE_MODEL, changeFor, contradictionAnswer, fixedEdgeSource, usagePair } from "./contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { runContradictionEngine } from "./evaluate.js";
import { DEFAULT_MIN_REPORTED_CONFIDENCE } from "./severity.js";
import { scriptedJevClient } from "../jev/doubles.js";

describe("the acceptance criterion: an unknown cardinality reaches the model (S15)", () => {
  it("asks exactly once and reports a direct contradiction, with nothing tuned", async () => {
    const client = scriptedJevClient([contradictionAnswer(0.83)]);
    const config = parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" });

    // The three defaults this proof stands on, asserted so a later change cannot tune
    // them and leave the test green about a different engine.
    expect(config.exclusivePredicates).toEqual([]);
    expect(config.maxPairs).toBe(DEFAULT_MAX_CANDIDATE_PAIRS);
    expect(DEFAULT_MIN_REPORTED_CONFIDENCE).toBe(0.7);

    const result = await runContradictionEngine(
      { change: changeFor(["ent-ada"]), source: fixedEdgeSource(usagePair()) },
      { config, client, model: FIXTURE_MODEL },
    );

    // UNKNOWN cardinality — neither list names the predicate — and the model is asked.
    expect(client.requests).toHaveLength(1);

    // And the answer survives every filter between the model and the caller.
    expect(result.severity.minConfidence).toBe(DEFAULT_MIN_REPORTED_CONFIDENCE);
    expect(result.assessments.map((row) => row.assessment.classification)).toContain("direct_contradiction");
    expect(result.assessments).toHaveLength(1);
    // The shape CHANGED BY RULING, not by a number moving: the ceiling now attributes what it
    // removed to the class it removed (`{decidable, undecidable}`, summing to `droppedCandidates`),
    // because one count could not tell a pair nobody can decide from the pair a declaration settles.
    // Nothing was dropped in this run, so both classes report a zero that the ranking earned.
    expect(result.truncation).toEqual({
      maxPairs: DEFAULT_MAX_CANDIDATE_PAIRS,
      totalCandidates: 1,
      keptCandidates: 1,
      droppedCandidates: 0,
      droppedByClass: { decidable: 0, undecidable: 0 },
    });
    expect(result.suppressedCandidates).toBe(0);
    expect(result.severity).toEqual({ minConfidence: 0.7, assessedFindings: 1, keptFindings: 1, droppedFindings: 0 });
  });
});
