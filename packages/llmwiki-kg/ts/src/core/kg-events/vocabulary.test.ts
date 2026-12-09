/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/vocabulary.test.ts
 * @description The nine event types' IDENTITY: which stream each one belongs to, that a rename
 * cannot fork a node's stream, that re-typing an edge opens a new stream instead of updating one,
 * that retirement closes validity without erasing the subject, and that attribution survives as a
 * fact of its own.
 *
 * ## Why stream identity is asserted through the vocabulary and not by hand
 *
 * The whole feature rests on one derivation: `nodeStreamKey` / `edgeStreamKey` from
 * `@repo/foundation/graph-events`, called in exactly one place (`streams.ts`). A test that wrote
 * `JSON.stringify(["alpha"])` would compare the fold against its own copy of the rule, which is the
 * silent second definition the shared contract exists to prevent. So every expectation here is the
 * shared function's own output for the identity the event states.
 *
 * ## Why the rename test matters more than its size suggests
 *
 * S4's blocker is that `identity_key` used to be derived from the mutable `name`, so renaming forked
 * the stream. `NodeRenamed` is the event that must NOT be able to do it: it moves `name` and nothing
 * else, and the stream key is unchanged before and after — and provably not the key the new name
 * would derive. T3 pinned the same property in the database (`identity-immutability.test.ts`); this
 * is the log-side half of it.
 */
import { nodeStreamKey } from "@repo/foundation/graph-events";
import { describe, expect, it } from "vitest";

import {
  attachedEdge,
  attachedNode,
  classifiedNode,
  corroboratedEdge,
  corroboratedNode,
  declaredEdge,
  declaredNode,
  fixtureEvent,
  rejectedNode,
  renamedNode,
  retiredEdge,
  retiredNode,
} from "./fixtures.js";
import {
  edgeKeyOf,
  edgeIdentityOf,
  initialKgState,
  kgEnvelope,
  kgGraphProjector,
  streamOf,
} from "./index.js";
import type { KgEventPayload, KgGraphState } from "./index.js";

/** Fold a payload list from the empty state, numbering each stream in argument order. */
function fold(payloads: readonly KgEventPayload[]): KgGraphState {
  return payloads
    .map((payload, index) => fixtureEvent(payload, index + 1))
    .reduce((state, event) => kgGraphProjector.apply(state, event), initialKgState());
}

/** One edge identity, spelled the way the shared derivation expects it. */
const CLAIM = { from: "alpha", to: "beta", type: "RELATES_TO", polarity: null, modality: null };

/** One payload of each node event type, all about the same declaration. */
const NODE_EVENTS: readonly KgEventPayload[] = [
  declaredNode({}),
  corroboratedNode({}),
  renamedNode({}),
  classifiedNode({}),
  rejectedNode({}),
  retiredNode(),
];

/** One payload of each edge event type, all about the same slot. */
const EDGE_EVENTS: readonly KgEventPayload[] = [
  declaredEdge({}),
  corroboratedEdge({}),
  retiredEdge({}),
];

describe("the stream an event belongs to", () => {
  it("every node event names the node stream of its own identity key", () => {
    const key = nodeStreamKey("alpha");
    for (const payload of NODE_EVENTS) {
      expect(streamOf(payload)).toEqual({ streamKind: "node", streamKey: key });
    }
  });

  it("every edge event names the edge stream of the FULL identity tuple", () => {
    const key = edgeKeyOf(CLAIM);
    for (const payload of EDGE_EVENTS) {
      expect(streamOf(payload)).toEqual({ streamKind: "edge", streamKey: key });
    }
    // ... and that key IS the shared derivation's, not a local encoding.
    expect(JSON.parse(key)).toEqual(["alpha", "beta", "relates_to", null, null]);
  });

  it("DocumentAttached names the subject's stream, node or edge", () => {
    expect(streamOf(attachedNode({}))).toEqual({ streamKind: "node", streamKey: nodeStreamKey("alpha") });
    expect(streamOf(attachedEdge({}))).toEqual({ streamKind: "edge", streamKey: edgeKeyOf(CLAIM) });
  });

  it("the envelope's eventType, graphKind and stream key all come from the payload", () => {
    const envelope = kgEnvelope(declaredEdge({}), 1, new Date("2024-01-01T00:00:00.000Z"));
    expect(envelope.graphKind).toBe("kg");
    expect(envelope.eventType).toBe("EdgeDeclared");
    expect(envelope.streamKind).toBe("edge");
    expect(envelope.streamKey).toBe(edgeKeyOf(CLAIM));
    // The job id is one fact, not two: the envelope's copy is the one the column gets.
    expect(envelope.jobId).toBeNull();
  });

  it("re-typing an edge is a NEW stream, never a mutation of the old one (S14)", () => {
    const original = edgeKeyOf(CLAIM);
    const retyped = edgeKeyOf({ ...CLAIM, type: "OPPOSES" });
    expect(retyped).not.toBe(original);
    expect(edgeIdentityOf(declaredEdge({ type: "OPPOSES" })).type).toBe("OPPOSES");
  });
});

describe("NodeRenamed moves the name and nothing else", () => {
  it("the identity, the stream and every other column survive the rename", () => {
    const before = fold([declaredNode({ confidence: 0.7, description: "billing", type: "SYSTEM" })]);
    const key = nodeStreamKey("alpha");
    const after = kgGraphProjector.apply(
      before,
      fixtureEvent(renamedNode({ name: "Billing Service" }), 2),
    );
    const node = after.nodes.get("alpha");
    expect(node?.name).toBe("Billing Service");
    expect(node?.identityKey).toBe("alpha");
    expect(node?.confidence).toBe(0.7);
    expect(node?.type).toBe("SYSTEM");
    expect(node?.description).toBe("billing");
    // The stream the log will append the next event to is the SAME stream ...
    expect(streamOf(renamedNode({ name: "Billing Service" })).streamKey).toBe(key);
    // ... and provably not the one the new name would have derived: that fork is the defect
    // S4 names, and it is what this event exists to make impossible.
    expect(streamOf(renamedNode({ name: "Billing Service" })).streamKey).not.toBe(
      nodeStreamKey("Billing Service"),
    );
  });
});

describe("retirement closes validity without erasing the subject", () => {
  it("a retired node keeps its identity and its facts", () => {
    const state = fold([declaredNode({ confidence: 0.7 }), retiredNode()]);
    const node = state.nodes.get("alpha");
    expect(node?.retired).toBe(true);
    expect(node?.confidence).toBe(0.7);
    expect(node?.name).toBe("alpha");
  });

  it("a retired edge is still in the projection", () => {
    const state = fold([declaredEdge({}), retiredEdge({})]);
    const edge = state.edges.get(edgeKeyOf(CLAIM));
    expect(edge?.retired).toBe(true);
    expect(edge?.predicate).toBe("RELATES_TO");
  });
});

describe("DocumentAttached carries attribution as its own fact", () => {
  it("attaches a document to a node without touching its confidence", () => {
    const state = fold([declaredNode({ confidence: 0.7 }), attachedNode({ documentId: "doc-extra" })]);
    const node = state.nodes.get("alpha");
    expect(node?.confidence).toBe(0.7);
    expect([...(node?.documents ?? [])].sort()).toEqual(["doc-extra", "doc-first"]);
  });

  it("is idempotent: the same document attached twice is one attribution", () => {
    const state = fold([
      declaredNode({}),
      attachedNode({ documentId: "doc-extra" }),
      attachedNode({ documentId: "doc-extra" }),
    ]);
    expect([...(state.nodes.get("alpha")?.documents ?? [])].sort()).toEqual(["doc-extra", "doc-first"]);
  });

  it("attaches a document to an EDGE as well", () => {
    const state = fold([declaredEdge({}), attachedEdge({ documentId: "doc-extra" })]);
    const edge = state.edges.get(edgeKeyOf(CLAIM));
    expect([...(edge?.documents ?? [])].sort()).toEqual(["doc-extra", "doc-first"]);
  });
});

describe("events about a subject the log never declared", () => {
  it("are ignored rather than invented", () => {
    // A corroboration names a slot; if no declaration opened it, the log states no subject and the
    // fold must not fabricate one from a payload that carries no name, type or provenance.
    const state = fold([corroboratedNode({}), corroboratedEdge({}), attachedNode({})]);
    expect(state.nodes.size).toBe(0);
    expect(state.edges.size).toBe(0);
  });
});
