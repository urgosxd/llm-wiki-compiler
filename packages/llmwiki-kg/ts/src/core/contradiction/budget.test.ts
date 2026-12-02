/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/budget.test.ts
 * @description The pair budget as a cost contract: a stated total order, a cap that is
 * not tuned, and a truncation count that is REPORTED (S16).
 *
 * WHY THIS FILE EXISTS. One billed request goes out per candidate, so the cap is not a
 * performance hint — it is the ceiling on what one ingest can cost. Two failure modes
 * are invisible in a result list and both are pinned here. First, an ordering that
 * depends on Map or input order makes the kept set arbitrary: the same graph keeps
 * different pairs on two runs, so a contradiction re-reports and a resolved one comes
 * back, which is why the ordering is asserted as a property over two input orders.
 * Second, a silent truncation looks exactly like "there was nothing else to find", so
 * the dropped count is asserted to equal candidates-minus-kept rather than merely
 * "some number".
 *
 * The default is asserted to be 200 and is NOT lowered: a smaller default would make
 * the default-configuration proof depend on ordering luck rather than on the guard.
 *
 * Every test drives `ScriptedJevClient`, so nothing here can reach a vendor (S12).
 */

import { describe, expect, it } from "vitest";

import { DEFAULT_MAX_CANDIDATE_PAIRS, candidatePairs, selectCandidatePairs } from "./candidates.js";
import { FIXTURE_MODEL, changeFor, contradictionAnswer, fanOutEdges, fixedEdgeSource } from "./contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { runContradictionEngine } from "./evaluate.js";
import { scriptedJevClient } from "../jev/doubles.js";
import type { JevDecisionResponse } from "../jev/types.js";
import type { GraphChange, RelationshipEdge } from "./types.js";

/** The compile's change set: Ada was touched, and her edges came back. */
const CHANGE: GraphChange = changeFor(["ent-ada"], 4);

/** Steps equal to `count`, so a run asking more than `count` times fails on the script. */
function steps(count: number): readonly JevDecisionResponse[] {
  return Array.from({ length: count }, () => contradictionAnswer());
}

/** The engine configuration with the switch on and the default ceiling. */
function enabledConfig() {
  return parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" });
}

/** The engine configuration with the switch on and an explicit ceiling. */
function configCappedAt(maxPairs: number) {
  return parseContradictionEngineConfig({
    LLMWIKI_CONTRADICTION_ENGINE: "1",
    LLMWIKI_CONTRADICTION_MAX_PAIRS: String(maxPairs),
  });
}

/**
 * One engine run over the given edges under the given ceiling.
 *
 * @param edges - The neighbourhood the source returns.
 * @param config - The engine configuration.
 * @returns The run result.
 */
function runOver(edges: readonly RelationshipEdge[], config = enabledConfig()) {
  return runContradictionEngine(
    { change: CHANGE, source: fixedEdgeSource(edges) },
    { config, client: scriptedJevClient(steps(4)), model: FIXTURE_MODEL },
  );
}

describe("the budget is stated, not tuned (S16)", () => {
  it("keeps the house default of 200 candidates per change set", () => {
    expect(DEFAULT_MAX_CANDIDATE_PAIRS).toBe(200);
  });

  it("reports the cap, the total, the kept and the dropped counts", async () => {
    const result = await runOver(fanOutEdges(4), configCappedAt(2));

    // C(4,2) = 6 candidates, 2 admitted by the cap, 4 dropped — and the drop is said
    // out loud rather than inferred from an empty list.
    // The drop is also attributed: every pair in this fan-out is the functional-collision shape,
    // so nothing decidable was removed — the zero is earned by the ranking, not defaulted.
    expect(result.truncation).toEqual({
      maxPairs: 2,
      totalCandidates: 6,
      keptCandidates: 2,
      droppedCandidates: 4,
      droppedByClass: { decidable: 0, undecidable: 4 },
    });
    expect(result.assessments).toHaveLength(2);
    expect(result.severity.assessedFindings).toBe(2);
  });

  it("reports no truncation when the cap admits everything", async () => {
    const result = await runOver(fanOutEdges(3));

    expect(result.truncation).toEqual({
      maxPairs: DEFAULT_MAX_CANDIDATE_PAIRS,
      totalCandidates: 3,
      keptCandidates: 3,
      droppedCandidates: 0,
      droppedByClass: { decidable: 0, undecidable: 0 },
    });
  });
});

describe("the default cap bounds a pathological diff (S16)", () => {
  it("truncates and reports it, for a fan-out above 200 pairs", () => {
    // 21 edges under one subject and predicate are C(21,2) = 210 candidates, so the
    // default really does bound a pathological diff — with the default left alone.
    const selection = selectCandidatePairs(fanOutEdges(21), CHANGE);

    expect(selection.maxPairs).toBe(DEFAULT_MAX_CANDIDATE_PAIRS);
    expect(selection.totalCandidates).toBe(210);
    expect(selection.candidates).toHaveLength(200);
    expect(selection.totalCandidates - selection.candidates.length).toBe(10);
    expect(candidatePairs(fanOutEdges(21), CHANGE)).toEqual(selection.candidates);
  });
});

describe("the ordering is a property of the graph, never of retrieval (S16)", () => {
  it("keeps the same candidates in the same order for two different input orders", async () => {
    const edges = fanOutEdges(4);
    const config = configCappedAt(3);

    const forward = await runOver(edges, config);
    const reversed = await runOver([...edges].reverse(), config);

    const keys = (result: typeof forward) => result.assessments.map((row) => row.candidate.key);

    expect(keys(forward)).toHaveLength(3);
    expect(keys(reversed)).toEqual(keys(forward));
    expect(reversed.truncation).toEqual(forward.truncation);
  });

  it("sorts by subject, then predicate, then the two object ids", () => {
    // Deliberately built so the input order disagrees with the stated order in every
    // component: an ordering that fell back to insertion order would pass a
    // single-subject fixture and fail here.
    const edges: readonly RelationshipEdge[] = [
      { id: "e1", stackId: "stack-1", fromEntityId: "grace", toEntityId: "obj-c", type: "uses" },
      { id: "e2", stackId: "stack-1", fromEntityId: "grace", toEntityId: "obj-d", type: "uses" },
      { id: "e3", stackId: "stack-1", fromEntityId: "ada", toEntityId: "obj-b", type: "works_at" },
      { id: "e4", stackId: "stack-1", fromEntityId: "ada", toEntityId: "obj-a", type: "works_at" },
      { id: "e5", stackId: "stack-1", fromEntityId: "ada", toEntityId: "obj-c", type: "lives_in" },
      { id: "e6", stackId: "stack-1", fromEntityId: "ada", toEntityId: "obj-d", type: "lives_in" },
    ];
    const change: GraphChange = changeFor(["ada", "grace"], 6);

    const selection = selectCandidatePairs(edges, change, { maxPairs: 1_000 });

    expect(selection.candidates.map((candidate) => candidate.key)).toEqual([
      "stack-1|ada|lives_in|obj-c|obj-d",
      "stack-1|ada|works_at|obj-a|obj-b",
      "stack-1|grace|uses|obj-c|obj-d",
    ]);
  });
});
