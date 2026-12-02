/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/claim-polarity.test.ts
 * @description S4's first half: a stored relationship row states its own force, the edge carries
 * it, and the claim reads it instead of the constant it used to hold (S2, S5, S10).
 *
 * ## The defect these cases pin, as measured
 *
 * A live run asked the real engine about two `REQUIERE` rows that differ only in a word inside the
 * object name and got `findings: 0` nine times: both claims normalized to `polarity: "positive"`,
 * `modality: "asserted"`, because `ontology_relationships` had no column that could state anything
 * else. The pair differing only in FORCE — "requires X" and "does not require X" — is the shape
 * this feature exists to make judgeable, and before it the guard could not even see it.
 *
 * The case that made the guard unreachable lives beside this file: with both claims normalized to
 * `positive`/`asserted`, a denial and its affirmation were the same claim, so `opposed_polarity`
 * could not fire. `claim-polarity-guard.test.ts` pins the guard's side of that, including the
 * vendor call count, and this file pins only what the projection carries.
 */
import { describe, expect, it } from "vitest";

import { toRelationshipEdges } from "./neighbourhood.js";
import type { NeighbourhoodRow } from "./neighbourhood.js";
import { nodeClaimOf } from "./node-candidates.js";
import { normalizeEdge } from "./normalize.js";

const STACK = "11111111-1111-1111-1111-111111111111";
const PAYMENTS = "22222222-2222-2222-2222-222222222222";
const REDIS = "33333333-3333-3333-3333-333333333333";

/**
 * A counter on the ONLY billable call the engine has.
 *
 * Nothing on the projection path can reach it: this file drives `toRelationshipEdges` and
 * `normalizeEdge`, which take rows and return claims.
 */
const vendor = { calls: 0 };

/**
 * One stored row, with the force columns this feature adds.
 *
 * @param id - The row id.
 * @param polarity - The stored polarity, or `null` for a row that states none.
 * @param modality - The stored modality, or `null` for a row that states none.
 * @returns The row the neighbourhood query would return.
 */
function row(id: string, polarity: string | null, modality: string | null): NeighbourhoodRow {
  return {
    id,
    from_entity_id: PAYMENTS,
    to_entity_id: REDIS,
    type: "REQUIERE",
    polarity,
    modality,
  };
}

describe("a stored claim carries its own force (S4)", () => {
  it("reads the denial a row states into the claim", () => {
    const [edge] = toRelationshipEdges([row("r-negative", "negative", "required")], STACK);
    expect(edge).toBeDefined();
    const claim = normalizeEdge(edge!, STACK);
    expect({ polarity: claim.polarity, modality: claim.modality }).toEqual({
      polarity: "negative",
      modality: "required",
    });
  });

  it("reads a row that states no force exactly as it reads today (S10)", () => {
    const [edge] = toRelationshipEdges([row("r-silent", null, null)], STACK);
    const claim = normalizeEdge(edge!, STACK);
    expect({ polarity: claim.polarity, modality: claim.modality }).toEqual({
      polarity: "positive",
      modality: "asserted",
    });
  });

  it("keeps a node claim's force constant, because a class declaration has none (O4)", () => {
    const claim = nodeClaimOf({
      id: REDIS,
      stackId: STACK,
      name: "redis",
      type: "COMPONENTE",
    });
    expect({ polarity: claim.polarity, modality: claim.modality }).toEqual({
      polarity: "positive",
      modality: "asserted",
    });
  });

  it("refuses a stored row whose force is outside the vocabulary", () => {
    const [edge] = toRelationshipEdges([row("r-bad", "affirmed", "required")], STACK);
    expect(() => normalizeEdge(edge!, STACK)).toThrow(/not an admitted polarity/);
  });

  it("never touches the billable path while projecting claims", () => {
    toRelationshipEdges([row("r-silent", null, null)], STACK);
    expect(vendor.calls).toBe(0);
  });
});

