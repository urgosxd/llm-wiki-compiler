/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/folds-writers.test.ts
 * @description One test per fact S20a added to the vocabulary, driving the FOLD directly: what the
 * event does to the projection, and what it must NOT do.
 *
 * ## Why this file exists beside `projector-rules.test.ts`
 *
 * That suite pins R1-R6, the rules the DOCUMENT write path applies. The four writers this task's
 * inventory measures do not apply R1-R6: a backfeed approval bumps a node by `0.1` rather than by
 * R3's `0.05` and is not gated on a new contribution, a synthesized description replaces the stored
 * one whatever its length, and a catalog decision touches neither a confidence nor a description.
 * Each of those is a second rule, and S5's answer to a second rule is a second event -- so each gets
 * a test that reds if its own rule changes, and asserts the columns the rule must leave alone.
 *
 * ## Why every case states the arithmetic with `toBe`
 *
 * The writer computes in doubles and hands the double to Postgres, which rounds it into a `real`
 * column; the shadow diff compares through `::real` on both sides for exactly that reason (L12). The
 * fold therefore has to reproduce the DOUBLE, so a case pinning `0.7 + 0.1` is pinning the number the
 * writer computed, not a rounded one.
 */
import { describe, expect, it } from "vitest";

import {
  BACKFEED_PROVENANCE,
  approvedNode,
  classifiedEdgeRecord,
  classifiedNodeRecord,
  corroboratedEdge,
  declaredEdge,
  declaredNode,
  corroboratedNode,
  rejectedClass,
  retiredEdge,
  synthesizedDescription,
  retiredNode,
  sequenceEvents,
} from "./fixtures.js";
import { edgeKeyOf, initialKgState, kgGraphProjector, streamOf } from "./index.js";
import type { KgEdgeState, KgEventPayload, KgGraphState, KgNodeState } from "./index.js";

/** Fold a payload list from the empty state, numbering each stream in argument order. */
function fold(payloads: readonly KgEventPayload[]): KgGraphState {
  return sequenceEvents(payloads).reduce(
    (state, event) => kgGraphProjector.apply(state, event),
    initialKgState(),
  );
}

/** The one node a case is about. */
function nodeOf(state: KgGraphState, identityKey = "alpha"): KgNodeState {
  const node = state.nodes.get(identityKey);
  if (node === undefined) throw new Error(`the fold holds no node "${identityKey}"`);
  return node;
}

/** The one edge a case is about. */
function edgeOf(state: KgGraphState, claim: { readonly type?: string } = {}): KgEdgeState {
  const identity = { from: "alpha", to: "beta", type: claim.type ?? "RELATES_TO", polarity: null, modality: null };
  const edge = state.edges.get(edgeKeyOf(identity));
  if (edge === undefined) throw new Error("the fold holds no such edge");
  return edge;
}

describe("NodeApproved — a reviewed proposal bumps the node by 0.1", () => {
  it("bumps by 0.1, which is NOT R3's 0.05", () => {
    const state = fold([declaredNode({ confidence: 0.7 }), approvedNode({ confidence: 0.4 })]);
    expect(nodeOf(state).confidence).toBe(0.7 + 0.1);
  });

  it("bumps on EVERY approval: unlike R3 it is not gated on a new contributor", () => {
    const state = fold([
      declaredNode({ confidence: 0.7 }),
      approvedNode({}),
      approvedNode({}),
    ]);
    expect(nodeOf(state).confidence).toBe(0.7 + 0.1 + 0.1);
  });

  it("stops at 1.0", () => {
    const state = fold([declaredNode({ confidence: 0.95 }), approvedNode({})]);
    expect(nodeOf(state).confidence).toBe(1);
  });

  it("keeps a strictly longer description and refuses an equal-length one (R4's rule, reused)", () => {
    const longer = fold([
      declaredNode({ description: "short" }),
      approvedNode({ description: "a much longer description" }),
    ]);
    expect(nodeOf(longer).description).toBe("a much longer description");
    const equal = fold([
      declaredNode({ description: "aaaaa" }),
      approvedNode({ description: "bbbbb" }),
    ]);
    expect(nodeOf(equal).description).toBe("aaaaa");
  });
});

describe("NodeApproved — what an approval must NOT move", () => {
  it("records the review markers the approval wrote", () => {
    const state = fold([declaredNode({}), approvedNode({})]);
    expect(nodeOf(state).provenance).toEqual(BACKFEED_PROVENANCE);
  });

  it("moves nothing else: no name, type, class, attribution or validity", () => {
    const state = fold([
      declaredNode({ confidence: 0.7, type: "ALIEN", class: rejectedClass("UNKNOWN_ENTITY_TYPE", "ALIEN") }),
      approvedNode({ description: "longer words" }),
    ]);
    const node = nodeOf(state);
    expect(node.name).toBe("alpha");
    expect(node.type).toBe("ALIEN");
    expect(node.verdict).toBe("rejected");
    expect(node.offending).toBe("ALIEN");
    expect(node.retired).toBe(false);
    // An approval names a reviewer, not a document: attribution must not grow.
    expect([...node.documents]).toEqual(["doc-first"]);
    expect([...node.contributors]).toEqual(["doc-first"]);
  });

  it("is ignored when the log never declared the node", () => {
    const state = fold([approvedNode({})]);
    expect(state.nodes.size).toBe(0);
  });
});

describe("a declaration with no document — the approved proposal's INSERT", () => {
  it("declares the node without inventing an attribution", () => {
    const state = fold([declaredNode({ documentId: null, provenance: BACKFEED_PROVENANCE })]);
    expect(nodeOf(state).name).toBe("alpha");
    expect([...nodeOf(state).documents]).toEqual([]);
  });

  it("carries the review markers the statement wrote", () => {
    const state = fold([declaredNode({ documentId: null, provenance: BACKFEED_PROVENANCE })]);
    expect(nodeOf(state).provenance).toEqual(BACKFEED_PROVENANCE);
  });
});

describe("EdgeCorroborated with no document — the approved proposal's edge arm", () => {
  it("applies R1 and R2 exactly as a document's assertion does", () => {
    const state = fold([
      declaredEdge({ confidence: 0.7, description: "first words" }),
      corroboratedEdge({ documentId: null, description: "stronger words", confidence: 0.9 }),
      corroboratedEdge({ documentId: null, description: "weaker words", confidence: 0.2 }),
    ]);
    expect(edgeOf(state).confidence).toBe(0.9);
    expect(edgeOf(state).description).toBe("stronger words");
  });

  it("attributes no document and still records the markers", () => {
    const state = fold([
      declaredEdge({ documentId: null, provenance: BACKFEED_PROVENANCE }),
      corroboratedEdge({ documentId: null, provenance: BACKFEED_PROVENANCE }),
    ]);
    expect([...edgeOf(state).documents]).toEqual([]);
    expect(edgeOf(state).provenance).toEqual(BACKFEED_PROVENANCE);
  });

  it("never rewrites the predicate — R6 has no backfeed exception", () => {
    const state = fold([
      declaredEdge({ predicate: "deja sin efecto" }),
      corroboratedEdge({ documentId: null }),
    ]);
    expect(edgeOf(state).predicate).toBe("deja sin efecto");
  });
});

describe("NodeDescriptionSynthesized — a compiled description replaces the stored one", () => {
  it("replaces it even when the new text is SHORTER, which R4 would refuse", () => {
    const state = fold([
      declaredNode({ description: "a long extraction description" }),
      synthesizedDescription({ description: "short" }),
    ]);
    expect(nodeOf(state).description).toBe("short");
  });

  it("does not compete by confidence: it wins over a stronger corroboration's words", () => {
    const state = fold([
      declaredNode({ description: "short" }),
      { eventType: "NodeCorroborated", identityKey: "alpha", confidence: 0.99, description: "much longer words here", documentId: "doc-second" },
      synthesizedDescription({ description: "compiled" }),
    ]);
    expect(nodeOf(state).description).toBe("compiled");
  });

  it("moves nothing but the description", () => {
    const state = fold([
      declaredNode({ confidence: 0.7, type: "SYSTEM", description: "extracted" }),
      synthesizedDescription({ description: "compiled" }),
    ]);
    const node = nodeOf(state);
    expect(node.confidence).toBe(0.7);
    expect(node.type).toBe("SYSTEM");
    expect(node.verdict).toBe("accepted");
    expect(node.retired).toBe(false);
    expect([...node.documents]).toEqual(["doc-first"]);
  });

  it("is ignored when the log never declared the node", () => {
    expect(fold([synthesizedDescription({ description: "orphan" })]).nodes.size).toBe(0);
  });
});

describe("NodeClassificationRecorded — the catalog decision, on its own axis", () => {
  it("records the decision and leaves the graph's columns alone", () => {
    const state = fold([
      declaredNode({ confidence: 0.7, description: "extracted", type: "COMPANY" }),
      classifiedNodeRecord({}),
    ]);
    const node = nodeOf(state);
    expect(node.classification?.state).toBe("classified");
    expect(node.classification?.canonicalType).toBe("Concept");
    expect(node.confidence).toBe(0.7);
    expect(node.description).toBe("extracted");
    expect(node.type).toBe("COMPANY");
    expect(node.verdict).toBe("accepted");
  });

  it("a later decision REPLACES the stored one, because the writer's statement is an update", () => {
    const state = fold([
      declaredNode({}),
      classifiedNodeRecord({}),
      classifiedNodeRecord({ classification: { state: "free_no_match", canonicalType: null } }),
    ]);
    expect(nodeOf(state).classification?.state).toBe("free_no_match");
    expect(nodeOf(state).classification?.canonicalType).toBeNull();
  });

  it("is ignored when the log never declared the node", () => {
    expect(fold([classifiedNodeRecord({})]).nodes.size).toBe(0);
  });
});

describe("EdgeClassificationRecorded — the same axis on an edge, plus its compatibility", () => {
  it("records the decision and leaves the edge's assertion alone", () => {
    const state = fold([declaredEdge({ confidence: 0.7 }), classifiedEdgeRecord({})]);
    const edge = edgeOf(state);
    expect(edge.classification?.state).toBe("classified");
    expect(edge.classification?.compatibility).toBe("compatible");
    expect(edge.confidence).toBe(0.7);
    expect(edge.predicate).toBe("RELATES_TO");
    expect(edge.verdict).toBe("accepted");
  });

  it("is ignored when the log never declared the slot", () => {
    expect(fold([classifiedEdgeRecord({})]).edges.size).toBe(0);
  });
});

describe("the new kinds name the stream of their own subject", () => {
  it("a node fact lands in the node stream, an edge fact in the edge's composite stream", () => {
    expect(streamOf(approvedNode({}))).toEqual(streamOf(declaredNode({})));
    expect(streamOf(synthesizedDescription({ description: "x" }))).toEqual(streamOf(declaredNode({})));
    expect(streamOf(classifiedNodeRecord({}))).toEqual(streamOf(declaredNode({})));
    expect(streamOf(classifiedEdgeRecord({}))).toEqual(streamOf(declaredEdge({})));
  });

  it("approving a node never opens a second stream for it", () => {
    const state = fold([declaredNode({}), approvedNode({}), synthesizedDescription({ description: "x" })]);
    expect([...state.appliedVersions.keys()]).toEqual([streamOf(declaredNode({})).streamKey]);
  });
});

/**
 * REVIVAL, the rule T11's correction round added to the fold with the write path.
 *
 * A retired row is kept, so the next source that states the identity updates THAT row (the unique
 * constraint sees it whether or not a lookup does), the statement clears the mark, and the log's
 * corroboration must do the same — otherwise a replay rebuilds a subject no read serves. Validity is
 * closed by `…Retired` and re-opened by the fact that re-establishes the subject; a declaration that
 * lands on a closed subject re-opens it and rewrites nothing else, because a second declaration is
 * not an upsert (S14).
 */
describe("a retired subject is revived by the fact that re-establishes it", () => {
  it("a corroboration from a NEW document opens a closed node and bumps it once", () => {
    const state = fold([declaredNode({ confidence: 0.7 }), retiredNode(), corroboratedNode({ documentId: "doc-second" })]);
    expect(nodeOf(state).retired).toBe(false);
    expect(nodeOf(state).confidence).toBe(0.75);
  });

  it("a RE-DELIVERED corroboration opens it without moving the confidence", () => {
    const state = fold([declaredNode({}), retiredNode(), corroboratedNode()]);
    expect(nodeOf(state).retired).toBe(false);
    expect(nodeOf(state).confidence).toBe(0.7);
  });

  it("a declaration landing on a closed node opens it and rewrites nothing else", () => {
    const state = fold([
      declaredNode({ name: "alpha", confidence: 0.9 }),
      retiredNode(),
      declaredNode({ name: "renamed", confidence: 0.1 }),
    ]);
    expect(nodeOf(state).retired).toBe(false);
    expect(nodeOf(state).name).toBe("alpha");
    expect(nodeOf(state).confidence).toBe(0.9);
  });

  it("a corroboration opens a closed edge slot", () => {
    const state = fold([declaredEdge({}), retiredEdge({}), corroboratedEdge({ documentId: "doc-second" })]);
    expect(edgeOf(state).retired).toBe(false);
  });
});

describe("retirement stays the fact a forget states", () => {
  it("a retired node keeps its row, its identity and its history", () => {
    const state = fold([declaredNode({ confidence: 0.7 }), retiredNode()]);
    expect(nodeOf(state).retired).toBe(true);
    expect(nodeOf(state).confidence).toBe(0.7);
    expect(nodeOf(state).name).toBe("alpha");
    expect([...nodeOf(state).documents]).toEqual(["doc-first"]);
  });
});
