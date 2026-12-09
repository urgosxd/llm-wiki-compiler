/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/projector-rules.test.ts
 * @description One test per merge rule (R1-R6), driving the FOLD directly, so a rule failure names
 * the rule instead of a case title.
 *
 * ## Why these exist beside the shared table
 *
 * `projector-cases.test.ts` proves the fold reproduces the whole pinned table, which is the
 * acceptance claim of the slice. It is a bad DIAGNOSTIC: four rules move the same node confidence
 * and three share one edge row, so a broken rule reds a dozen cases at once and says nothing about
 * which decision broke. Each test below exercises ONE rule through `apply`, on the smallest event
 * list that can show it, and names it in the title. Red in this file localises the defect; red in
 * the case table localises nothing.
 *
 * ## Why the fold is the only interface they use
 *
 * No test calls a rule helper: the rule functions in `merges.ts` are an implementation detail, and a
 * suite that called them directly would stay green with `apply` never wired to them. Every
 * assertion here is the state a FOLD produced, read through the same records a replay reads.
 */
import { describe, expect, it } from "vitest";

import {
  corroboratedEdge,
  corroboratedNode,
  declaredEdge,
  declaredNode,
  rejectedNode,
  classifiedNode,
  rejectedClass,
  sequenceEvents,
} from "./fixtures.js";
import { edgeKeyOf, initialKgState, kgGraphProjector } from "./index.js";
import type { KgEdgeState, KgEventPayload, KgGraphState, KgNodeState } from "./index.js";

/** Fold a payload list from the empty state, numbering each stream in argument order. */
function fold(payloads: readonly KgEventPayload[]): KgGraphState {
  return sequenceEvents(payloads).reduce(
    (state, event) => kgGraphProjector.apply(state, event),
    initialKgState(),
  );
}

/** The one node a rule test is about. */
function nodeOf(state: KgGraphState, identityKey = "alpha"): KgNodeState {
  const node = state.nodes.get(identityKey);
  if (node === undefined) throw new Error(`the fold holds no node "${identityKey}"`);
  return node;
}

/** The one edge a rule test is about, by its full identity. */
function edgeOf(
  state: KgGraphState,
  claim: { readonly from?: string; readonly to?: string; readonly type?: string } = {},
): KgEdgeState {
  const identity = { from: "alpha", to: "beta", type: "RELATES_TO", polarity: null, modality: null };
  const edge = state.edges.get(edgeKeyOf({ ...identity, ...claim }));
  if (edge === undefined) throw new Error("the fold holds no such edge");
  return edge;
}

describe("R1 — the edge confidence is greatest(stored, incoming)", () => {
  it("a stronger assertion raises it and a weaker one never lowers it", () => {
    const state = fold([
      declaredEdge({ confidence: 0.3 }),
      corroboratedEdge({ confidence: 0.9 }),
      corroboratedEdge({ confidence: 0.3 }),
    ]);
    expect(edgeOf(state).confidence).toBe(0.9);
  });
});

describe("R2 — the description is replaced only by a STRICTLY higher confidence", () => {
  it("a strictly higher confidence replaces the stored description", () => {
    const state = fold([
      declaredEdge({ confidence: 0.7, description: "first words" }),
      corroboratedEdge({ confidence: 0.9, description: "stronger words" }),
    ]);
    expect(edgeOf(state).description).toBe("stronger words");
  });

  it("a weaker assertion never replaces it", () => {
    const state = fold([
      declaredEdge({ confidence: 0.7, description: "first words" }),
      corroboratedEdge({ confidence: 0.5, description: "weaker words" }),
    ]);
    expect(edgeOf(state).description).toBe("first words");
  });

  it("an EQUAL confidence keeps it, because the comparison is `>`, not `>=`", () => {
    const state = fold([
      declaredEdge({ confidence: 0.7, description: "first words" }),
      corroboratedEdge({ confidence: 0.9, description: "stronger words" }),
      corroboratedEdge({ confidence: 0.9, description: "equal words" }),
    ]);
    expect(edgeOf(state).description).toBe("stronger words");
  });
});

describe("R3 — a node's confidence is min(1.0, stored + 0.05) per NEW contribution", () => {
  it("a second document bumps it by 0.05", () => {
    const state = fold([
      declaredNode({ confidence: 0.7 }),
      corroboratedNode({ documentId: "doc-second" }),
    ]);
    expect(nodeOf(state).confidence).toBe(0.75);
  });

  it("the SAME document contributing again bumps nothing", () => {
    const state = fold([
      declaredNode({ confidence: 0.7, documentId: "doc-first" }),
      corroboratedNode({ documentId: "doc-first" }),
    ]);
    expect(nodeOf(state).confidence).toBe(0.7);
  });

  it("the bump stops at 1.0", () => {
    const state = fold([
      declaredNode({ confidence: 0.99 }),
      corroboratedNode({ documentId: "doc-second" }),
    ]);
    expect(nodeOf(state).confidence).toBe(1);
  });

  it("the INCOMING confidence is carried by the event and never used as the new value", () => {
    // R3 derives from the stored value plus the bump; a fold that assigned the incoming number
    // would turn corroboration into a downgrade.
    const state = fold([
      declaredNode({ confidence: 0.7 }),
      corroboratedNode({ confidence: 0.1, documentId: "doc-second" }),
    ]);
    expect(nodeOf(state).confidence).toBe(0.75);
  });
});

describe("R4 — a node's description is replaced only when strictly longer", () => {
  it("a strictly longer candidate replaces the stored description", () => {
    const state = fold([
      declaredNode({ description: "short" }),
      corroboratedNode({ description: "a much longer description", documentId: "doc-second" }),
    ]);
    expect(nodeOf(state).description).toBe("a much longer description");
  });

  it("an equal-length candidate loses to the stored one", () => {
    const state = fold([
      declaredNode({ description: "aaaaa" }),
      corroboratedNode({ description: "bbbbb", documentId: "doc-second" }),
    ]);
    expect(nodeOf(state).description).toBe("aaaaa");
  });

  it("an empty candidate never wins, and a stored NULL reads as the empty string", () => {
    const state = fold([
      declaredNode({ description: null }),
      corroboratedNode({ description: "", documentId: "doc-second" }),
    ]);
    expect(nodeOf(state).description).toBe("");
  });
});

describe("R5 — ACCEPTED_WINS_SET on the node table", () => {
  it("a stored acceptance survives a later refusal", () => {
    const state = fold([
      declaredNode({ type: "COMPANY" }),
      corroboratedNode({ documentId: "doc-second" }),
      rejectedNode({ type: "ALIEN", reason: "UNKNOWN_ENTITY_TYPE" }),
    ]);
    expect(nodeOf(state).verdict).toBe("accepted");
    expect(nodeOf(state).reason).toBeNull();
    expect(nodeOf(state).offending).toBeNull();
    expect(nodeOf(state).type).toBe("COMPANY");
  });

  it("a stored refusal is upgraded, its type replaced and its reason cleared", () => {
    const state = fold([
      declaredNode({ type: "ALIEN", class: rejectedClass("UNKNOWN_ENTITY_TYPE", "ALIEN") }),
      corroboratedNode({ documentId: "doc-second" }),
      classifiedNode({ type: "COMPANY" }),
    ]);
    expect(nodeOf(state).verdict).toBe("accepted");
    expect(nodeOf(state).type).toBe("COMPANY");
    expect(nodeOf(state).reason).toBeNull();
    expect(nodeOf(state).offending).toBeNull();
  });

  it("two refusals keep the FIRST refusal's reason and offending type", () => {
    const state = fold([
      declaredNode({ type: "ALIEN_ONE", class: rejectedClass("UNKNOWN_ENTITY_TYPE", "ALIEN_ONE") }),
      corroboratedNode({ documentId: "doc-second" }),
      rejectedNode({ type: "ALIEN_TWO", reason: "UNKNOWN_ENTITY_TYPE" }),
    ]);
    expect(nodeOf(state).verdict).toBe("rejected");
    expect(nodeOf(state).reason).toBe("UNKNOWN_ENTITY_TYPE");
    expect(nodeOf(state).offending).toBe("ALIEN_ONE");
    expect(nodeOf(state).type).toBe("ALIEN_ONE");
  });
});

describe("R5 — ACCEPTED_WINS_SET on the edge table", () => {
  it("a stored acceptance survives a later refusal", () => {
    const state = fold([
      declaredEdge({}),
      corroboratedEdge({ class: rejectedClass("SUBJECT_TYPE_NOT_IN_DOMAIN", "PERSON") }),
    ]);
    expect(edgeOf(state).verdict).toBe("accepted");
    expect(edgeOf(state).reason).toBeNull();
  });

  it("a stored refusal is upgraded and its reason cleared", () => {
    const state = fold([
      declaredEdge({ class: rejectedClass("OBJECT_TYPE_NOT_IN_RANGE", "COMPANY") }),
      corroboratedEdge({}),
    ]);
    expect(edgeOf(state).verdict).toBe("accepted");
    expect(edgeOf(state).reason).toBeNull();
    expect(edgeOf(state).offending).toBeNull();
  });

  it("two refusals keep the FIRST refusal's reason and offending type", () => {
    const state = fold([
      declaredEdge({ class: rejectedClass("SUBJECT_TYPE_NOT_IN_DOMAIN", "PERSON") }),
      corroboratedEdge({ class: rejectedClass("OBJECT_TYPE_NOT_IN_RANGE", "COMPANY") }),
    ]);
    expect(edgeOf(state).verdict).toBe("rejected");
    expect(edgeOf(state).reason).toBe("SUBJECT_TYPE_NOT_IN_DOMAIN");
    expect(edgeOf(state).offending).toBe("PERSON");
  });
});

describe("R6 — the first predicate survives a collision on one slot", () => {
  it("a second assertion of the same slot never rewrites the stored predicate", () => {
    const state = fold([
      declaredEdge({ predicate: "deja sin efecto" }),
      corroboratedEdge({}),
    ]);
    expect(edgeOf(state).predicate).toBe("deja sin efecto");
  });

  it("a second EDGE DECLARATION on one slot is refused, never an upsert (S14)", () => {
    // Re-typing is `EdgeDeclared` on a NEW stream plus `EdgeRetired` on the old one. A declaration
    // that lands on an existing stream is the shape S14 forbids, and the fold keeps what the first
    // document established instead of accepting an update.
    const state = fold([
      declaredEdge({ predicate: "deja sin efecto", confidence: 0.7 }),
      declaredEdge({ predicate: "deja_sin_efecto", confidence: 0.2 }),
    ]);
    expect(edgeOf(state).predicate).toBe("deja sin efecto");
    expect(edgeOf(state).identityKey).toBe("deja sin efecto");
    expect(edgeOf(state).confidence).toBe(0.7);
  });
});
