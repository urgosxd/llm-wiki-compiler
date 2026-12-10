/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/emissions.test.ts
 * @description The three decisions an emission makes that the write path cannot restate: what an
 * ABSENT classification means, which payload a refusal states, and why a refusal with no reason
 * states no verdict event at all.
 *
 * ## Why these are unit cases beside the parity suite
 *
 * The parity suite observes the same builders through the write path, which is what keeps the copy
 * honest — but two of its branches are unreachable from a caller that supplies a valid
 * classification: the unclassified path the in-process compiler uses, and a refusal that states no
 * reason, which the row's own CHECK refuses. Those two are stated here instead of being left to be
 * inferred from a case that never reaches them.
 */
import { describe, expect, it } from "vitest";

import {
  decidedClass,
  edgeDeclaration,
  nodeDeclaration,
  nodeVerdict,
} from "./emissions.js";
import { ACCEPTED_CLASS } from "./vocabulary.js";
import { edge, node } from "./shadow-emission-harness.js";

describe("the class an assertion carries", () => {
  it("reads an absent classification as the accepted class the INSERT binds", () => {
    expect(decidedClass(node("Alpha"))).toEqual(ACCEPTED_CLASS);
  });

  it("keeps the reason and the offending type a refusal states", () => {
    const refused = node("Acme", {
      type: "ALIEN",
      ontologyVerdict: "rejected",
      ontologyRejectionReason: "UNKNOWN_ENTITY_TYPE",
      ontologyOffendingType: "ALIEN",
    });

    expect(decidedClass(refused)).toEqual({
      verdict: "rejected",
      reason: "UNKNOWN_ENTITY_TYPE",
      offending: "ALIEN",
    });
  });
});

describe("the events one assertion states", () => {
  it("declares the node's own facts, with no properties because the INSERT binds none", () => {
    expect(nodeDeclaration(node("Alpha"), "alpha", "document-id", "test-model")).toEqual({
      eventType: "NodeDeclared",
      identityKey: "alpha",
      name: "Alpha",
      type: "concept",
      description: "",
      confidence: 0.7,
      properties: {},
      documentId: "document-id",
      class: ACCEPTED_CLASS,
      extractedByModel: "test-model",
    });
  });

  it("states no verdict event for a refusal that states no reason", () => {
    const half = node("Acme", { type: "ALIEN", ontologyVerdict: "rejected" });

    expect(nodeVerdict(half, "acme")).toBeUndefined();
  });

  it("carries an edge's stated predicate and class on the edge event itself", () => {
    const declared = edgeDeclaration(edge("Alpha", "Beta", "RELATES_TO"), {
      from: "alpha",
      to: "beta",
      type: "RELATES_TO",
      polarity: null,
      modality: null,
    }, "relates_to", "document-id", "test-model");

    expect(declared).toMatchObject({
      eventType: "EdgeDeclared",
      from: "alpha",
      to: "beta",
      predicate: "RELATES_TO",
      identityKey: "relates_to",
      documentId: "document-id",
      class: ACCEPTED_CLASS,
    });
  });
});
