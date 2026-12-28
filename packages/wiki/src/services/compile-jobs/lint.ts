/**
 * @file src/services/compile-jobs/lint.ts
 * @description The compile job's lint snapshot: shared counts and capped pages, one reducer.
 *
 * Every helper delegates to the ingest job's reducers (`findingsByThreatOf`,
 * `findingsPagesOf`, `findingsPageOf`) instead of restating their arithmetic. That is
 * what keeps the cap at the shared `MAX_FINDINGS_PER_DIMENSION = 1000` and the page
 * invariant `findings.length + omittedCount === findingCount` structural for a compile
 * job too: there is one implementation and one constant for both job kinds.
 */
import type { LintDecision } from "@repo/foundation";
import type { DimensionName } from "../../dimensions/types.js";
import type { ReportedFinding } from "../ingest/jobs/corpus-report.js";
import {
  findingsByThreatOf,
  findingsPageOf,
  findingsPagesOf,
} from "../ingest/jobs/lint-findings.js";
import type {
  DimensionFindingsPage,
  DimensionLintState,
} from "../ingest/jobs/types.js";
import type { CompileJobLint } from "./types.js";

/** Everything one compile lint snapshot is built from. */
export interface CompileLintSnapshotInput {
  /** What the lint gate decided about the compile. */
  readonly verdict: LintDecision;
  /** Per-dimension counts, keyed by dimension name. */
  readonly byDimension: Readonly<Partial<Record<DimensionName, DimensionLintState>>>;
  /** Each dimension's findings, in the run's own order. */
  readonly findingsByDimension: ReadonlyMap<DimensionName, readonly ReportedFinding[]>;
}

/**
 * Count one dimension's findings into the state a compile job stores beside its page.
 *
 * `findingCount` and the threat counts come from the SAME list the page is built from,
 * so `findings.length + omittedCount === findingCount` holds by construction.
 *
 * @param findings - That dimension's findings.
 * @param blocked - Whether this dimension participates in the refusal gate.
 * @returns The per-dimension lint state.
 */
export function compileDimensionLintOf(
  findings: readonly ReportedFinding[],
  blocked: boolean,
): DimensionLintState {
  const { counts, untieredCount } = findingsByThreatOf(findings);
  return {
    findingCount: findings.length,
    findingsByThreat: counts,
    untieredCount,
    blocked,
  };
}

/**
 * One dimension's page, ordered and capped by the ONE shared reducer (cap 1000).
 *
 * @param findings - That dimension's findings.
 * @returns The ordered, capped page.
 */
export function compileFindingsPageOf(findings: readonly ReportedFinding[]): DimensionFindingsPage {
  return findingsPageOf(findings);
}

/**
 * Build the complete lint snapshot a compile job stores.
 *
 * @param input - Verdict, per-dimension counts and the findings keyed by dimension.
 * @returns The lint snapshot ready to project through the view.
 */
export function compileJobLintOf(input: CompileLintSnapshotInput): CompileJobLint {
  return {
    verdict: input.verdict,
    byDimension: input.byDimension,
    findingsByDimension: findingsPagesOf(input.findingsByDimension, input.byDimension),
  };
}
