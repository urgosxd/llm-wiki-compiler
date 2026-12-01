/**
 * @file src/dimensions/compile-observation.ts
 * @description What a caller may observe about EACH DIMENSION's own compile, and the one clock those
 * observations are stamped with.
 *
 * ## Why this is its own module
 *
 * The coordinator performs the KG's own COMPILE phase -- its graph write, in a transaction the phase
 * opens itself, after the ingest's write has landed -- and reports it through this contract; the job
 * runner performs the wiki's compile (the compiler walk) and reports that. Both need the same three
 * facts — this dimension started, it is in this step, it settled — and both must not hold a second
 * copy of the vocabulary. Declaring the contract here gives the two performers ONE interface and ONE
 * set of stage names, and keeps the coordinator inside the size its lint budget allows.
 *
 * ## `stage` is a plain string, deliberately
 *
 * The coordinator knows the KG's own step names because it performs the KG's compile; it must not
 * learn the published wire vocabulary (that would make a module the CLI also loads depend on the job
 * record's union). The published spelling lives where the wire lives —
 * `services/ingest/jobs/types.ts` — and quotes the same names this file states.
 */

import type { DimensionName } from "./types.js";
import { runProjections, type ProjectedReports } from "./projections.js";
import type { CommittedWrite } from "./types.js";

/**
 * The dimension whose own compile phase is performed by the coordinator.
 *
 * The KG's compile is the graph-producing phase: extraction (the paid half, in `prepare`), the graph
 * write, and the classification that judges it. It opens its own transaction AFTER the ingest's has
 * committed (`odd/tasks/kg-compile-phase.md` S3.b), which is why an entry exists for it at all -- and
 * why `ingest: succeeded` beside a failed KG compile is a legal pair. The wiki's compile is the
 * compiler's walk, which the job runner reports because that is where it runs.
 */
export const COMMIT_COMPILE_DIMENSION: DimensionName = "kg";

/**
 * The KG's compile steps, quoted from the KG's OWN audit vocabulary.
 *
 * `EXTRACTION_AUDIT_KEY` and `ONTOLOGY_AUDIT_KEY`
 * (`packages/llmwiki-kg/ts/src/routes/ingest/audit.ts`): the graph this dimension writes is the
 * ontology section that write fills, and the model work that produces it is the extraction section.
 * The wire union that publishes these names is `KgCompileStage`
 * (`services/ingest/jobs/types.ts`), which quotes the same two constants. No third name is invented
 * here.
 */
const KG_EXTRACTION_STAGE = "extraction";

/**
 * Observe ONE dimension's own compile, as the coordinator performs it.
 *
 * Every member is observation only: it cannot change the run's outcome, and an observer that throws
 * is the observer's bug — the composition boundary (`services/ingest/service.ts`) is what wraps
 * every call.
 */
export interface DimensionCompileObserver {
  /** Record that this dimension's own compile began, at the step it begins in. */
  started(dimension: DimensionName, stage: string | undefined, at: string): void;
  /** Advance this dimension's compile to the step it just entered. */
  stage(dimension: DimensionName, stage: string, at: string): void;
  /** Record that this dimension's compile settled, and how. */
  settled(dimension: DimensionName, status: "succeeded" | "failed" | "busy", at: string): void;
}

/**
 * Observe ONE dimension's own LINT STEP, as the coordinator performs it.
 *
 * No findings cross this boundary: the coordinator reports that a dimension's lint was triggered, is
 * running, or arrived — never what it found. Findings keep the path they already had, written once at
 * the settle, because the lint is not live.
 */
export interface DimensionLintObserver {
  /** That dimension's compile ended, so its own lint is triggered and has nothing yet. */
  triggered(dimension: DimensionName, at: string): void;
  /** That dimension's linter is executing. */
  running(dimension: DimensionName, at: string): void;
  /** That dimension's lint produced its result. */
  arrived(dimension: DimensionName, at: string): void;
}

/**
 * What a compile observation needs: the observer, and the ONE clock its instants come from.
 *
 * Bundled rather than threaded as two parameters because every site that reports an instant needs
 * both, and a site that had the observer without the clock would be the defect
 * `IngestDimensionsOptions` names: timestamps from a source the caller cannot control.
 */
export interface CompileObservation {
  readonly dimensionCompile?: DimensionCompileObserver;
  readonly dimensionLint?: DimensionLintObserver;
  readonly now: () => string;
}

/**
 * Build the bundle from what a caller supplied, so the observer and its clock are never separable.
 *
 * @param dimensionCompile - The caller's observer, or `undefined` for a caller that renders nothing.
 * @param now - The ISO-8601 clock every reported instant is read from.
 * @returns The bundle the coordinator's sites take.
 */
export function compileObservationOf(
  dimensionCompile: DimensionCompileObserver | undefined,
  dimensionLint: DimensionLintObserver | undefined,
  now: () => string,
): CompileObservation {
  return {
    ...(dimensionCompile === undefined ? {} : { dimensionCompile }),
    ...(dimensionLint === undefined ? {} : { dimensionLint }),
    now,
  };
}

/**
 * Report the dimension's lint TRIGGER, fired by that dimension's own compile ending.
 *
 * @param dimension - The dimension whose compile just ended.
 * @param observe - The caller's observation bundle.
 */
export function reportLintTriggered(dimension: DimensionName, observe: CompileObservation): void {
  if (dimension === COMMIT_COMPILE_DIMENSION) {
    observe.dimensionLint?.triggered(dimension, observe.now());
  }
}

/**
 * Report that the dimension's own lint is executing.
 *
 * @param observe - The caller's observation bundle.
 */
function reportLintRunning(observe: CompileObservation): void {
  observe.dimensionLint?.running(COMMIT_COMPILE_DIMENSION, observe.now());
}

/**
 * Report that the dimension's own lint produced its result.
 *
 * @param observe - The caller's observation bundle.
 */
function reportLintArrived(observe: CompileObservation): void {
  observe.dimensionLint?.arrived(COMMIT_COMPILE_DIMENSION, observe.now());
}

/**
 * Report that a dimension's own compile began, when that dimension's compile IS its own write.
 *
 * The guard lives here rather than at the call site: every caller asks the same question ("is this
 * the dimension whose compile I perform?"), and a second spelling of that comparison is a second
 * place that can disagree with {@link COMMIT_COMPILE_DIMENSION}.
 *
 * @param dimension - The dimension the coordinator is about to prepare.
 * @param observe - The caller's observation bundle.
 */
export function reportCompileStart(dimension: DimensionName, observe: CompileObservation): void {
  if (dimension === COMMIT_COMPILE_DIMENSION) {
    observe.dimensionCompile?.started(dimension, KG_EXTRACTION_STAGE, observe.now());
  }
}

/**
 * Report the step a dimension's own compile has reached, before the work that fills it.
 *
 * The step is passed through rather than chosen here: the vocabulary is the DIMENSION's (its own audit
 * keys), and this module's job is only to route it to whichever observer the caller supplied. This is
 * the seam the compile's own body reaches the record through -- the KG reports `ontology` before its
 * graph write and `classification` before the findings that judge it, and it names those two itself,
 * next to the write that fills them. `extraction`, the step the phase STARTS in, is stated here once
 * because the coordinator is what reports the start.
 *
 * @param dimension - The dimension whose compile is being reported.
 * @param stage - The step it just entered, in that dimension's own vocabulary.
 * @param observe - The caller's observation bundle.
 */
export function reportCompileStage(
  dimension: DimensionName,
  stage: string,
  observe: CompileObservation,
): void {
  if (dimension === COMMIT_COMPILE_DIMENSION) {
    observe.dimensionCompile?.stage(dimension, stage, observe.now());
  }
}

/**
 * Report how one dimension's own compile settled.
 *
 * @param dimension - The dimension whose compile settled.
 * @param status - How it settled. Never a verdict: this is a compile, and nothing here judges.
 * @param observe - The caller's observation bundle.
 */
export function reportCompileSettled(
  dimension: DimensionName,
  status: "succeeded" | "failed" | "busy",
  observe: CompileObservation,
): void {
  if (dimension === COMMIT_COMPILE_DIMENSION) {
    observe.dimensionCompile?.settled(dimension, status, observe.now());
  }
}

/**
 * The post-commit projections, bracketed by the KG's own lint step.
 *
 * The step is the KG's because its contradiction assessment runs there, over the graph its own
 * compile wrote; the two report calls exist so a reader sees `running` while it executes and
 * `complete` when its result is in hand — never a count, which the settle owns.
 *
 * @param runs - Dimensions whose commits reported an `afterCommit` effect.
 * @param observe - The caller's observation bundle.
 * @returns What the projections reported.
 */
export async function projectWithLintStep(
  runs: readonly { readonly name: DimensionName; readonly committed: CommittedWrite | null }[],
  observe: CompileObservation,
  compiles: readonly DimensionCompileOutcome[] = [],
): Promise<ProjectedReports> {
  // THE STEP IS CLAIMED ONLY WHEN THE COMPILE THAT OWNS IT EXISTED (`odd/tasks/kg-compile-phase.md`
  // S5 class 2). A compile that FAILED produced no graph, so its assessment never ran and reporting
  // `running`/`arrived` would tell a reader a lint completed over rows that were rolled back. The
  // guard is narrow on purpose: a route whose KG has no compile phase at all keeps the behaviour it
  // had, because there the step measured what the projection did.
  const failed = compiles.some(
    (compile) => compile.name === COMMIT_COMPILE_DIMENSION && compile.state === "failed",
  );
  if (failed) return await runProjections(runs);
  reportLintRunning(observe);
  const projected = await runProjections(runs);
  reportLintArrived(observe);
  return projected;
}

/**
 * The one fact this module needs about a compile phase: whose it is, and whether it failed.
 *
 * Structural rather than the report type, so the observation module does not learn a caller's
 * bookkeeping, and so a caller that already holds the reports does not have to narrow them.
 */
export interface DimensionCompileOutcome {
  readonly name: DimensionName;
  readonly state: "succeeded" | "failed";
}
