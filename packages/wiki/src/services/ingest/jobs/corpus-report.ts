/**
 * @file src/services/ingest/jobs/corpus-report.ts
 * @description How a dimension's POST-COMMIT lint report reaches the job record: the stamp, the
 * de-duplication against what the transaction already reported, and the measurement status of the
 * state it is counted in.
 *
 * ## Why this is a separate module and not three lines in `run.ts`
 *
 * `run.ts` is at the house rule's effective-line cap, and this is the one part of the assembly that
 * has a rule of its own to keep. Separating it keeps `MAX_FINDINGS_PER_DIMENSION`, the ordering and
 * the cap exactly where they were, and puts the only NEW decision — whether a dimension's counts are
 * a complete measurement — in a module that can be read on its own.
 *
 * ## Why the corpus findings are STAMPED here, exactly as committed ones are
 *
 * `recordCommit` stamps a committed finding with the dimension that produced it, and the record's
 * bucket rule reads that stamp and nothing else. A post-commit report arrives from the same dimension
 * and is stamped the same way, from the dimension the outcome names: provenance is structured data
 * taken from the run, never inferred from a rule name.
 *
 * ## Why exact duplicates are dropped, and only exact ones
 *
 * The corpus walk runs the document-scoped citation rule over every page — including the page this
 * ingest just committed — so one malformed citation arrives twice: once from the classifier inside
 * the transaction, once from the corpus. Keying on `rule` + `file` + `line` + `message` + `threat` and
 * keeping the FIRST occurrence (the committed one, which is the copy the verdict already judged) makes
 * that one finding again. The key is the whole content, so two findings that differ anywhere both
 * stay: this collapses a duplicate, never a family.
 *
 * ## The threat component is the DECLARED one, and `""` is how "no tier" is spelled
 *
 * `threatOf` answers `undefined` for a finding whose producer assigned no tier, and joining that
 * would spell the string `"undefined"` — a value that could collide with a rule legitimately naming
 * such a threat, and one that reads as a tier in a debugging session. The absent case is therefore
 * its own empty component: no severity is consulted, no default is filled, and two findings that both
 * carry no tier still share a key. What this costs is stated rather than hidden: an untiered finding
 * and an otherwise identical finding that DECLARES `LOW` are now different keys where the fabricated
 * default used to make them the same. That is correct — they are different statements — and it is
 * unreachable in practice, because the two doors that meet here (the document classifier and the
 * corpus walk) both come from rules that declare no threat at all.
 */

import { threatOf } from "@repo/foundation";
import type { DimensionName } from "../../../dimensions/types.js";
import type { AfterCommitLintOutcome } from "../../../dimensions/types.js";
import type { DimensionNotMeasured, DimensionSkipReason } from "../../../dimensions/outcome.js";
import type { LintResult } from "../../../linter/types.js";
import type { DimensionMeasurement } from "./types.js";

/**
 * A finding as the record carries it: the wire shape plus the origin a run recorded on it.
 *
 * `dimension` is optional because a suppression hook may answer with an object rebuilt from nothing
 * (`StampedFinding` documents the same tolerance), and `id` is NOT required here because the corpus
 * lint never passes through that suppression pass: an id is scoped to a Stack and earned by an
 * occurrence within the report the fold judged, so inventing one for a finding the fold never saw
 * would be a second numbering claiming to be the first.
 */
export type ReportedFinding = LintResult & { readonly dimension?: DimensionName };

/**
 * One key per finding, over the whole content a duplicate must share to BE a duplicate.
 *
 * `line` and `file` are joined through their absent spelling rather than omitted, so a finding with no
 * line cannot collide with one whose line is `0` and a finding with no file cannot collide with one
 * whose file is `""`.
 *
 * @param finding - One finding, stamped or not.
 * @returns The key two occurrences must share to be the same finding.
 */
function duplicateKeyOf(finding: LintResult): string {
  return [finding.rule, finding.file ?? "", String(finding.line ?? ""), finding.message, threatOf(finding) ?? ""].join("\u0000");
}

/**
 * The report to record: what the transaction reported, plus every post-commit finding it lacked.
 *
 * @param committed - The report the run's own fold produced, each finding already stamped.
 * @param outcomes - The post-commit reports, absent when no dimension ran one.
 * @returns The committed findings in their own order, then the new post-commit ones, each stamped with
 *   the dimension that produced it.
 */
export function mergeCorpusFindings(
  committed: readonly ReportedFinding[],
  outcomes: readonly AfterCommitLintOutcome[] | undefined,
): readonly ReportedFinding[] {
  if (outcomes === undefined) return committed;
  const seen = new Set(committed.map(duplicateKeyOf));
  const merged: ReportedFinding[] = [...committed];
  for (const outcome of outcomes) {
    for (const finding of outcome.findings ?? []) {
      const key = duplicateKeyOf(finding);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({ ...finding, dimension: outcome.dimension });
    }
  }
  return merged;
}

/**
 * Which dimensions could not be measured, keyed by dimension.
 *
 * Empty rather than absent when no outcome named one, so a reader asks one question of one value
 * instead of branching on presence first.
 *
 * @param outcomes - The post-commit reports, absent when no dimension ran one.
 * @returns The not-measured reason per dimension that has one.
 */
export function corpusMeasurementOf(
  outcomes: readonly AfterCommitLintOutcome[] | undefined,
): Readonly<Partial<Record<DimensionName, DimensionNotMeasured>>> {
  const notMeasured: Partial<Record<DimensionName, DimensionNotMeasured>> = {};
  for (const outcome of outcomes ?? []) {
    if (outcome.notMeasured !== undefined) notMeasured[outcome.dimension] = outcome.notMeasured;
  }
  return notMeasured;
}

/**
 * Everything the measurement decision needs about one dimension, in one value.
 *
 * Both halves travel together because the three-way branch is only honest when BOTH are visible at the
 * call site: a signature that took the not-measured outcome alone could not tell a skipped dimension
 * from a measured one, and answered `complete` for a dimension that ran nothing. Required members
 * rather than optional ones, so a caller must SAY that a dimension was skipped — omitting the fact is
 * not the same statement as declaring it absent.
 */
export interface MeasurementInput {
  /** Why the dimension did not run, or `undefined` when it ran. */
  readonly skipped: DimensionSkipReason | undefined;
  /** Why the dimension's corpus lint did not complete, or `undefined` when it did (or never ran). */
  readonly notMeasured: DimensionNotMeasured | undefined;
}

/**
 * The measurement status one dimension's STATE declares about its own counts.
 *
 * The branch order is the decision, and each arm wins for its own reason:
 *
 *   1. `skipped !== undefined` -> `{ status: "not-run" }`. A dimension that did not run measured
 *      nothing, whatever else is true of it, so this arm wins over everything. Note that it carries
 *      NO reason: {@link DimensionLintState.skippedReason} is on the same object and is the one place
 *      a client reads WHY.
 *   2. else `notMeasured !== undefined` -> `{ status: "not-measured", ...notMeasured }`. The dimension
 *      ran and its corpus lint did not complete, so its counts are a FLOOR.
 *   3. else -> `{ status: "complete" }`. `complete` is the claim a state makes when its dimension RAN
 *      and its lint finished, so this arm is reachable only from a run that happened — which is the
 *      point of the branch, and the reason a skipped dimension can no longer claim it.
 *
 * See {@link DimensionLintState.measurement} for why `not-measured` is not a `skippedReason`.
 *
 * @param input - Whether this dimension was skipped, and why its measurement is missing if it was not.
 * @returns The status the state carries.
 */
export function measurementOf({ skipped, notMeasured }: MeasurementInput): DimensionMeasurement {
  if (skipped !== undefined) return { status: "not-run" };
  if (notMeasured !== undefined) return { status: "not-measured", ...notMeasured };
  return { status: "complete" };
}
