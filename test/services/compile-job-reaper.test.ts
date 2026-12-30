/**
 * @file test/services/compile-job-reaper.test.ts
 * @description S1: the existing reaper settles stalled compile jobs under the same
 * one bound, and never deletes them.
 *
 * The settle path shares `settleAbandonedJobs`, so the host boot that already
 * reaps ingest rows covers `wiki.compile_job` with no second policy or clock.
 */
import { describe, expect, it } from "vitest";
import { settleAbandonedJobs } from "../../packages/wiki/src/services/ingest/jobs/reaper.js";
import type { ReapOptions } from "../../packages/wiki/src/services/ingest/jobs/reaper.js";
import {
  createCompileJob,
  readCompileJob,
  saveCompileJob,
} from "../../packages/wiki/src/services/compile-jobs/store.js";
import { withCompileJobStatus } from "../../packages/wiki/src/services/compile-jobs/status.js";
import type { CompileJob } from "../../packages/wiki/src/services/compile-jobs/types.js";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { stackHarnessRunner } from "../fixtures/stack-harness.js";

/** A run over throwaway Stacks labelled for this file. */
const withCompileStack = stackHarnessRunner("compile-job-reaper");

/**
 * Refuse to continue without a database: an unreachable harness proves nothing.
 *
 * Called at the TOP of every case, before any assertion, so a missing database fails
 * loudly instead of reporting a green suite that never reaped a stored row.
 *
 * @param harness - The throwaway Stack this case owns.
 */
function requireDatabase(harness: KgPostgresHarness): void {
  expect(harness.reachable, "no database reached this worker: the reap is void").toBe(true);
}

/** The instant the reap happens. */
const READ_AT = new Date("2024-06-01T00:00:00.000Z");

/** One hour of silence: past a one-minute bound by construction. */
const SILENT_SINCE = "2024-05-31T23:00:00.000Z";

/** Thirty seconds of silence: inside the bound. */
const MOVED_RECENTLY = "2024-05-31T23:59:30.000Z";

/** Exactly the bound of silence: not yet past it. */
const ON_THE_BOUND = "2024-05-31T23:59:00.000Z";

/** Clock and bound, both fixed. */
const OPTIONS: ReapOptions = { now: READ_AT, stuckAfterMs: 60_000 };

/** The sentence a reap writes into the in-flight step. */
const ABANDONED_REASON =
  `abandoned: no update since ${SILENT_SINCE}; the process that owned it stopped`;

/**
 * A running compile job with its first step in flight.
 *
 * @param id - Job identity.
 * @param updatedAt - The instant the row last moved.
 * @returns A snapshot with only the first step running.
 */
function runningSnapshot(id: string, updatedAt: string): CompileJob {
  return {
    id,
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
      {
        name: "kg",
        status: "queued",
        startedAt: null,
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

describe("settling a stalled compile job", () => {
  it("settles a stalled compile job without deleting it", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const job = await createCompileJob(harness.db, harness.stackId, {
        now: new Date(SILENT_SINCE),
        steps: runningSnapshot("unused", SILENT_SINCE).steps,
      });

      const outcome = await settleAbandonedJobs(harness.db, [harness.stackId], OPTIONS);

      expect(outcome).toEqual({
        settled: [{ stackId: harness.stackId, jobId: job.id }],
        skipped: 0,
      });
      const stored = await readCompileJob(harness.db, harness.stackId, job.id);
      expect(stored?.status).toBe("failed");
      expect(stored?.createdAt).toBe(SILENT_SINCE);
      expect(stored?.updatedAt).toBe(READ_AT.toISOString());
      expect(stored?.steps[0]).toMatchObject({
        status: "failed",
        endedAt: READ_AT.toISOString(),
        reasons: [ABANDONED_REASON],
      });
      expect(stored?.steps[1]).toEqual(job.steps[1]);
      if (stored === undefined) throw new Error("expected the reaped row to remain readable");
      const view = withCompileJobStatus(stored, OPTIONS);
      expect(view.statusReason?.reason).toContain("abandoned:");
      expect(view.stalledSince).toBeUndefined();
      expect(await settleAbandonedJobs(harness.db, [harness.stackId], OPTIONS)).toEqual({
        settled: [],
        skipped: 0,
      });
    });
  }, 60_000);
});

describe("compile reaper refusals", () => {
  it("leaves settled rows and rows inside or on the bound untouched", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const settledJob: CompileJob = { ...runningSnapshot("cmp_SETTLED", SILENT_SINCE), status: "done" };
      await saveCompileJob(harness.db, harness.stackId, settledJob);
      const recent = await createCompileJob(harness.db, harness.stackId, {
        now: new Date(MOVED_RECENTLY),
        steps: runningSnapshot("unused", MOVED_RECENTLY).steps,
      });
      const onBound = await createCompileJob(harness.db, harness.stackId, {
        now: new Date(ON_THE_BOUND),
        steps: runningSnapshot("unused", ON_THE_BOUND).steps,
      });

      expect(await settleAbandonedJobs(harness.db, [harness.stackId], OPTIONS)).toEqual({
        settled: [],
        skipped: 0,
      });
      expect(await readCompileJob(harness.db, harness.stackId, settledJob.id)).toEqual(settledJob);
      expect((await readCompileJob(harness.db, harness.stackId, recent.id))?.status).toBe(
        "running",
      );
      expect((await readCompileJob(harness.db, harness.stackId, onBound.id))?.status).toBe(
        "running",
      );
    });
  }, 60_000);
});

describe("compile reaper mode preservation", () => {
  it("keeps the job's stored all mode after settling an abandoned row", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const job = await createCompileJob(harness.db, harness.stackId, {
        now: new Date(SILENT_SINCE),
        mode: "all",
        steps: runningSnapshot("unused", SILENT_SINCE).steps,
      });

      await settleAbandonedJobs(harness.db, [harness.stackId], OPTIONS);

      const stored = await readCompileJob(harness.db, harness.stackId, job.id);
      expect(stored?.status).toBe("failed");
      expect(stored?.mode).toBe("all");
    });
  }, 60_000);
});

describe("compile reaper tenant isolation", () => {
  it("does not touch another Stack's identical-looking stalled row", async () => {
    await withCompileStack(async (owner) => {
      requireDatabase(owner);
      await withCompileStack(async (stranger) => {
        requireDatabase(stranger);
        const shared = runningSnapshot("cmp_01J8ZQK4N7Q9V0R2T4X6B8D0FR", SILENT_SINCE);
        await saveCompileJob(owner.db, owner.stackId, shared);
        await saveCompileJob(stranger.db, stranger.stackId, shared);

        expect(await settleAbandonedJobs(owner.db, [owner.stackId], OPTIONS)).toEqual({
          settled: [{ stackId: owner.stackId, jobId: shared.id }],
          skipped: 0,
        });
        expect(await readCompileJob(stranger.db, stranger.stackId, shared.id)).toEqual(shared);
      });
    });
  }, 60_000);
});
