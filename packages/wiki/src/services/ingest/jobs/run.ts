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
import { compileAndReport } from "../../../compiler/index.js";
import { threatOf, type DimensionsPort, type LintDecision, type Threat } from "@repo/foundation";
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
import { describeDimensionMessage, describeDimensionOutcomes } from "../../../dimensions/report.js";
import type { AfterCommitLintOutcome, DimensionName } from "../../../dimensions/types.js";
import { INGEST_DIMENSIONS, ingestSourceWithDimensions } from "../service.js";
import { buildIngestEnv } from "../ingest-env.js";
import { recordJobFailure } from "./failure-log.js";
import { corpusMeasurementOf, measurementOf, mergeCorpusFindings, type ReportedFinding } from "./corpus-report.js";
import type { JobRegistry } from "./registry.js";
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

/** Swallow an observer call's failure; a status bug must not fail the ingest. */
function guarded(work: () => void): void {
  try {
    work();
  } catch {
    // Deliberately swallowed. See the file overview.
  }
}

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
): IngestJobObserver {
  const attempts: AttemptRecord[] = [];

  const ingest: IngestStageReporter = {
    stage(stage) {
      guarded(() => registry.patchIngest(jobId, { status: "running", stage }, clock()));
    },
  };

  const compile: CompileProgressReporter = {
    stage(stage) {
      guarded(() => registry.patchCompile(jobId, { status: "running", stage }, clock()));
    },
    progress(progress) {
      guarded(() => registry.patchCompile(jobId, { progress }, clock()));
    },
    detail(detail) {
      // Passing `undefined` through deletes the field (see `mergeCompile`), which
      // is how a cleared detail becomes genuinely absent instead of empty.
      guarded(() => registry.patchCompile(jobId, { detail: detail ?? undefined }, clock()));
    },
  };

  return {
    ingest,
    compile,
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
      // was added to remove. Omitted rather than set to `undefined` when no classifier ran, so a
      // job that observed nothing keeps NO key.
      ...(lint === undefined ? {} : { lint }),
    },
    now,
  );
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
 * Run the compile half and record its outcome, including the `busy` case.
 *
 * `busy` is not a failure: the compile never started because another mutation holds
 * the lock, so the source IS ingested and only the compile needs a retry. Giving it
 * its own status is what stops a client from re-uploading a source that landed.
 *
 * @returns The error when the compile failed, otherwise `undefined`.
 */
async function runCompileHalf(
  input: RunJobInput,
  now: () => Date,
  env: NodeJS.ProcessEnv,
  dimensions: readonly DimensionOutcome[] | undefined,
): Promise<unknown> {
  const { registry, job, root } = input;
  if (!input.compile) {
    registry.patchCompile(
      job.id,
      { status: "skipped", progress: null, message: "Compile skipped on request." },
      now(),
    );
    return undefined;
  }
  try {
    const result = await compileAndReport(root, {
      jobObserver: jobObserverFor(registry, job.id, now),
      // Same env as the ingest half. Without it the source lands in the requested
      // Stack and its pages land in the bound one, which is the split this route
      // exists to prevent.
      env,
    });
    if (result.busy === true) {
      settleCompile(registry, job.id, "busy", "Another compile holds the lock; retry.", now());
      return undefined;
    }
    settleCompile(registry, job.id, "succeeded", compiledMessageOf(dimensions), now());
    return undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    settleCompile(registry, job.id, "failed", "Compile failed.", now(), message);
    return error;
  }
}

/**
 * Count a run's findings by the threat level `threatOf` answers for each.
 *
 * The ONE reducer both lint readers below go through, and there is one because the alternative is
 * two copies that drift: a refusal counts the verdict's CAUSES and a pass counts the observation's
 * findings, and "what does a count here mean" must have a single answer.
 *
 * An absent `threat` on a finding means "the default for my severity", so reading
 * `LintResult.threat` directly would call every shipped `error` finding threatless.
 *
 * The counts carry ONLY the levels the findings have. A level nothing produced stays absent instead
 * of being written as `0`: `MEDIUM: 0` is read by a client as "no medium finding exists", and a
 * level guaranteed zero is a field that is empty in production. Zero findings answer `{}`, an empty
 * object that is PRESENT -- see `JobLintState.findingsByThreat`.
 *
 * @param findings - The findings the record reports, in the run's own order.
 * @returns One count per level present, and no key at all for a level absent.
 */
function findingsByThreatOf(findings: readonly LintResult[]): Partial<Record<Threat, number>> {
  const counts: Partial<Record<Threat, number>> = {};
  for (const finding of findings) {
    const level = threatOf(finding);
    counts[level] = (counts[level] ?? 0) + 1;
  }
  return counts;
}

/**
 * Group a record's findings by the dimension each one carries, and count the ones carrying none.
 *
 * This only GROUPS, it never infers: the stamp is already on every finding the fold produced —
 * `recordCommit` stamps a dimension's own report with its `name`, `stampClassifierFindings` stamps
 * the classifier's with `CLASSIFIER_DIMENSION` — so a bucket here is the provenance the run itself
 * recorded. A finding with NO stamp is counted in `unstamped` and enters no bucket: redistributing it
 * would invent the provenance the gate needs, and dropping it would lose a finding the run reported.
 *
 * The unstamped branch is defensively tolerant rather than presently reachable. The refusal arm's
 * findings are `verdict.causes`, which `eligibleOf` (`dimensions/blocking-eligibility.ts`) already
 * filtered by a stamped dimension, so a cause is always stamped; the settle arm's report is the
 * coordinator's own stamped report. What would break that is a suppression hook answering with
 * objects it rebuilt from nothing: `reconcileWithReport` (`dimensions/provenance.ts`) keeps such a
 * survivor EXACTLY as the hook returned it, provenance included — no provenance — and it is still
 * reported. Losing it here would be silent, which is what this branch prevents.
 *
 * @param findings - The record's findings, in the run's own order, each stamped or not.
 * @returns One bucket per stamped dimension, in first-seen order, and the unstamped count.
 */
function findingsByDimensionOf(findings: readonly ReportedFinding[]): {
  readonly buckets: ReadonlyMap<DimensionName, readonly ReportedFinding[]>;
  readonly unstampedCount: number;
} {
  const buckets = new Map<DimensionName, ReportedFinding[]>();
  let unstampedCount = 0;
  for (const finding of findings) {
    const dimension = finding.dimension;
    if (dimension === undefined) {
      unstampedCount += 1;
      continue;
    }
    const bucket = buckets.get(dimension);
    if (bucket === undefined) buckets.set(dimension, [finding]);
    else bucket.push(finding);
  }
  return { buckets, unstampedCount };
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
): DimensionLintState {
  const skipped = findings.length === 0 && outcome?.status === "skipped" ? outcome.reason : undefined;
  return {
    findingCount: findings.length,
    findingsByThreat: findingsByThreatOf(findings),
    // UNCONDITIONAL, for every dimension this build writes: a state this build produced never leaves
    // the completeness of its own counts to be inferred from the member's absence, because absence is
    // reserved for the RECORD's age (see `DimensionLintState.measurement`). The skip decision travels
    // WITH the not-measured outcome so the branch can tell "did not run" from "ran and measured" —
    // passing the not-measured outcome alone answered `complete` for a skipped dimension.
    measurement: measurementOf({ skipped, notMeasured }),
    blocked: refused && eligibleOf(findings).length > 0,
    ...(skipped === undefined ? {} : { skippedReason: skipped }),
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
): Readonly<Partial<Record<DimensionName, DimensionLintState>>> {
  const states: Partial<Record<DimensionName, DimensionLintState>> = {};
  for (const outcome of outcomes ?? []) {
    // A bucket carrying findings is emitted FROM those findings even when the report says the
    // dimension was skipped; see `dimensionLintStateOf` for why the stamp outranks the status.
    const bucket = buckets.get(outcome.name) ?? [];
    // The completeness of THIS dimension's counts is stamped by the one function that builds a
    // state, so a state never leaves it to be inferred from a member's absence.
    states[outcome.name] = dimensionLintStateOf(bucket, outcome, refused, notMeasured[outcome.name]);
  }
  for (const [name, findings] of buckets) {
    if (states[name] === undefined) states[name] = dimensionLintStateOf(findings, undefined, refused, notMeasured[name]);
  }
  return states;
}

/**
 * How many findings one dimension's page keeps before the rest are counted instead.
 *
 * 200 rather than 50 because the real job that motivated this field carries 118 findings, and a
 * bound the observed case cannot fit under would clip the panel the field exists for.
 *
 * Why a cap exists at all: `wiki.ingest_job.payload` has no size bound — no TTL, no row cap, no byte
 * cap (`job-store.ts`, `reaper.ts`) — so this cap is the ONLY bound on what a single job can add to
 * that table.
 */
const MAX_FINDINGS_PER_DIMENSION = 200;

/**
 * How threats rank when a page is ordered: `HIGH` first, `LOW` last.
 *
 * A tuple rather than a derived comparison, because the order is a decision about gravity and not
 * about spelling — code-unit order would put `HIGH` after `LOW`.
 */
const THREAT_ORDER: readonly Threat[] = ["HIGH", "MEDIUM", "LOW"];

/**
 * Compare two strings by CODE UNIT, so a page's order is a property of the data, never of a locale.
 *
 * @param left - First string.
 * @param right - Second string.
 * @returns A negative, zero or positive number, as a comparator requires.
 */
const compareText = (left: string, right: string): number =>
  left === right ? 0 : left < right ? -1 : 1;

/**
 * One finding as a job's page carries it: the trimmed shape, with every optional key PRESENT or ABSENT.
 *
 * ## Why the substrate is COPIED and never decomposed
 *
 * `file` is the whole substrate this record carries, and for a graph finding it arrives already packed
 * as `class:subject` by the port (`dimensions/kg/index.ts`, `portFindings`). This function neither
 * parses that string into `subject`/`class` nor invents one from a rule name or an id: a list records
 * what it was handed, and separating the two is the follow-up named in `JobLintFinding`'s doc comment,
 * not a transcription this layer may perform on the way through.
 *
 * `threat` is the one member that is RESOLVED rather than copied: an absent value means "the default
 * for my severity", so a page reading the raw field would call every shipped finding threatless.
 *
 * @param finding - One finding of the record's report.
 * @returns Its trimmed shape, with no key whose value is `undefined`.
 */
function jobLintFindingOf(finding: LintResult): JobLintFinding {
  return {
    rule: finding.rule,
    severity: finding.severity,
    threat: threatOf(finding),
    message: finding.message,
    ...(typeof finding.file === "string" ? { file: finding.file } : {}),
    ...(typeof finding.line === "number" ? { line: finding.line } : {}),
  };
}

/**
 * Order two findings for a page: threat descending, then rule, then file.
 *
 * Every comparison is code unit. A finding carrying no `file` falls to the empty string rather than
 * being treated as unsortable: the two keys before it have already decided, and an empty key keeps
 * the order deterministic instead of leaving it to the input's own sequence.
 *
 * @param left - First finding.
 * @param right - Second finding.
 * @returns A negative, zero or positive number, as a comparator requires.
 */
function compareJobLintFindings(left: JobLintFinding, right: JobLintFinding): number {
  return (
    THREAT_ORDER.indexOf(left.threat) - THREAT_ORDER.indexOf(right.threat) ||
    compareText(left.rule, right.rule) ||
    compareText(left.file ?? "", right.file ?? "")
  );
}

/**
 * One dimension's page: its findings, ordered FIRST and capped second.
 *
 * Ordering and capping are ONE operation and must live together, because a client that sorts a
 * capped list is not showing the fifty most severe — it is showing the first fifty that arrived,
 * then sorted. The cap keeps the head of the ORDERED list, so what it drops is always the least
 * grave of what the dimension found, and `omittedCount` is the exact size of that loss.
 *
 * No assertion lives here and none may be added: a producer that throws on a reporting
 * inconsistency turns a wrong panel into a lost ingest. The reconciliation against
 * `byDimension[d].findingCount` is asserted in the tests and in any client that reads the page, and
 * the completeness of that count — hence of this page — is stated once, on
 * {@link DimensionLintState.measurement}, never here.
 *
 * @param findings - The findings this dimension is stamped on, in the run's own order.
 * @returns The page the job carries for that dimension.
 */
function findingsPageOf(findings: readonly ReportedFinding[]): DimensionFindingsPage {
  const ordered = findings.map(jobLintFindingOf).sort(compareJobLintFindings);
  const kept = ordered.slice(0, MAX_FINDINGS_PER_DIMENSION);
  const omittedCount = ordered.length - kept.length;
  return { findings: kept, truncated: omittedCount > 0, omittedCount };
}

/**
 * The findings pages a record carries, one per dimension that RAN.
 *
 * The report's own order is the iteration order, inherited from {@link byDimensionOf} so this record
 * invents no second order beside it. A dimension carrying `skippedReason` gets NO page at all: an
 * empty page beside a reason would be a present key claiming "nothing was found" where the truth is
 * that nothing looked. A dimension that RAN and found nothing keeps its page, and it is empty
 * because there is nothing to list.
 *
 * @param buckets - The findings grouped by the dimension stamped on them.
 * @param byDimension - The buckets this record already carries, whose presence rules the pages.
 * @returns One page per dimension that ran, and no key for one that did not.
 */
function findingsPagesOf(
  buckets: ReadonlyMap<DimensionName, readonly ReportedFinding[]>,
  byDimension: Readonly<Partial<Record<DimensionName, DimensionLintState>>>,
): Partial<Record<DimensionName, DimensionFindingsPage>> {
  const pages: Partial<Record<DimensionName, DimensionFindingsPage>> = {};
  for (const [name, entry] of Object.entries(byDimension) as [DimensionName, DimensionLintState][]) {
    if (entry.skippedReason === undefined) pages[name] = findingsPageOf(buckets.get(name) ?? []);
  }
  return pages;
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
  corpusLint?: readonly AfterCommitLintOutcome[],
  lintRuns?: readonly LintRun[],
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
  // Handed to the states, because the completeness of a count is a property of the STATE that
  // carries it (S5): the pages beside it are derived from the same stamped set and claim nothing.
  const byDimension = byDimensionOf(buckets, dimensions, blocked, corpusMeasurementOf(corpusLint));
  return {
    verdict: decision,
    findingsByThreat: findingsByThreatOf(stamped),
    findingCount: stamped.length,
    blocked,
    // Emitted whenever this aggregator ran: its presence is what marks a build that writes the field,
    // so it is never omitted as a stand-in for "no dimension reported".
    byDimension,
    // The findings themselves, page by page, ordered and capped by `findingsPageOf`. On the REFUSAL
    // arm this is built from `verdict.causes` (the blocking-eligible subset), so a dimension outside
    // the gate carries an EMPTY page here — empty by construction, not because it found nothing. See
    // `JobLintState.findingsByDimension`.
    findingsByDimension: findingsPagesOf(buckets, byDimension),
    // OMITTED rather than `0` when every finding carries a dimension — see `JobLintState`.
    ...(unstampedCount === 0 ? {} : { unstampedCount }),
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
function lintStateOf(
  error: IngestBlockedByThreat,
  dimensions: readonly DimensionOutcome[],
): JobLintState | undefined {
  const { verdict } = error;
  if (verdict.decision === "proceed") return undefined;
  return lintStateFor(verdict.decision, verdict.causes, true, dimensions, undefined, error.lintRuns);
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
function observedLintStateOf(observation: IngestLintObservation | undefined, dimensions: readonly DimensionOutcome[] | undefined, corpusLint?: readonly AfterCommitLintOutcome[]): JobLintState | undefined {
  if (observation === undefined) return undefined;
  return lintStateFor(observation.decision, observation.findings, false, dimensions, corpusLint, lintRunsOf(observation.lintRuns ?? [], (corpusLint ?? []).map((outcome) => outcome.lintRun)));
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
  try {
    const ingested = await ingestSourceWithDimensions(
      root,
      job.source,
      jobObserverFor(registry, job.id, now),
      env,
      // The Stack travels in `env`, not as an argument: see `buildIngestEnv`.
      {},
      input.dimensionsPort,
      // Omitted entirely when the job carries no classifier, so the default path is exactly the
      // one a caller that says nothing takes. See `RunJobInput.classifyThreats`.
      input.classifyThreats === undefined ? {} : { classifyThreats: input.classifyThreats },
    );
    recordReport(registry, job.id, ingested.dimensions, now);
    // The lint phase a passing run observed rides the settle, exactly as a refusal's does below.
    const observed = observedLintStateOf(ingested.lint, ingested.dimensions, ingested.corpusLint);
    settleIngestFromResult(registry, job.id, ingested.result.writeStatus, observed, now());
    await runCompileHalf(input, now, env, ingested.dimensions);
  } catch (error) {
    // The report is recorded BEFORE the settle, so the durable mirror that persists the next
    // transition already carries it. See `failureReportOf` for which report each failure gets.
    const report = failureReportOf(error, env);
    recordReport(registry, job.id, report, now);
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
