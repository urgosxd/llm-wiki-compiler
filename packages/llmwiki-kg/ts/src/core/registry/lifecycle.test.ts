/**
 * @file packages/llmwiki-kg/ts/src/core/registry/lifecycle.test.ts
 * @description The six states and every transition between them (S3), as a complete matrix.
 *
 * ## Why the matrix and not eleven happy paths
 *
 * "Any other pair is refused" is a statement about all thirty-six ordered pairs of two six-element
 * sets, and eleven allowed edges say nothing about the other twenty-five. A table of the allowed
 * edges plus one loop over the full cross product asserts both halves in the same place: a state
 * added to the vocabulary fails the length pin, an edge added to the table that the loop disagrees
 * with fails that row, and an edge removed from the table cannot silently stay permissive.
 *
 * The refusal shape is asserted, not just the boolean: an illegal transition must name BOTH states,
 * because the caller renders that text to a human who has to understand what they asked for.
 */
import { expect, it } from "vitest";

import { isCaseState, transitionRefusal } from "./lifecycle.js";
import { CASE_STATES } from "./types.js";
import type { CaseState } from "./types.js";

/**
 * Every transition the spec allows, and the only ones.
 *
 * `detected` is reached by opening a case, never by a transition, so no edge targets it.
 */
const ALLOWED_EDGES: readonly (readonly [CaseState, CaseState])[] = [
  ["detected", "under_review"],
  ["detected", "resolved"],
  ["detected", "unresolved"],
  ["detected", "false_positive"],
  ["under_review", "resolved"],
  ["under_review", "unresolved"],
  ["under_review", "false_positive"],
  ["resolved", "reopened"],
  ["unresolved", "reopened"],
  ["false_positive", "reopened"],
  ["reopened", "under_review"],
];

/** Is `(from, to)` one of {@link ALLOWED_EDGES}? */
function isAllowed(from: CaseState, to: CaseState): boolean {
  return ALLOWED_EDGES.some(([allowedFrom, allowedTo]) => allowedFrom === from && allowedTo === to);
}

it("has exactly the six states the schema stores, spelled as it spells them", () => {
  expect(CASE_STATES).toEqual([
    "detected",
    "under_review",
    "resolved",
    "unresolved",
    "false_positive",
    "reopened",
  ]);
});

it("recognises the six states and nothing else", () => {
  for (const state of CASE_STATES) expect(isCaseState(state)).toBe(true);
  for (const other of ["Detected", "under review", "", "deleted", "superseded"]) {
    expect(isCaseState(other)).toBe(false);
  }
});

it("allows every transition the spec names and refuses every other pair", () => {
  const allowed: string[] = [];
  const refused: string[] = [];
  for (const from of CASE_STATES) {
    for (const to of CASE_STATES) {
      const refusal = transitionRefusal(from, to);
      if (refusal === undefined) {
        allowed.push(`${from}->${to}`);
        expect(isAllowed(from, to)).toBe(true);
        continue;
      }
      refused.push(`${from}->${to}`);
      expect(isAllowed(from, to)).toBe(false);
      if (refusal.code !== "illegal_transition") throw new Error(`refused as ${refusal.code}`);
      expect(refusal.from).toBe(from);
      expect(refusal.to).toBe(to);
      expect(refusal.message).toContain(from);
      expect(refusal.message).toContain(to);
    }
  }
  expect(allowed).toEqual(ALLOWED_EDGES.map(([from, to]) => `${from}->${to}`));
  expect(refused.length).toBe(CASE_STATES.length * CASE_STATES.length - ALLOWED_EDGES.length);
});
