/**
 * @file packages/llmwiki-kg/ts/src/core/claim-force.test.ts
 * @description The closed force vocabularies, and the two places that must REFUSE rather than
 * default: the extraction parser (S4, O2 = A) and the shared read/write rule (S8, S10).
 *
 * ## What "refuse rather than default" means, and why it is asserted this way
 *
 * A default here would be indistinguishable from a lie. The force is the one part of a claim a
 * reader cannot recover from wording, so a parser that read an unadmitted `polarity` as `positive`
 * would hand the semantic engine an affirmation the document never made — the exact fabrication
 * that produced nine live runs reporting `findings: 0` over a denial.
 *
 * So an unadmitted value drops the TRIPLET (the parser's per-entry policy for anything malformed),
 * half a pair drops it too, and a stored row that states nothing reads as today's plain assertion.
 */
import { describe, expect, it } from "vitest";

import {
  MODALITIES,
  POLARITIES,
  STATED_FORCE,
  UnadmittedForceError,
  claimForceOf,
  isModality,
  isPolarity,
  storedForceOf,
} from "./claim-force.js";
import { parseTriplets } from "./graph-parse.js";

/** One tool payload whose single relation carries the given force fields. */
function payload(relation: Record<string, unknown>): string {
  return JSON.stringify({
    triplets: [
      {
        subject: { type: "SERVICE", name: "pagos" },
        relation: { type: "REQUIERE", ...relation },
        object: { type: "COMPONENT", name: "redis" },
      },
    ],
    entities: [],
  });
}

describe("the admitted vocabularies (S4)", () => {
  it("admits exactly the two polarities and the four modalities", () => {
    expect([...POLARITIES]).toEqual(["positive", "negative"]);
    expect([...MODALITIES]).toEqual(["asserted", "possible", "required", "prohibited"]);
    expect(isPolarity("negative")).toBe(true);
    expect(isPolarity("affirmed")).toBe(false);
    expect(isModality("prohibited")).toBe(true);
    expect(isModality("obligatory")).toBe(false);
  });

  it("reads an absent force as today's plain assertion, on the read side only (S10)", () => {
    expect(storedForceOf(null, null)).toBe(STATED_FORCE);
    expect(storedForceOf(null, null)).toEqual({ polarity: "positive", modality: "asserted" });
  });

  it("answers absence at the write side with absence, never with a default", () => {
    expect(claimForceOf(null, null)).toBeUndefined();
    expect(claimForceOf(undefined, undefined)).toBeUndefined();
  });

  it("refuses an unadmitted value, naming what it expected", () => {
    expect(() => claimForceOf("affirmed", "required")).toThrow(UnadmittedForceError);
    expect(() => claimForceOf("affirmed", "required")).toThrow(/not an admitted polarity/);
    expect(() => claimForceOf("positive", "obligatory")).toThrow(/not an admitted modality/);
  });

  it("refuses half a pair instead of completing it", () => {
    expect(() => claimForceOf("negative", null)).toThrow(/needs both halves/);
    expect(() => claimForceOf(null, "required")).toThrow(/needs both halves/);
  });
});

describe("the extraction parser (O2 = A: the model states the force)", () => {
  it("carries an admitted force through the parse", () => {
    const [triplet] = parseTriplets(payload({ polarity: "negative", modality: "required" }));
    expect({ polarity: triplet?.polarity, modality: triplet?.modality }).toEqual({
      polarity: "negative",
      modality: "required",
    });
  });

  it("drops a triplet whose force is unadmitted, and keeps its siblings", () => {
    const good = JSON.parse(payload({ polarity: "negative", modality: "required" })) as {
      triplets: unknown[];
    };
    const bad = JSON.parse(payload({ polarity: "affirmed", modality: "required" })) as {
      triplets: unknown[];
    };
    const parsed = parseTriplets(JSON.stringify({ triplets: [...bad.triplets, ...good.triplets], entities: [] }));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.polarity).toBe("negative");
  });

  it("drops a triplet that states half a force", () => {
    expect(parseTriplets(payload({ polarity: "negative" }))).toEqual([]);
    expect(parseTriplets(payload({ modality: "required" }))).toEqual([]);
  });

  it("keeps a triplet that states no force at all, with no force invented", () => {
    const [triplet] = parseTriplets(payload({}));
    expect(triplet?.polarity).toBeUndefined();
    expect(triplet?.modality).toBeUndefined();
  });
});
