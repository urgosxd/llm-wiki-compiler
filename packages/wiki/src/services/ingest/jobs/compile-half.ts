/**
 * @file src/services/ingest/jobs/compile-half.ts
 * @description The compile half of one job: the compiler walk, its per-dimension state, and the
 * wiki's OWN lint that follows it.
 *
 * ## Why the lint lives with the compile
 *
 * `S1` is the rule this module exists to keep: when a dimension's compile ends, that dimension's own
 * lint runs. For the wiki the compile is the compiler walk and the lint is the corpus walk over the
 * pages it just produced, so the two belong in one frame — the runner's — and the ORDER is not a
 * detail a caller may rearrange. Easily stated, and it was the defect: the walk used to be invoked
 * from the ingest transaction's `afterCommit`, which runs BEFORE the compile, so the compiled pages
 * never reached their own linter.
 *
 * ## No live linter
 *
 * Nothing here publishes findings. The step (`pendiente` → `running` → `complete`) travels live; the
 * findings join the single settle that follows, exactly once.
 */

import { compileAndReport } from "../../../compiler/index.js";
import { lintCorpusAfterCommit } from "../../../dimensions/wiki/corpus-lint.js";
import { describeDimensionMessage } from "../../../dimensions/report.js";
import type { DimensionName } from "../../../dimensions/types.js";
import type { DimensionCompileReport } from "../../../dimensions/compile-phase.js";
import type { DimensionOutcome } from "../../../dimensions/outcome.js";
import type { AfterCommitLintOutcome } from "../../../dimensions/types.js";
import type { IngestJob, IngestJobObserver } from "./types.js";
import { countsOf } from "./dimension-compile.js";
import type { JobRegistry } from "./registry.js";

/** The dimension whose compile phase is the compiler's own `timeStage` walk. */
const COMPILER_DIMENSION: DimensionName = "wiki";

/**
 * Say, by NAME, that this dimension's lint will not run because its compile did not.
 *
 * @param observer - The run's observer.
 * @param detail - One bounded sentence naming why no compile ran.
 * @param now - The run's clock.
 */
function skipWikiLint(observer: IngestJobObserver, detail: string, now: () => Date): void {
  observer.dimensionLint.skipped(COMPILER_DIMENSION, "compile-failed", now().toISOString(), detail);
}

/** How the wiki's compile phase ended, as the lint that follows it must know. */
export type CompileHalfStatus = "succeeded" | "failed" | "busy" | "skipped";

/** What the compile half needs from the run it belongs to. */
export interface CompileHalfInput {
  readonly registry: JobRegistry;
  readonly job: IngestJob;
  readonly root: string;
  /** Whether the run was asked to compile at all. */
  readonly compile: boolean;
}

/**
 * The dimensions whose OWN compile phase failed, as the half's aggregate must read them.
 *
 * @param compiles - Every phase report the ingest half produced, or absent when none ran.
 * @returns Those that failed, in canonical order.
 */
function failedCompilesOf(
  compiles: readonly DimensionCompileReport[] | undefined,
): readonly DimensionCompileReport[] {
  return (compiles ?? []).filter((compile) => compile.state === "failed");
}

/**
 * The line a half that any dimension failed reports.
 *
 * NAMES the dimensions, because the aggregate is the CONJUNCTION and the detail lives per dimension
 * (`odd/tasks/kg-compile-phase.md` S12.a, D4): a reader told only "compile failed" cannot tell which
 * half of the run to retry, and a reader told a status with no subject will guess wrong.
 *
 * @param failed - The phases that failed, in canonical order.
 * @returns One bounded sentence naming them.
 */
function failedCompileMessageOf(failed: readonly DimensionCompileReport[]): string {
  const names = failed.map((compile) => compile.name).join(", ");
  return `Compile failed for ${names}.`;
}

/** Record a compile outcome on the compile dimension. */
function settleCompile(
  registry: JobRegistry,
  jobId: string,
  status: "succeeded" | "busy" | "failed",
  message: string,
  now: Date,
  error?: string,
): void {
  registry.patchCompile(
    jobId,
    {
      status,
      endedAt: now.toISOString(),
      progress: null,
      message,
      ...(error === undefined ? {} : { error }),
    },
    now,
  );
}

/**
 * The compile line a settled run reports.
 *
 * Derived from the report whenever there is one; the constant survives only for a run that
 * recorded no report at all -- the file-authority mode, which performs no dimension commit.
 * A constant is what the operator reported, so it is the fallback and never the answer.
 *
 * @param dimensions - The report the ingest half produced, when it produced one.
 * @returns The derived line, or the historical constant when nothing was measured.
 */
function compiledMessageOf(dimensions: readonly DimensionOutcome[] | undefined): string {
  return dimensions === undefined ? "Wiki compiled." : describeDimensionMessage(dimensions);
}

/**
 * Record a run that was told not to compile, and say why no lint follows it.
 *
 * @param registry - The registry the job lives in.
 * @param jobId - The job whose compile is settling.
 * @param observer - The run's observer, so the skipped lint step names its cause.
 * @param now - The run's clock.
 * @returns Always `"skipped"`, the status the caller returns unchanged.
 */
function compileSkippedOnRequest(
  registry: JobRegistry,
  jobId: string,
  observer: IngestJobObserver,
  now: () => Date,
): CompileHalfStatus {
  registry.patchCompile(
    jobId,
    { status: "skipped", progress: null, message: "Compile skipped on request." },
    now(),
  );
  skipWikiLint(observer, "the run was told not to compile, so this corpus was never recompiled", now);
  return "skipped";
}

/**
 * Settle a half whose own walk succeeded while another dimension's phase failed.
 *
 * The aggregate is the CONJUNCTION (S12.a, D4), so this writes `failed` and names the dimension that
 * failed, while the dimension that DID compile keeps its own entry and its own lint. No
 * `partially_failed` exists to reach for.
 *
 * @param registry - The registry the job lives in.
 * @param jobId - The job whose compile half is settling.
 * @param failed - The phases that failed, in canonical order.
 * @param observer - The run's observer, so each failed dimension's lint step says WHY it never ran.
 * @param now - The run's clock.
 */
function settleHalfOnFailedCompile(
  registry: JobRegistry,
  jobId: string,
  failed: readonly DimensionCompileReport[],
  observer: IngestJobObserver,
  now: Date,
): void {
  const at = now.toISOString();
  for (const compile of failed) {
    observer.dimensionLint.skipped(
      compile.name,
      "compile-failed",
      at,
      compile.error ?? "this dimension's own compile failed, so its lint was never triggered",
    );
  }
  settleCompile(registry, jobId, "failed", failedCompileMessageOf(failed), now, failed[0]?.error);
}

/**
 * Run the compile half and record its outcome, including the `busy` case.
 *
 * `busy` is not a failure: the compile never started because another mutation holds
 * the lock, so the source IS ingested and only the compile needs a retry. Giving it
 * its own status is what stops a client from re-uploading a source that landed.
 *
 * @returns The error when the compile failed, otherwise `undefined`.
 */
export async function runCompileHalf(
  input: CompileHalfInput,
  now: () => Date,
  env: NodeJS.ProcessEnv,
  dimensions: readonly DimensionOutcome[] | undefined,
  observer: IngestJobObserver,
  compiles?: readonly DimensionCompileReport[],
): Promise<CompileHalfStatus> {
  const { registry, job, root } = input;
  if (!input.compile) return compileSkippedOnRequest(registry, job.id, observer, now);
  // The wiki's compile BEGINS here: the compiler walk is this dimension's own compile, and its first
  // step is reported by `observer.compile.stage` as the pipeline enters it.
  observer.dimensionCompile.started(COMPILER_DIMENSION, undefined, now().toISOString());
  try {
    // Same env as the ingest half: without it the source lands in the requested Stack and its pages
    // land in the bound one, which is the split that route exists to prevent.
    const result = await compileAndReport(root, { jobObserver: observer, env });
    if (result.busy === true) {
      observer.dimensionCompile.settled(COMPILER_DIMENSION, "busy", now().toISOString());
      settleCompile(registry, job.id, "busy", "Another compile holds the lock; retry.", now());
      skipWikiLint(observer, "another mutation holds the lock, so no compile ran to lint", now);
      return "busy";
    }
    observer.dimensionCompile.settled(COMPILER_DIMENSION, "succeeded", now().toISOString(), countsOf(result));
    // THE TRIGGER (S1): this dimension's compile ended, so its OWN lint is pending from here.
    observer.dimensionLint.triggered(COMPILER_DIMENSION, now().toISOString());
    // THE HALF IS THE CONJUNCTION OF ITS DIMENSIONS (S12.a, D4): this walk succeeded and the half can
    // still read `failed` when another dimension's own phase did.
    const failed = failedCompilesOf(compiles);
    if (failed.length > 0) {
      settleHalfOnFailedCompile(registry, job.id, failed, observer, now());
      // Returning the WIKI's status rather than the derived half is what lets its own lint reach its
      // own pages: the record carries the aggregate, this value carries the dimension.
      return "succeeded";
    }
    settleCompile(registry, job.id, "succeeded", compiledMessageOf(dimensions), now());
    return "succeeded";
  } catch (error) {
    observer.dimensionCompile.settled(COMPILER_DIMENSION, "failed", now().toISOString());
    const message = error instanceof Error ? error.message : String(error);
    settleCompile(registry, job.id, "failed", "Compile failed.", now(), message);
    skipWikiLint(observer, message, now);
    return "failed";
  }
}

/**
 * The wiki dimension's OWN lint, run after its compile.
 *
 * ## Why it lives here, and not in the dimension's `afterCommit`
 *
 * The corpus walk must read the pages the compile just produced, and the compile runs AFTER the
 * ingest transaction's projections — so a walk invoked from the dimension's `afterCommit` measured a
 * corpus the compile then changed, and the compiled pages never reached the linter at all. That is
 * the defect this placement removes. The dimension still OWNS its linter (it is the wiki's walk, over
 * the wiki's own pages, and it reads nothing else); the ORDER is the runner's, because the runner is
 * what owns the compile.
 *
 * It cannot cost the ingest: the runner turns a throw or an exhausted budget into a reported
 * `notMeasured` outcome, which joins the SINGLE settle as a floor rather than as a clean corpus.
 *
 * @param observer - The run's observer, so the step goes pending → running → complete.
 * @param root - Project root the corpus lives under.
 * @param env - The run's environment, which carries the budget override.
 * @param compiled - How the compile phase ended.
 * @param now - The run's clock.
 * @returns The wiki's corpus report, or `undefined` when no compile ran to lint.
 */
export async function lintWikiAfterCompile(
  observer: IngestJobObserver,
  root: string,
  env: NodeJS.ProcessEnv,
  compiled: CompileHalfStatus,
  dimensions: readonly DimensionOutcome[] | undefined,
  now: () => Date,
): Promise<AfterCommitLintOutcome | undefined> {
  // A compile that did not run leaves nothing for its linter to judge, and the step says SO by name.
  if (compiled !== "succeeded") return undefined;
  // A route on which this dimension did not RUN has no lint of its own to perform: walking the corpus
  // anyway would report a dimension's findings for a dimension that never took part in the run.
  const ran = dimensions?.find((outcome) => outcome.name === COMPILER_DIMENSION);
  if (ran === undefined || ran.status !== "succeeded") {
    observer.dimensionLint.skipped(COMPILER_DIMENSION, "dimension-skipped", now().toISOString(),
      "this dimension did not run on this route, so its corpus was never judged");
    return undefined;
  }

  observer.dimensionLint.running(COMPILER_DIMENSION, now().toISOString());
  const outcome = await lintCorpusAfterCommit(root, env);
  observer.dimensionLint.arrived(COMPILER_DIMENSION, now().toISOString());
  return outcome;
}

