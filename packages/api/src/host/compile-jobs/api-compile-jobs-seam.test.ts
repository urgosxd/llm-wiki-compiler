/**
 * @file packages/api/src/host/compile-jobs/api-compile-jobs-seam.test.ts
 * @description T1/S1: the `ServerResponse`-free `acceptCompileJob` seam — the exact accepted
 * outcome, busy and unavailable refusals that create no row, the detached runner launch,
 * and lock release when acceptance throws.
 *
 * It lives beside the host module for the same reason `api-compile-jobs.test.ts` does: a
 * `test/` file is wiki-side and may not import `packages/api/src`.
 */
import { expect, it, vi } from "vitest";
import type { DatabaseHandle } from "@repo/foundation";
import {
  acceptCompileJob,
  type CompileJobRunContext,
} from "./api-compile-jobs.js";
import {
  AT,
  STEP_NAMES,
  testLock,
} from "./compile-job-routes-harness.js";
import {
  listCompileJobs,
  readCompileJob,
} from "../../../../wiki/src/services/compile-jobs/store.js";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import { stackHarnessRunner } from "../../../../../test/fixtures/stack-harness.js";

/** A run over throwaway Stacks labelled for this file. */
const withCompileStack = stackHarnessRunner("compile-job-accept-seam");

/** Project root handed to the runner seam; never touched by this host module. */
const ROOT = "/tmp/compile-job-seam-root";

/** Stack id used by the cases that never reach a database. */
const STACK_ID = "00000000-0000-4000-8000-0000000000aa";

/** The exact refusal outcome a held compile lock answers with. */
const BUSY_REFUSAL = {
  outcome: "refused",
  status: 409,
  reason: "busy",
  message: "another compile is in progress",
};

/** The exact refusal outcome an unwired host answers with. */
const UNAVAILABLE_REFUSAL = {
  outcome: "refused",
  status: 503,
  reason: "jobs_unavailable",
  message: "this host does not track compile jobs",
};

/** Refuse to continue without a database: an unreachable harness proves nothing. */
function requireDatabase(harness: KgPostgresHarness): void {
  expect(harness.reachable, "no database reached this worker: the seam is void").toBe(true);
}

/** A promise gate plus its release handle, holding a detached runner until released. */
function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Assert a held lock asked the Stack's compile key, ran nothing and stored no job row. */
async function expectBusyRefusalWithoutJob(
  lock: ReturnType<typeof testLock>,
  ran: number,
  harness: KgPostgresHarness,
): Promise<void> {
  expect(lock.asked).toEqual([[`kg:compile:stack:${harness.stackId}`]]);
  expect(ran).toBe(0);
  expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([]);
}

it("returns the exact queued accepted payload and stores the running row", async () => {
  await withCompileStack(async (harness) => {
    requireDatabase(harness);
    const gate = deferred();
    const lock = testLock();
    const outcome = await acceptCompileJob(
      { root: ROOT, stackId: harness.stackId },
      {
        db: harness.db,
        compileLock: lock,
        runCompileJob: async () => gate.promise,
        now: () => new Date(AT),
      },
    );
    expect(outcome.outcome).toBe("accepted");
    const accepted = outcome.outcome === "accepted" ? outcome.accepted : undefined;
    expect(Object.keys(accepted ?? {}).sort()).toEqual(
      ["createdAt", "jobId", "kind", "mode", "stackId", "status", "steps"],
    );
    expect(accepted).toMatchObject({
      jobId: expect.stringMatching(/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/),
      kind: "compile",
      stackId: harness.stackId,
      status: "queued",
      mode: "changed",
      createdAt: AT,
    });
    expect(accepted?.steps.map((step) => step.name)).toEqual(STEP_NAMES);
    expect(accepted?.steps.every((step) => step.status === "queued")).toBe(true);
    const stored = await readCompileJob(harness.db, harness.stackId, accepted?.jobId ?? "");
    expect(stored?.status).toBe("running");
    gate.resolve();
    await vi.waitFor(() => expect(lock.releases()).toBe(1));
  });
}, 60_000);

it("refuses busy with 409 and creates no job row when the lock is held", async () => {
  await withCompileStack(async (harness) => {
    requireDatabase(harness);
    const lock = testLock(false);
    let ran = 0;
    const outcome = await acceptCompileJob(
      { root: ROOT, stackId: harness.stackId },
      {
        db: harness.db,
        compileLock: lock,
        runCompileJob: async () => {
          ran += 1;
        },
      },
    );
    expect(outcome).toEqual(BUSY_REFUSAL);
    await expectBusyRefusalWithoutJob(lock, ran, harness);
  });
}, 60_000);

it("refuses jobs_unavailable with 503 without a database and never asks the lock", async () => {
  const lock = testLock();
  let ran = 0;
  const outcome = await acceptCompileJob(
    { root: ROOT, stackId: STACK_ID },
    {
      compileLock: lock,
      runCompileJob: async () => {
        ran += 1;
      },
    },
  );
  expect(outcome).toEqual(UNAVAILABLE_REFUSAL);
  expect(lock.asked).toEqual([]);
  expect(ran).toBe(0);
});

it("refuses jobs_unavailable with 503 without a runner and creates no job row", async () => {
  await withCompileStack(async (harness) => {
    requireDatabase(harness);
    const lock = testLock();
    const outcome = await acceptCompileJob(
      { root: ROOT, stackId: harness.stackId },
      { db: harness.db, compileLock: lock },
    );
    expect(outcome).toEqual(UNAVAILABLE_REFUSAL);
    expect(lock.asked).toEqual([]);
    expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([]);
  });
}, 60_000);

it("launches the detached runner without awaiting it and releases the lock afterwards", async () => {
  await withCompileStack(async (harness) => {
    requireDatabase(harness);
    const gate = deferred();
    let finished = false;
    let seen: CompileJobRunContext | undefined;
    const lock = testLock();
    const outcome = await acceptCompileJob(
      { root: ROOT, stackId: harness.stackId },
      {
        db: harness.db,
        compileLock: lock,
        runCompileJob: async (context) => {
          seen = context;
          await gate.promise;
          finished = true;
        },
        now: () => new Date(AT),
      },
    );
    expect(outcome.outcome).toBe("accepted");
    const accepted = outcome.outcome === "accepted" ? outcome.accepted : undefined;
    expect([seen?.root, seen?.stackId, seen?.job.id]).toEqual([ROOT, harness.stackId, accepted?.jobId]);
    expect([finished, lock.releases()]).toEqual([false, 0]);
    gate.resolve();
    await vi.waitFor(() => expect([finished, lock.releases()]).toEqual([true, 1]));
  });
}, 60_000);

it("releases the lock and rethrows when job creation fails", async () => {
  const boom = new Error("insert failed");
  const failingDb = {
    execute: async () => {
      throw boom;
    },
    transaction: async () => {
      throw boom;
    },
  } as unknown as DatabaseHandle;
  const lock = testLock();
  let ran = 0;
  await expect(
    acceptCompileJob(
      { root: ROOT, stackId: STACK_ID },
      {
        db: failingDb,
        compileLock: lock,
        runCompileJob: async () => {
          ran += 1;
        },
      },
    ),
  ).rejects.toBe(boom);
  expect(lock.asked).toEqual([[`kg:compile:stack:${STACK_ID}`]]);
  expect(lock.releases()).toBe(1);
  expect(ran).toBe(0);
});
