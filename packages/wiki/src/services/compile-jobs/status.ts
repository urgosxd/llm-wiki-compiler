/**
 * @file src/services/compile-jobs/status.ts
 * @description Why a compile job is where it is, and when it counts as stalled.
 *
 * The bound and the shape are the ingest job's: the caller passes `JobStatusOptions`
 * resolved by `resolveIngestJobStuckAfterMs`, and a read attaches `statusReason` and
 * `stalledSince` without mutating the stored snapshot. Observed facts (`failed`,
 * `busy`) outrank the derived stall, exactly as in `ingest/jobs/status.ts` — except
 * a row a REAP settled: its failure is an inference, so the shared abandonment
 * sentence classifies it as `derived` rather than quoting it as observed.
 */
import type { JobStatusOptions } from "../ingest/jobs/status.js";
import type { JobStatusReason } from "../ingest/jobs/types.js";
import type { CompileJob } from "./types.js";

/** The busy sentence shared with the ingest status reason. */
const BUSY_COMPILE_REASON =
  "The compile did not run: another mutation held the project lock. Retry to compile again.";

/** What a failed compile reports when no step recorded a reason. */
const COMPILE_FAILED_REASON = "The compile failed.";

/** The half of a derived reason that says what silence probably means. */
const STUCK_REASON_TAIL = "; the owning process may have stopped";

/** The prefix a reap writes into the failed step's abandonment sentence. */
const ABANDONED_COMPILE_PREFIX = "abandoned: no update since ";

/** The suffix that completes the abandonment sentence. */
const ABANDONED_COMPILE_SUFFIX = "; the process that owned it stopped";

/**
 * The sentence a reap writes when it settles a compile job nobody updated.
 *
 * Shared with `reaper.ts` so the writer and the read-side classifier cannot drift:
 * the read recognises a reaped row by this exact sentence, never by guessing at prose.
 *
 * @param job - The snapshot the decision was taken on (its last transition instant).
 * @returns The abandonment sentence recorded on the failed step.
 */
export function abandonedCompileReasonOf(job: Pick<CompileJob, "updatedAt">): string {
  return `${ABANDONED_COMPILE_PREFIX}${job.updatedAt}${ABANDONED_COMPILE_SUFFIX}`;
}

/**
 * True when `reason` is the sentence a reap wrote for an abandoned compile job.
 *
 * @param reason - One step reason, or `undefined`.
 * @returns True when the reason is the abandonment sentence.
 */
function isAbandonedCompileReason(reason: string | undefined): boolean {
  if (reason === undefined) return false;
  return (
    reason.startsWith(ABANDONED_COMPILE_PREFIX) && reason.endsWith(ABANDONED_COMPILE_SUFFIX)
  );
}

/** States after which a compile job cannot move again. */
const SETTLED_STATUSES: ReadonlySet<string> = new Set(["done", "failed", "busy", "partial"]);

/**
 * True when the job can no longer transition.
 *
 * @param job - Any value carrying the status field.
 * @returns True for `done`, `failed`, `busy` and `partial`.
 */
function isCompileJobSettled(job: Pick<CompileJob, "status">): boolean {
  return SETTLED_STATUSES.has(job.status);
}

/**
 * True when `job` is non-terminal and has been silent past the bound.
 *
 * @param job - Snapshot to classify.
 * @param options - Clock and bound, shared with the ingest reaper.
 * @returns True when the job is past the bound and may be treated as stuck.
 */
export function isCompileJobStalled(job: CompileJob, options: JobStatusOptions): boolean {
  if (isCompileJobSettled(job)) return false;
  return silentPastBound(job.updatedAt, options);
}

/** True when `updatedAt` is parseable and older than the bound relative to `options.now`. */
function silentPastBound(updatedAt: string, options: JobStatusOptions): boolean {
  const lastProgress = Date.parse(updatedAt);
  if (!Number.isFinite(lastProgress)) return false;
  return options.now.getTime() - lastProgress > options.stuckAfterMs;
}

/** The instant the job last moved when it has stalled; else `undefined`. */
function stalledSinceOf(job: CompileJob, options: JobStatusOptions): string | undefined {
  return isCompileJobStalled(job, options) ? job.updatedAt : undefined;
}

/** The first failed step's recorded reason, summary fallback, or `undefined`. */
function failedStepReasonOf(job: CompileJob): string | undefined {
  for (const step of job.steps) {
    if (step.status !== "failed") continue;
    const reason = step.reasons[0] ?? (step.summary === "" ? undefined : step.summary);
    if (reason !== undefined) return reason;
  }
  return undefined;
}

/** The abandonment sentence a reap recorded on any failed step, when it did. */
function abandonedStepReasonOf(job: CompileJob): string | undefined {
  for (const step of job.steps) {
    if (step.status !== "failed") continue;
    const abandoned = step.reasons.find(isAbandonedCompileReason);
    if (abandoned !== undefined) return abandoned;
  }
  return undefined;
}

/**
 * Explain a compile job's current state, or decline to when it needs no explanation.
 *
 * @param job - Snapshot to describe.
 * @param options - Clock and bound.
 * @returns The reason with its provenance, or `undefined`.
 */
export function describeCompileJobStatus(
  job: CompileJob,
  options: JobStatusOptions,
): JobStatusReason | undefined {
  if (job.status === "busy") return { reason: BUSY_COMPILE_REASON, kind: "observed" };
  if (job.status === "failed") {
    const abandoned = abandonedStepReasonOf(job);
    if (abandoned !== undefined) return { reason: abandoned, kind: "derived" };
    return { reason: failedStepReasonOf(job) ?? COMPILE_FAILED_REASON, kind: "observed" };
  }
  const stalledSince = stalledSinceOf(job, options);
  if (stalledSince === undefined) return undefined;
  return { reason: `no progress since ${stalledSince}${STUCK_REASON_TAIL}`, kind: "derived" };
}

/** True when `value` carries the fields a readable compile-job snapshot has. */
function isCompileJobSnapshot(value: unknown): value is CompileJob {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.id !== "string" || typeof candidate.status !== "string") return false;
  if (typeof candidate.updatedAt !== "string" || !Array.isArray(candidate.steps)) return false;
  return candidate.steps.every(
    (step: unknown) =>
      step !== null &&
      typeof step === "object" &&
      typeof (step as Record<string, unknown>).status === "string",
  );
}

/**
 * Attach this read's explanation to a job without touching the snapshot it was given.
 *
 * Returns the SAME value when there is nothing to add.
 *
 * @param job - Whatever the read produced; non-snapshots pass through untouched.
 * @param options - Clock and bound.
 * @returns The job as the wire should see it.
 */
export function withCompileJobStatus<T>(job: T, options: JobStatusOptions): T {
  if (!isCompileJobSnapshot(job)) return job;
  const reason = describeCompileJobStatus(job, options);
  const stalledSince = stalledSinceOf(job, options);
  if (reason === undefined && stalledSince === undefined) return job;
  const view: CompileJob = {
    ...job,
    ...(reason === undefined ? {} : { statusReason: reason }),
    ...(stalledSince === undefined ? {} : { stalledSince }),
  };
  return view as T;
}
