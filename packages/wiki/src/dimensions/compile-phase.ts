/**
 * @file src/dimensions/compile-phase.ts
 * @description Every dimension's own COMPILE phase, run after the ingest's transaction has committed
 * and each in the transaction its own implementation opens.
 *
 * ## Why this is a module of its own
 *
 * It is one question -- "what did each dimension's compile produce, and did any of it fail?" -- asked
 * after the ingest is over, and it has nothing to do with opening, judging or retrying an ingest
 * transaction. Keeping it beside that machinery is what made the coordinator's file exceed its size
 * ceiling when the phase arrived; the split follows the seam the concept already had.
 *
 * ## The asymmetry this module creates, stated once
 *
 * The ingest's transaction has committed before anything here runs. So a phase that throws, or
 * refuses ITSELF, has undone nothing that landed: its own transaction rolls back, the source stays
 * stored, and the run reports the pair `odd/tasks/kg-compile-phase.md` S6 exists to represent --
 * `ingest: succeeded` beside `compile.dimensions.kg.state.status = "failed"`.
 *
 * ## What a phase may not do
 *
 * It may not refuse the ingest. The verdict machinery the INGEST's gate uses is not reachable from
 * this frame: a phase decides its own refusal, on its own transaction, over its own rows (S8.a,
 * option (ii)). An error thrown here is recorded, reported as `failed`, and carried to the caller as
 * a COMPILE fact -- never rethrown.
 */

import type { CompileObservation } from "./compile-observation.js";
import { reportCompileSettled, reportCompileStage, reportLintTriggered } from "./compile-observation.js";
import type { DimensionNotMeasured } from "./outcome.js";
import type { DimensionFinding } from "./provenance.js";
import type {
  CommittedWrite,
  Dimension,
  DimensionName,
  PreparedWrite,
} from "./types.js";

/**
 * What one dimension's own compile phase did, as the job record reads it.
 *
 * A COMPILE fact and never an ingest verdict: `failed` here means the phase's own transaction rolled
 * back, which is exactly the pair S6 requires. There is no `partially_failed` and no fourth member --
 * the statuses are the two a phase can reach (`busy` is the runner's, for a lock it never acquired).
 */
export interface DimensionCompileReport {
  /** Which dimension's phase this is. */
  readonly name: DimensionName;
  /** How it settled. */
  readonly state: "succeeded" | "failed";
  /** The message it threw, on `failed` only. */
  readonly error?: string;
  /**
   * What this phase's own linter reported over the state it wrote, in port shape.
   *
   * Carried here rather than folded into the ingest's verdict, because the ingest has already settled
   * by the time this phase runs: these findings judge a GRAPH, and the record that wants them is the
   * compile's step, not the ingest's decision (S10 -- one settle, and this rides it).
   */
  readonly findings?: readonly DimensionFinding[];
  /** The ledger row this phase's lint wrote about itself, when it wrote one. */
  readonly lintRun?: LintRunRow;
}

/** The ledger row shape a phase reports about its own lint run, as the port declares it. */
type LintRunRow = NonNullable<CommittedWrite["lintRun"]>;

/**
 * The fields this module needs from a coordinator run.
 *
 * Structural rather than the coordinator's private interface, so the phase machinery cannot read the
 * ingest's bookkeeping by accident: a field it has no business touching is not in this type.
 */
export interface CompilableRun {
  readonly dimension: Dimension;
  readonly prepared: PreparedWrite | null;
  /** Set here on success, so the caller's post-commit projections can read what landed. */
  compiled: CommittedWrite | null;
  /** Set here on failure, so the caller can report the compile's own reason. */
  compileFailure: string | undefined;
}

/**
 * Run every dimension's own compile phase, one at a time, in canonical order.
 *
 * @param runs - Dimensions this ingest ran, carrying their prepared handles.
 * @param observe - The caller's observation bundle; the clock every reported instant is read from.
 * @returns One report per phase that RAN, in canonical order. A dimension with no phase, or one whose
 *   handle never existed, contributes nothing -- absence is the fact, and an entry would read as a run.
 */
export async function compileEveryDimension(
  runs: readonly CompilableRun[],
  observe: CompileObservation,
): Promise<readonly DimensionCompileReport[]> {
  const reports: DimensionCompileReport[] = [];
  for (const run of runs) {
    const phase = run.dimension.compile;
    if (phase === undefined || run.prepared === null) continue;
    const name = run.dimension.name;
    try {
      const compiled = await phase.call(run.dimension, run.prepared, {
        stage: (stage) => reportCompileStage(name, stage, observe),
        now: observe.now,
      });
      run.compiled = compiled;
      reportCompileSettled(name, "succeeded", observe);
      // THE TRIGGER (S1): this dimension's compile ended, so its OWN lint is pending from here.
      reportLintTriggered(name, observe);
      reports.push({
        name,
        state: "succeeded",
        ...(compiled.findings === undefined ? {} : { findings: stampFindings(name, compiled.findings) }),
        ...(compiled.lintRun === undefined ? {} : { lintRun: compiled.lintRun }),
      });
    } catch (error) {
      // RECORDED, NOT RETHROWN. The source is stored and nothing this phase wrote exists; reporting
      // it as an ingest failure would claim a rollback of rows that landed in another transaction.
      run.compileFailure = error instanceof Error ? error.message : String(error);
      reportCompileSettled(name, "failed", observe);
      reports.push({ name, state: "failed", error: run.compileFailure });
    }
  }
  return reports;
}

/**
 * Stamp a phase's findings with the dimension that produced them.
 *
 * The origin is a fact about the run that produced the finding, recorded where the run produced it --
 * the same rule `recordCommit` follows for the ingest's report, and the reason no later reader has to
 * infer it from a rule name.
 *
 * @param name - The dimension whose phase reported these findings.
 * @param findings - The report, in port shape and in its own order.
 * @returns The same findings, each carrying its origin.
 */
function stampFindings(name: DimensionName, findings: readonly LintResultRow[]): readonly DimensionFinding[] {
  return findings.map((finding) => ({ ...finding, dimension: name }));
}

/** One finding in the port's shared shape, as the compile report carries it. */
type LintResultRow = NonNullable<CommittedWrite["findings"]>[number];

/**
 * Why each dimension's own lint could not complete, from the compile phases that failed.
 *
 * A compile that failed produced no output, so its lint never ran -- and a state that reported
 * `complete` with `findingCount: 0` would be drawing "found nothing" over a graph that was rolled
 * back. `lint-failed` is the reason the vocabulary already carries for exactly this case.
 *
 * @param compiles - Each phase's report, or absent when no phase ran.
 * @returns The map `byDimension` derives each state's `measurement` from, empty when nothing failed.
 */
export function notMeasuredOf(
  compiles: readonly DimensionCompileReport[] | undefined,
): Readonly<Partial<Record<DimensionName, DimensionNotMeasured>>> {
  const notMeasured: Partial<Record<DimensionName, DimensionNotMeasured>> = {};
  for (const compile of compiles ?? []) {
    if (compile.state !== "failed") continue;
    notMeasured[compile.name] = {
      reason: "lint-failed",
      detail: compile.error ?? "this dimension's own compile failed, so its lint never ran",
    };
  }
  return notMeasured;
}
