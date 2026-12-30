/**
 * @file test/services/compile-job-mirror.test.ts
 * @description S1: the compile-job mirror rides the ingest mirror queue seam.
 *
 * Queueing, per-job stack memory, and the bounded flush are the ingest mirror's
 * properties; these cases prove the compile mirror reuses that queue instead of
 * growing a second mechanism beside it.
 */
import { describe, expect, it } from "vitest";
import {
  createIngestJobMirrorQueue,
  type IngestJobMirrorQueue,
} from "../../packages/wiki/src/services/ingest/jobs/durable-registry.js";
import { createCompileJobMirror } from "../../packages/wiki/src/services/compile-jobs/mirror.js";
import { mintCompileJobId } from "../../packages/wiki/src/services/compile-jobs/id.js";
import { readCompileJob } from "../../packages/wiki/src/services/compile-jobs/store.js";
import {
  queuedCompileSteps,
  type CompileJob,
} from "../../packages/wiki/src/services/compile-jobs/types.js";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { stackHarnessRunner } from "../fixtures/stack-harness.js";

/** A run over throwaway Stacks labelled for this file. */
const withCompileStack = stackHarnessRunner("compile-job-mirror");

/**
 * Refuse to continue without a database: an unreachable harness proves nothing.
 *
 * Called at the TOP of every case, before any assertion, so a missing database fails
 * loudly instead of reporting a green suite that never measured the mirror.
 *
 * @param harness - The throwaway Stack this case owns.
 */
function requireDatabase(harness: KgPostgresHarness): void {
  expect(harness.reachable, "no database reached this worker: the mirror is void").toBe(true);
}

/** Creation instant shared by the cases below. */
const BASE_AT = "2024-06-01T00:00:00.000Z";

/** A later transition instant. */
const LATER = "2024-06-01T00:00:05.000Z";

/**
 * A fresh snapshot that has not been written anywhere yet.
 *
 * @param updatedAt - The instant the snapshot claims.
 * @returns A queued-step snapshot with a freshly minted id.
 */
function snapshot(updatedAt: string): CompileJob {
  return {
    id: mintCompileJobId(),
    status: "running",
    mode: "changed",
    createdAt: BASE_AT,
    updatedAt,
    steps: queuedCompileSteps(),
    lint: { verdict: "proceed", byDimension: {}, findingsByDimension: {} },
    dimensions: [],
  };
}

describe("compile-job mirror queue reuse", () => {
  it("queues every transition on the shared ingest queue and flushes it", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const real = createIngestJobMirrorQueue();
      const tracked: string[] = [];
      const queue: IngestJobMirrorQueue = {
        track(jobId, write) {
          tracked.push(jobId);
          real.track(jobId, write);
        },
        flush: (timeoutMs) => real.flush(timeoutMs),
        drainJob: (jobId, timeoutMs) => real.drainJob(jobId, timeoutMs),
      };
      const mirror = createCompileJobMirror({
        db: harness.db,
        stackId: harness.stackId,
        queue,
      });
      const job = snapshot(BASE_AT);

      mirror.mirror(job);
      const done: CompileJob = { ...job, status: "done", updatedAt: LATER };
      mirror.mirror(done);

      expect(tracked).toEqual([job.id, job.id]);
      expect(await mirror.flushMirror()).toEqual([]);
      expect(await readCompileJob(harness.db, harness.stackId, job.id)).toEqual(done);
    });
  }, 60_000);
});

describe("compile-job mirror stack memory", () => {
  it("remembers the Stack a job was created in across later transitions", async () => {
    await withCompileStack(async (owner) => {
      requireDatabase(owner);
      await withCompileStack(async (stranger) => {
        requireDatabase(stranger);
        const mirror = createCompileJobMirror({
          db: owner.db,
          stackId: stranger.stackId,
        });
        const job = snapshot(BASE_AT);

        mirror.mirror(job, owner.stackId);
        const done: CompileJob = { ...job, status: "done", updatedAt: LATER };
        mirror.mirror(done);
        await mirror.flushMirror();

        expect(await readCompileJob(owner.db, owner.stackId, job.id)).toEqual(done);
        expect(await readCompileJob(stranger.db, stranger.stackId, job.id)).toBeUndefined();
      });
    });
  }, 60_000);
});

describe("compile-job mirror error sink", () => {
  it("reports a failed write to the error sink and still finishes the flush", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const errors: unknown[] = [];
      const failingDb = {
        transaction: async () => {
          throw new Error("database down");
        },
      } as unknown as Parameters<typeof createCompileJobMirror>[0]["db"];
      const mirror = createCompileJobMirror({
        db: failingDb,
        stackId: harness.stackId,
        onError: (error) => errors.push(error),
      });

      mirror.mirror(snapshot(BASE_AT));

      expect(await mirror.flushMirror()).toEqual([]);
      expect(errors).toHaveLength(1);
      expect(String(errors[0])).toContain("database down");
    });
  }, 60_000);
});
