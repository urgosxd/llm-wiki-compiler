/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/severity.ts
 * @description "Only the most severe, for now": the one reporting gate between an
 * assessment and a reported finding, and the confidence floor it reports against (S17).
 *
 * ## What this module is
 *
 * The human wants, for now, only the most severe contradictions — "solo las más
 * graves" — because the classifier's precision is unproven. This module is that
 * filter and nothing else: an assessment becomes a FINDING only when its
 * classification is contradictory AND its confidence is at or above a named floor.
 *
 * ## What this module is NOT, and the mistake it must not invite
 *
 * It is a REPORTING filter, never a cost filter. By the time an assessment reaches
 * here the classifier has been asked and therefore billed, so dropping a finding saves
 * nothing and hides something. That is why every caller reports the count this gate
 * removes instead of discarding it: a gate that silently shortens the output is
 * indistinguishable from a guard that found nothing, which is exactly the confusion
 * the three-state guard (S15) exists to end. It also must never be applied BEFORE the
 * budget: the budget bounds the spend, the gate decides what is said about it.
 *
 * ## Why "contradictory" is a named set holding exactly one member
 *
 * `direct_contradiction` alone. `partial_conflict` is deliberately NOT a member: an
 * overlap between two claims is not a contradiction, and admitting it would dilute the
 * word this gate exists to honour. The set is data rather than a branch so that adding
 * a classification to it reads as the product decision it is.
 *
 * ## Why the default floor is the reported-confidence threshold, and not zero
 *
 * It WAS zero, and zero was a lie of a specific kind: it admitted an answer of `0.0` — a
 * model saying it had no confidence at all — as a reported contradiction, so the gate that
 * exists to withhold weak judgements withheld nothing and the number it advertised was the
 * one value that cannot withhold. The floor is now {@link DEFAULT_REPORTED_CONFIDENCE_THRESHOLD},
 * the same constant the threat composition reads, so one number decides both "is this
 * reported" and "may this block", and a finding can never be reported as a judgement the
 * HIGH tier would call unconfident.
 *
 * ## Why the threshold is a CONSTANT and not an environment variable
 *
 * Cost and behaviour tuning are deferred (the engine has to become economical before its
 * thresholds are worth exposing), and an env var would do the opposite of deferring: it
 * would put a product decision into each deployment's environment, make two hosts report
 * different findings over one graph, and let the default-configuration proof depend on
 * whatever the running host happened to export. A caller that needs a different floor
 * passes `minConfidence` / `minReportedConfidence` explicitly, which is visible at the call
 * site; the default stays one reviewed number here.
 */

import type { SemanticClassification, SemanticConflictAssessment } from "../semantic/types.js";

/**
 * The classifications this gate reports as findings (S17).
 *
 * `direct_contradiction` alone, because that is what the human asked to see. A
 * `partial_conflict` is an overlap, not a contradiction, so it is not a member: the
 * gate keeps the most severe findings and does not become a second classifier by
 * relabelling a weaker one as severe.
 *
 * EXPORTED because the vocabulary is not this gate's private business: a serving surface that
 * marks a row as contested must classify by the same set the JUDGEMENT did
 * (`core/stack_graph.ts`, the derived mark). A copy of this list in the reader would agree with
 * it today and drift the first time a classification is added here, and nothing would fail.
 */
export const CONTRADICTORY_CLASSIFICATIONS: readonly SemanticClassification[] = Object.freeze([
  "direct_contradiction",
]);

/**
 * The vendor confidence at which a judged contradiction is treated as reliable (S3, S17).
 *
 * Three readers, one number: the reporting gate below, the `HIGH` arm of the threat
 * composition (`core/lint/semantic-judgement.ts`), and the persisted `confidence` column,
 * which a later cost pass compares against this value rather than restating it. Named
 * rather than inlined for the reason the module header gives, and NOT read from the
 * environment: a threshold in a host's environment is a product decision nobody reviewed.
 */
export const DEFAULT_REPORTED_CONFIDENCE_THRESHOLD = 0.7;

/**
 * The confidence floor a reported finding must reach, when the caller names none (S17).
 *
 * The same value as {@link DEFAULT_REPORTED_CONFIDENCE_THRESHOLD}, under the name the gate
 * and its callers already use: zero admitted a zero-confidence answer, which is the one
 * thing a reporting floor may not do. A caller that wants a different floor passes one.
 */
export const DEFAULT_MIN_REPORTED_CONFIDENCE = DEFAULT_REPORTED_CONFIDENCE_THRESHOLD;

/**
 * What one application of the gate did, so a caller can report it (S17).
 *
 * `assessedFindings = keptFindings + droppedFindings` holds by construction: every
 * assessment is either reported or counted, never silently discarded.
 */
export interface SeverityGateRecord {
  /** The floor that was applied. */
  readonly minConfidence: number;
  /** How many assessments the gate looked at. */
  readonly assessedFindings: number;
  /** How many were reported. */
  readonly keptFindings: number;
  /** How many were withheld — reported as a count, never silently dropped. */
  readonly droppedFindings: number;
}

/**
 * Whether an assessment is severe enough to report (S17).
 *
 * Two tests, both required: the classification must be contradictory, and the
 * confidence must be AT or above the floor. Confidence alone cannot promote a
 * `compatible`, and a contradiction the classifier is unsure about is dropped — by the
 * default floor as much as by a caller's stricter one.
 *
 * @param assessment - One assessment, already reconciled with the guards.
 * @param minConfidence - The floor a finding must reach; defaults to
 * {@link DEFAULT_MIN_REPORTED_CONFIDENCE}.
 * @returns `true` when the assessment should be reported.
 */
export function keepsFinding(
  assessment: SemanticConflictAssessment,
  minConfidence: number = DEFAULT_MIN_REPORTED_CONFIDENCE,
): boolean {
  return (
    CONTRADICTORY_CLASSIFICATIONS.includes(assessment.classification) && assessment.confidence >= minConfidence
  );
}
