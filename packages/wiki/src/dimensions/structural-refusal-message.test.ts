/**
 * @file packages/wiki/src/dimensions/structural-refusal-message.test.ts
 * @description S1 and S2 of `odd/tasks/wiki-hold-structural-refusal.md`: the sentence a STRUCTURAL
 * refusal carries, pinned character for character.
 *
 * ## Why the sentence is pinned with `toBe`
 *
 * The refusal's `message` is what a client shows a human, and its whole point is to stop the
 * refusal lying about an answer it does not have: no token, and the exits that actually exist. A
 * `toContain` would stay green while the sentence grew a promising half, so the all-structural case
 * compares the WHOLE string to the sentence the door sends today.
 *
 * ## Why the mixed case exists at all
 *
 * `blockOnVerdict` reaches this sentence whenever ANY cause is not holdable, so a report carrying
 * one structural cause beside one stored judgement arrives here too. The judgement is not what this
 * door refused, and no structural remedy can answer it, so it is kept out of the `refused by` list
 * and answered by exactly one clause: this case is the only one that can see that filter work.
 */
import { describe, expect, it } from "vitest";
import type { LintVerdict } from "@repo/foundation";
import type { LintResult } from "../linter/types.js";
import { structuralRefusalMessageOf } from "./blocking-eligibility.js";

/**
 * The sentence one structural cause produces today.
 *
 * Composed across lines only for width; every boundary joins with a single space, so the value is
 * the sentence and not a paraphrase of it.
 */
const STRUCTURAL_SENTENCE =
  "ingest blocked: refused by kg.relationship-required-missing (entity:checkout) — a structural cause, " +
  "reproducible from stored rows and not a stored judgement, so no token is minted and nothing here " +
  "is waiting to be resolved. Fix the document so the finding stops recurring, or correct the Stack's " +
  "ontology declaration; a reviewer who accepts it out of band can record that with the accept_finding " +
  "MCP tool, by the finding's kgf: id.";

/** The one clause a mixed verdict adds, and nothing else changes. */
const HELD_CAUSE_CLAUSE = " A stored judgement is also open, and it too has no token here.";

/**
 * The structural cause: a HIGH the rule declared, and no `tier`, which is what makes it structural.
 *
 * @returns A finding shaped like the KG's requirement rule reports.
 */
function structuralCause(): LintResult {
  return {
    rule: "kg.relationship-required-missing",
    severity: "error",
    file: "entity:checkout",
    message: "m",
    threat: "HIGH",
  };
}

/**
 * The holdable cause: a HIGH carrying the persisted-judgement tier.
 *
 * Cast because `LintResult` declares no `tier` — the wiki reads provenance per RULE — while a
 * finding the KG reports carries one, and `isHoldable` reads it off the value.
 *
 * @returns A finding the hold predicate accepts.
 */
function holdableCause(): LintResult {
  return {
    rule: "kg.semantic-contradiction",
    severity: "error",
    file: "edge:checkout-pricing",
    message: "the edge asserts two incompatible things",
    threat: "HIGH",
    tier: "provider-judgement",
  } as LintResult;
}

/**
 * A `review` verdict over the given causes, in report order.
 *
 * @param causes - At least one finding, the way the verdict type requires.
 * @returns The verdict the coordinator hands to the message builder.
 */
function verdictOf(causes: readonly [LintResult, ...LintResult[]]): LintVerdict<LintResult> {
  return { decision: "review", causes };
}

describe("structuralRefusalMessageOf (S1, S2)", () => {
  it("names the structural cause and its exits, and mints no token", () => {
    const message = structuralRefusalMessageOf(verdictOf([structuralCause()]));
    expect(message).toBe(STRUCTURAL_SENTENCE);
    expect(message).not.toContain("res_");
  });

  it("names only the structural causes and appends one clause for the stored judgement", () => {
    const message = structuralRefusalMessageOf(verdictOf([structuralCause(), holdableCause()]));
    expect(message).toBe(STRUCTURAL_SENTENCE + HELD_CAUSE_CLAUSE);
    expect(message).not.toContain("kg.semantic-contradiction");
    expect(message).not.toContain("edge:checkout-pricing");
    expect(message).not.toContain("res_");
  });
});
