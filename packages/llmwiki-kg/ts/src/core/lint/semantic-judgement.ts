/**
 * @file packages/llmwiki-kg/ts/src/core/lint/semantic-judgement.ts
 * @description How one model judgement becomes the two axes a KG finding carries: the severity
 * band decides `severity`, and only an `error` the model was confident about reaches `threat:
 * "HIGH"` (S3).
 *
 * ## The defect this module removes
 *
 * `core/lint/semantic-contradiction.ts` wrote `severity: "error"` and `threat: "HIGH"` on every
 * judged contradiction, unconditionally. Both values were therefore constants rather than
 * observations: the model's own Score answer, its confidence and its classification were paid for,
 * carried as far as the finding, and then overwritten by two literals. The consequence was not
 * cosmetic — `lintVerdict` (`packages/foundation/src/lint-verdict.ts`) turns a `HIGH` finding into
 * a `review` and `refuseUnlessClear` refuses the compile with 409 — so a model that answered
 * "these two spellings differ in scope, band `low`, confidence 0.31" blocked a document exactly as
 * hard as one that answered "these cannot both be true, band `critical`, confidence 0.97".
 *
 * ## Why the band, and not the confidence, decides the severity
 *
 * Confidence is a dispersion measure over the answer's own distribution, not P(the answer is
 * right) — `core/semantic/policy.ts` says the same and refuses to let it into the policy for that
 * reason. The band is the answer to a different question: how much would be lost if a reader acted
 * on the wrong one. So the band sets `severity`, and confidence only gates whether that severity
 * may become blocking. Two magnitudes, two jobs, no third meaning invented for either.
 *
 * ## The mapping, over the real five bands
 *
 * `SEVERITY_BANDS` (`core/semantic/questions.ts`) is the ordered scale, ascending:
 * `none`, `low`, `moderate`, `severe`, `critical`. The top two read as `error`, the middle one as
 * `warning`, the bottom two as `info`. Written as a `Record<SemanticSeverityBand, KgSeverity>` and
 * not as index arithmetic, so adding a band to that scale stops this file compiling until someone
 * decides what it reads as: an off-by-one in a positional mapping produces plausible severities for
 * every input, which is a defect no assertion about "some severity" would catch.
 *
 * ## Why `LOW` is unreachable here, and `MEDIUM` is the floor
 *
 * `LOW` is `threatForSeverity`'s answer for every deterministic finding, and it means "nobody has
 * to be consulted". A judged CONTRADICTION is never that: it is a question about meaning that a
 * stored row cannot re-answer, so the weakest reading this axis may give one is `MEDIUM` — reported,
 * not blocking — and the top of it is `HIGH`. That is also why the bottom bands map to `info`
 * severity: the report should not shout about them, but nothing here may quietly decide they cannot
 * matter.
 *
 * ## Why an unstated band can never manufacture a block
 *
 * The assessment's `severityBand` is optional (`core/semantic/types.ts`), because the registry's
 * cache replays assessments that were stored before the Score answer travelled. A producer that
 * states no band has made no claim about how much would be lost, so its finding takes the middle
 * reading — `warning`/`MEDIUM` — and the `error` arm that alone can reach `HIGH` stays out of
 * reach. Absence cannot block an ingest.
 *
 * Pure: no clock, no I/O, no randomness, no environment.
 */
import type { Threat } from "@repo/foundation";

import { DEFAULT_REPORTED_CONFIDENCE_THRESHOLD } from "../contradiction/severity.js";
import type { SemanticSeverityBand } from "../semantic/questions.js";
import type { KgSeverity } from "./findings.js";

/** How one judgement reads as the two axes a finding carries. */
export interface JudgedThreat {
  /** How bad this is if true, in the wiki linter's vocabulary. */
  readonly severity: KgSeverity;
  /** How much it threatens an ingest: the one axis a rule may use to block one. */
  readonly threat: Threat;
}

/**
 * What each band of the ordered scale reads as.
 *
 * Exhaustive over {@link SemanticSeverityBand}, so the scale and this table cannot disagree about
 * a band's existence even if they can disagree about its reading — which is the decision this
 * object IS, and the reason it is one readable table.
 */
const SEVERITY_OF_BAND: Readonly<Record<SemanticSeverityBand, KgSeverity>> = Object.freeze({
  none: "info",
  low: "info",
  moderate: "warning",
  severe: "error",
  critical: "error",
});

/**
 * What a finding reads as when its producer stated no severity band.
 *
 * The middle of the axis, and deliberately not `error`: `error` plus a confident answer is the only
 * path to `HIGH`, so an unstated band can never turn a judgement into a blocking one.
 */
const UNSTATED_BAND_SEVERITY: KgSeverity = "warning";

/**
 * The severity a band reads as, or the middle reading when no band was stated.
 *
 * Exported because a finding reconstructed from a STORED row has to answer the same question the
 * assessor answered when it wrote that row: `severity_band` is the column, and this is the one
 * table that says what it reads as. A second table in the composer would be a second answer to one
 * question, free to disagree with the one the row was written under.
 *
 * @param band - The Score answer's band, when the producer asked the question.
 * @returns The severity the finding carries.
 */
export function judgedSeverity(band: SemanticSeverityBand | undefined): KgSeverity {
  return band === undefined ? UNSTATED_BAND_SEVERITY : SEVERITY_OF_BAND[band];
}

/**
 * Compose one judgement into the severity and threat its finding carries (S3).
 *
 * `HIGH` is reserved for the pair of facts that make a block honest: the model called the loss at
 * least `severe`, and it was at or above the reported-confidence threshold about it. Everything
 * else is `MEDIUM` — reported to the user, weighed by a human, and not allowed to refuse a
 * document.
 *
 * The threshold is the named constant and NOT the caller's `minReportedConfidence` floor: the floor
 * is a reporting decision made per run, while the blocking tier is a property of the judgement, and
 * a run that lowered its floor to see more findings must not thereby make them all block.
 *
 * @param judgement - The band the model answered and the confidence it answered with.
 * @param minConfidence - The confidence `HIGH` requires; defaults to the reported-confidence
 *   threshold.
 * @returns The two axes, both required by {@link import("./findings.js").KgFinding}.
 */
export function judgedThreat(
  judgement: {
    readonly severityBand?: SemanticSeverityBand | undefined;
    readonly confidence: number;
  },
  minConfidence: number = DEFAULT_REPORTED_CONFIDENCE_THRESHOLD,
): JudgedThreat {
  const severity = judgedSeverity(judgement.severityBand);
  const blocking = severity === "error" && judgement.confidence >= minConfidence;
  return { severity, threat: blocking ? "HIGH" : "MEDIUM" };
}
