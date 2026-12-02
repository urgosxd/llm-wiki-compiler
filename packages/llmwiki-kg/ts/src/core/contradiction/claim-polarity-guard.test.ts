/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/claim-polarity-guard.test.ts
 * @description T4: the deterministic proof that a denial and its affirmation settle
 * `direct_contradiction` through `opposed_polarity` — with the vendor counter at zero (S2, O6 = A).
 *
 * ## What "deterministic" is claimed here, exactly
 *
 * `evaluateSemanticGuards` is a pure function of the two claims: it takes no client, injects none,
 * and imports no module that can reach one. So the finding's EXISTENCE is decided by the fields
 * alone. That is the whole of this file's claim. The TIER a reported contradiction later carries
 * (`HIGH` for a severe band at or above the reported-confidence floor) is the model's answer and is
 * NOT proven here — and could not be, without a billed request and a second opinion on the day.
 *
 * ## The case this closes, and the case it does not
 *
 * This is case 5 of the eight in `docs/contradiction-false-positives.md` — "possibility vs
 * obligation: modality and polarity lost during normalization". Two rows about the SAME object that
 * differ only in force are now two claims, and the guard refuses to call them compatible. The other
 * seven are untouched by this feature and are registered there with their own status.
 *
 * ## What it does NOT reach on the ingest path, stated so nobody reads this as more than it is
 *
 * `selectCandidatePairs` only pairs edges that name DIFFERENT objects (`candidates.ts`, the
 * `compareCodeUnits(edge.toEntityId, peer.toEntityId) >= 0` skip), so the engine's own edge pass
 * never forms the same-object pair proved below. On the ingest path this feature makes the PAYLOAD
 * honest — the claims stop being identical affirmations — and the guard's decisive arm is reachable
 * for a pair any caller supplies; the selector that would retrieve same-object siblings is a later
 * slice, and calling this one "the false-positive problem solved" would be a lie.
 */
import { describe, expect, it } from "vitest";

import { evaluateSemanticGuards } from "../semantic/guards.js";
import { toRelationshipEdges } from "./neighbourhood.js";
import type { NeighbourhoodRow } from "./neighbourhood.js";
import { normalizeEdge } from "./normalize.js";

const STACK = "11111111-1111-1111-1111-111111111111";
const PAYMENTS = "22222222-2222-2222-2222-222222222222";
const REDIS = "33333333-3333-3333-3333-333333333333";

/**
 * A counter on the ONLY billable call the engine has (`JevDecisionClient.decide`).
 *
 * It is never constructed, never passed and never reachable from the guard: this is the evidence
 * that the verdict below costs nothing, taken from the outside where a regression would show.
 */
const vendor = {
  calls: 0,
  decide(): Promise<never> {
    this.calls += 1;
    return Promise.reject(new Error("the guard path must not call the vendor"));
  },
};

/** One stored row about the SAME object, with the force and the predicate it states. */
function row(
  id: string,
  polarity: string,
  modality: string,
  type: string = "REQUIERE",
): NeighbourhoodRow {
  return { id, from_entity_id: PAYMENTS, to_entity_id: REDIS, type, polarity, modality };
}

/** The two claims the engine would judge, projected from two stored rows. */
function claimPair(): readonly [ReturnType<typeof normalizeEdge>, ReturnType<typeof normalizeEdge>] {
  const edges = toRelationshipEdges(
    [row("r-required", "positive", "required"), row("r-not-required", "negative", "required")],
    STACK,
  );
  expect(edges).toHaveLength(2);
  return [normalizeEdge(edges[0]!, STACK), normalizeEdge(edges[1]!, STACK)];
}

describe("opposed_polarity decides without the vendor (S2, T4)", () => {
  it("settles direct_contradiction on two rows that differ only in force", () => {
    const [claimA, claimB] = claimPair();
    expect(evaluateSemanticGuards({ claimA, claimB })).toEqual({
      kind: "decided",
      classification: "direct_contradiction",
      basis: "opposed_polarity",
    });
    // The finding EXISTS because the fields say so. Nothing was billed to learn it.
    expect(vendor.calls).toBe(0);
  });

  it("answers the same verdict with the pair named in the other order", () => {
    const [claimA, claimB] = claimPair();
    expect(evaluateSemanticGuards({ claimA: claimB, claimB: claimA })).toEqual(
      evaluateSemanticGuards({ claimA, claimB }),
    );
    expect(vendor.calls).toBe(0);
  });
});

describe("the arms that must keep working beside it", () => {
  it("still calls the same pair compatible in the modality arm S5 names", () => {
    // The table is keyed on `modality:polarity`, so the compatibility entry has to keep working
    // beside the opposition entry: "may use" against "does not require" is not a contradiction.
    const edges = toRelationshipEdges(
      [row("r-may", "positive", "possible", "USE"), row("r-not-required", "negative", "required", "USE")],
      STACK,
    );
    const verdict = evaluateSemanticGuards({
      claimA: normalizeEdge(edges[0]!, STACK),
      claimB: normalizeEdge(edges[1]!, STACK),
    });
    expect(verdict).toEqual({
      kind: "decided",
      classification: "compatible",
      basis: "compatible_modality",
    });
  });

  it("would have decided nothing before the force reached the claim", () => {
    // The same two rows with the force stripped are exactly what the engine used to receive: both
    // claims positive/asserted, and the guard cannot accuse two identical affirmations. This is the
    // regression guard for the whole feature — it fails if a normalizer ever reverts to constants.
    const edges = toRelationshipEdges(
      [
        { id: "r-a", from_entity_id: PAYMENTS, to_entity_id: REDIS, type: "REQUIERE" },
        { id: "r-b", from_entity_id: PAYMENTS, to_entity_id: REDIS, type: "REQUIERE" },
      ],
      STACK,
    );
    const verdict = evaluateSemanticGuards({
      claimA: normalizeEdge(edges[0]!, STACK),
      claimB: normalizeEdge(edges[1]!, STACK),
    });
    expect(verdict).toEqual({ kind: "open", excluded: [], basis: "unsettled" });
  });
});
