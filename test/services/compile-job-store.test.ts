/**
 * @file test/services/compile-job-store.test.ts
 * @description S1: the durable compile-job store on `wiki.compile_job`.
 *
 * ## What each case pins
 *
 * A job is minted `cmp_<ULID>`, read back from Postgres through `withTenant`, and
 * isolated per Stack, because the table's RLS policy is inert under the test role
 * (page-store.ts explains why the explicit predicate is the guarantee). The upsert
 * guard refuses a snapshot older than the stored row so a late write cannot undo a
 * settle, and the listing is capped at the same 50 the ingest queue publishes.
 */
import { describe, expect, it } from "vitest";
import {
  createCompileJob,
  listCompileJobs,
  readCompileJob,
  saveCompileJob,
} from "../../packages/wiki/src/services/compile-jobs/store.js";
import { mintCompileJobId } from "../../packages/wiki/src/services/compile-jobs/id.js";
import type { CompileJob } from "../../packages/wiki/src/services/compile-jobs/types.js";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { stackHarnessRunner } from "../fixtures/stack-harness.js";

/** A run over throwaway Stacks labelled for this file. */
const withCompileStack = stackHarnessRunner("compile-job-store");

/**
 * Refuse to continue without a database: an unreachable harness proves nothing.
 *
 * Called at the TOP of every case, before any assertion, so a missing database fails
 * loudly instead of reporting a green suite that never measured the durable store.
 *
 * @param harness - The throwaway Stack this case owns.
 */
function requireDatabase(harness: KgPostgresHarness): void {
  expect(harness.reachable, "no database reached this worker: the durable store is void").toBe(
    true,
  );
}

/** Creation instant shared by the cases below; fixed so nothing depends on "now". */
const BASE_AT = "2024-06-01T00:00:00.000Z";

/** A later transition instant, used by the monotonic-guard case. */
const LATER = "2024-06-01T00:00:05.000Z";

/**
 * A finished snapshot carrying non-default step, dimension and lint values.
 *
 * @param created - The freshly created job to build on.
 * @returns The updated snapshot written by the jsonb round-trip case.
 */
function finishedSnapshot(created: CompileJob): CompileJob {
  const steps = created.steps.map((step, index) =>
    index === 0
      ? {
          ...step,
          status: "ok" as const,
          startedAt: BASE_AT,
          endedAt: LATER,
          summary: "compiled 3 pages",
          counts: { pages: 3 },
          reasons: ["compiled"],
        }
      : step,
  );
  return {
    ...created,
    status: "done",
    updatedAt: LATER,
    steps,
    dimensions: [{ name: "wiki", status: "succeeded", summary: "3 pages" }],
    lint: {
      verdict: "proceed",
      byDimension: {
        wiki: { findingCount: 0, findingsByThreat: {}, untieredCount: 0, blocked: false },
      },
      findingsByDimension: { wiki: { findings: [], truncated: false, omittedCount: 0 } },
    },
  };
}

describe("durable compile-job identity", () => {
  it("mints a cmp_<ULID> id and reads the job back from the database", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const job = await createCompileJob(harness.db, harness.stackId, { now: new Date(BASE_AT) });
      const names = job.steps.map((step) => step.name);

      expect(job.id).toMatch(/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(mintCompileJobId()).toMatch(/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(job.status).toBe("running");
      expect(names).toEqual(["wiki", "kg", "lintKg", "lintCorpus", "prose"]);
      expect(await readCompileJob(harness.db, harness.stackId, job.id)).toEqual(job);
    });
  }, 60_000);
});

describe("durable compile-job tenant isolation", () => {
  it("keeps one Stack's row invisible to another tenant", async () => {
    await withCompileStack(async (owner) => {
      requireDatabase(owner);
      await withCompileStack(async (stranger) => {
        requireDatabase(stranger);
        const job = await createCompileJob(owner.db, owner.stackId, { now: new Date(BASE_AT) });

        expect(await readCompileJob(stranger.db, stranger.stackId, job.id)).toBeUndefined();
        expect(await listCompileJobs(stranger.db, stranger.stackId)).toEqual([]);
        expect(await readCompileJob(owner.db, owner.stackId, job.id)).toEqual(job);
      });
    });
  }, 60_000);
});

describe("durable compile-job jsonb round-trip", () => {
  it("round-trips steps, lint and dimensions through the jsonb columns", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const created = await createCompileJob(harness.db, harness.stackId, {
        now: new Date(BASE_AT),
      });
      const updated = finishedSnapshot(created);

      await saveCompileJob(harness.db, harness.stackId, updated);

      expect(await readCompileJob(harness.db, harness.stackId, created.id)).toEqual(updated);
      expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([updated]);
    });
  }, 60_000);
});

describe("durable compile-job monotonic guard", () => {
  it("refuses an older snapshot and applies an equal or newer updated_at", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const created = await createCompileJob(harness.db, harness.stackId, {
        now: new Date(BASE_AT),
      });
      const newer: CompileJob = { ...created, status: "done", updatedAt: LATER };
      await saveCompileJob(harness.db, harness.stackId, newer);

      const stale: CompileJob = { ...created, status: "failed", updatedAt: BASE_AT };
      await saveCompileJob(harness.db, harness.stackId, stale);
      expect(await readCompileJob(harness.db, harness.stackId, created.id)).toEqual(newer);

      const equal: CompileJob = { ...newer, status: "partial" };
      await saveCompileJob(harness.db, harness.stackId, equal);
      const read = await readCompileJob(harness.db, harness.stackId, created.id);
      expect(read?.status).toBe("partial");
    });
  }, 60_000);
});

describe("durable compile-job listing cap", () => {
  it("lists at most 50 jobs per Stack, newest first", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const base = Date.parse(BASE_AT);
      for (let index = 0; index < 52; index += 1) {
        await createCompileJob(harness.db, harness.stackId, {
          now: new Date(base + index * 1000),
        });
      }

      const listed = await listCompileJobs(harness.db, harness.stackId, 100);

      expect(listed).toHaveLength(50);
      expect(listed[0]?.updatedAt).toBe(new Date(base + 51 * 1000).toISOString());
      expect(listed[49]?.updatedAt).toBe(new Date(base + 2 * 1000).toISOString());
      expect(await listCompileJobs(harness.db, harness.stackId, 2)).toHaveLength(2);
    });
  }, 60_000);
});
