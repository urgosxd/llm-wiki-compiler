/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/severity-spend.test.ts
 * @description Two accounting facts about one run that no other suite in this directory
 * pins: the severity gate is REPORTING-ONLY (a strict floor drops a finding and still
 * spends exactly one request), and every admitted candidate is accounted for exactly
 * once across the kept findings, the gate's drops and a declaration's free skips
 * (S17, S15, S16).
 *
 * WHY THIS FILE EXISTS. S17 says the gate is applied after the spend and can therefore
 * never change what a run costs — only what it says. That separation is the whole reason
 * the gate's default can stay permissive, and it is invisible in a result list: a gate
 * that ran BEFORE the classifier, or one that skipped a pair it meant to withhold, would
 * report the same zero findings and a smaller bill. So the request count is asserted
 * beside the drop, not instead of it.
 *
 * The second fact is reconciliation. A run reports three numbers that can each absorb a
 * candidate — kept findings, gate drops, and the candidates a cardinality declaration
 * settled without a request — plus the budget's own kept count. `assessments.length +
 * severity.droppedFindings + suppressedCandidates = truncation.keptCandidates` is what
 * makes "nothing was dropped silently" checkable rather than promised: if any path lost
 * a candidate, or counted one twice, the sum stops matching. Both terms are made
 * non-zero here on purpose, in one run, with two predicates and one of them declared
 * multi-valued.
 *
 * Every request goes to `ScriptedJevClient`, so nothing here can reach a vendor (S12).
 */

import { describe, expect, it } from "vitest";

import {
  FIXTURE_MODEL,
  changeFor,
  contradictionAnswer,
  fixtureEdge,
  fixedEdgeSource,
  usagePair,
} from "./contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { runContradictionEngine } from "./evaluate.js";
import { scriptedJevClient } from "../jev/doubles.js";

/** The compile's change set: Ada was touched, and her edges came back. */
const CHANGE = changeFor(["ent-ada"], 4);

/**
 * The engine configuration with the reachability switch on and every bound at its
 * house default, so nothing here is tuned.
 *
 * @returns The parsed configuration.
 */
function enabledConfig() {
  return parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" });
}

describe("the severity gate reports, it does not save (S17)", () => {
  it("withholds a finding below a strict floor and still spends exactly one request", async () => {
    const client = scriptedJevClient([contradictionAnswer(0.5)]);
    const result = await runContradictionEngine(
      { change: CHANGE, source: fixedEdgeSource(usagePair()) },
      { config: enabledConfig(), client, model: FIXTURE_MODEL, minReportedConfidence: 0.95 },
    );

    // The spend happened: a withheld finding is a billed answer nobody sees.
    expect(client.requests).toHaveLength(1);

    // The finding is gone from the output, and the gate says how many it withheld.
    expect(result.assessments).toHaveLength(0);
    expect(result.severity).toEqual({
      minConfidence: 0.95,
      assessedFindings: 1,
      keptFindings: 0,
      droppedFindings: 1,
    });

    // The budget admitted the pair, so the drop is the gate's and not the ceiling's.
    expect(result.truncation.keptCandidates).toBe(1);
    expect(result.truncation.droppedCandidates).toBe(0);
  });
});

describe("every admitted candidate is accounted for exactly once (S16, S15, S17)", () => {
  it("reconciles the kept findings, the gate's drops and the free skips against the budget", async () => {
    // Two predicates over one subject: `uses` is undeclared (UNKNOWN, so it is assessed)
    // and `depends_on` is declared multi-valued in the deployment's environment (so it is
    // settled without a request).
    const edges = [
      ...usagePair(),
      fixtureEdge("e3", "depends_on", "obj-aws"),
      fixtureEdge("e4", "depends_on", "obj-gcp"),
    ];
    const client = scriptedJevClient([contradictionAnswer()]);
    const result = await runContradictionEngine(
      { change: CHANGE, source: fixedEdgeSource(edges) },
      {
        config: parseContradictionEngineConfig({
          LLMWIKI_CONTRADICTION_ENGINE: "1",
          LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES: "depends_on",
        }),
        client,
        model: FIXTURE_MODEL,
      },
    );

    expect(result.truncation.totalCandidates).toBe(2);
    expect(result.truncation.keptCandidates).toBe(2);
    expect(result.truncation.droppedCandidates).toBe(0);
    expect(result.suppressedCandidates).toBe(1);
    expect(client.requests).toHaveLength(1);
    expect(result.assessments).toHaveLength(1);
    expect(result.severity.droppedFindings).toBe(0);

    expect(result.truncation.keptCandidates).toBe(
      result.assessments.length + result.severity.droppedFindings + result.suppressedCandidates,
    );
  });
});
