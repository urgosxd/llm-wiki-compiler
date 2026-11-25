/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-pairs.test.ts
 * @description The one guard this seam owes (T2): a DECLARED single-valued type turns two objects
 * under one subject into a pair, and the SAME assertions through the production allowlist produce
 * nothing — because nothing in this repository declares cardinality (S4, S5).
 */
import { describe, expect, it } from "vitest";

import { declaredContradictionPairs, contradictionPairs } from "./contradiction-pairs.js";

/** Two assertions about one subject and one attribute, carrying different objects (S1). */
const ASSERTIONS = [
  { fromEntityId: "a", relationshipType: "synthetic_single_valued", toEntityId: "x" },
  { fromEntityId: "a", relationshipType: "synthetic_single_valued", toEntityId: "y" },
] as const;

describe("contradiction pairs — the declaration decides, multiplicity alone does not", () => {
  it("pairs a declared functional type and stays silent for an undeclared one", () => {
    expect(contradictionPairs(ASSERTIONS, ["synthetic_single_valued"])).toEqual([
      {
        fromEntityId: "a",
        relationshipType: "synthetic_single_valued",
        firstToEntityId: "x",
        secondToEntityId: "y",
      },
    ]);

    // Multiplicity alone is never sufficient: the production allowlist is empty, so the same two
    // different objects yield no pair (S4 — inventing a functional-type list is what this refuses).
    expect(declaredContradictionPairs(ASSERTIONS)).toEqual([]);
  });
});
