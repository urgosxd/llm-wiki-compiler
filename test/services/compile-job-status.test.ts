/**
 * @file test/services/compile-job-status.test.ts
 * @description Why a compile job is where it is: the read-time reason and stall
 * stamp, derived with the ingest job's bound and never written by the store.
 */
import { describe, expect, it } from "vitest";
import {
  describeCompileJobStatus,
  isCompileJobStalled,
  withCompileJobStatus,
} from "../../packages/wiki/src/services/compile-jobs/status.js";
import type { CompileJob } from "../../packages/wiki/src/services/compile-jobs/types.js";
import type { JobStatusOptions } from "../../packages/wiki/src/services/ingest/jobs/status.js";

/** The instant the read happens. */
const READ_AT = new Date("2024-06-01T00:00:00.000Z");

/** One hour of silence: past a one-minute bound by construction. */
const SILENT_SINCE = "2024-05-31T23:00:00.000Z";

/** Thirty seconds of silence: inside the bound, so the job may still be working. */
const RECENTLY_MOVED = "2024-05-31T23:59:30.000Z";

/** Exactly the bound of silence: not yet past it. */
const ON_THE_BOUND = "2024-05-31T23:59:00.000Z";

/** Clock and bound, both fixed. */
const OPTIONS: JobStatusOptions = { now: READ_AT, stuckAfterMs: 60_000 };

/** The busy sentence shared with the ingest status reason. */
const BUSY_REASON =
  "The compile did not run: another mutation held the project lock. Retry to compile again.";

/**
 * A running compile job with its first step in flight.
 *
 * @param updatedAt - The instant the row last moved.
 * @returns A snapshot with only the first step running.
 */
function runningJob(updatedAt: string): CompileJob {
  return {
    id: "cmp_01J8ZQK4N7Q9V0R2T4X6B8D0FR",
    status: "running",
    mode: "changed",
    createdAt: updatedAt,
    updatedAt,
    steps: [
      {
        name: "wiki",
        status: "running",
        startedAt: updatedAt,
        endedAt: null,
        summary: "",
        counts: {},
        reasons: [],
      },
    ],
    lint: { verdict: "proceed", byDimension: {}, findingsByDimension: {} },
    dimensions: [],
  };
}

describe("compile job stall derivation", () => {
  it("derives a stall reason and stalledSince for a silent running job", () => {
    const job = runningJob(SILENT_SINCE);
    const stall = {
      reason: `no progress since ${SILENT_SINCE}; the owning process may have stopped`,
      kind: "derived" as const,
    };

    expect(isCompileJobStalled(job, OPTIONS)).toBe(true);
    expect(describeCompileJobStatus(job, OPTIONS)).toEqual(stall);
    const view = withCompileJobStatus(job, OPTIONS);
    expect(view.stalledSince).toBe(SILENT_SINCE);
    expect(view.statusReason).toEqual(stall);
    expect(job.statusReason).toBeUndefined();
  });
});

describe("compile job bound boundaries", () => {
  it("leaves a job inside or exactly on the bound untouched", () => {
    const recent = runningJob(RECENTLY_MOVED);
    const onBound = runningJob(ON_THE_BOUND);

    expect(isCompileJobStalled(recent, OPTIONS)).toBe(false);
    expect(isCompileJobStalled(onBound, OPTIONS)).toBe(false);
    expect(withCompileJobStatus(recent, OPTIONS)).toBe(recent);
    expect(withCompileJobStatus(onBound, OPTIONS)).toBe(onBound);
  });
});

describe("compile job observed reasons", () => {
  it("reports observed reasons for failed and busy jobs, and none for done", () => {
    const failed = runningJob(RECENTLY_MOVED);
    const withFailedStep: CompileJob = {
      ...failed,
      status: "failed",
      steps: failed.steps.map((step) => ({
        ...step,
        status: "failed" as const,
        endedAt: RECENTLY_MOVED,
        reasons: ["compile exploded"],
      })),
    };
    const busy: CompileJob = { ...failed, status: "busy" };
    const done: CompileJob = { ...failed, status: "done" };

    expect(describeCompileJobStatus(withFailedStep, OPTIONS)).toEqual({
      reason: "compile exploded",
      kind: "observed",
    });
    expect(describeCompileJobStatus(busy, OPTIONS)).toEqual({
      reason: BUSY_REASON,
      kind: "observed",
    });
    expect(describeCompileJobStatus(done, OPTIONS)).toBeUndefined();
    expect(withCompileJobStatus(withFailedStep, OPTIONS).stalledSince).toBeUndefined();
  });
});
