/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/guards-cardinality.test.ts
 * @description The three states of predicate cardinality on the functional-collision
 * shape, and why the middle one had to be added (S15, S14).
 *
 * WHY THIS FILE EXISTS. The guard used to answer the same-subject /
 * same-predicate / different-object shape with TWO verdicts: declared exclusive opens
 * the pair, and everything else — including a predicate nobody declared anything
 * about — was decided `compatible`. Because a decided verdict outranks the model
 * (`assess.ts:252-253`), and because both declaration lists are empty in the shipped
 * state, that second arm made the engine structurally unable to report a
 * contradiction: the cheapest-looking default was the most expensive mistake in the
 * unit. The third state is UNKNOWN, and its verdict is `open`, which is the whole
 * point of the slice: the guard stops guessing and the model judges.
 *
 * The three cases are asserted as the exact verdict OBJECTS rather than as a field or
 * two, because the basis is the only thing a later policy can read to tell a
 * declaration apart from a genuine open question, and `excluded` is what stops the
 * model from answering `compatible` for a pair whose entire purpose is to ask whether
 * the two objects can both hold.
 *
 * Pure guard evaluation: no client, no database, no network. The model spend that
 * follows from these verdicts is asserted in
 * `core/contradiction/evaluate-cardinality.test.ts`, against the scripted double.
 */

import { describe, expect, it } from "vitest";

import { evaluateSemanticGuards } from "./guards.js";
import { semanticClaim } from "./semantic-test-fixtures.js";

/**
 * The readings a functional collision rules out, whoever settles it.
 *
 * Both claim the two objects can sit together, which is exactly the question the pair
 * was retrieved to ask, so neither is available to the model as an answer.
 */
const COLLISION_EXCLUSIONS = ["compatible", "equivalent"] as const;

/** `AuthService uses Redis`: one side of the collision. */
const USES_REDIS = semanticClaim({ id: "claim-a", predicate: "uses", objectId: "redis" });

/** `AuthService uses PostgreSQL`: the other side, same subject and predicate. */
const USES_POSTGRES = semanticClaim({ id: "claim-b", predicate: "uses", objectId: "postgresql" });

describe("evaluateSemanticGuards: DECLARED single-valued (S15)", () => {
  it("opens the collision with the exclusivity basis and excludes both compatible readings", () => {
    expect(evaluateSemanticGuards({ claimA: USES_REDIS, claimB: USES_POSTGRES, exclusivePredicates: ["uses"] })).toEqual({
      kind: "open",
      excluded: COLLISION_EXCLUSIONS,
      basis: "exclusive_predicate",
    });
  });
});

describe("evaluateSemanticGuards: DECLARED multi-valued (S15)", () => {
  it("decides the collision compatible from the declaration, and never opens it", () => {
    // A declared multi-valued predicate is the ONE case where two objects under one
    // predicate is structurally settled: it is what the declaration means.
    expect(
      evaluateSemanticGuards({ claimA: USES_REDIS, claimB: USES_POSTGRES, multiValuedPredicates: ["uses"] }),
    ).toEqual({ kind: "decided", classification: "compatible", basis: "multi_valued_predicate" });
  });

  it("leaves a predicate missing from the declaration unknown rather than multi-valued", () => {
    // The declaration is a list of NAMES, never a mode: declaring `works_at` says
    // nothing about `uses`, and reading an unrelated entry as a licence to decide
    // would bring back the guess under a new name.
    expect(
      evaluateSemanticGuards({ claimA: USES_REDIS, claimB: USES_POSTGRES, multiValuedPredicates: ["works_at"] }),
    ).toEqual({ kind: "open", excluded: COLLISION_EXCLUSIONS, basis: "unsettled" });
  });
});

describe("evaluateSemanticGuards: CARDINALITY UNKNOWN (S15)", () => {
  it("opens the collision for the model to judge when neither list names the predicate", () => {
    // The shipped default, the arm this slice exists for: nothing is decided, and the
    // two readings that would answer the question by fiat are excluded.
    expect(evaluateSemanticGuards({ claimA: USES_REDIS, claimB: USES_POSTGRES })).toEqual({
      kind: "open",
      excluded: COLLISION_EXCLUSIONS,
      basis: "unsettled",
    });
  });

  it("treats an empty declaration pair exactly as absent declarations", () => {
    const empty = { exclusivePredicates: [], multiValuedPredicates: [] } as const;

    expect(evaluateSemanticGuards({ claimA: USES_REDIS, claimB: USES_POSTGRES, ...empty })).toEqual({
      kind: "open",
      excluded: COLLISION_EXCLUSIONS,
      basis: "unsettled",
    });
  });
});

describe("evaluateSemanticGuards: the declarations cannot leak into the other shapes (S15, S4)", () => {
  it("decides a shared-object opposition from the opposition table whatever the lists say", () => {
    // Two claims about the SAME object are a different shape, and the cardinality
    // declaration is about objects that differ. Rule 5 must still decide it.
    const forbidden = semanticClaim({ id: "claim-b", predicate: "uses", objectId: "redis", modality: "prohibited" });

    expect(
      evaluateSemanticGuards({
        claimA: USES_REDIS,
        claimB: forbidden,
        multiValuedPredicates: ["uses"],
        exclusivePredicates: [],
      }),
    ).toEqual({ kind: "decided", classification: "direct_contradiction", basis: "opposed_polarity" });
  });
});
