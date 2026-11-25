/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/severity.ts
 * @description "Only the most severe, for now": the one reporting gate between an
 * assessment and a reported finding, and why its default floor is zero (S17).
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
 * ## Why the default floor is ZERO
 *
 * A floor of 0 keeps every contradiction, so the gate can never mask whether the guard
 * works — or whether it is broken. The human's constraint is explicit: the gate must be
 * permissive by default, or its default must be justified by a measurement. There is no
 * measurement yet (the guard was the deliverable; severity comes later), so any floor
 * above 0 would be a number with no evidence behind it — and the worst kind, because it
 * hides contradictions rather than showing them. A deployment that wants a strict floor
 * passes one; nothing here guesses one.
 */

import type { SemanticClassification, SemanticConflictAssessment } from "../semantic/types.js";

/**
 * The classifications this gate reports as findings (S17).
 *
 * `direct_contradiction` alone, because that is what the human asked to see. A
 * `partial_conflict` is an overlap, not a contradiction, so it is not a member: the
 * gate keeps the most severe findings and does not become a second classifier by
 * relabelling a weaker one as severe.
 */
const CONTRADICTORY_CLASSIFICATIONS: readonly SemanticClassification[] = Object.freeze([
  "direct_contradiction",
]);

/**
 * The confidence floor a reported finding must reach, when the caller names none (S17).
 *
 * Zero — every contradiction survives — because the default must never be the reason a
 * finding disappears. A strict default would make the guard's own default-configuration
 * proof depend on a tuned constant, and a gate that can mask a broken guard is worse
 * than no gate at all.
 */
export const DEFAULT_MIN_REPORTED_CONFIDENCE = 0;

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
 * `compatible`, and a contradiction the classifier is unsure about is dropped only when
 * the caller asked for a floor above it — the default floor of 0 keeps it.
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
