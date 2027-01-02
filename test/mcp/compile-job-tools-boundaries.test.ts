import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveCompileJob, readCompileJob, listCompileJobs } from "../../packages/wiki/src/services/compile-jobs/store.js";
import { queuedCompileSteps, type CompileJob } from "../../packages/wiki/src/services/compile-jobs/types.js";
import { INGEST_JOB_STUCK_AFTER_ENV_VAR } from "../../packages/wiki/src/utils/constants.js";
import { createProbeStack, type ProbeStack } from "../dimensions/harness-lifecycle.js";
import { createEnvSnapshot } from "../fixtures/env-snapshot.js";
import { scratchProjectRoot } from "../fixtures/host-scratch.js";
import { buildServer, callTool } from "../fixtures/mcp-test-env.js";

const STAMP = "2020-01-01T00:00:00.000Z";
const ID = "cmp_01J8ZQK4N7Q9V0R2T4X6B8D0FR";
let stack: ProbeStack;
let root: string;
const env = createEnvSnapshot(["AKS_STACK_ID", "AKS_DATABASE_URL", INGEST_JOB_STUCK_AFTER_ENV_VAR]);

beforeEach(async () => {
  root = await scratchProjectRoot("compile-job-boundaries-");
  stack = await createProbeStack("compile-job-boundaries");
  env.setEnv({ ...stack.env(), [INGEST_JOB_STUCK_AFTER_ENV_VAR]: "1000" });
});

afterEach(async () => {
  env.restore();
  await stack.harness.cleanup();
  await rm(root, { recursive: true, force: true });
});

function stalledJob(): CompileJob {
  return {
    id: ID, status: "running", mode: "changed", createdAt: STAMP, updatedAt: STAMP,
    steps: queuedCompileSteps(),
    lint: { verdict: "proceed", byDimension: {}, findingsByDimension: {} },
    dimensions: [],
  };
}

async function call(name: string, args: Record<string, unknown>) {
  return await callTool(buildServer(root), name, args);
}

describe("compile-job tool boundaries (verifier probes)", () => {
  it("refuses empty and malformed jobId with the exact plain-text message (S2)", async () => {
    if (!stack.harness.reachable) return;
    for (const jobId of ["", "not-a-cmp-id"]) {
      const e = await call("compile_job_status", { jobId, stackId: stack.harness.stackId });
      expect(e.isError).toBe(true);
      expect(e.structuredContent).toBeUndefined();
      expect(e.content).toEqual([{ type: "text", text: `No compile job '${jobId}' for this Stack.` }]);
    }
  }, 60_000);

  it("returns exactly the CompileJobView keys with stalled fields (S3)", async () => {
    if (!stack.harness.reachable) return;
    await saveCompileJob(stack.harness.db, stack.harness.stackId, stalledJob());
    const e = await call("compile_job_status", { jobId: ID, stackId: stack.harness.stackId });
    const view = e.structuredContent?.result as Record<string, unknown>;
    expect(Object.keys(view).sort()).toEqual([
      "createdAt", "dimensions", "id", "kind", "lint", "mode", "source", "stackId",
      "stalledSince", "status", "statusReason", "steps", "updatedAt",
    ]);
    expect(view.stalledSince).toBe(STAMP);
  }, 60_000);

  it("leaves the stored row byte-identical and creates no job (S4)", async () => {
    if (!stack.harness.reachable) return;
    const db = stack.harness.db;
    const stackId = stack.harness.stackId;
    await saveCompileJob(db, stackId, stalledJob());
    const before = JSON.stringify(await readCompileJob(db, stackId, ID));
    await call("compile_jobs_list", { stackId });
    await call("compile_job_status", { jobId: ID, stackId });
    expect(JSON.stringify(await readCompileJob(db, stackId, ID))).toBe(before);
    expect(await listCompileJobs(db, stackId)).toHaveLength(1);
  }, 60_000);
});
