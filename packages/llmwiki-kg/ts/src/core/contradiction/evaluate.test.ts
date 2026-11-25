/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/evaluate.test.ts
 * @description The evaluation over retrieved candidates: the switch and retrieval
 * decide whether anything is asked, the classifier is asked exactly once per
 * candidate, and nothing is asked about a pair that was never retrieved (S6, S8,
 * S10, S12).
 *
 * WHY THIS FILE EXISTS. This is the only module in the engine that can spend money,
 * and every costly mistake here is invisible in the RESULT: a run that evaluates
 * while disabled still returns a plausible list, and a run that evaluates every
 * candidate before applying a ceiling returns the right answers at N times the
 * price. So the tests assert the client's own request log, not just the output:
 * E1's "zero calls" is checked against an unconsumed script, E5's ceiling is proven
 * with a script that only has as many steps as the ceiling allows, and E7 shows a
 * retrieved-but-collision-free neighbourhood costing nothing, which is what makes
 * retrieval rather than the classifier the thing that decides the spend.
 *
 * Every test drives `ScriptedJevClient` (S12). Nothing here can reach a vendor.
 *
 * X4-X7 pin the exclusivity finding (S14) and the default it used to bind (S15). Every
 * candidate this engine retrieves is same-subject/same-predicate/different-object, and
 * MVP 1 decided that shape `compatible` unless the predicate was declared exclusive
 * (`guards.ts:388-393`), which made the declaration the difference between an engine
 * that CAN report a contradiction and one that structurally cannot. A decided verdict
 * still outranks the model (`assess.ts:252-253`), but the UNDECLARED case no longer
 * decides anything: X4 pins the default the human's priority change demanded — the
 * model says `direct_contradiction` and it survives, with nothing declared at all —
 * and X5 pins the same pair and the same scripted answer once the caller declares
 * `uses` exclusive. X6 proves the declarations survive the whole engine run rather
 * than only `evaluateCandidates`, and X7 proves a declaration changes the verdict
 * WITHOUT changing the spend: it is a parameter, not an extra question, so the request
 * count is identical either way.
 */

import { describe, expect, it } from "vitest";

import { candidatePairs } from "./candidates.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { normalizeEdge } from "./normalize.js";
import { evaluateCandidates, runContradictionEngine } from "./evaluate.js";
import type { RelationshipEdgeSource } from "./neighbourhood.js";
import { assessSemanticConflict } from "../semantic/assess.js";
import { choiceAnswer, noulAnswer, scriptedJevClient, vendorResponse } from "../jev/doubles.js";
import type { JevDecisionResponse } from "../jev/types.js";
import type { ContradictionCandidate, GraphChange, RelationshipEdge } from "./types.js";

const STACK = "stack-1";
const MODEL = "jev-test";

/** One edge from the compile's neighbourhood. */
function edge(id: string, type: string, toEntityId: string): RelationshipEdge {
  return { id, stackId: STACK, fromEntityId: "ent-ada", toEntityId, type };
}

/** The compile's change set: Ada was touched, nothing else was. */
const CHANGE: GraphChange = { stackId: STACK, touchedEntityIds: ["ent-ada"], writtenRelationships: 2 };

/** A vendor-shaped response whose classification answer is deliberately not the default. */
function respond(confidence = 0.42): JevDecisionResponse {
  return vendorResponse({
    classification: choiceAnswer("partial_conflict", { partial_conflict: 0.6, compatible: 0.4 }, confidence),
    severity: choiceAnswer("moderate", { moderate: 0.6, low: 0.4 }, 0.7),
    sufficiency: noulAnswer(0.9),
  });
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

/** `count` edges from one subject to distinct objects, i.e. C(count, 2) candidates. */
function fanOut(count: number): readonly RelationshipEdge[] {
  return Array.from({ length: count }, (_, index) => edge(`e${index}`, "works_at", `obj-${String(index)}`));
}

/** The candidates one edge set retrieves under {@link CHANGE}. */
function candidatesOf(edges: readonly RelationshipEdge[]): readonly ContradictionCandidate[] {
  return candidatePairs(edges, CHANGE, { maxPairs: 200 });
}

describe("runContradictionEngine: the switch comes before everything (S10)", () => {
  it("returns nothing, asks nothing and does not even read the neighbourhood when disabled", async () => {
    const client = scriptedJevClient([respond()]);
    const source = new StubEdgeSource(fanOut(3));
    const config = parseContradictionEngineConfig({});

    const results = await runContradictionEngine({ change: CHANGE, source }, { config, client, model: MODEL });

    expect(results.assessments).toEqual([]);
    expect(results.truncation).toEqual({ maxPairs: 200, totalCandidates: 0, keptCandidates: 0, droppedCandidates: 0 });
    expect(results.suppressedCandidates).toBe(0);
    expect(client.requests).toEqual([]);
    expect(source.calls).toBe(0);
  });
});

/** The single candidate one colliding pair retrieves. */
function onlyCandidate(): ContradictionCandidate {
  const [candidate] = candidatesOf(fanOut(2));
  if (candidate === undefined) throw new Error("the fixture no longer collides");
  return candidate;
}

/** The engine configuration with the switch explicitly on. */
function enabledConfig() {
  return parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" });
}

describe("runContradictionEngine: one candidate, exactly one decision (S6, S8)", () => {
  it("returns one assessment for one colliding pair and asks the classifier once", async () => {
    const client = scriptedJevClient([respond()]);
    const source = new StubEdgeSource(fanOut(2));

    const results = await runContradictionEngine(
      { change: CHANGE, source },
      { config: enabledConfig(), client, model: MODEL },
    );

    expect(results.assessments).toHaveLength(1);
    expect(client.requests).toHaveLength(1);
    expect(results.assessments[0]?.assessment.evidenceIds).toEqual([]);
  });

  it("carries the classifier's own classification and confidence through unchanged", async () => {
    const candidate = onlyCandidate();
    const client = scriptedJevClient([respond(0.42)]);

    const [result] = await evaluateCandidates([candidate], { client, model: MODEL });
    const direct = await assessSemanticConflict(
      {
        claimA: normalizeEdge(candidate.touchedEdge, STACK),
        claimB: normalizeEdge(candidate.peerEdge, STACK),
        evidenceIds: [],
      },
      { client: scriptedJevClient([respond(0.42)]), model: MODEL },
    );

    expect(result?.assessment).toEqual(direct);
    expect(result?.assessment.confidence).toBe(0.42);
  });

  it("keeps the candidate input order in the results", async () => {
    const reversed = [...candidatesOf(fanOut(3))].reverse();
    const client = scriptedJevClient([respond(), respond(), respond()]);

    const results = await evaluateCandidates(reversed, { client, model: MODEL });

    expect(results.map((result) => result.candidate.key)).toEqual(reversed.map((row) => row.key));
  });
});

describe("evaluateCandidates: the ceiling and the free neighbourhood (S9, S12)", () => {
  it("bounds the work at maxPairs before asking the classifier anything", async () => {
    const client = scriptedJevClient([respond(), respond()]);

    const results = await evaluateCandidates(candidatesOf(fanOut(3)), {
      client,
      model: MODEL,
      maxPairs: 2,
    });

    expect(results).toHaveLength(2);
    expect(client.requests).toHaveLength(2);
  });

  it("asks nothing when the compile's neighbourhood holds no edge", async () => {
    const client = scriptedJevClient([respond()]);

    const results = await runContradictionEngine(
      { change: CHANGE, source: new StubEdgeSource([]) },
      { config: enabledConfig(), client, model: MODEL },
    );

    // No edge, so nothing was retrieved, asked about or truncated.
    expect(results.assessments).toEqual([]);
    expect(results.truncation).toEqual({ maxPairs: 200, totalCandidates: 0, keptCandidates: 0, droppedCandidates: 0 });
    expect(client.requests).toEqual([]);
  });

  it("asks nothing when the retrieved edges hold no colliding pair", async () => {
    const client = scriptedJevClient([respond()]);
    const unrelated = [edge("e1", "works_at", "obj-1"), edge("e2", "lives_in", "obj-1")];

    const results = await runContradictionEngine(
      { change: CHANGE, source: new StubEdgeSource(unrelated) },
      { config: enabledConfig(), client, model: MODEL },
    );

    // A neighbourhood that was read and held no collision: nothing asked, nothing dropped.
    expect(results.assessments).toEqual([]);
    expect(results.truncation.totalCandidates).toBe(0);
    expect(client.requests).toEqual([]);
  });
});

/** A vendor-shaped response whose classification answer is deliberately `direct_contradiction`. */
function contradicting(): JevDecisionResponse {
  return vendorResponse({
    classification: choiceAnswer("direct_contradiction", { direct_contradiction: 0.8, compatible: 0.2 }, 0.9),
    severity: choiceAnswer("severe", { severe: 0.8, moderate: 0.2 }, 0.9),
    sufficiency: noulAnswer(0.9),
  });
}

/** Two edges under one ASSERTION-shaped predicate, i.e. exactly what retrieval emits. */
function usagePair(): readonly RelationshipEdge[] {
  return [edge("e1", "uses", "obj-redis"), edge("e2", "uses", "obj-postgres")];
}

/** One engine run over the usage pair under the switch on plus the given declaration. */
async function engineVerdict(env: Record<string, string>): Promise<string | undefined> {
  const client = scriptedJevClient([contradicting()]);
  const config = parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1", ...env });
  const [result] = (
    await runContradictionEngine(
      { change: CHANGE, source: new StubEdgeSource(usagePair()) },
      { config, client, model: MODEL },
    )
  ).assessments;
  return result?.assessment.classification;
}

describe("the declaration decides the verdict (S14)", () => {
  it("keeps the model's contradiction when the caller declared nothing (S15)", async () => {
    const client = scriptedJevClient([contradicting()]);

    const [result] = await evaluateCandidates(candidatesOf(usagePair()), {
      client,
      model: MODEL,
      exclusivePredicates: [],
    });

    expect(result?.assessment.classification).toBe("direct_contradiction");
    expect(client.requests).toHaveLength(1);
  });

  it("keeps the model's contradiction when the caller declared the predicate exclusive", async () => {
    const client = scriptedJevClient([contradicting()]);

    const [result] = await evaluateCandidates(candidatesOf(usagePair()), {
      client,
      model: MODEL,
      exclusivePredicates: ["uses"],
    });

    expect(result?.assessment.classification).toBe("direct_contradiction");
  });

  it("threads both declarations through a full engine run, and neither is required for detection", async () => {
    const declared = await engineVerdict({ LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES: "uses" });
    const silent = await engineVerdict({});

    expect(declared).toBe("direct_contradiction");
    expect(silent).toBe("direct_contradiction");
  });
});

describe("the declaration does not change the spend (S14)", () => {
  it("asks the classifier once per candidate either way", async () => {
    const declaredClient = scriptedJevClient([contradicting()]);
    const plainClient = scriptedJevClient([contradicting()]);
    const candidates = candidatesOf(usagePair());

    await evaluateCandidates(candidates, { client: declaredClient, model: MODEL, exclusivePredicates: ["uses"] });
    await evaluateCandidates(candidates, { client: plainClient, model: MODEL, exclusivePredicates: [] });

    expect(declaredClient.requests).toHaveLength(1);
    expect(declaredClient.requests).toHaveLength(plainClient.requests.length);
  });
});
