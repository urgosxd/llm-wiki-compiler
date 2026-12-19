/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/retirement-ground-probes.test.ts
 * @description T2, S2: the independent verifier's durable probes over the retirement builder's
 * ground — verbatim storage, every blank flavour refused by its exact sentence, the claim refusals
 * and `claimForceOf` kept in their order, and the payload literal accepting neither field because
 * the two are optional on the type for historical records.
 */
import { describe, expect, it } from "vitest";

import { edgeRetirement } from "./emissions.js";
import type { EdgeClaim, EdgeRetiredPayload } from "./vocabulary.js";

/** One five-part identity, with no force stated. */
const CLAIM: EdgeClaim = {
  from: "alpha",
  to: "beta",
  type: "RELATES_TO",
  polarity: null,
  modality: null,
};

describe("S2 — the retirement builder stores the ground verbatim", () => {
  it("keeps reason and actor byte for byte, interior and edge whitespace included", () => {
    const payload = edgeRetirement(CLAIM, { reason: "  why  this ", actor: "  Ana  " });
    expect(payload.reason).toBe("  why  this ");
    expect(payload.actor).toBe("  Ana  ");
  });
});

describe("S2 — the retirement builder refuses every blank flavour of the ground", () => {
  it("answers the exact sentence for each blank reason and actor", () => {
    for (const blank of ["", " ", "\t\r\n", "\u00a0"]) {
      expect(() => edgeRetirement(CLAIM, { reason: blank, actor: "a" })).toThrow(
        "EdgeRetired requires a reason",
      );
      expect(() => edgeRetirement(CLAIM, { reason: "r", actor: blank })).toThrow(
        "EdgeRetired requires an actor",
      );
    }
  });
});

describe("S2 — the retirement builder refuses an absent reason or actor", () => {
  it("names the absent part with the same sentence", () => {
    expect(() =>
      edgeRetirement(CLAIM, { reason: undefined as unknown as string, actor: "a" }),
    ).toThrow("EdgeRetired requires a reason");
    expect(() =>
      edgeRetirement(CLAIM, { reason: "r", actor: undefined as unknown as string }),
    ).toThrow("EdgeRetired requires an actor");
  });
});

describe("S2 — the claim refusals keep their order ahead of the ground", () => {
  it("names the claim part even when the ground is bad too", () => {
    expect(() => edgeRetirement({ ...CLAIM, from: " " }, { reason: "", actor: "" })).toThrow(
      "EdgeRetired requires a from",
    );
  });

  it("keeps claimForceOf: a half-stated force still throws UnadmittedForceError", () => {
    expect(() =>
      edgeRetirement(
        { ...CLAIM, polarity: "positive", modality: null },
        { reason: "r", actor: "a" },
      ),
    ).toThrow();
  });
});

describe("S2 — the payload type accepts a historical literal with neither field", () => {
  it("states only the six keys a record written before the ground carries", () => {
    const historical: EdgeRetiredPayload = { eventType: "EdgeRetired", ...CLAIM };
    expect(Object.keys(historical).sort()).toEqual(
      ["eventType", "from", "modality", "polarity", "to", "type"].sort(),
    );
  });
});
