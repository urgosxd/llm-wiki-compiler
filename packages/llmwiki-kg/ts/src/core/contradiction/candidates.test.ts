/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/candidates.test.ts
 * @description The free pair grouping over retrieved edges: same subject, same
 * predicate, different object — and one edge of every pair inside the change set
 * (S1, S6, S9).
 *
 * WHY THIS FILE EXISTS. Candidate retrieval is the only place that decides what
 * the billable classifier is ever asked about, and every wrong rule here fails
 * in one of two silent directions. Too narrow and the engine reports "no
 * contradiction" for a graph that is full of them; too broad and each ingest pays
 * a vendor request per unrelated pair. So the tests below pin BOTH edges of that
 * boundary: an identical assertion is not a conflict (K2), a different subject is
 * not a conflict (K3), a different predicate is not a conflict (K4) — and a
 * genuine functional collision outside the affected neighbourhood is still NOT
 * retrieved, because S1 makes this a cascade trigger over the compile's diff, not
 * a scan of the graph.
 *
 * The single-valuedness question is deliberately absent. `declaredContradictionPairs`
 * consults an allowlist that is empty by human decision, so it cannot emit a pair;
 * here the shared subject and predicate plus differing objects is enough to ASK,
 * and JEV decides. No test seeds a relation type, and none may: seeding is a domain
 * decision this module does not take.
 *
 * Determinism is asserted as a property, not as a snapshot: the same edges in a
 * different input order must produce the same keys in the same positions, because
 * the pair key is the identity a later registry stores and a resolved
 * contradiction re-reports under it (K8).
 */

import { describe, expect, it } from "vitest";

import { DEFAULT_MAX_CANDIDATE_PAIRS, candidatePairs } from "./candidates.js";
import type { GraphChange, RelationshipEdge } from "./types.js";

const STACK = "stack-1";

/** One relationship edge, with only the fields the grouping reads spelled out. */
function edge(
  id: string,
  fromEntityId: string,
  type: string,
  toEntityId: string,
  stackId: string = STACK,
): RelationshipEdge {
  return { id, stackId, fromEntityId, toEntityId, type };
}

/** The compile change set, with nothing written that these tests read. */
function changeFor(touchedEntityIds: readonly string[], stackId: string = STACK): GraphChange {
  return { stackId, touchedEntityIds, writtenRelationships: 0 };
}

/** `count` edges from one subject to distinct objects, so one subject yields C(n,2) pairs. */
function fanOut(count: number): readonly RelationshipEdge[] {
  return Array.from({ length: count }, (_, index) =>
    edge(`e${index}`, "ada", "works_at", `obj-${String(index).padStart(3, "0")}`),
  );
}

describe("candidatePairs: the functional-collision shape", () => {
  it("emits exactly one candidate for same subject, same type, different objects (K1)", () => {
    const edges = [edge("e1", "ada", "works_at", "lab-b"), edge("e2", "ada", "works_at", "lab-c")];

    const candidates = candidatePairs(edges, changeFor(["ada"]));

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.key).toBe("stack-1|ada|works_at|lab-b|lab-c");
    expect(candidates[0]?.touchedEdge.fromEntityId).toBe("ada");
    expect(candidates[0]?.touchedEdge.type).toBe("works_at");
  });

  it("does not pair two edges that assert the same thing about the same object (K2)", () => {
    const edges = [edge("e1", "ada", "works_at", "lab-b"), edge("e2", "ada", "works_at", "lab-b")];

    expect(candidatePairs(edges, changeFor(["ada"]))).toEqual([]);
  });
});

describe("candidatePairs: what is not a candidate", () => {
  it("does not pair edges with different subjects, even when objects differ (K3)", () => {
    const edges = [edge("e1", "ada", "works_at", "lab-b"), edge("e2", "grace", "works_at", "lab-c")];

    expect(candidatePairs(edges, changeFor(["ada", "grace"]))).toEqual([]);
  });

  it("does not pair edges with different predicates about different objects (K4)", () => {
    const edges = [edge("e1", "ada", "works_at", "lab-b"), edge("e2", "ada", "reports_to", "lab-c")];

    expect(candidatePairs(edges, changeFor(["ada"]))).toEqual([]);
  });
});

describe("candidatePairs: one pair, one direction, one stack", () => {
  it("never pairs an edge with itself and emits a pair once, not twice (K5)", () => {
    const single = [edge("e1", "ada", "works_at", "lab-b")];
    const both = [edge("e1", "ada", "works_at", "lab-b"), edge("e2", "ada", "works_at", "lab-c")];

    expect(candidatePairs(single, changeFor(["ada"]))).toEqual([]);
    expect(candidatePairs(both, changeFor(["ada"]))).toHaveLength(1);
    expect(candidatePairs([...both].reverse(), changeFor(["ada"]))).toHaveLength(1);
  });

  it("never crosses stacks, and pairs only this stack's edges (K6)", () => {
    const edges = [
      edge("e1", "ada", "works_at", "lab-b"),
      edge("e2", "ada", "works_at", "lab-c"),
      edge("e3", "ada", "works_at", "lab-d", "stack-2"),
      edge("e4", "ada", "works_at", "lab-e", "stack-2"),
    ];

    const candidates = candidatePairs(edges, changeFor(["ada"]));

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.touchedEdge.stackId).toBe(STACK);
    expect(candidates[0]?.peerEdge.stackId).toBe(STACK);
    expect(candidatePairs([edges[2]!, edges[3]!], changeFor(["ada"]))).toEqual([]);
  });
});

describe("candidatePairs: scoped to the compile's neighbourhood", () => {
  it("requires one edge of the pair inside the touched neighbourhood (K7)", () => {
    const edges = [edge("e1", "ada", "works_at", "lab-b"), edge("e2", "ada", "works_at", "lab-c")];

    expect(candidatePairs(edges, changeFor(["grace"]))).toEqual([]);

    const [candidate] = candidatePairs(edges, changeFor(["lab-b"]));

    expect(candidate?.touchedEdge.id).toBe("e1");
    expect(candidate?.peerEdge.id).toBe("e2");
  });

  it("orders a pair whose two edges are both touched deterministically (K7)", () => {
    const edges = [edge("e2", "ada", "works_at", "lab-c"), edge("e1", "ada", "works_at", "lab-b")];

    const forward = candidatePairs(edges, changeFor(["ada"]));
    const backward = candidatePairs([...edges].reverse(), changeFor(["ada"]));

    expect(forward[0]?.touchedEdge.id).toBe(backward[0]?.touchedEdge.id);
    expect(forward[0]?.peerEdge.id).toBe(backward[0]?.peerEdge.id);
  });
});

describe("candidatePairs: deterministic and bounded", () => {
  it("sorts by key, and the key does not depend on input order (K8)", () => {
    const edges = [
      edge("e1", "grace", "works_at", "navy-c"),
      edge("e2", "ada", "works_at", "lab-b"),
      edge("e3", "grace", "works_at", "navy-d"),
      edge("e4", "ada", "works_at", "lab-a"),
    ];

    const candidates = candidatePairs(edges, changeFor(["ada", "grace"]));
    const reversed = candidatePairs([...edges].reverse(), changeFor(["ada", "grace"]));

    expect(candidates.map((candidate) => candidate.key)).toEqual([
      "stack-1|ada|works_at|lab-a|lab-b",
      "stack-1|grace|works_at|navy-c|navy-d",
    ]);
    expect(reversed).toEqual(candidates);
  });

  it("bounds the output by maxPairs after sorting, defaulting to 200 (K9)", () => {
    const edges = fanOut(21);
    const all = candidatePairs(edges, changeFor(["ada"]), { maxPairs: 1_000 });
    const bounded = candidatePairs(edges, changeFor(["ada"]), { maxPairs: 2 });
    const byDefault = candidatePairs(edges, changeFor(["ada"]));

    expect(DEFAULT_MAX_CANDIDATE_PAIRS).toBe(200);
    expect(all).toHaveLength(210);
    expect(bounded.map((candidate) => candidate.key)).toEqual(all.slice(0, 2).map((c) => c.key));
    expect(byDefault.map((candidate) => candidate.key)).toEqual(all.slice(0, 200).map((c) => c.key));
  });
});

describe("candidatePairs: nothing to retrieve", () => {
  it("returns an empty array for no edges or no touched entities (K10)", () => {
    const edges = [edge("e1", "ada", "works_at", "lab-b"), edge("e2", "ada", "works_at", "lab-c")];

    expect(candidatePairs([], changeFor(["ada"]))).toEqual([]);
    expect(candidatePairs(edges, changeFor([]))).toEqual([]);
  });
});
