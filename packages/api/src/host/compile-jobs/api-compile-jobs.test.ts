/**
 * @file packages/api/src/host/compile-jobs/api-compile-jobs.test.ts
 * @description T3/S4/S6: the async compile acceptance seam — lock contention, the 202
 * payload, the detached runner, and durability across a fresh connection.
 *
 * It lives beside the host module rather than under `test/host/` for the reason the
 * repo's own boundary rule states: a `test/` file is wiki-side and may not import
 * `packages/api/src`. Every assertion still goes through the seam's public surface.
 */
import type { ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { createClient, createDatabase } from "@repo/kg/db";
import {
  acceptAsyncCompile,
  type CompileJobAcceptDeps,
  type CompileJobRunContext,
} from "./api-compile-jobs.js";
import {
  listCompileJobs,
  readCompileJob,
} from "../../../../wiki/src/services/compile-jobs/store.js";
import { compileJobViewOf } from "../../../../wiki/src/services/compile-jobs/view.js";
import type { CompileJob } from "../../../../wiki/src/services/compile-jobs/types.js";
import { recordingResponse } from "../../../../../test/fixtures/ingest-job-status-surface.js";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import { stackHarnessRunner } from "../../../../../test/fixtures/stack-harness.js";

/** A run over throwaway Stacks labelled for this file. */
const withCompileStack = stackHarnessRunner("compile-job-accept");

/**
 * Refuse to continue without a database: an unreachable harness proves nothing.
 *
 * Called at the TOP of every case, before any assertion, so a missing database fails
 * loudly instead of reporting a green suite that never accepted a job.
 *
 * @param harness - The throwaway Stack this case owns.
 */
function requireDatabase(harness: KgPostgresHarness): void {
  expect(harness.reachable, "no database reached this worker: the acceptance is void").toBe(true);
}

/** Creation instant fixed for every accepted job. */
const AT = "2024-06-01T00:00:00.000Z";

/** A later transition instant, used by the mirror persistence case. */
const LATER = "2024-06-01T00:00:05.000Z";

/** Project root handed to the runner seam; never touched by this host module. */
const ROOT = "/tmp/compile-job-accept-root";

/** The five ordered steps every newly accepted job carries. */
const STEP_NAMES = ["wiki", "kg", "lintKg", "lintCorpus", "prose"] as const;

/** The refusal envelope a held compile lock answers with. */
const BUSY = { error: { code: "busy", message: "another compile is in progress" } };

/**
 * A response double that records status, headers and the raw body bytes.
 *
 * @returns The fake response and what the route wrote to it.
 */
function headerRecordingResponse() {
  let status = 0;
  let body = "";
  const headers: Record<string, string> = {};
  const fake = {
    get statusCode(): number {
      return status;
    },
    set statusCode(value: number) {
      status = value;
    },
    setHeader: (name: string, value: string): void => {
      headers[name.toLowerCase()] = value;
    },
    end: (chunk: string): void => {
      body = chunk;
    },
  };
  return {
    res: fake as unknown as ServerResponse,
    statusCode: () => status,
    header: (name: string) => headers[name.toLowerCase()],
    body: () => body,
  };
}

/**
 * A lock double that grants the requested keys and counts its release.
 *
 * @param onRelease - Called once for every release.
 * @returns The lock seam.
 */
function grantingLock(onRelease: () => void) {
  return {
    tryAcquire: async () => ({
      release: async () => {
        onRelease();
      },
    }),
  };
}

/**
 * The terminal snapshot a runner commits after its first step succeeded.
 *
 * @param job - The accepted snapshot the runner was handed.
 * @returns The next snapshot queued for the mirror.
 */
function doneSnapshot(job: CompileJob): CompileJob {
  return {
    ...job,
    status: "done",
    updatedAt: LATER,
    steps: job.steps.map((step, index) =>
      index === 0
        ? {
            ...step,
            status: "ok" as const,
            startedAt: AT,
            endedAt: LATER,
            summary: "compiled",
            counts: { pages: 1 },
            reasons: [],
          }
        : step,
    ),
  };
}

/**
 * Read one job through a brand-new database connection, as a restarted process would.
 *
 * @param url - Connection string of the suite's database.
 * @param stackId - Tenant the job belongs to.
 * @param jobId - Job identity.
 * @returns The stored snapshot, or `undefined`.
 */
async function readThroughFreshConnection(
  url: string,
  stackId: string,
  jobId: string,
): Promise<CompileJob | undefined> {
  const client = createClient(url, 10);
  try {
    return await readCompileJob(createDatabase(client), stackId, jobId);
  } finally {
    await client.end({ timeout: 10 });
  }
}

describe("compile job acceptance lock contention", () => {
  it("answers 409 busy without creating any job when the lock is held", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const recorded = recordingResponse();
      const asked: (readonly string[])[] = [];
      let ran = 0;
      const lock = {
        tryAcquire: async (keys: readonly string[]) => {
          asked.push(keys);
          return undefined;
        },
      };

      await acceptAsyncCompile(
        { root: ROOT, stackId: harness.stackId, res: recorded.res },
        {
          db: harness.db,
          compileLock: lock,
          runCompileJob: async () => {
            ran += 1;
          },
        },
      );

      expect(recorded.statusCode()).toBe(409);
      expect(JSON.parse(recorded.body())).toEqual(BUSY);
      expect(asked).toEqual([[`kg:compile:stack:${harness.stackId}`]]);
      expect(ran).toBe(0);
      expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([]);
    });
  }, 60_000);
});

/** The exact 202 body a freshly accepted job answers with for one Stack. */
function expectedAccepted(
  stackId: string,
  jobId: unknown = expect.stringMatching(/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/),
): Record<string, unknown> {
  return {
    jobId,
    kind: "compile",
    stackId,
    status: "queued",
    mode: "changed",
    createdAt: AT,
    steps: STEP_NAMES.map((name) => ({
      name,
      status: "queued",
      startedAt: null,
      endedAt: null,
      summary: "",
      counts: {},
      reasons: [],
    })),
  };
}

describe("compile job acceptance contract", () => {
  it("answers 202 with the queued view while the runner stays pending", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const recorded = recordingResponse();
      let releaseRun = (): void => undefined;
      const gate = new Promise<void>((resolve) => {
        releaseRun = resolve;
      });
      let released = 0;
      let seen: CompileJobRunContext | undefined;
      const runner = async (context: CompileJobRunContext): Promise<void> => {
        seen = context;
        await gate;
      };
      const compileLock = grantingLock(() => {
        released += 1;
      });
      await acceptAsyncCompile(
        { root: ROOT, stackId: harness.stackId, res: recorded.res },
        { db: harness.db, compileLock, runCompileJob: runner, now: () => new Date(AT) },
      );

      expect(recorded.statusCode()).toBe(202);
      const body = JSON.parse(recorded.body()) as Record<string, unknown>;
      expect(body).toEqual(expectedAccepted(harness.stackId));
      expect([seen?.job.id, seen?.stackId, released]).toEqual([body.jobId, harness.stackId, 0]);
      const stored = await readCompileJob(harness.db, harness.stackId, String(body.jobId));
      expect(stored?.status).toBe("running");

      releaseRun();
      await vi.waitFor(() => expect(released).toBe(1));
    });
  }, 60_000);
});

describe("compile job mirrored persistence", () => {
  it("persists a mirrored transition across a fresh connection", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const recorded = recordingResponse();
      let finished = (): void => undefined;
      const done = new Promise<void>((resolve) => {
        finished = resolve;
      });
      let jobId = "";
      const runner = async (context: CompileJobRunContext): Promise<void> => {
        jobId = context.job.id;
        context.commit(doneSnapshot(context.job));
        finished();
      };
      const compileLock = grantingLock(() => undefined);
      await acceptAsyncCompile(
        { root: ROOT, stackId: harness.stackId, res: recorded.res },
        { db: harness.db, compileLock, runCompileJob: runner, now: () => new Date(AT) },
      );
      await done;
      await vi.waitFor(async () => {
        expect((await readCompileJob(harness.db, harness.stackId, jobId))?.status).toBe("done");
      });

      const stored = await readThroughFreshConnection(harness.url, harness.stackId, jobId);
      expect(stored?.status).toBe("done");
      expect(stored?.steps[0]?.status).toBe("ok");
      const view = compileJobViewOf(stored as CompileJob, harness.stackId, {
        now: new Date(LATER),
        stuckAfterMs: 60_000,
      });
      expect([view.kind, view.source, view.id]).toEqual(["compile", "recompile", jobId]);
    });
  }, 60_000);
});

it("keeps the 202 status, Content-Type and raw JSON bytes identical", async () => {
  await withCompileStack(async (harness) => {
    requireDatabase(harness);
    const recorded = headerRecordingResponse();
    let released = 0;
    const lock = grantingLock(() => {
      released += 1;
    });
    await acceptAsyncCompile(
      { root: ROOT, stackId: harness.stackId, res: recorded.res },
      { db: harness.db, compileLock: lock, runCompileJob: async () => undefined, now: () => new Date(AT) },
    );
    const body = recorded.body();
    const jobId = (JSON.parse(body) as { jobId: string }).jobId;
    expect(recorded.statusCode()).toBe(202);
    expect(recorded.header("content-type")).toBe("application/json; charset=utf-8");
    expect(body).toBe(JSON.stringify(expectedAccepted(harness.stackId, jobId)));
    await vi.waitFor(() => expect(released).toBe(1));
  });
}, 60_000);

it("keeps the 409 busy status, Content-Type and raw JSON bytes identical", async () => {
  await withCompileStack(async (harness) => {
    requireDatabase(harness);
    const recorded = headerRecordingResponse();
    const lock = {
      tryAcquire: async () => undefined,
    };
    await acceptAsyncCompile(
      { root: ROOT, stackId: harness.stackId, res: recorded.res },
      { db: harness.db, compileLock: lock, runCompileJob: async () => undefined },
    );
    expect(recorded.statusCode()).toBe(409);
    expect(recorded.header("content-type")).toBe("application/json; charset=utf-8");
    expect(recorded.body()).toBe(
      '{"error":{"code":"busy","message":"another compile is in progress"}}',
    );
    expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([]);
  });
}, 60_000);

it("keeps the 503 jobs_unavailable bytes identical without a database or a runner", async () => {
  await withCompileStack(async (harness) => {
    requireDatabase(harness);
    const expected =
      '{"error":{"code":"jobs_unavailable","message":"this host does not track compile jobs"}}';
    let asked = 0;
    const lock = {
      tryAcquire: async () => {
        asked += 1;
        return undefined;
      },
    };
    const variants: readonly CompileJobAcceptDeps[] = [
      { compileLock: lock },
      { db: harness.db, compileLock: lock },
    ];
    for (const deps of variants) {
      const recorded = headerRecordingResponse();
      await acceptAsyncCompile({ root: ROOT, stackId: harness.stackId, res: recorded.res }, deps);
      expect([recorded.statusCode(), recorded.header("content-type"), recorded.body()]).toEqual([
        503,
        "application/json; charset=utf-8",
        expected,
      ]);
    }
    expect(asked).toBe(0);
    expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([]);
  });
}, 60_000);

describe("compile job acceptance prerequisites", () => {
  it("answers 503 without taking the lock or writing a job when no runner is wired", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const recorded = recordingResponse();
      let asked = 0;
      const lock = {
        tryAcquire: async () => {
          asked += 1;
          return undefined;
        },
      };

      await acceptAsyncCompile(
        { root: ROOT, stackId: harness.stackId, res: recorded.res },
        { db: harness.db, compileLock: lock },
      );

      expect(recorded.statusCode()).toBe(503);
      expect(JSON.parse(recorded.body())).toEqual({
        error: { code: "jobs_unavailable", message: "this host does not track compile jobs" },
      });
      expect(asked).toBe(0);
      expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([]);
    });
  }, 60_000);
});
