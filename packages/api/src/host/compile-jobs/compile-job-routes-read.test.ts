/**
 * @file packages/api/src/host/compile-jobs/compile-job-routes-read.test.ts
 * @description T6/S6: the two compile-job reads — capped per-Stack listing, the derived view,
 * 404/503 refusals, durability across a fresh connection and Stack isolation.
 */
import { it, expect } from "vitest";
import { createClient, createDatabase } from "@repo/kg/db";
import type { ApiDeps } from "../api.js";
import {
  TEST_BIND,
  answerRoute,
  compileRouteDepsForTest,
  fixedNow,
  settledView,
  stackQuery,
  testLock,
  waitForView,
  withCompileRouteEnv,
  acceptJob,
} from "./compile-job-routes-harness.js";
import {
  createCompileJob,
  listCompileJobs,
  readCompileJob,
} from "../../../../wiki/src/services/compile-jobs/store.js";
import { queuedCompileSteps } from "../../../../wiki/src/services/compile-jobs/types.js";
import { stackHarnessRunner } from "../../../../../test/fixtures/stack-harness.js";

/** A run over throwaway Stacks labelled for this file. */
const withCompileStack = stackHarnessRunner("compile-job-routes-read");

/** The host deps for a read-only request against one harness handle. */
function readDeps(harness: Parameters<typeof compileRouteDepsForTest>[0], now = fixedNow): ApiDeps {
  return { viewerConfig: TEST_BIND, compileJobs: { db: harness.db, now } };
}

it("GET /api/compile/jobs returns {jobs} newest first, capped at 50", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      const base = Date.parse("2024-06-01T00:00:00.000Z");
      const ids: string[] = [];
      for (let i = 0; i <= 50; i += 1) {
        const job = await createCompileJob(harness.db, harness.stackId, { now: new Date(base + i * 1000) });
        ids.push(job.id);
      }
      const deps = readDeps(
        harness,
        () => new Date(base + 60_000),
      );
      const res = await answerRoute("GET", `/api/compile/jobs${stackQuery(harness.stackId)}`, deps);
      expect(res.status).toBe(200);
      const jobs = res.json["jobs"] as Record<string, unknown>[];
      expect(jobs).toHaveLength(50);
      expect(jobs[0]?.["id"]).toBe(ids[50]);
      expect(jobs[49]?.["id"]).toBe(ids[1]);
      expect(jobs.every((job) => job["kind"] === "compile" && job["stackId"] === harness.stackId)).toBe(true);
    });
  });
}, 60_000);

it("GET /api/compile/jobs/:id derives stalledSince and statusReason without mutating the row", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      const silent = "2024-05-31T23:00:00.000Z";
      const job = await createCompileJob(harness.db, harness.stackId, { now: new Date(silent) });
      const deps = readDeps(harness);
      const compileJobs = { ...deps.compileJobs, stuckAfterMs: 60_000 };
      const res = await answerRoute(
        "GET",
        `/api/compile/jobs/${job.id}${stackQuery(harness.stackId)}`,
        { viewerConfig: TEST_BIND, compileJobs },
      );
      expect(res.status).toBe(200);
      expect(res.json).toMatchObject({
        id: job.id,
        kind: "compile",
        stackId: harness.stackId,
        source: "recompile",
        status: "running",
        createdAt: silent,
        updatedAt: silent,
        steps: queuedCompileSteps(),
        dimensions: [],
        lint: { verdict: "proceed", byDimension: {}, findingsByDimension: {} },
        stalledSince: silent,
        statusReason: {
          reason: `no progress since ${silent}; the owning process may have stopped`,
          kind: "derived",
        },
      });
      expect((await readCompileJob(harness.db, harness.stackId, job.id))?.statusReason).toBeUndefined();
    });
  });
}, 60_000);

it("reports an observed failed statusReason from the failed step", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      const steps = queuedCompileSteps().map((step, index) =>
        index === 0 ? { ...step, status: "failed" as const, reasons: ["boom"] } : step,
      );
      const job = await createCompileJob(harness.db, harness.stackId, { status: "failed", steps });
      const res = await answerRoute(
        "GET",
        `/api/compile/jobs/${job.id}${stackQuery(harness.stackId)}`,
        readDeps(harness),
      );
      expect(res.status).toBe(200);
      expect(res.json["statusReason"]).toEqual({ reason: "boom", kind: "observed" });
    });
  });
}, 60_000);

it("GET /api/compile/jobs/:id answers 404 job_not_found for an unknown id and writes nothing", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      const before = await createCompileJob(harness.db, harness.stackId, { now: fixedNow() });
      const res = await answerRoute(
        "GET",
        `/api/compile/jobs/cmp_missing${stackQuery(harness.stackId)}`,
        readDeps(harness),
      );
      expect(res.status).toBe(404);
      expect(res.json).toEqual({
        error: { code: "job_not_found", message: "no compile job 'cmp_missing'" },
      });
      expect((await listCompileJobs(harness.db, harness.stackId)).map((job) => job.id)).toEqual([before.id]);
    });
  });
}, 60_000);

it("keeps an accepted job readable through a fresh connection after the run settles", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      const deps = compileRouteDepsForTest(harness, testLock());
      const jobId = await acceptJob(deps, harness.stackId);
      await waitForView(deps, harness.stackId, jobId, settledView);
      const freshClient = createClient(harness.url, 10);
      const freshDb = createDatabase(freshClient);
      try {
        const stored = await readCompileJob(freshDb, harness.stackId, jobId);
        expect(stored?.status).toBe("done");
        const read = await answerRoute(
          "GET",
          `/api/compile/jobs/${jobId}${stackQuery(harness.stackId)}`,
          { viewerConfig: TEST_BIND, compileJobs: { db: freshDb, now: fixedNow } },
        );
        expect(read.status).toBe(200);
        expect(read.json).toMatchObject({ id: jobId, kind: "compile", status: "done" });
      } finally {
        await freshClient.end({ timeout: 10 });
      }
    });
  });
}, 60_000);

it("isolates compile jobs per Stack on both reads", async () => {
  await withCompileStack(async (owner) => {
    await withCompileStack(async (other) => {
      await withCompileRouteEnv(owner, {}, async () => {
        const deps = compileRouteDepsForTest(owner, testLock());
        const jobId = await acceptJob(deps, owner.stackId);
        await waitForView(deps, owner.stackId, jobId, settledView);
        const listOther = await answerRoute(
          "GET",
          `/api/compile/jobs${stackQuery(other.stackId)}`,
          readDeps(owner),
        );
        expect(listOther.status).toBe(200);
        expect(listOther.json["jobs"]).toEqual([]);
        const readOther = await answerRoute(
          "GET",
          `/api/compile/jobs/${jobId}${stackQuery(other.stackId)}`,
          readDeps(owner),
        );
        expect(readOther.status).toBe(404);
        expect(await listCompileJobs(other.db, other.stackId)).toEqual([]);
        expect(await listCompileJobs(owner.db, owner.stackId)).toHaveLength(1);
      });
    });
  });
}, 60_000);

it("answers 503 jobs_unavailable on both reads when no store is wired", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      for (const route of ["/api/compile/jobs", `/api/compile/jobs/cmp_x${stackQuery(harness.stackId)}`]) {
        const res = await answerRoute("GET", route, { viewerConfig: TEST_BIND });
        expect(res.status).toBe(503);
        expect(res.json).toEqual({
          error: { code: "jobs_unavailable", message: "this host does not track compile jobs" },
        });
      }
    });
  });
}, 60_000);
