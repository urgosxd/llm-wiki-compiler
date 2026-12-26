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
 * ## Why "contradictory" is a named set, and which two members it holds
 *
 * `direct_contradiction` and `inverted_ordering`, and nothing else: the set is shared with the
 * served `contested` derived mark and the `HIGH` tier, so a member is a classification a reader
 * may be told is a real disagreement rather than an overlap. An inverted ordering of a declared
 * antisymmetric relation is a structural either/or — one of `A R B` / `B R A` must be false —
 * which is the same kind of claim a direct contradiction makes, so it belongs here beside it.
 * `partial_conflict` is therefore NOT a member and is never equated to a direct contradiction; it
 * is admitted through its OWN named path below (`PARTIAL_CONFLICT_MIN_REPORTED_CONFIDENCE` and a
 * band strictly below `severe`), so a divergence can report without diluting the word the set
 * exists to honour. Neither member is band-clamped (`semantic/assess.ts` clamps only
 * `partial_conflict`): a strong band on an either/or is the model's answer and stands.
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

import { SEVERITY_BANDS } from "../semantic/questions.js";
import type { SemanticSeverityBand } from "../semantic/questions.js";
import type { SemanticClassification, SemanticConflictAssessment } from "../semantic/types.js";

/**
 * The classifications this gate reports as findings (S17).
 *
 * `direct_contradiction` and `inverted_ordering`, because those are the two classifications that
 * assert the two claims cannot both hold. An inverted ordering is a declared antisymmetric
 * relation asserted in both directions over one unordered endpoint pair, which is a structural
 * either/or exactly like a direct contradiction, so it is reported on the same terms and with the
 * same unchanged band. A `partial_conflict` is an overlap, not a contradiction, so it is not a
 * member: the gate keeps the most severe findings and does not become a second classifier by
 * relabelling a weaker one as severe.
 *
 * EXPORTED because the vocabulary is not this gate's private business: a serving surface that
 * marks a row as contested must classify by the same set the JUDGEMENT did
 * (`core/stack_graph.ts`, the derived mark). A copy of this list in the reader would agree with
 * it today and drift the first time a classification is added here, and nothing would fail.
 */
export const CONTRADICTORY_CLASSIFICATIONS: readonly SemanticClassification[] = Object.freeze([
  "direct_contradiction",
  "inverted_ordering",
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
 * The explicit confidence threshold a `partial_conflict` must reach to report (S1).
 *
 * Equal to the reported-confidence threshold on purpose: the divergence is admitted
 * without lowering the confidence floor, and the measured C2 confidence of 0.48 does
 * not reach it.
 */
const PARTIAL_CONFLICT_MIN_REPORTED_CONFIDENCE = 0.7;

/**
 * The highest severity band a `partial_conflict` may carry (S1).
 *
 * `moderate` is immediately below `severe`: `SEVERITY_OF_BAND` reads it as `warning`
 * (`core/lint/semantic-judgement.ts`), so `judgedThreat` can never raise a
 * partial_conflict to `HIGH`, which stays reserved for a confident contradiction.
 */
export const PARTIAL_CONFLICT_SEVERITY_BAND: SemanticSeverityBand = "moderate";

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
 * Whether a band sits strictly below `severe` on the ordered scale (S1).
 *
 * Fail-closed for an undefined band: an assessment that states no band has not shown it
 * is below the ceiling, so a partial_conflict carrying none is not reported.
 *
 * @param band - The band the assessment carries, when it states one.
 * @returns `true` only when the band is defined and below `severe`.
 */
function isBandBelowSevere(band: SemanticSeverityBand | undefined): boolean {
  if (band === undefined) return false;
  return SEVERITY_BANDS.indexOf(band) < SEVERITY_BANDS.indexOf("severe");
}

/**
 * Whether an assessment is severe enough to report (S17, S1).
 *
 * A contradiction — either member of {@link CONTRADICTORY_CLASSIFICATIONS}, clamped or not — is
 * reported at or above the floor, unchanged. A `partial_conflict`
 * is reported only through its own gate: at or above
 * {@link PARTIAL_CONFLICT_MIN_REPORTED_CONFIDENCE} AND with a band strictly below
 * `severe`. Confidence alone cannot promote a `compatible`, and a divergence the
 * classifier is unsure about is dropped.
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
  if (CONTRADICTORY_CLASSIFICATIONS.includes(assessment.classification)) {
    return assessment.confidence >= minConfidence;
  }
  if (assessment.classification !== "partial_conflict") return false;
  return (
    assessment.confidence >= PARTIAL_CONFLICT_MIN_REPORTED_CONFIDENCE &&
    isBandBelowSevere(assessment.severityBand)
  );
}
