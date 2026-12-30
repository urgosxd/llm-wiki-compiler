/**
 * @file test/services/compile-job-mode.test.ts
 * @description T4/S4/S6: the durable compile-job `mode` column — default `changed`, explicit
 * `all`, stored round-trip and parse validation, and its projection onto the view and 202 body.
 *
 * Cases read through the public store/view interfaces only; the pure parse cases drive
 * `parseStoredCompileJob` directly so an unreadable mode is pinned without writing bad rows.
 */
import { describe, expect, it } from "vitest";
import {
  createCompileJob,
  listCompileJobs,
  parseStoredCompileJob,
  readCompileJob,
  saveCompileJob,
  type StoredCompileJobRow,
} from "../../packages/wiki/src/services/compile-jobs/store.js";
import {
  compileJobAcceptedOf,
  compileJobViewOf,
} from "../../packages/wiki/src/services/compile-jobs/view.js";
import { queuedCompileSteps } from "../../packages/wiki/src/services/compile-jobs/types.js";
import type { CompileJob } from "../../packages/wiki/src/services/compile-jobs/types.js";
import type { JobStatusOptions } from "../../packages/wiki/src/services/ingest/jobs/status.js";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { stackHarnessRunner } from "../fixtures/stack-harness.js";

/** A run over throwaway Stacks labelled for this file. */
const withCompileStack = stackHarnessRunner("compile-job-mode");

/** A well-formed Stack id for pure view projections. */
const STACK_ID = "0b6d1f2e-3c4a-4b5c-8d9e-0f1a2b3c4d5e";

/** Creation instant fixed for every job this file creates. */
const AT = "2024-06-01T00:00:00.000Z";

/** Clock and bound for the pure view projection. */
const OPTIONS: JobStatusOptions = { now: new Date(AT), stuckAfterMs: 60_000 };

/** Refuse to continue without a database: an unreachable harness proves nothing. */
function requireDatabase(harness: KgPostgresHarness): void {
  expect(harness.reachable, "no database reached this worker: the durable store is void").toBe(
    true,
  );
}

/** One raw database row carrying the given mode value. */
function storedRow(mode: unknown): StoredCompileJobRow {
  return {
    job_id: "cmp_01J8ZQK4N7Q9V0R2T4X6B8D0FR",
    status: "running",
    mode,
    steps: [],
    lint: {},
    dimensions: [],
    created_at: AT,
    updated_at: AT,
  };
}

describe("compile-job stored mode parsing", () => {
  it("parses a stored row carrying changed or all", () => {
    expect(parseStoredCompileJob(storedRow("changed"))?.mode).toBe("changed");
    expect(parseStoredCompileJob(storedRow("all"))?.mode).toBe("all");
  });

  it("declines a row whose stored mode is unknown or absent", () => {
    expect(parseStoredCompileJob(storedRow("bogus"))).toBeUndefined();
    expect(parseStoredCompileJob(storedRow(""))).toBeUndefined();
    expect(parseStoredCompileJob(storedRow(undefined))).toBeUndefined();
  });
});

describe("createCompileJob mode default and persistence", () => {
  it("persists changed by default and all when requested", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const changed = await createCompileJob(harness.db, harness.stackId, { now: new Date(AT) });
      const all = await createCompileJob(harness.db, harness.stackId, {
        now: new Date(AT),
        mode: "all",
      });

      expect(changed.mode).toBe("changed");
      expect(all.mode).toBe("all");
      expect(await readCompileJob(harness.db, harness.stackId, changed.id)).toEqual(changed);
      expect(await readCompileJob(harness.db, harness.stackId, all.id)).toEqual(all);
      const listed = await listCompileJobs(harness.db, harness.stackId);
      expect(listed.map((job) => job.mode).sort()).toEqual(["all", "changed"]);
    });
  }, 60_000);

  it("round-trips the mode through a whole-snapshot save", async () => {
    await withCompileStack(async (harness) => {
      requireDatabase(harness);
      const created = await createCompileJob(harness.db, harness.stackId, {
        now: new Date(AT),
        mode: "all",
      });
      const later: CompileJob = {
        ...created,
        status: "done",
        updatedAt: "2024-06-01T00:00:05.000Z",
      };

      await saveCompileJob(harness.db, harness.stackId, later);
      const read = await readCompileJob(harness.db, harness.stackId, created.id);

      expect(read).toEqual(later);
      expect(read?.mode).toBe("all");
    });
  }, 60_000);
});

describe("compile-job view and accepted payload carry mode", () => {
  it("projects the persisted mode onto the view and the 202 acceptance body", () => {
    const job: CompileJob = {
      id: "cmp_01J8ZQK4N7Q9V0R2T4X6B8D0FR",
      status: "running",
      mode: "all",
      createdAt: AT,
      updatedAt: AT,
      steps: queuedCompileSteps(),
      lint: { verdict: "proceed", byDimension: {}, findingsByDimension: {} },
      dimensions: [],
    };

    const view = compileJobViewOf(job, STACK_ID, OPTIONS);

    expect(view.mode).toBe("all");
    expect(compileJobAcceptedOf(view).mode).toBe("all");
  });
});
