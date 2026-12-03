/**
 * @file src/services/ingest/jobs/compile-observer.ts
 * @description Turns the compile pipeline's existing `timeStage` boundaries into
 * job-visible stages, without adding a stage the pipeline does not already measure.
 *
 * ## Why the compile observer is derived, not hand-placed
 *
 * The compile pipeline already names its stages: `timeStage("compile.extraction",
 * …)` is a real boundary with a real duration. If this module invented its OWN
 * stage vocabulary and hand-placed calls, the job would slowly drift from the
 * pipeline -- a renamed stage would keep the job reporting, and reporting
 * something that no longer exists.
 *
 * So the compile stages are DERIVED from the timing stage names by an exhaustive
 * mapping. Adding a `TimedStage` without deciding what the job should show is a
 * type error, not a silently missing stage.
 *
 * ## Two stages carry a real denominator; the rest are honestly unknown
 *
 * `page_generation` and `finalize` count pages, and the counts come from the
 * pipeline's own results. Every other stage reports `null` rather than a made-up
 * ratio, which is the whole reason {@link JobProgress} cannot express a
 * percentage.
 */

import type { TimedStage } from "../../../utils/stage-timing.js";
import type { JobRegistry } from "./registry.js";
import type {
  CompileProgressReporter,
  CompileStage,
  IngestJobObserver,
  JobProgress,
} from "./types.js";

/**
 * Every compile stage a job can report, keyed by the timing stage it comes from.
 *
 * Exhaustive over the compile half of {@link TimedStage}: the `query.*` entries are
 * absent because they are not compiles, and TypeScript rejects a missing
 * `compile.*` key.
 */
const TIMED_STAGE_TO_JOB_STAGE: Record<
  Exclude<TimedStage, `query.${string}`>,
  CompileStage
> = {
  "compile.detect-changes": "detect_changes",
  "compile.extraction": "extraction",
  "compile.page-generation": "page_generation",
  "compile.finalize": "finalize",
  "compile.embeddings": "embeddings",
};

/**
 * Translate a timing stage name into the job's compile stage, or `undefined`.
 *
 * Total by construction for compile stages; `undefined` only for a query stage,
 * which no compile run produces. Returning `undefined` instead of throwing keeps
 * this usable from a path that must never fail a compile.
 *
 * @param stage - The `timeStage` name the pipeline is about to run.
 * @returns The matching job stage, or `undefined` when this is not a compile stage.
 */
export function jobStageFor(
  stage: TimedStage,
): CompileStage | undefined {
  return stage in TIMED_STAGE_TO_JOB_STAGE
    ? TIMED_STAGE_TO_JOB_STAGE[stage as keyof typeof TIMED_STAGE_TO_JOB_STAGE]
    : undefined;
}

/**
 * Report a stage transition, then clear progress back to "unknown".
 *
 * Clearing matters: carrying the previous stage's counts into the next one would
 * show a finished `page_generation` bar while `finalize` was still starting, which
 * is exactly the fabricated progress the feature forbids.
 *
 * @param reporter - Sink for the transition, when a job is being tracked.
 * @param stage - The `timeStage` name the pipeline is about to run.
 */
export function reportCompileStage(
  reporter: CompileProgressReporter | undefined,
  stage: TimedStage,
): void {
  const jobStage = jobStageFor(stage);
  if (reporter === undefined || jobStage === undefined) return;
  reporter.stage(jobStage);
  reporter.progress(null);
  // Clearing detail is the same rule as clearing progress: a previous stage's
  // cardinalities describe work that is already finished, and leaving them up
  // would attribute the last stage's chunk count to the one now starting.
  // `null`, not `{}`: an empty object stays PRESENT, so a consumer checking
  // `detail !== undefined` would render an empty cardinality line instead of none.
  reporter.detail(null);
}

/**
 * Publish an exact completed/total pair for the current stage.
 *
 * A `total` of zero means the stage had nothing to do, and reports `null`: "0 of 0"
 * is not progress, and a client that divides would get `NaN`.
 *
 * @param reporter - Sink for the counts, when a job is being tracked.
 * @param completed - Units finished.
 * @param total - Units the stage will process.
 */
export function reportCompileProgress(
  reporter: CompileProgressReporter | undefined,
  completed: number,
  total: number,
): void {
  if (reporter === undefined) return;
  if (total <= 0) {
    reporter.progress(null);
    return;
  }
  const progress: JobProgress = { completed: Math.min(completed, total), total };
  reporter.progress(progress);
}

/** Swallow an observer call's failure; a status bug must not fail the compile. */
export function guarded(work: () => void): void {
  try {
    work();
  } catch {
    // Deliberately swallowed, for the reason `run.ts` keeps the same guard: the job row REPORTS a
    // run, so a job-store fault must never turn a completed compile into a failed one.
  }
}

/**
 * Build the reporter that writes a compile's stage, progress and detail into its job row.
 *
 * ONE construction for every caller: the ingest run (`run.ts`) and a run with no ingest half (the
 * reconciliation compile a `DELETE` enqueues) differ only in whether each stage is ALSO echoed onto
 * a dimension's own entry, which is what `onStage` decides. Two copies of this object is how the
 * reconciliation path ended up writing a stage nothing measured.
 *
 * @param registry - Store the job lives in.
 * @param jobId - Identity of the job being reported.
 * @param clock - The run's clock, injected so a caller can pin timestamps.
 * @param onStage - Extra publish for each stage, for a run that also tracks a dimension's compile.
 * @returns The reporter the pipeline's `timeStage` boundaries write through.
 */
export function compileReporterFor(
  registry: JobRegistry,
  jobId: string,
  clock: () => Date,
  onStage?: (stage: CompileStage) => void,
): CompileProgressReporter {
  return {
    stage(stage) {
      guarded(() => registry.patchCompile(jobId, { status: "running", stage }, clock()));
      onStage?.(stage);
    },
    progress(progress) {
      guarded(() => registry.patchCompile(jobId, { progress }, clock()));
    },
    detail(detail) {
      // `undefined` DELETES the field, which is how a cleared detail becomes absent rather than
      // empty; same rule the run's own reporter has always had.
      guarded(() => registry.patchCompile(jobId, { detail: detail ?? undefined }, clock()));
    },
  };
}

/** The nothing-call these empty channels answer with; see {@link compileOnlyObserver}. */
const noop = (): void => undefined;

/**
 * Build the observer bundle a COMPILE-ONLY run speaks through.
 *
 * ## Why this exists beside `run.ts`'s own bundle
 *
 * `runIngestJob` fills five channels because it runs an ingest, each dimension's own compile phase,
 * that phase's lint and a transaction with attempts. The reconciliation compile a `DELETE` enqueues
 * is not that run: it ingests nothing, opens no transaction and is followed by no lint, so four of
 * the five channels carry nothing. What it DOES have is a compile, and the pipeline reads exactly
 * that one (`compiler/index.ts` reads `options.jobObserver?.compile` and nothing else from the
 * bundle), so the reporter assembled here is the same construction `run.ts` uses, on the channel
 * that matters.
 *
 * ## Why the absence of this bundle was a defect
 *
 * `reportCompileStage` returns at once when the reporter is `undefined`, so a caller that passed no
 * observer left `stage` at the value the job was CREATED with. A finished run then reported
 * `stage=detect_changes` — the stage of a step it had already completed — beside a message claiming
 * it had reconciled the wiki. The stage a job reports has to be one the run reached, which is only
 * possible if the run reports.
 *
 * @param registry - Store the job lives in.
 * @param jobId - Identity of the job being reported.
 * @param clock - The run's clock, injected so a caller can pin timestamps.
 * @returns The bundle, with only the compile channel carrying anything.
 */
export function compileOnlyObserver(
  registry: JobRegistry,
  jobId: string,
  clock: () => Date,
): IngestJobObserver {
  return {
    // The four empty channels are EMPTY BY FACT, not by omission: this run has no ingest stage, no
    // dimension-owned compile phase to settle, no lint to trigger, and no transaction attempt.
    ingest: { stage: noop },
    compile: compileReporterFor(registry, jobId, clock),
    dimensionCompile: { started: noop, stage: noop, settled: noop },
    dimensionLint: { triggered: noop, running: noop, arrived: noop, skipped: noop },
    attempts: { attemptStarted: noop, attemptSettled: noop },
  };
}
