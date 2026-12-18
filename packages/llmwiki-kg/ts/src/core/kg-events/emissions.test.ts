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

import { UnadmittedForceError } from "../claim-force.js";
import {
  decidedClass,
  edgeDeclaration,
  edgeRetirement,
  nodeDeclaration,
  nodeVerdict,
} from "./emissions.js";
import { ACCEPTED_CLASS } from "./vocabulary.js";
import type { EdgeClaim, NodeDeclaredPayload } from "./vocabulary.js";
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

/**
 * The declaration one `nodeDeclaration` call must produce, with both BIRTH facts stated.
 *
 * `id` is S26's: the row's address, minted by the command layer and named here rather than read back
 * afterwards. `extractedByModel` is S25's, and the reason they travel together is that neither moves
 * on any later event.
 */
const ALPHA_DECLARATION: NodeDeclaredPayload = {
  eventType: "NodeDeclared",
  identityKey: "alpha",
  id: "a-row-id",
  name: "Alpha",
  type: "concept",
  description: "",
  confidence: 0.7,
  properties: {},
  documentId: "document-id",
  class: ACCEPTED_CLASS,
  extractedByModel: "test-model",
};

describe("the events one assertion states", () => {
  it("declares the node's own facts, with no properties because the INSERT binds none", () => {
    expect(
      nodeDeclaration(node("Alpha"), "alpha", "document-id", {
        id: "a-row-id",
        extractedByModel: "test-model",
      }),
    ).toEqual(ALPHA_DECLARATION);
  });

  it("states no verdict event for a refusal that states no reason", () => {
    const half = node("Acme", { type: "ALIEN", ontologyVerdict: "rejected" });

    expect(nodeVerdict(half, "acme")).toBeUndefined();
  });

  it("carries an edge's stated predicate and class on the edge event itself", () => {
    const declared = edgeDeclaration(
      edge("Alpha", "Beta", "RELATES_TO"),
      {
        from: "alpha",
        to: "beta",
        type: "RELATES_TO",
        polarity: null,
        modality: null,
      },
      "relates_to",
      "document-id",
      { id: "an-edge-row-id", extractedByModel: "test-model" },
    );

    expect(declared).toMatchObject({
      eventType: "EdgeDeclared",
      id: "an-edge-row-id",
      from: "alpha",
      to: "beta",
      predicate: "RELATES_TO",
      identityKey: "relates_to",
      documentId: "document-id",
      class: ACCEPTED_CLASS,
    });
  });
});

/** One edge identity the retirement builder is asked to state. */
const BASE_CLAIM: EdgeClaim = {
  from: "alpha",
  to: "beta",
  type: "RELATES_TO",
  polarity: "positive",
  modality: "asserted",
};

describe("the edge retirement builder", () => {
  it("states the five-part identity and leaves an absent force null", () => {
    expect(edgeRetirement({ ...BASE_CLAIM, polarity: null, modality: null })).toEqual({
      eventType: "EdgeRetired",
      from: "alpha",
      to: "beta",
      type: "RELATES_TO",
      polarity: null,
      modality: null,
    });
  });

  it("carries an admitted force verbatim", () => {
    expect(edgeRetirement(BASE_CLAIM)).toEqual({
      eventType: "EdgeRetired",
      ...BASE_CLAIM,
    });
  });

  it("refuses a blank from, to or type naming the missing part", () => {
    expect(() => edgeRetirement({ ...BASE_CLAIM, from: "  " })).toThrow(
      "EdgeRetired requires a from",
    );
    expect(() => edgeRetirement({ ...BASE_CLAIM, to: "" })).toThrow("EdgeRetired requires a to");
    expect(() => edgeRetirement({ ...BASE_CLAIM, type: " " })).toThrow(
      "EdgeRetired requires a type",
    );
  });

  it("refuses a missing from as the same named error", () => {
    const missing = { ...BASE_CLAIM, from: undefined as unknown as string };
    expect(() => edgeRetirement(missing)).toThrow("EdgeRetired requires a from");
  });

  it("refuses a half-stated or unadmitted force with UnadmittedForceError", () => {
    expect(() => edgeRetirement({ ...BASE_CLAIM, modality: null })).toThrow(UnadmittedForceError);
    expect(() =>
      edgeRetirement({ ...BASE_CLAIM, polarity: "maybe", modality: "asserted" }),
    ).toThrow(UnadmittedForceError);
  });
});
