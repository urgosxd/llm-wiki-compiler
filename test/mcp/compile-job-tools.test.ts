/**
 * @file test/mcp/compile-job-tools.test.ts
 * @description The compile-job MCP tools answering from the durable row, proven by calling them.
 *
 * The tools project every read through `compileJobViewOf`, so a row seeded through the store
 * is what a client must see back — including the derived `statusReason`/`stalledSince` the
 * HTTP compile-job routes attach, and neither on a settled row. Both tools are read-only:
 * the last case re-reads the stored snapshot after calling them and finds it byte-equal.
 *
 * The stuck bound is pinned to ONE SECOND through the environment the tools read, so a row
 * stamped in 2020 is stalled by construction and nothing here sleeps.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  listCompileJobs,
  readCompileJob,
  saveCompileJob,
} from "../../packages/wiki/src/services/compile-jobs/store.js";
import {
  queuedCompileSteps,
  type CompileJob,
} from "../../packages/wiki/src/services/compile-jobs/types.js";
import type { ProbeStack } from "../dimensions/harness-lifecycle.js";
import { useIngestJobSurface } from "../fixtures/ingest-job-rows.js";
import { buildServer, callTool, type McpToolEnvelope } from "../fixtures/mcp-test-env.js";

/** Fixed instants, so no assertion depends on the wall clock. */
const STAMP = "2020-01-01T00:00:00.000Z";
const LATER = "2020-01-02T00:00:00.000Z";

/** The bound these tools are told to use, in milliseconds. */
const BOUND_MS = "1000";

/** The two compile-job ids this suite seeds. */
const JOB_ID = "cmp_01J8ZQK4N7Q9V0R2T4X6B8D0FR";
const SETTLED_ID = "cmp_01J8ZQK4N7Q9V0R2T4X6B8D0FS";

const surface = useIngestJobSurface("compile-job-tools", BOUND_MS);

let stack: ProbeStack;
beforeEach(() => {
  stack = surface.stack();
});

/**
 * A well-formed compile-job snapshot.
 *
 * @param overrides - Fields this case replaces.
 * @returns The snapshot to store.
 */
function compileJob(overrides: Partial<CompileJob> = {}): CompileJob {
  return {
    id: JOB_ID,
    status: "done",
    mode: "changed",
    createdAt: STAMP,
    updatedAt: STAMP,
    steps: queuedCompileSteps(),
    lint: { verdict: "proceed", byDimension: {}, findingsByDimension: {} },
    dimensions: [],
    ...overrides,
  };
}

/** A settled job carrying a non-empty step, dimension outcome and lint snapshot. */
function fullJob(): CompileJob {
  return compileJob({
    steps: [
      {
        name: "wiki",
        status: "ok",
        startedAt: STAMP,
        endedAt: LATER,
        summary: "wiki compiled",
        counts: { pages: 2 },
        reasons: [],
      },
      ...queuedCompileSteps().slice(1),
    ],
    dimensions: [{ name: "wiki", status: "succeeded", summary: "2 pages" }],
  });
}

/** Call one compile-job tool against a freshly built server. */
async function call(name: string, args: Record<string, unknown>): Promise<McpToolEnvelope> {
  return await callTool(buildServer(surface.root()), name, args);
}

/** The payload a tool answered with, or a failure naming the envelope. */
function resultOf(envelope: McpToolEnvelope): Record<string, unknown> {
  expect(envelope.isError ?? false).toBe(false);
  return envelope.structuredContent?.result as Record<string, unknown>;
}

/** Join the text blocks of a tool envelope, which is all a client can branch on. */
function textOf(envelope: McpToolEnvelope): string {
  return envelope.content.map((block) => block.text).join("");
}

describe("compile_jobs_list over MCP", () => {
  it("returns exactly a { jobs } payload with every CompileJobView field", async () => {
    if (!stack.harness.reachable) return;
    const seeded = fullJob();
    await saveCompileJob(stack.harness.db, stack.harness.stackId, seeded);

    const payload = resultOf(await call("compile_jobs_list", { stackId: stack.harness.stackId }));

    expect(Object.keys(payload)).toEqual(["jobs"]);
    expect(payload.jobs).toEqual([
      {
        id: seeded.id,
        kind: "compile",
        stackId: stack.harness.stackId,
        source: "recompile",
        status: "done",
        mode: "changed",
        createdAt: STAMP,
        updatedAt: STAMP,
        steps: seeded.steps,
        dimensions: seeded.dimensions,
        lint: seeded.lint,
      },
    ]);
  }, 60_000);
});

describe("compile_job_status over MCP", () => {
  it("returns the CompileJobView for one job id", async () => {
    if (!stack.harness.reachable) return;
    const seeded = fullJob();
    await saveCompileJob(stack.harness.db, stack.harness.stackId, seeded);

    const payload = resultOf(
      await call("compile_job_status", { jobId: seeded.id, stackId: stack.harness.stackId }),
    );

    expect(payload).toEqual({
      id: seeded.id,
      kind: "compile",
      stackId: stack.harness.stackId,
      source: "recompile",
      status: "done",
      mode: "changed",
      createdAt: STAMP,
      updatedAt: STAMP,
      steps: seeded.steps,
      dimensions: seeded.dimensions,
      lint: seeded.lint,
    });
  }, 60_000);
});

describe("derived status pass-through on a stalled row over MCP", () => {
  it("attaches statusReason and stalledSince to a stalled row on both tools", async () => {
    if (!stack.harness.reachable) return;
    const stale = compileJob({ status: "running", updatedAt: STAMP });
    await saveCompileJob(stack.harness.db, stack.harness.stackId, stale);

    const status = resultOf(
      await call("compile_job_status", { jobId: JOB_ID, stackId: stack.harness.stackId }),
    );
    const listed = resultOf(
      await call("compile_jobs_list", { stackId: stack.harness.stackId }),
    ) as { jobs: Array<Record<string, unknown>> };

    const expected = {
      reason: `no progress since ${STAMP}; the owning process may have stopped`,
      kind: "derived",
    };
    expect(status.statusReason).toEqual(expected);
    expect(status.stalledSince).toBe(STAMP);
    expect(listed.jobs[0]?.statusReason).toEqual(expected);
    expect(listed.jobs[0]?.stalledSince).toBe(STAMP);
  }, 60_000);
});

describe("derived status pass-through on a settled row over MCP", () => {
  it("leaves both fields absent on a settled row and lists newest transition first", async () => {
    if (!stack.harness.reachable) return;
    await saveCompileJob(
      stack.harness.db,
      stack.harness.stackId,
      compileJob({ status: "running", updatedAt: STAMP }),
    );
    await saveCompileJob(
      stack.harness.db,
      stack.harness.stackId,
      compileJob({ id: SETTLED_ID, status: "done", updatedAt: LATER }),
    );

    const status = resultOf(
      await call("compile_job_status", { jobId: SETTLED_ID, stackId: stack.harness.stackId }),
    );
    const listed = resultOf(
      await call("compile_jobs_list", { stackId: stack.harness.stackId }),
    ) as { jobs: Array<Record<string, unknown>> };

    expect(status).not.toHaveProperty("statusReason");
    expect(status).not.toHaveProperty("stalledSince");
    expect(listed.jobs.map((job) => job.id)).toEqual([SETTLED_ID, JOB_ID]);
    expect(listed.jobs[0]).not.toHaveProperty("statusReason");
    expect(listed.jobs[0]).not.toHaveProperty("stalledSince");
  }, 60_000);
});

describe("refusals over MCP", () => {
  it("refuses a missing job with the exact plain-text message and no structured code", async () => {
    if (!stack.harness.reachable) return;

    const envelope = await call("compile_job_status", {
      jobId: JOB_ID,
      stackId: stack.harness.stackId,
    });

    expect(envelope.isError).toBe(true);
    expect(envelope.structuredContent).toBeUndefined();
    expect(envelope.content).toEqual([
      { type: "text", text: `No compile job '${JOB_ID}' for this Stack.` },
    ]);
  }, 60_000);

  it("refuses an unknown Stack on both tools with the shared Stack refusal", async () => {
    if (!stack.harness.reachable) return;
    const unknown = "0b6d1f2e-3c4a-4b5c-8d9e-0f1a2b3c4d5e";

    const listed = await call("compile_jobs_list", { stackId: unknown });
    const status = await call("compile_job_status", { jobId: JOB_ID, stackId: unknown });

    for (const envelope of [listed, status]) {
      expect(envelope.isError).toBe(true);
      expect(textOf(envelope)).toBe(`No Stack '${unknown}' exists.`);
    }
  }, 60_000);
});

describe("read-only scope over MCP", () => {
  it("leaves the stored job and listing untouched after both tool calls", async () => {
    if (!stack.harness.reachable) return;
    const db = stack.harness.db;
    const stackId = stack.harness.stackId;
    const seeded = fullJob();
    await saveCompileJob(db, stackId, seeded);
    const before = await readCompileJob(db, stackId, seeded.id);

    resultOf(await call("compile_jobs_list", { stackId }));
    resultOf(await call("compile_job_status", { jobId: seeded.id, stackId }));

    expect(await readCompileJob(db, stackId, seeded.id)).toEqual(before);
    expect(await listCompileJobs(db, stackId)).toEqual([before]);
  }, 60_000);
});
