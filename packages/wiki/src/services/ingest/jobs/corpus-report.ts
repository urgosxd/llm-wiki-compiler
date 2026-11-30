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
 */

import { threatOf } from "@repo/foundation";
import type { DimensionName } from "../../../dimensions/types.js";
import type { AfterCommitLintOutcome } from "../../../dimensions/types.js";
import type { DimensionNotMeasured } from "../../../dimensions/outcome.js";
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
  return [finding.rule, finding.file ?? "", String(finding.line ?? ""), finding.message, threatOf(finding)].join("\u0000");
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
 * The measurement status one dimension's STATE declares about its own counts.
 *
 * `complete` is the claim a state makes when its dimension's lint finished, and it is the ONLY way to
 * make it: an absent reason means the dimension measured, never that nobody checked. It sits beside
 * `findingCount` and never on the page ({@link DimensionLintState.measurement}), because the page's
 * findings are derived from the same stamped set as that count and a second member would be a second
 * source of truth over one measurement. See that member for why `not-measured` is not a
 * `skippedReason`.
 *
 * @param notMeasured - Why this dimension could not be measured, or `undefined` when it was.
 * @returns The status the state carries.
 */
export function measurementOf(notMeasured: DimensionNotMeasured | undefined): DimensionMeasurement {
  return notMeasured === undefined ? { status: "complete" } : { status: "not-measured", ...notMeasured };
}
