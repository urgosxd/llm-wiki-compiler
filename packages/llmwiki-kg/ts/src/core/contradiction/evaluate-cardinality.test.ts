/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/evaluate-cardinality.test.ts
 * @description What the three cardinality states cost: a declared multi-valued
 * predicate spends ZERO decide calls, and an unknown one spends exactly ONE (S15, S16).
 *
 * WHY THIS FILE EXISTS. The guard verdict is cheap to assert and easy to get right
 * while the ENGINE still pays for every pair, so the state that matters is proven
 * where the money is. A declared multi-valued pair is a structural non-contradiction:
 * the guards would override whatever the model answered, so asking would be pure cost
 * — and the assertion is the client's own request count, never the absence of a
 * result, because "no finding" is exactly what a working suppression and a silently
 * dropped pair both look like.
 *
 * The unknown case is the deliverable of the whole slice (S15): same subject, same
 * predicate, different objects, NOTHING declared, and the model's contradiction has to
 * come back out. Its one request is asserted in the same way, so a regression that
 * re-suppresses the default fails here and not only in a guard-level unit test.
 *
 * Every test drives `ScriptedJevClient`, so nothing here can reach a vendor (S12).
 */

import { describe, expect, it } from "vitest";

import { candidatePairs } from "./candidates.js";
import {
  FIXTURE_MODEL,
  changeFor,
  contradictionAnswer,
  fanOutEdges,
  fixtureEdge,
  usagePair,
} from "./contradiction-test-fixtures.js";
import { evaluateCandidates } from "./evaluate.js";
import { scriptedJevClient } from "../jev/doubles.js";
import type { ContradictionCandidate, GraphChange, RelationshipEdge } from "./types.js";

/** The compile's change set: Ada was touched, and her two usage edges came back. */
const CHANGE: GraphChange = changeFor(["ent-ada"]);

/**
 * The one candidate a fixture retrieves, or a loud failure.
 *
 * @param edges - The edges to group; the usage pair by default.
 * @returns The single candidate they collide into.
 */
function onlyCandidate(edges: readonly RelationshipEdge[] = usagePair()): ContradictionCandidate {
  const [candidate] = candidatePairs(edges, CHANGE);
  if (candidate === undefined) throw new Error("the fixture no longer collides");
  return candidate;
}

describe("a declared multi-valued predicate costs nothing (S15)", () => {
  it("spends zero decide calls and reports no assessment for the declared pair", async () => {
    const client = scriptedJevClient([contradictionAnswer()]);

    const assessments = await evaluateCandidates([onlyCandidate()], {
      client,
      model: FIXTURE_MODEL,
      multiValuedPredicates: ["uses"],
    });

    expect(client.requests).toHaveLength(0);
    expect(assessments).toEqual([]);
  });

  it("suppresses only the declared predicate, so a sibling predicate still reaches the model", async () => {
    // Two collisions, one per predicate: the declaration names one of them, and the
    // pair it does not name must still be assessed. A suppression that swallowed the
    // whole neighbourhood would look identical from a single-predicate fixture.
    const edges = [...usagePair(), fixtureEdge("e3", "lives_in", "obj-berlin"), fixtureEdge("e4", "lives_in", "obj-lisbon")];
    const client = scriptedJevClient([contradictionAnswer()]);

    const assessments = await evaluateCandidates(candidatePairs(edges, CHANGE), {
      client,
      model: FIXTURE_MODEL,
      multiValuedPredicates: ["uses"],
    });

    expect(assessments).toHaveLength(1);
    expect(assessments.every((row) => row.candidate.touchedEdge.type === "lives_in")).toBe(true);
    expect(client.requests).toHaveLength(1);
  });
});

describe("an UNKNOWN cardinality reaches the model (S15)", () => {
  it("asks exactly once and keeps the model's contradiction when nothing is declared", async () => {
    const client = scriptedJevClient([contradictionAnswer()]);

    const [assessment] = await evaluateCandidates([onlyCandidate()], { client, model: FIXTURE_MODEL });

    expect(client.requests).toHaveLength(1);
    expect(assessment?.assessment.classification).toBe("direct_contradiction");
  });

  it("asks exactly once when both declarations are present but empty", async () => {
    const client = scriptedJevClient([contradictionAnswer()]);

    const [assessment] = await evaluateCandidates([onlyCandidate()], {
      client,
      model: FIXTURE_MODEL,
      exclusivePredicates: [],
      multiValuedPredicates: [],
    });

    expect(client.requests).toHaveLength(1);
    expect(assessment?.assessment.classification).toBe("direct_contradiction");
  });
});

describe("a declared single-valued predicate reaches the model (S15, S14)", () => {
  it("asks exactly once and keeps the model's contradiction", async () => {
    const client = scriptedJevClient([contradictionAnswer()]);

    const [assessment] = await evaluateCandidates([onlyCandidate(fanOutEdges(2))], {
      client,
      model: FIXTURE_MODEL,
      exclusivePredicates: ["uses"],
    });

    expect(client.requests).toHaveLength(1);
    expect(assessment?.assessment.classification).toBe("direct_contradiction");
  });
});
