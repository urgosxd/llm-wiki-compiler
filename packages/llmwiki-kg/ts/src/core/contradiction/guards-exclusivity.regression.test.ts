/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/guards-exclusivity.regression.test.ts
 * @description The dependency contract this engine stands on, pinned so nobody widens
 * candidate generation believing the wider shapes are contradictions (S14).
 *
 * WHY THIS FILE EXISTS. T5's worker found that the engine could not emit a
 * contradiction at all, and the cause was in the semantic unit's own guards, not in
 * the engine. This file records that finding where a future contributor will hit it.
 *
 * These tests pin that no structural contradiction is reachable from shapes other than
 * opposed polarity on a shared object, which is why candidate generation is limited to
 * same-subject/same-predicate/different-object and why exclusivity is the only lever.
 * The three shapes below are the ones a naive reading of "two claims disagree" would
 * reach for — a different predicate, a different subject, a different object — and the
 * guards leave every one of them OPEN with nothing excluded (`guards.ts:425`). So
 * broadening the generator to them would not find more contradictions: it would bill
 * more classifier calls to receive the model's own opinion about pairs the structure
 * does not settle, and the only shape this engine can prove anything about is the
 * functional-collision shape it already emits. Exclusivity, not a wider generator, is
 * what turns that shape into a detectable contradiction.
 *
 * Pure guard evaluation: no client, no database, no network.
 */

import { describe, expect, it } from "vitest";

import { evaluateSemanticGuards } from "../semantic/guards.js";
import { semanticClaim } from "../semantic/semantic-test-fixtures.js";

/** The verdict every shape below must produce: open, nothing excluded, unsettled. */
const UNSETTLED = { kind: "open", excluded: [], basis: "unsettled" } as const;

describe("evaluateSemanticGuards: shapes this engine deliberately does not generate (S14)", () => {
  it("leaves a differing predicate over a shared object unsettled", () => {
    const claimA = semanticClaim({ id: "claim-a", predicate: "requires", objectId: "redis" });
    const claimB = semanticClaim({ id: "claim-b", predicate: "uses", objectId: "redis" });

    expect(evaluateSemanticGuards({ claimA, claimB })).toEqual(UNSETTLED);
  });

  it("leaves a differing predicate over differing objects unsettled", () => {
    const claimA = semanticClaim({ id: "claim-a", predicate: "requires", objectId: "redis" });
    const claimB = semanticClaim({ id: "claim-b", predicate: "uses", objectId: "postgres" });

    expect(evaluateSemanticGuards({ claimA, claimB })).toEqual(UNSETTLED);
  });

  it("leaves a differing subject over differing objects unsettled", () => {
    const claimA = semanticClaim({ id: "claim-a", subjectId: "auth-service", objectId: "redis" });
    const claimB = semanticClaim({ id: "claim-b", subjectId: "auth-proxy", objectId: "postgres" });

    expect(evaluateSemanticGuards({ claimA, claimB })).toEqual(UNSETTLED);
  });
});
