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
 * the default-configuration proof in `default-config-proof.test.ts` depend on ordering
 * luck rather than on the guard.
 *
 * Every test drives `ScriptedJevClient`, so nothing here can reach a vendor (S12).
 */

import { describe, expect, it } from "vitest";

import { DEFAULT_MAX_CANDIDATE_PAIRS, candidatePairs, selectCandidatePairs } from "./candidates.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { runContradictionEngine } from "./evaluate.js";
import type { RelationshipEdgeSource } from "./neighbourhood.js";
import { choiceAnswer, noulAnswer, scriptedJevClient, vendorResponse } from "../jev/doubles.js";
import type { JevDecisionResponse } from "../jev/types.js";
import type { GraphChange, RelationshipEdge } from "./types.js";

const STACK = "stack-1";
const MODEL = "jev-test";

/** The compile's change set: Ada was touched, and her edges came back. */
const CHANGE: GraphChange = { stackId: STACK, touchedEntityIds: ["ent-ada"], writtenRelationships: 4 };

/** `count` edges from one subject to distinct objects, i.e. C(count, 2) candidates. */
function fanOut(count: number): readonly RelationshipEdge[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `e${String(index)}`,
    stackId: STACK,
    fromEntityId: "ent-ada",
    toEntityId: `obj-${String(index).padStart(3, "0")}`,
    type: "uses",
  }));
}

/** A relationship source that returns a fixed edge list and counts its reads. */
class StubEdgeSource implements RelationshipEdgeSource {
  calls = 0;
  private readonly rows: readonly RelationshipEdge[];

  constructor(rows: readonly RelationshipEdge[]) {
    this.rows = rows;
  }

  edgesFor(): Promise<readonly RelationshipEdge[]> {
    this.calls += 1;
    return Promise.resolve(this.rows);
  }
}

/** A vendor-shaped response, so every candidate costs exactly one scripted step. */
function respond(): JevDecisionResponse {
  return vendorResponse({
    classification: choiceAnswer("direct_contradiction", { direct_contradiction: 0.8, compatible: 0.2 }, 0.9),
    severity: choiceAnswer("severe", { severe: 0.8, moderate: 0.2 }, 0.9),
    sufficiency: noulAnswer(0.9),
  });
}

/** Steps equal to `count`, so a run asking more than `count` times fails on the script. */
function steps(count: number): readonly JevDecisionResponse[] {
  return Array.from({ length: count }, () => respond());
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

describe("the budget is stated, not tuned (S16)", () => {
  it("keeps the house default of 200 candidates per change set", () => {
    expect(DEFAULT_MAX_CANDIDATE_PAIRS).toBe(200);
  });

  it("reports the cap, the total, the kept and the dropped counts", async () => {
    const client = scriptedJevClient(steps(4));

    const result = await runContradictionEngine(
      { change: CHANGE, source: new StubEdgeSource(fanOut(4)) },
      { config: configCappedAt(2), client, model: MODEL },
    );

    // C(4,2) = 6 candidates, 2 admitted by the cap, 4 dropped — and the drop is said
    // out loud rather than inferred from an empty list.
    expect(result.truncation).toEqual({
      maxPairs: 2,
      totalCandidates: 6,
      keptCandidates: 2,
      droppedCandidates: 4,
    });
    expect(result.assessments).toHaveLength(2);
    expect(client.requests).toHaveLength(2);
  });

  it("reports no truncation when the cap admits everything", async () => {
    const client = scriptedJevClient(steps(3));

    const result = await runContradictionEngine(
      { change: CHANGE, source: new StubEdgeSource(fanOut(3)) },
      { config: enabledConfig(), client, model: MODEL },
    );

    expect(result.truncation).toEqual({
      maxPairs: DEFAULT_MAX_CANDIDATE_PAIRS,
      totalCandidates: 3,
      keptCandidates: 3,
      droppedCandidates: 0,
    });
  });
});

describe("the default cap bounds a pathological diff (S16)", () => {
  it("truncates and reports it, for a fan-out above 200 pairs", () => {
    // 21 edges under one subject and predicate are C(21,2) = 210 candidates, so the
    // default really does bound a pathological diff — with the default left alone.
    const selection = selectCandidatePairs(fanOut(21), CHANGE);

    expect(selection.maxPairs).toBe(DEFAULT_MAX_CANDIDATE_PAIRS);
    expect(selection.totalCandidates).toBe(210);
    expect(selection.candidates).toHaveLength(200);
    expect(selection.totalCandidates - selection.candidates.length).toBe(10);
    expect(candidatePairs(fanOut(21), CHANGE)).toEqual(selection.candidates);
  });
});

describe("the ordering is a property of the graph, never of retrieval (S16)", () => {
  it("keeps the same candidates in the same order for two different input orders", async () => {
    const edges = fanOut(4);
    const config = configCappedAt(3);

    const forward = await runContradictionEngine(
      { change: CHANGE, source: new StubEdgeSource(edges) },
      { config, client: scriptedJevClient(steps(3)), model: MODEL },
    );
    const reversed = await runContradictionEngine(
      { change: CHANGE, source: new StubEdgeSource([...edges].reverse()) },
      { config, client: scriptedJevClient(steps(3)), model: MODEL },
    );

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
      { id: "e1", stackId: STACK, fromEntityId: "grace", toEntityId: "obj-c", type: "uses" },
      { id: "e2", stackId: STACK, fromEntityId: "grace", toEntityId: "obj-d", type: "uses" },
      { id: "e3", stackId: STACK, fromEntityId: "ada", toEntityId: "obj-b", type: "works_at" },
      { id: "e4", stackId: STACK, fromEntityId: "ada", toEntityId: "obj-a", type: "works_at" },
      { id: "e5", stackId: STACK, fromEntityId: "ada", toEntityId: "obj-c", type: "lives_in" },
      { id: "e6", stackId: STACK, fromEntityId: "ada", toEntityId: "obj-d", type: "lives_in" },
    ];
    const change: GraphChange = { stackId: STACK, touchedEntityIds: ["ada", "grace"], writtenRelationships: 6 };

    const selection = selectCandidatePairs(edges, change, { maxPairs: 1_000 });

    expect(selection.candidates.map((candidate) => candidate.key)).toEqual([
      "stack-1|ada|lives_in|obj-c|obj-d",
      "stack-1|ada|works_at|obj-a|obj-b",
      "stack-1|grace|uses|obj-c|obj-d",
    ]);
  });
});
