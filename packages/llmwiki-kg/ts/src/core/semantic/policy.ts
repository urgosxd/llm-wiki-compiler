/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/policy.ts
 * @description What to DO about a classification: one deterministic table, two
 * escalations, and no probability of correctness anywhere in it (S8, S10, L8).
 *
 * ## Why the recommendation is a separate, deterministic module
 *
 * The classification says how two claims relate. The recommendation says what a
 * caller should do, and those are different questions with different failure modes: a
 * misclassification is an opinion somebody can re-read, while a mis-recommendation is
 * an action — `propose_supersession` retires a claim, and `no_action` files a real
 * disagreement away. So the action is derived here, from the classification and two
 * named magnitudes, by a table a reviewer can read in one screen. Nothing here calls a
 * model, reads a clock, or parses a date.
 *
 * ## `confidence` is not an input (S10)
 *
 * {@link SemanticPolicyInput} has no `confidence` field, which is stronger than a rule
 * saying "do not read it": a probability of correctness cannot reach this module
 * because there is no parameter to pass it through. The vendor's `confidence` is a
 * dispersion measure over a distribution, not P(the answer is right), and a policy
 * built on it would treat one number as a guarantee. What DOES gate is the sufficiency
 * answer, which is a separate question asked precisely for this: whether the state
 * carries enough context to decide at all.
 *
 * ## The two escalations, and their order
 *
 * 1. severity — a base recommendation of `investigate` becomes `human_review` once the
 *    severity band reaches {@link SEVERITY_ESCALATION_BAND}. A conflict severe enough
 *    that a consumer would act on a false statement is not something to investigate on
 *    a queue; it is something a person decides.
 * 2. sufficiency — a `noul` answer below {@link SUFFICIENCY_THRESHOLD} forces
 *    `human_review` whatever the classification says. This is the floor under the
 *    whole table: if the state did not carry the context the distinction needs, no
 *    table row may be trusted, including the rows that recommend doing nothing.
 *
 * The order does not change an outcome (both ends are `human_review`) but it is fixed,
 * so a future escalation with a different endpoint has one documented place to go.
 *
 * ## Why `direct_contradiction` can never be superseded (S8)
 *
 * "A contradiction opens a case; it never deletes or supersedes a row." The table row is
 * `human_review` for both contradictory arms (`direct_contradiction` and `inverted_ordering`),
 * and no escalation below it can produce `propose_supersession`, so one JEV output — however
 * confident — can never retire a claim.
 */

import { SEVERITY_BANDS } from "./questions.js";
import type { SemanticSeverityBand } from "./questions.js";
import type { SemanticClaim, SemanticClassification, SemanticConflictAssessment } from "./types.js";

/** What the policy may recommend, read off the assessment so the two cannot drift. */
export type SemanticRecommendation = SemanticConflictAssessment["recommendation"];

/**
 * The `noul` probability at or above which the state counts as sufficient (L8).
 *
 * Named rather than inlined because it is a decision, not an arithmetic detail: below
 * it the policy stops trusting its own table and asks for review.
 */
export const SUFFICIENCY_THRESHOLD = 0.5;

/**
 * The severity band at or above which `investigate` escalates (L8).
 *
 * Compared by position in {@link SEVERITY_BANDS}, which is the ordered scale, so this
 * constant and the band list can never disagree about what "at or above" means
 * (L9).
 */
export const SEVERITY_ESCALATION_BAND: SemanticSeverityBand = "severe";

/** Everything the recommendation depends on. Deliberately no `confidence`. */
export interface SemanticPolicyInput {
  /** How the two claims relate, after the guards were reconciled. */
  readonly classification: SemanticClassification;
  /** The severity band the Score question answered (L3). */
  readonly severityBand: SemanticSeverityBand;
  /** The sufficiency answer, P(the state carries enough context to decide). */
  readonly sufficiency: number;
  /** One claim of the pair, for the validity windows a supersession needs. */
  readonly claimA: SemanticClaim;
  /** The other claim of the pair. */
  readonly claimB: SemanticClaim;
}

/**
 * Whether the two validity windows can be ordered and do not overlap (L8).
 *
 * Both claims must carry a `validFrom`, and one of them must carry a `validTo` that
 * sorts at or before the other's `validFrom`. Comparison is on the caller's strings
 * and nothing else: no clock, no parsing, no timezone. A shared boundary instant counts
 * as non-overlapping — a window ends where the next begins — and `<`/`<=` on the
 * caller's spelling is the whole rule.
 *
 * Two spellings of the same instant therefore read as two windows, which asks for
 * review instead of retiring a claim: the safe direction for anything undeterminable.
 *
 * @param claimA - One claim of the pair.
 * @param claimB - The other claim. The rule is symmetric in the two.
 * @returns `true` only when the windows are ordered and disjoint.
 */
export function validityWindowsAreOrderedAndDisjoint(claimA: SemanticClaim, claimB: SemanticClaim): boolean {
  const left = claimA.context;
  const right = claimB.context;
  if (left.validFrom === undefined || right.validFrom === undefined) return false;
  const leftEndsFirst = left.validTo !== undefined && left.validTo <= right.validFrom;
  const rightEndsFirst = right.validTo !== undefined && right.validTo <= left.validFrom;
  return leftEndsFirst || rightEndsFirst;
}

/**
 * The base recommendation for every classification but `temporal_change` (L8).
 *
 * A table rather than the body of a `switch`, and exhaustive over the closed vocabulary:
 * `Record<Exclude<SemanticClassification, "temporal_change">, SemanticRecommendation>` stops this
 * file compiling when an arm is added without deciding what it recommends. The one arm whose
 * answer depends on the claim pair — `temporal_change`, which supersedes only when the windows
 * can be ordered — keeps its own branch below.
 */
const BASE_RECOMMENDATION: Readonly<
  Record<Exclude<SemanticClassification, "temporal_change">, SemanticRecommendation>
> = Object.freeze({
  compatible: "no_action",
  equivalent: "no_action",
  context_mismatch: "preserve_both",
  partial_conflict: "investigate",
  direct_contradiction: "human_review",
  inverted_ordering: "human_review",
  insufficient_information: "human_review",
});

/**
 * The base recommendation for a classification, before any escalation (L8).
 *
 * @param input - The classification and the pair a supersession would need.
 * @returns The unescalated recommendation.
 */
function baseRecommendation(input: SemanticPolicyInput): SemanticRecommendation {
  if (input.classification === "temporal_change") {
    return validityWindowsAreOrderedAndDisjoint(input.claimA, input.claimB)
      ? "propose_supersession"
      : "preserve_both";
  }
  return BASE_RECOMMENDATION[input.classification];
}

/**
 * Whether a severity band sits at or above the escalation band on the ordered scale.
 *
 * @param severityBand - The band the Score question answered.
 * @returns `true` when the band escalates `investigate` to `human_review`.
 */
function isAtOrAboveEscalationBand(severityBand: SemanticSeverityBand): boolean {
  return SEVERITY_BANDS.indexOf(severityBand) >= SEVERITY_BANDS.indexOf(SEVERITY_ESCALATION_BAND);
}

/**
 * The recommendation for one reconciled classification (S8, S10, L8).
 *
 * Pure: no clock, no I/O, no randomness, and no `confidence` among its inputs.
 *
 * @param input - The classification, the two magnitudes and the claim pair.
 * @returns What the caller should do about this pair.
 */
export function recommendSemanticAction(input: SemanticPolicyInput): SemanticRecommendation {
  const base = baseRecommendation(input);
  const escalated: SemanticRecommendation =
    base === "investigate" && isAtOrAboveEscalationBand(input.severityBand) ? "human_review" : base;
  return input.sufficiency < SUFFICIENCY_THRESHOLD ? "human_review" : escalated;
}
