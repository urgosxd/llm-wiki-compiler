/**
 * @file src/services/ingest/jobs/run.ts
 * @description Runs one async ingest job to completion in the background, keeping
 * the job record in step with what the pipeline is actually doing.
 *
 * ## The job is a VIEW of the pipeline, never a second pipeline
 *
 * Every transition recorded here is caused by the real work: the ingest service
 * advancing through its own stages, the coordinator's transaction attempts, the
 * compile's `timeStage` boundaries. This module adds no work of its own and makes
 * no decision the pipeline would otherwise make. That property is what makes the
 * status trustworthy -- a job reported from a parallel model would eventually
 * describe something the pipeline never did.
 *
 * ## An observer must never fail the run it observes
 *
 * The reporter passed into the pipeline is wrapped so that a throwing observer is
 * swallowed. The alternative -- letting a status bug abort an ingest -- would mean
 * the observability feature can destroy the data path it exists to explain. The
 * wrap is why `service.ts` and `coordinator.ts` call their hooks directly: they
 * are the only two places that must not be defensive, and this module is where the
 * one guard lives.
 *
 * ## Why the two dimensions settle independently
 *
 * The ingest and the compile are separate operations with separate failures. When
 * the ingest succeeds and the compile fails, the job records BOTH: the source is on
 * disk and the wiki is stale. Reporting one `failed` would send an operator to
 * retry an upload that already landed.
 */

import { LockBusyError } from "../../../utils/lock.js";
import { type DimensionsPort, type LintDecision } from "@repo/foundation";
import { IngestDimensionFailure } from "../../../dimensions/index.js";
import { eligibleOf } from "../../../dimensions/blocking-eligibility.js";
import { IngestBlockedByThreat } from "../../../dimensions/coordinator.js";
import type { IngestLintObservation } from "../../../dimensions/coordinator.js";
import type { Dimension, DimensionInput } from "../../../dimensions/index.js";
import type { LintResult } from "../../../linter/types.js";
import {
  KNOWN_DIMENSIONS,
  enabledDimensionNames,
} from "../../../dimensions/activation.js";
import type { DimensionNotMeasured, DimensionOutcome, DimensionRunReport } from "../../../dimensions/outcome.js";
import { notMeasuredOf } from "../../../dimensions/compile-phase.js";
import type { DimensionCompileReport } from "../../../dimensions/compile-phase.js";
import { describeDimensionOutcomes } from "../../../dimensions/report.js";
import type {
  AfterCommitContradictionOutcome,
  AfterCommitLintOutcome,
  DimensionName,
} from "../../../dimensions/types.js";
import { INGEST_DIMENSIONS, ingestSourceWithDimensions } from "../service.js";
import type { IngestRunOptions } from "../service.js";
import { buildIngestEnv } from "../ingest-env.js";
import { recordJobFailure } from "./failure-log.js";
import { corpusMeasurementOf, measurementOf, mergeCorpusFindings, type ReportedFinding } from "./corpus-report.js";
import { contradictionsStateOf, findingsByDimensionOf, findingsByThreatOf, findingsPagesOf } from "./lint-findings.js";
import type { JobRegistry } from "./registry.js";
import { dimensionCompileReporter } from "./dimension-compile.js";
import { dimensionLintReporter, type LintSteps } from "./dimension-lint.js";
import { compileReporterFor, guarded } from "./compile-observer.js";
import { lintWikiAfterCompile, runCompileHalf } from "./compile-half.js";
import { lintRunsOf } from "./types.js";
import type {
  AttemptRecord,
  CompileProgressReporter,
  DimensionFindingsPage,
  DimensionLintState,
  IngestJob,
  IngestJobObserver,
  IngestStageReporter,
  JobLintFinding,
  JobLintState,
  JobLintSteps,
  LintRun,
} from "./types.js";

/** What one async run needs: the project, the registry, and the job identity. */
export interface RunJobInput {
  readonly root: string;
  readonly registry: JobRegistry;
  readonly job: IngestJob;
  /** Whether to compile after ingesting. Mirrors the synchronous endpoint's flag. */
  readonly compile: boolean;
  /**
   * Stack this job writes into, when it is not the one the process was started with.
   *
   * A job runs in the background, AFTER the HTTP response is answered, so the Stack
   * cannot be read from the request any more. It has to travel on the job: without it
   * every async ingest lands in whichever Stack the host booted with, and the caller
   * reads back an empty Stack with no error to explain it.
   */
  readonly stackId?: string;
  /**
   * The configured dimensions, injected by the caller that owns the join.
   *
   * Forwarded, never resolved here: a background job runs after the HTTP response
   * that created it, so the dimensions have to travel ON the job exactly as the
   * Stack does. Absent means the ingest service resolves them internally, which is
   * what lets a job be run directly in a test; the api route that MINTS a job
   * requires a port before it creates one.
   */
  readonly dimensionsPort?: DimensionsPort<Dimension>;
  /**
   * Classify this run's findings, forwarded to the coordinator unchanged.
   *
   * The same seam the synchronous entry points expose through `IngestRunOptions`, travelling ON
   * the job for the same reason the Stack and the port do: a background job runs after the HTTP
   * response that created it, so whatever decided its findings has to be carried to where the job
   * runs. ABSENT now means the ingest service's OWN default -- the wiki dimension's document
   * classifier -- because that service supplies it whenever a caller says nothing, so the absent
   * branch is the ordinary production path rather than the `?? []` the coordinator falls back to.
   *
   * It is here rather than only on the service because a job's lint phase is otherwise impossible
   * to observe: without a classifier no verdict can exist, and without a verdict the job has no lint
   * state to carry. That is precisely what the MEDIUM pin and the refusal pin in
   * `test/services/ingest-job-dimensions.test.ts` drive through this field.
   */
  readonly classifyThreats?: (input: DimensionInput) => readonly LintResult[];
}

/**
 * The dimension whose compile phase is the compiler's own `timeStage` walk.
 *
 * `compile.stage` is emitted by `src/compiler/index.ts` and by nothing else, so a stage reported on
 * that channel IS this dimension's step — which is why one constant names it instead of every call
 * site repeating the literal.
 */
const COMPILER_DIMENSION: DimensionName = "wiki";

/**
 * Build the reporter bundle that writes observed progress into `job`'s record.
 *
 * @param registry - Store the job lives in.
 * @param jobId - Identity of the job being reported.
 * @param clock - ISO-8601 clock, injected so a test can pin timestamps.
 * @returns Reporters for the ingest pipeline and the compile.
 */
function jobObserverFor(
  registry: JobRegistry,
  jobId: string,
  clock: () => Date,
): IngestJobObserver & { readonly lintSteps: () => LintSteps } {
  const attempts: AttemptRecord[] = [];
  // Each dimension's OWN compile, accumulated by the reporter and written whole on every change; see
  // `dimension-compile.ts` for why the map travels whole and why the registry merges it by key.
  const dimensionCompile = dimensionCompileReporter((dimensions) =>
    guarded(() => registry.patchCompile(jobId, { dimensions }, clock())));
  // The lint step, published as the steps-only member: NO counts, no verdict, nothing a panel could
  // read as a measurement. The findings arrive once, at the settle (S1.a).
  const { reporter: dimensionLint, steps: lintSteps } = dimensionLintReporter((steps) =>
    guarded(() => registry.patchIngest(jobId, { lint: { steps } }, clock())));

  const ingest: IngestStageReporter = {
    stage(stage) {
      guarded(() => registry.patchIngest(jobId, { status: "running", stage }, clock()));
    },
  };

  const compile: CompileProgressReporter = compileReporterFor(registry, jobId, clock, (stage) => {
    // The same instant, on the per-dimension entry: the compiler's walk IS the wiki's compile, and a
    // reader of the dimension's own state must see the step it is in, not only the half's.
    dimensionCompile.stage(COMPILER_DIMENSION, stage);
  });

  return {
    ingest,
    compile,
    dimensionCompile,
    dimensionLint,
    // The settle's own reader: the steps it writes are the LAST ones this reporter saw, so the
    // settled record still says which dimensions linted and which never did.
    lintSteps,
    attempts: {
      attemptStarted(attempt, at) {
        guarded(() => {
          attempts.push({ attempt, startedAt: at });
          registry.patchAttempts(jobId, [...attempts], clock());
        });
      },
      attemptSettled(attempt, at, errorMessage) {
        guarded(() => {
          const index = attempts.findIndex((entry) => entry.attempt === attempt);
          if (index === -1) return;
          const settled: AttemptRecord = errorMessage === undefined
            ? { ...attempts[index], endedAt: at }
            : { ...attempts[index], endedAt: at, error: errorMessage };
          attempts[index] = settled;
          registry.patchAttempts(jobId, [...attempts], clock());
        });
      },
    },
  };
}

/**
 * Settle the ingest dimension from the result the service returned.
 *
 * `unchanged` is its own terminal state rather than `succeeded`: a re-ingest of
 * identical content wrote nothing, and a UI that showed "succeeded" would claim a
 * write that never happened.
 */
function settleIngestFromResult(
  registry: JobRegistry,
  jobId: string,
  writeStatus: string | undefined,
  lint: JobLintState | undefined,
  steps: LintSteps,
  now: Date,
): void {
  const unchanged = writeStatus === "unchanged";
  registry.patchIngest(
    jobId,
    {
      status: unchanged ? "unchanged" : "succeeded",
      endedAt: now.toISOString(),
      message: unchanged ? "Content unchanged; nothing was written." : "Source ingested.",
      // The lint phase rides the SAME transition as the status it explains, exactly as the refusal
      // path does: a job that settled without saying what lint decided is the silence this field
      // was added to remove. The STEPS travel with it, so the settled record still answers "which
      // dimensions linted" after the run is over; a run that observed nothing and linted nowhere
      // keeps NO key at all.
      ...settledLintOf(lint, steps),
    },
    now,
  );
}

/**
 * The lint member a settled job carries: the observation, and the steps beside it.
 *
 * The two are ONE member because a reader asks one question ("what did lint do on this run") and gets
 * one answer. Absent when the run neither observed anything nor linted anywhere: an empty record
 * would claim a phase that never existed.
 *
 * @param lint - The observation the fold produced, or `undefined` when nothing classified.
 * @param steps - The last step each dimension's lint reached.
 * @returns The member to spread into the settle patch, or an empty object to keep the key off.
 */
function settledLintOf(
  lint: JobLintState | undefined,
  steps: LintSteps,
): { readonly lint?: JobLintSteps | JobLintState } {
  const linted = Object.keys(steps).length > 0;
  if (lint === undefined) return linted ? { lint: { steps } } : {};
  return { lint: { ...lint, steps } };
}

/**
 * Record the report on the job, when there is one to record.
 *
 * Called BEFORE the settle that follows it, so the durable mirror -- which persists the
 * snapshot on the next transition -- writes a row that already carries the report. An
 * ABSENT report is not an empty one: the file-authority mode performed no dimension
 * commit, so it leaves the key off rather than inventing a reason per dimension.
 *
 * `undefined` is now the file-authority case ONLY. Every failure path records a report --
 * `failed` per dimension after a rollback, `not-attempted` per dimension when the run died
 * before the dimensions -- because a settling path that named no dimension is exactly the
 * silence that hid the original defect.
 *
 * @param registry - Store the job lives in.
 * @param jobId - Identity of the job being reported.
 * @param dimensions - The report, when the run produced one.
 * @param now - Clock, injected so a test can pin timestamps.
 */
function recordReport(
  registry: JobRegistry,
  jobId: string,
  dimensions: readonly DimensionOutcome[] | undefined,
  now: () => Date,
): void {
  if (dimensions === undefined) return;
  registry.patchDimensions(jobId, dimensions, now());
}

/**
 * The report of an ingest whose transaction ROLLED BACK.
 *
 * Every dimension the coordinator touched is reported `failed`, because after the rollback
 * none of their work exists. The naive mapping is the trap this exists to avoid:
 *
 *   - a `committed` run recorded before the rollback would map to `succeeded`, claiming
 *     work the transaction removed;
 *   - and it must never map to `declined`, whose clause reads "no changes" about work that
 *     was performed and then discarded.
 *
 * `enabled` is taken from the runs themselves because a failed run is the only evidence
 * left of which dimensions were resolved: a dimension the resolution never built has no run
 * record, and saying `disabled` about it without evidence would be a guess.
 *
 * @param error - The failure, carrying the per-run state the coordinator recorded.
 * @returns One `failed` outcome per dimension that was touched.
 */
function failedReportOf(error: IngestDimensionFailure): readonly DimensionOutcome[] {
  // @cite-anchor: failed-report-of
  const runs: DimensionRunReport[] = error.dimensionRuns.map((run) => ({
    name: run.name,
    state: "failed",
    error: run.error ?? error.message,
  }));
  return describeDimensionOutcomes({
    route: INGEST_DIMENSIONS,
    enabled: runs.map((run) => run.name),
    runs,
  });
}

/**
 * The report of a run that failed BEFORE any dimension was resolved.
 *
 * The failure is upstream of the dimension work -- an unreadable source, lock contention --
 * so nothing can be said about any dimension beyond that fact. Every composed and enabled
 * dimension is therefore reported `not-attempted`, which is NOT one of the reasons that
 * describe a dimension the run resolved: `not-in-route` and `disabled` would blame the route
 * or the switch, and `declined` would claim it ran and found nothing to write.
 *
 * Route and switch are the CONFIGURED answers here, because no run record survived to say
 * otherwise: `INGEST_DIMENSIONS` is the route the async ingest composes, and
 * {@link enabledDimensionNames} is the same pure environment parse every other reader uses.
 * No database, no resolver, no Stack lookup -- this runs in a `catch`, after the work that
 * would have opened a connection has already failed.
 *
 * @param env - The environment this job ran under.
 * @returns One `not-attempted` entry per composed and enabled known dimension.
 */
function notAttemptedReportOf(env: NodeJS.ProcessEnv): readonly DimensionOutcome[] {
  return describeDimensionOutcomes({
    route: INGEST_DIMENSIONS,
    enabled: enabledNamesOf(env),
    runs: [],
    attempted: false,
  });
}

/**
 * The dimensions the switch enables, with a refusal that must not swallow the settle.
 *
 * `enabledDimensionNames` is a pure parse of one environment variable, so a file-backed stack
 * cannot make it throw. A MALFORMED value can: it refuses an unknown name with
 * `DimensionActivationError`, in the same words `resolveDimensions` raises. That refusal is
 * itself the failure this report is about, and letting it escape here would leave the job
 * `running` forever -- a reporting bug destroying the status it exists to explain. So the
 * report falls back to "every known dimension counts as enabled" and labels them
 * `not-attempted`: the truthful statement, since nothing was reached.
 *
 * @param env - The environment this job ran under.
 * @returns The enabled names, or every known name when the switch cannot be parsed.
 */
function enabledNamesOf(env: NodeJS.ProcessEnv): readonly DimensionName[] {
  try {
    return enabledDimensionNames(env);
  } catch {
    return [...KNOWN_DIMENSIONS];
  }
}

/**
 * The report of a run that is settling FAILED, whichever kind of failure it was.
 *
 * A rolled-back transaction already knows what each dimension did, so it reports each of them
 * `failed`. Any OTHER error died upstream of the dimensions, and a report is still required:
 * silence there is the defect that made an operator unable to tell an excluded dimension from
 * one that never ran. Both arms name every known dimension, which is the property that matters.
 *
 * @param error - What the run threw.
 * @param env - The environment this job ran under.
 * @returns One outcome per known dimension.
 */
function failureReportOf(error: unknown, env: NodeJS.ProcessEnv): readonly DimensionOutcome[] {
  return error instanceof IngestDimensionFailure
    ? failedReportOf(error)
    : notAttemptedReportOf(env);
}

/**
 * One dimension's lint state, from the findings it contributed and the entry its report settled with.
 *
 * ## A STAMPED FINDING OUTRANKS THE SKIP STATUS, and that precedence is the whole point
 *
 * A finding carries its origin because the run that produced it stamped it, so a finding stamped
 * `wiki` is EVIDENCE that the wiki contributed, whatever the report says happened to the wiki
 * dimension itself. The two facts answer different questions — the stamp says WHERE a finding came
 * from, the report says WHETHER that dimension ran — and the stamp wins, because the alternative is
 * the lie this payload exists to prevent: a zero entry carrying `skippedReason: "disabled"` while
 * the aggregate beside it counts a finding the same dimension produced. That shape DROPS a finding
 * (breaking `Σ byDimension[*] + unstampedCount === findingCount`) and it is reachable exactly as
 * `LLMWIKI_DIMENSIONS=kg` with a supplied classifier is: the switch excludes the wiki dimension, and
 * the classifier's findings are still wiki-origin. Moving such a finding to `unstampedCount` instead
 * would be no better — it would discard the provenance the field exists to carry.
 *
 * So `skippedReason` is attached ONLY to a bucket with NO findings whose own report says it was
 * skipped, which is what keeps its documented meaning: a reason means "it did not run", and a
 * dimension that did not run cannot have produced a finding. A bucket with no findings and no skip
 * status keeps zero counts and NO reason — "ran and found nothing" — and those two are the claims
 * this record exists to keep apart.
 *
 * ## `blocked` is derived and is not a per-dimension verdict
 *
 * Two facts make it, and neither hardcodes a dimension name: `eligibleOf` is the one rule for which
 * provenance may form a blocking verdict at all, so a dimension it does not carry answers `false` for
 * the reason {@link DimensionLintState.blocked} documents — "not in the gate", never "it passed";
 * and the run's own `refused` flag, because a dimension that MAY block only did block when the record
 * beside it says the run was refused. Only a gate-participating dimension can reach `true`.
 *
 * @param findings - The findings this dimension is stamped on.
 * @param outcome - The dimension's own report entry, or `undefined` for a dimension it does not name.
 * @param refused - Whether the record beside this entry blocked the run.
 * @param notMeasured - Why this dimension's corpus lint could not complete, absent when it did.
 * @returns The entry the job carries for that dimension.
 */
function dimensionLintStateOf(
  findings: readonly ReportedFinding[],
  outcome: DimensionOutcome | undefined,
  refused: boolean,
  notMeasured?: DimensionNotMeasured,
  contradictions?: AfterCommitContradictionOutcome,
): DimensionLintState {
  const skipped = findings.length === 0 && outcome?.status === "skipped" ? outcome.reason : undefined;
  // The counts and the untiered total come out of ONE pass over ONE list, so
  // `Σ findingsByThreat + untieredCount === findingCount` holds here by construction rather than by
  // two reducers agreeing — see `DimensionLintState.untieredCount`.
  const { counts, untieredCount } = findingsByThreatOf(findings);
  return {
    findingCount: findings.length,
    findingsByThreat: counts,
    untieredCount,
    // UNCONDITIONAL, for every dimension this build writes: a state this build produced never leaves
    // the completeness of its own counts to be inferred from the member's absence, because absence is
    // reserved for the RECORD's age (see `DimensionLintState.measurement`). The skip decision travels
    // WITH the not-measured outcome so the branch can tell "did not run" from "ran and measured" —
    // passing the not-measured outcome alone answered `complete` for a skipped dimension.
    measurement: measurementOf({ skipped, notMeasured }),
    blocked: refused && eligibleOf(findings).length > 0,
    ...(skipped === undefined ? {} : { skippedReason: skipped }),
    // BESIDE the counts and never inside them: a judged contradiction is a disjoint set from the
    // deterministic findings without one, so counting it here would move `findingCount` and the
    // reconciliation that number owes. ABSENT means UNKNOWN (no assessment ran, or the record
    // predates the member) and never "consistent" -- a present state whose `status` is `evaluated`
    // with empty lists is how this build says the graph was judged and nothing was found, and a
    // `failed` status is how it says nobody judged it at all.
    ...(contradictions === undefined ? {} : { contradictions: contradictionsStateOf(contradictions) }),
  };
}

/**
 * The per-dimension lint states one record carries, keyed by dimension.
 *
 * The report's OWN order is the iteration order, because the report already states one entry per
 * known dimension in canonical order (`describeDimensionOutcomes`), and the record must not invent a
 * second order beside it. A stamped dimension the report does not name is still accounted for rather
 * than dropped — an entry with no report behind it is honest about having produced findings, whereas
 * a lost bucket would break the reconciliation invariant.
 *
 * @param buckets - The findings grouped by the dimension stamped on them.
 * @param outcomes - The dimension report that settled beside this record, absent when none exists.
 * @param refused - Whether the record blocked the run.
 * @param notMeasured - Why each dimension's corpus lint could not complete, keyed by dimension.
 * @returns One entry per dimension the report names, plus any dimension only the findings name.
 */
function byDimensionOf(
  buckets: ReadonlyMap<DimensionName, readonly ReportedFinding[]>,
  outcomes: readonly DimensionOutcome[] | undefined,
  refused: boolean,
  notMeasured: Readonly<Partial<Record<DimensionName, DimensionNotMeasured>>>,
  contradictions: readonly AfterCommitContradictionOutcome[] | undefined,
): Readonly<Partial<Record<DimensionName, DimensionLintState>>> {
  // Keyed by the dimension the assessment STAMPED itself with, never by position: the list carries
  // one report per run and a reader must not infer whose judgement it is. An ABSENT list yields an
  // empty map and nothing else — this map is a lookup, not a claim.
  const assessed = new Map((contradictions ?? []).map((outcome) => [outcome.dimension, outcome]));
  const states: Partial<Record<DimensionName, DimensionLintState>> = {};
  for (const outcome of outcomes ?? []) {
    // A bucket carrying findings is emitted FROM those findings even when the report says the
    // dimension was skipped; see `dimensionLintStateOf` for why the stamp outranks the status.
    const bucket = buckets.get(outcome.name) ?? [];
    // The completeness of THIS dimension's counts is stamped by the one function that builds a
    // state, so a state never leaves it to be inferred from a member's absence.
    states[outcome.name] = dimensionLintStateOf(
      bucket,
      outcome,
      refused,
      notMeasured[outcome.name],
      assessed.get(outcome.name),
    );
  }
  for (const [name, findings] of buckets) {
    if (states[name] === undefined) {
      states[name] = dimensionLintStateOf(
        findings,
        undefined,
        refused,
        notMeasured[name],
        assessed.get(name),
      );
    }
  }
  // A dimension that ASSESSED but is named by neither the report nor a bucket still gets an entry:
  // the judgement is evidence that it ran, and dropping it would publish a record whose own panel
  // cannot show a finding the run produced.
  for (const [name, outcome] of assessed) {
    if (states[name] === undefined) {
      states[name] = dimensionLintStateOf([], undefined, refused, undefined, outcome);
    }
  }
  return states;
}

/**
 * One lint record, from the decision a gate acted on and the findings it acted on.
 *
 * The aggregate members keep the meaning they already had (S4): the same reducer, the same total, the
 * same `blocked`. `byDimension` and `unstampedCount` are ADDED beside them, so the reconciliation
 * `Σ byDimension[*].findingCount + (unstampedCount ?? 0) === findingCount` holds per threat bucket
 * too — every finding the aggregate counts is in exactly one bucket or in the unstamped count.
 * `findingsByDimension` is added last: the findings themselves, ordered and capped, page per
 * dimension, reconciled against those same buckets and never asserted here.
 *
 * @param decision - The verdict's own decision.
 * @param findings - The findings that decision was computed from.
 * @param blocked - Whether that decision refused the run.
 * @param dimensions - The dimension report that settled beside this record, absent when none exists.
 * @returns The record the job carries.
 */
function lintStateFor(
  decision: LintDecision,
  findings: readonly LintResult[],
  blocked: boolean,
  dimensions: readonly DimensionOutcome[] | undefined,
  corpusLint: readonly AfterCommitLintOutcome[] | undefined,
  lintRuns: readonly LintRun[] | undefined,
  // REQUIRED, never defaulted to `[]`: a default ANSWERS a question the caller never answered — "a
  // KG assessment ran and found nothing" — where nothing could have assessed anything. Absence is
  // the only honest spelling of UNKNOWN, so the COMPILER asks every caller which one it means.
  contradictions: readonly AfterCommitContradictionOutcome[] | undefined,
  // Why each dimension's own lint could not complete, keyed by dimension. A compile that FAILED
  // produced no output to lint, so the state must say `not-measured` rather than draw the zero an
  // empty bucket would draw (`odd/tasks/kg-compile-phase.md` S5 class 2).
  notMeasured: Readonly<Partial<Record<DimensionName, DimensionNotMeasured>>> = {},
): JobLintState {
  // The one place this aggregator has to see a provenance `LintResult` does not declare. The fold
  // stamped it before the record was built, and `StampedFinding` is the shape that says so while
  // tolerating its ABSENCE, so no signature outside this module changes. BOTH production callers
  // satisfy it, and each by construction rather than by hope: a passing run passes
  // `IngestLintObservation.findings`, which is typed `readonly LintResult[]` but is the fold's own
  // output, every element a `DimensionFinding` stamped by `recordCommit` or by
  // `stampClassifierFindings`; a refusal passes `IngestBlockedByThreat.verdict.causes`, the
  // population `lintVerdict` computed over `eligibleOf`, which answers `false` for an unstamped
  // finding (`dimensions/blocking-eligibility.ts:73-76`, applied at `:87-88`). The declared parameter
  // stays `readonly LintResult[]` because `LintResult` declares no `dimension`, and widening it would
  // make every producer of a lint result state a provenance it may not have.
  const stamped = mergeCorpusFindings(findings as readonly ReportedFinding[], corpusLint);
  const { buckets, unstampedCount } = findingsByDimensionOf(stamped);
  // ONE pass yields both the map and the untiered total, so the aggregate satisfies the same
  // reconciliation its per-dimension states do: `Σ findingsByThreat + untieredCount === findingCount`.
  const { counts, untieredCount } = findingsByThreatOf(stamped);
  // Handed to the states, because the completeness of a count is a property of the STATE that
  // carries it (S5): the pages beside it are derived from the same stamped set and claim nothing.
  const byDimension = byDimensionOf(
    buckets,
    dimensions,
    blocked,
    { ...corpusMeasurementOf(corpusLint), ...notMeasured },
    contradictions,
  );
  return {
    verdict: decision,
    findingsByThreat: counts,
    findingCount: stamped.length,
    untieredCount,
    blocked,
    // Emitted whenever this aggregator ran: its presence is what marks a build that writes the field,
    // so it is never omitted as a stand-in for "no dimension reported".
    byDimension,
    // The findings themselves, page by page, ordered and capped by `findingsPagesOf`. On the REFUSAL
    // arm this is built from `verdict.causes` (the blocking-eligible subset), so a dimension outside
    // the gate carries an EMPTY page here — empty by construction, not because it found nothing. See
    // `JobLintState.findingsByDimension`.
    findingsByDimension: findingsPagesOf(buckets, byDimension),
    // ALWAYS EMITTED, `0` included: the count is measured over this run's own findings, so a zero
    // here is a measurement and never a claim nobody made. Absence therefore means one thing only —
    // a row written before the member existed — and never a measured zero. See
    // `JobLintState.unstampedCount`.
    unstampedCount,
    // The ledger, when the run had one to carry: absent only on a route where no site wrote a row.
    ...(lintRuns === undefined ? {} : { lintRuns }),
  };
}

/**
 * The lint phase a refusal names, as the job carries it.
 *
 * The verdict is read off the CAUGHT error, whose `verdict` is a public member, and its causes are
 * counted through {@link findingsByThreatOf} -- the same reducer the passing path uses, so the two
 * paths cannot report one run's findings in two shapes.
 *
 * A `proceed` verdict is answered `undefined` rather than recorded. The type admits it (the escape
 * hatch is the class's, not this module's) but a run that THREW reached no pass, and recording one
 * would be the fabricated lint state {@link JobLintState} exists to prevent.
 *
 * @param error - The caught refusal.
 * @param dimensions - The dimension report the refusal settled with, which names the dimensions that
 *   ran and the ones it never reached.
 * @returns What the job records, or `undefined` when the verdict refused nothing.
 */
function lintStateOf(error: IngestBlockedByThreat, dimensions: readonly DimensionOutcome[]): JobLintState | undefined {
  const { verdict } = error;
  if (verdict.decision === "proceed") return undefined;
  // `undefined` on purpose: a refusal is thrown before the post-commit projections run
  // (`coordinator.ts:1069-1093` against `:1256-1262`), so the record leaves the member OUT.
  return lintStateFor(verdict.decision, verdict.causes, true, dimensions, undefined, error.lintRuns, undefined);
}

/**
 * The lint phase a PASSING run observed, as the job carries it.
 *
 * `undefined` when the service reports no observation, and that omission is the information: no
 * classifier ran, so there is no phase to record. It must NOT collapse into an empty record, which
 * is why the caller omits the key instead of writing `{}` with a `proceed` verdict -- "lint did not
 * run" and "lint ran and found nothing" are the two facts this field exists to keep apart.
 *
 * @param observation - What the ingest service carried out, absent when no classifier ran.
 * @param dimensions - The dimension report that settled beside it, absent when none exists.
 * @returns What the job records, or `undefined` when lint did not run.
 */
function observedLintStateOf(
  observation: IngestLintObservation | undefined,
  dimensions: readonly DimensionOutcome[] | undefined,
  corpusLint?: readonly AfterCommitLintOutcome[],
  contradictions?: readonly AfterCommitContradictionOutcome[],
  compiles?: readonly DimensionCompileReport[],
): JobLintState | undefined {
  if (observation === undefined) return undefined;
  return lintStateFor(
    observation.decision,
    // THE COMPILE'S FINDINGS JOIN THE ONE SETTLE (`odd/tasks/kg-compile-phase.md` S10): the KG's lint
    // runs in its compile phase now, so its report travels on the compile report rather than on the
    // ingest's observation -- dropping it here would publish a record that measured the graph and
    // then said nothing about what it found.
    [...observation.findings, ...(compiles ?? []).flatMap((compile) => compile.findings ?? [])],
    false,
    dimensions,
    corpusLint,
    lintRunsOf(observation.lintRuns ?? [], (corpusLint ?? []).map((outcome) => outcome.lintRun)),
    // Absent stays absent: `?? []` stated the same fabricated judgement on the pass arm.
    contradictions, notMeasuredOf(compiles),
  );
}


/**
 * The run options one job carries into the ingest service.
 *
 * Both members are spread only when present, so a job that says nothing takes the service's
 * default path exactly as before: no contract named keeps today's extraction, and no classifier
 * leaves the wiki dimension as the single producer of the document's lint.
 *
 * The contract is read from the RECORD, not from a run argument: the snapshot a client polls and
 * the contract the run obeys are then one value, and a job stored before this field existed reads
 * back without one and runs the default.
 *
 * @param job - The job being run, whose snapshot carries the effective contract.
 * @param input - The run input, which may carry a classifier the caller supplied.
 * @returns The options `ingestSourceWithDimensions` takes.
 */
function runOptionsOf(job: IngestJob, input: RunJobInput): IngestRunOptions {
  return {
    ...(job.ontologyContract === undefined ? {} : { ontologyContract: job.ontologyContract }),
    ...(input.classifyThreats === undefined ? {} : { classifyThreats: input.classifyThreats }),
  };
}

/**
 * Run one job end to end, updating its record as it goes.
 *
 * Resolves rather than rejecting: this runs detached from the HTTP response that
 * created it, so there is no caller to reject to. Every failure is recorded on the
 * job and, when the job ends failed, in the durable failure log.
 *
 * @param input - Project root, registry, job identity, and whether to compile.
 */
export async function runIngestJob(input: RunJobInput): Promise<void> {
  await runIngestJobUnder(input);
}

/**
 * The job body.
 *
 * The Stack travels as an ENVIRONMENT computed from the job, never assigned into
 * `process.env`: the async route answers 202 before this runs, so a mutation here would
 * escape into whatever else the process is doing -- including another job.
 *
 * @param input - The job to run.
 */
async function runIngestJobUnder(input: RunJobInput): Promise<void> {
  const { registry, job, root } = input;
  const env = buildIngestEnv(input.stackId);
  const now = () => new Date();
  const observer = jobObserverFor(registry, job.id, now);
  try {
    const ingested = await ingestSourceWithDimensions(
      root,
      job.source,
      observer,
      env,
      // The Stack travels in `env`, not as an argument: see `buildIngestEnv`.
      {},
      input.dimensionsPort,
      runOptionsOf(job, input),
    );
    await settleAfterSequence({ input, registry, root, env, ingested, observer, now });
  } catch (error) {
    // The report is recorded BEFORE the settle, so the durable mirror that persists the next
    // transition already carries it. See `failureReportOf` for which report each failure gets.
    const report = failureReportOf(error, env);
    recordReport(registry, job.id, report, now);
    // NO STEP IS LEFT PENDING ON A SETTLED RECORD. The report already says what happened to each
    // dimension, so the steps are closed FROM it rather than guessed: a dimension whose own compile
    // failed says `compile-failed`, and one that never ran says `dimension-skipped`.
    finishStepsFromReport(observer, report, now);
    // Lock contention is the caller's retry signal, not a failure of the source:
    // nothing was written, so `failed` with the reason is the honest record.
    const busy = error instanceof LockBusyError;
    // The REFUSAL half of the lint phase; a settled run carries the same record from
    // `observedLintStateOf`. It rides this transition because a job that is `failed` and does not
    // yet say why lint was involved is a state no reader should be able to observe.
    const lint = error instanceof IngestBlockedByThreat ? lintStateOf(error, report) : undefined;
    registry.patchIngest(
      job.id,
      {
        status: "failed",
        endedAt: now().toISOString(),
        error: busy
          ? "Another mutation holds the project lock; retry."
          : error instanceof Error ? error.message : String(error),
        ...(lint === undefined ? {} : { lint }),
      },
      now(),
    );
    settleCompileWithoutIngest(registry, job.id, busy, now);
  }
  await recordIfFailed(root, registry, job.id);
}

/**
 * Close every lint step a failed run left open, from the report that says what each dimension did.
 *
 * A settled record with a `pendiente` step would claim work still in flight on a job that is over —
 * the precise confusion `S2` forbids. The reason travels with the step because the two blame
 * different things: `compile-failed` is a dimension that tried and could not, `dimension-skipped` is
 * one that never took part.
 *
 * @param observer - The run's observer.
 * @param report - The per-dimension report the failure produced.
 * @param now - The run's clock.
 */
function finishStepsFromReport(
  observer: IngestJobObserver,
  report: readonly DimensionOutcome[],
  now: () => Date,
): void {
  for (const outcome of report) {
    if (outcome.status === "succeeded") continue;
    const at = now().toISOString();
    if (outcome.status === "failed") {
      observer.dimensionLint.skipped(outcome.name, "compile-failed", at, outcome.error);
    } else {
      observer.dimensionLint.skipped(outcome.name, "dimension-skipped", at, outcome.reason);
    }
  }
}

/**
 * The tail of a successful run: each dimension's compile→lint sequence, then ONE settle.
 *
 * ## The order is the feature
 *
 * The compile runs, the dimension that owns the compile's output lints it, and only then does the job
 * settle — once. `ingest.status` therefore stays non-terminal until every dimension's sequence is
 * over (`S1.a`), and nothing after this writes findings to the record: a post-settle update was
 * removed by name, not by accident.
 *
 * @param run - The run in progress, the record its writes go to, and the clock they are stamped with.
 * @returns Nothing; the settle is the last write.
 */
async function settleAfterSequence(run: {
  readonly input: RunJobInput;
  readonly registry: JobRegistry;
  readonly root: string;
  readonly env: NodeJS.ProcessEnv;
  readonly ingested: Awaited<ReturnType<typeof ingestSourceWithDimensions>>;
  readonly observer: IngestJobObserver & { readonly lintSteps: () => LintSteps };
  readonly now: () => Date;
}): Promise<void> {
  const { input, registry, root, env, ingested, observer, now } = run;
  recordReport(registry, input.job.id, ingested.dimensions, now);
  const compiled = await runCompileHalf(
    { registry, job: input.job, root, compile: input.compile }, now, env, ingested.dimensions, observer,
    ingested.dimensionCompiles,
  );
  // THE WIKI'S OWN LINT, after its compile: this is the placement the whole change turns on.
  const wikiLint = await lintWikiAfterCompile(observer, root, env, compiled, ingested.dimensions, now);
  const observed = observedLintStateOf(
    ingested.lint,
    ingested.dimensions,
    [...(ingested.corpusLint ?? []), ...(wikiLint === undefined ? [] : [wikiLint])],
    ingested.contradictions,
    ingested.dimensionCompiles,
  );
  settleIngestFromResult(
    registry, input.job.id, ingested.result.writeStatus, observed, observer.lintSteps(), now(),
  );
}

/**
 * Settle the compile half when the ingest never produced anything to compile.
 *
 * ## Why leaving it `queued` is a defect, not a neutral default
 *
 * The compile starts only after a successful ingest, so an ingest that throws means
 * no compile will ever run. Leaving it at `queued` is a claim that work is pending,
 * and nothing will ever advance it. Two consequences, both measured:
 *
 *   - A client polling the job sees `compile: queued` with a FROZEN `updatedAt`
 *     forever. A UI reasonably renders a moving "working" indicator for that — the
 *     one thing a status endpoint must never cause — for a job that is dead.
 *   - `isSettled` in `registry.ts` requires the compile to be terminal, so the job
 *     can never be evicted from the registry either. An ingest-failed job would pin
 *     a slot against the retention bound for the life of the process.
 *
 * `skipped` is the honest terminal state: it never ran, and it never will. It is NOT
 * `failed`, because the compile did not fail — the distinction is what tells a user
 * whether to wait or to act. Lock contention is reported as `busy` instead, matching
 * how a compile that could not start for the same reason is already recorded.
 *
 * @param registry - The registry the job lives in.
 * @param jobId - The job whose ingest failed.
 * @param busy - True when the failure was lock contention rather than the source.
 * @param now - Clock, so the settled timestamp matches the ingest's.
 */
function settleCompileWithoutIngest(
  registry: JobRegistry,
  jobId: string,
  busy: boolean,
  now: () => Date,
): void {
  const message = busy
    ? "Compile did not start: another mutation held the project lock."
    : "Compile never started: the ingest failed, so there was nothing to compile.";
  registry.patchCompile(
    jobId,
    { status: busy ? "busy" : "skipped", progress: null, message },
    now(),
  );
}

/** Append the durable failure record when the settled job ended failed. */
async function recordIfFailed(root: string, registry: JobRegistry, jobId: string): Promise<void> {
  const settled = registry.get(jobId);
  if (settled === undefined) return;
  const failed = settled.ingest.status === "failed" || settled.compile.status === "failed";
  if (!failed) return;
  await recordJobFailure(root, settled);
}
