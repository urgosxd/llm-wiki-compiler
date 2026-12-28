/**
 * @file src/services/compile-jobs/reaper.ts
 * @description Settling stalled `wiki.compile_job` rows under the ingest reaper's policy.
 *
 * It SETTLES. It never deletes, and it never reaps on a read. The one bound is the
 * caller's `JobStatusOptions` (`resolveIngestJobStuckAfterMs`), and the comparison is
 * `isCompileJobStalled`, so the surface that reports a stall and this run that settles
 * one cannot disagree. The ingest `settleAbandonedJobs` invokes this path for the same
 * Stacks, so host boot covers both durable queues.
 */
import { sql } from "drizzle-orm";
import { withTenant } from "../../dimensions/wiki/page-store.js";
import type { JobStatusOptions } from "../ingest/jobs/status.js";
import { parseStoredCompileJob, saveCompileJob, type StoredCompileJobRow } from "./store.js";
import { isCompileJobStalled } from "./status.js";
import type { CompileJob, CompileStep } from "./types.js";

/** The database handle shape, taken from the store write this module composes. */
type Database = Parameters<typeof saveCompileJob>[0];

/** One compile-job row this module settled. */
export interface ReapedCompileJob {
  readonly stackId: string;
  readonly jobId: string;
}

/** What one compile reap did. */
export interface CompileReapOutcome {
  readonly settled: readonly ReapedCompileJob[];
  readonly skipped: number;
}

/** How many stale rows one Stack's scan returns, so one run cannot read the table. */
const MAX_CANDIDATE_SCAN = 500;

/** Step states a reap may still settle; finished steps are preserved. */
const IN_FLIGHT_STEP_STATUSES: ReadonlySet<string> = new Set(["running", "queued"]);

/**
 * The reason a reader will be handed for a reaped compile job.
 *
 * @param job - The snapshot the decision was taken on.
 * @returns The reason, quoting the row's own last transition.
 */
function abandonedCompileReasonOf(job: CompileJob): string {
  return `abandoned: no update since ${job.updatedAt}; the process that owned it stopped`;
}

/** Mark the first in-flight step failed with the abandonment reason, keeping the rest. */
function settledStepsOf(
  steps: readonly CompileStep[],
  nowIso: string,
  reason: string,
): readonly CompileStep[] {
  let settled = false;
  return steps.map((step) => {
    if (settled || !IN_FLIGHT_STEP_STATUSES.has(step.status)) return step;
    settled = true;
    return {
      ...step,
      status: "failed" as const,
      endedAt: nowIso,
      reasons: [...step.reasons, reason],
    };
  });
}

/**
 * The terminal snapshot a compile reap writes, built from the row and nothing else.
 *
 * @param job - The snapshot the decision was taken on.
 * @param nowIso - The reap instant, also the row's new `updated_at`.
 * @returns The terminal snapshot, ready for the store's version guard.
 */
function abandonedCompileSnapshotOf(job: CompileJob, nowIso: string): CompileJob {
  const reason = abandonedCompileReasonOf(job);
  return {
    id: job.id,
    status: "failed",
    createdAt: job.createdAt,
    updatedAt: nowIso,
    steps: settledStepsOf(job.steps, nowIso, reason),
    lint: job.lint,
    dimensions: job.dimensions,
  };
}

/** Readable rows of one Stack whose last transition is strictly older than `cutoffIso`. */
async function staleCompileRowsOf(
  db: Database,
  stackId: string,
  cutoffIso: string,
): Promise<readonly CompileJob[]> {
  const rows = await withTenant(db, stackId, async (tx) =>
    tx.execute<StoredCompileJobRow>(sql`
      select job_id, status, steps, lint, dimensions,
        to_json(created_at) #>> '{}' as created_at,
        to_json(updated_at) #>> '{}' as updated_at
      from wiki.compile_job
      where stack_id = ${stackId} and updated_at < ${cutoffIso}::timestamptz
      order by updated_at asc
      limit ${MAX_CANDIDATE_SCAN}
    `),
  );
  return rows
    .map((row) => parseStoredCompileJob(row))
    .filter((job): job is CompileJob => job !== undefined);
}

/**
 * Settle every abandoned compile-job row of the named Stacks.
 *
 * Idempotent by construction: the settled row is terminal, so `isCompileJobStalled`
 * refuses it and a second run finds nothing.
 *
 * @param db - Database handle.
 * @param stackIds - The tenants to reap, in the order they should be reported.
 * @param options - Clock (read once) and the shared bound.
 * @returns What was settled; `skipped` stays 0 until a live compile view exists.
 */
export async function settleAbandonedCompileJobs(
  db: Database,
  stackIds: readonly string[],
  options: JobStatusOptions,
): Promise<CompileReapOutcome> {
  const nowIso = options.now.toISOString();
  const cutoffIso = new Date(options.now.getTime() - options.stuckAfterMs).toISOString();
  const settled: ReapedCompileJob[] = [];
  for (const stackId of stackIds) {
    for (const job of await staleCompileRowsOf(db, stackId, cutoffIso)) {
      if (!isCompileJobStalled(job, options)) continue;
      await saveCompileJob(db, stackId, abandonedCompileSnapshotOf(job, nowIso));
      settled.push({ stackId, jobId: job.id });
    }
  }
  return { settled, skipped: 0 };
}
