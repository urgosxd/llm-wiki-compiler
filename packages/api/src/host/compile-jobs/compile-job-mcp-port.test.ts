/**
 * @file packages/api/src/host/compile-jobs/compile-job-mcp-port.test.ts
 * @description T2/S2-S10: the host compile-job MCP port built on `acceptCompileJob`, wired into
 * the real wiki MCP server: exact accepted body, mode forwarding, detached runner launch,
 * busy and absent-port refusals that leave the job store unchanged, and the port builder's
 * file-mode answer.
 */
import { expect, it, vi } from "vitest";
import type { CompileJobCreatePort } from "@repo/wiki/mcp";
import type { CompileJobAccepted } from "../../../../wiki/src/services/compile-jobs/view.js";
import { createWikiMcpServer } from "../../../../wiki/src/mcp/server.js";
import {
  listCompileJobs,
  readCompileJob,
} from "../../../../wiki/src/services/compile-jobs/store.js";
import {
  COMPILE_JOBS_UNAVAILABLE_MESSAGE,
  type CompileJobAcceptDeps,
  type CompileJobRunContext,
} from "./api-compile-jobs.js";
import { compileJobCreatePortFor, compileJobMcpPortFor } from "./compile-job-mcp-port.js";
import { AT, STEP_NAMES, testLock } from "./compile-job-routes-harness.js";
import { createUnionMcpServer } from "../mcp-union.js";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import { stackHarnessRunner } from "../../../../../test/fixtures/stack-harness.js";
import { callTool, type McpToolEnvelope } from "../../../../../test/fixtures/mcp-test-env.js";

/** A run over throwaway Stacks labelled for this file. */
const withCompileStack = stackHarnessRunner("compile-job-mcp-port");

/** Project root handed to the port; the runner stub never touches it. */
const ROOT = "/tmp/compile-job-mcp-port-root";

/** A Stack id of the required shape for cases that never reach a database. */
const STACK_ID = "00000000-0000-4000-8000-0000000000aa";

/** The exact busy refusal the seam carries across the port. */
const BUSY_REFUSAL = {
  outcome: "refused",
  reason: "busy",
  message: "another compile is in progress",
};

/** Refuse to continue without a database: an unreachable harness proves nothing. */
function assertDatabase(harness: KgPostgresHarness): void {
  if (!harness.reachable) {
    throw new Error("no database reached this worker: the compile-job MCP port is void");
  }
}

/** Point both database names at the harness's own database for one call. */
function withHarnessEnv<T>(harness: KgPostgresHarness, work: () => Promise<T>): Promise<T> {
  const saved = { ...process.env };
  process.env["AKS_DATABASE_URL"] = harness.url;
  process.env["DATABASE_URL"] = harness.url;
  return work().finally(() => {
    process.env = saved;
  });
}

/** The structural port for one deps bag, requiring that the bag builds one. */
function portFor(deps: CompileJobAcceptDeps): CompileJobCreatePort {
  const port = compileJobCreatePortFor(deps);
  if (port === undefined) throw new Error("deps exist, so the port must exist");
  return port;
}

/** A wiki MCP server carrying the compiled-job port built from `deps`. */
function serverWith(deps: CompileJobAcceptDeps) {
  return createWikiMcpServer({ root: ROOT, version: "0", compileJobCreate: portFor(deps) });
}

/** Assert the refused payload envelope the wiki jsonResult builder answers with. */
function expectRefusedEnvelope(envelope: McpToolEnvelope, reason: string, message: string): void {
  const payload = { outcome: "refused", reason, message };
  expect(envelope).toEqual({
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: { result: payload },
  });
}

/** Deps with a held compile lock and a runner that counts invocations. */
function heldLockDeps(harness: KgPostgresHarness): {
  readonly deps: CompileJobAcceptDeps;
  readonly ran: () => number;
} {
  let ran = 0;
  return {
    deps: {
      db: harness.db,
      compileLock: testLock(false),
      runCompileJob: async () => {
        ran += 1;
      },
    },
    ran: () => ran,
  };
}

/** Assert the bare accepted envelope and return its payload typed for the case. */
function acceptedOf(envelope: McpToolEnvelope): CompileJobAccepted {
  expect(envelope.isError).toBeUndefined();
  const payload = envelope.structuredContent?.result as Record<string, unknown>;
  expect(Object.keys(payload).sort()).toEqual([
    "createdAt",
    "jobId",
    "kind",
    "mode",
    "stackId",
    "status",
    "steps",
  ]);
  expect(envelope.content).toEqual([{ type: "text", text: JSON.stringify(payload, null, 2) }]);
  return payload as unknown as CompileJobAccepted;
}

/** Assert the accepted payload's fixed fields and its five queued steps. */
function expectQueuedAccepted(accepted: CompileJobAccepted, stackId: string): void {
  expect(accepted).toMatchObject({ kind: "compile", stackId, status: "queued", createdAt: AT });
  expect(accepted.jobId).toMatch(/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/);
  expect(accepted.steps.map((step) => step.name)).toEqual(STEP_NAMES);
  expect(accepted.steps.every((step) => step.status === "queued")).toBe(true);
}

/** Create one compile-job call over the real wiki server for a Stack. */
async function createJob(
  harness: KgPostgresHarness,
  server: ReturnType<typeof createWikiMcpServer>,
  mode?: "changed" | "all",
): Promise<McpToolEnvelope> {
  const args = mode === undefined ? { stackId: harness.stackId } : { stackId: harness.stackId, mode };
  return await withHarnessEnv(harness, () => callTool(server, "compile_job_create", args));
}

it("maps acceptance to the exact CompileJobAccepted body with the changed default", async () => {
  await withCompileStack(async (harness) => {
    assertDatabase(harness);
    let seen: CompileJobRunContext | undefined;
    const lock = testLock();
    const server = serverWith({
      db: harness.db,
      compileLock: lock,
      runCompileJob: async (context) => {
        seen = context;
      },
      now: () => new Date(AT),
    });
    const envelope = await createJob(harness, server);
    const accepted = acceptedOf(envelope);
    expectQueuedAccepted(accepted, harness.stackId);
    expect(accepted.mode).toBe("changed");
    await vi.waitFor(() => expect(seen?.job.id).toBe(accepted.jobId));
    expect(seen?.mode).toBe("changed");
    expect((await readCompileJob(harness.db, harness.stackId, accepted.jobId))?.status).toBe(
      "running",
    );
    await vi.waitFor(() => expect(lock.releases()).toBe(1));
  });
}, 60_000);

it("returns while the detached runner is still blocked and releases the lock only after it ends", async () => {
  await withCompileStack(async (harness) => {
    assertDatabase(harness);
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let finished = false;
    const lock = testLock();
    const server = serverWith({
      db: harness.db,
      compileLock: lock,
      runCompileJob: async () => {
        await gate;
        finished = true;
      },
    });
    const accepted = acceptedOf(await createJob(harness, server));
    expect(accepted.status).toBe("queued");
    expect(finished).toBe(false);
    expect(lock.releases()).toBe(0);
    release();
    await vi.waitFor(() => expect(lock.releases()).toBe(1));
    expect(finished).toBe(true);
  });
}, 60_000);

it("forwards an explicit mode all to the row, accepted body and runner", async () => {
  await withCompileStack(async (harness) => {
    assertDatabase(harness);
    let seenMode: string | undefined;
    const server = serverWith({
      db: harness.db,
      compileLock: testLock(),
      runCompileJob: async (context) => {
        seenMode = context.mode;
      },
    });
    const envelope = await createJob(harness, server, "all");
    const accepted = acceptedOf(envelope);
    expect(accepted.mode).toBe("all");
    expect((await readCompileJob(harness.db, harness.stackId, accepted.jobId))?.mode).toBe("all");
    await vi.waitFor(() => expect(seenMode).toBe("all"));
  });
}, 60_000);

it("maps a held lock to the busy refused payload and creates no job row", async () => {
  await withCompileStack(async (harness) => {
    assertDatabase(harness);
    const busy = heldLockDeps(harness);
    const envelope = await createJob(harness, serverWith(busy.deps));
    expectRefusedEnvelope(envelope, BUSY_REFUSAL.reason, BUSY_REFUSAL.message);
    expect(busy.ran()).toBe(0);
    expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([]);
  });
}, 60_000);

it("answers the exact seam unavailable refusal with no port and stores no job", async () => {
  await withCompileStack(async (harness) => {
    assertDatabase(harness);
    const server = createWikiMcpServer({ root: ROOT, version: "0" });
    const envelope = await createJob(harness, server);
    expectRefusedEnvelope(envelope, "jobs_unavailable", COMPILE_JOBS_UNAVAILABLE_MESSAGE);
    expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([]);
  });
}, 60_000);

it("forwards the compile-job port through the union factory", async () => {
  await withCompileStack(async (harness) => {
    assertDatabase(harness);
    const busy = heldLockDeps(harness);
    const server = createUnionMcpServer({
      root: ROOT,
      version: "0",
      includeGraph: false,
      compileJobCreate: portFor(busy.deps),
    });
    const envelope = await createJob(harness, server);
    expectRefusedEnvelope(envelope, BUSY_REFUSAL.reason, BUSY_REFUSAL.message);
    expect(busy.ran()).toBe(0);
  });
}, 60_000);

it("maps a seam port built without a database or runner to jobs_unavailable", async () => {
  const port = portFor({});
  expect(await port({ root: ROOT, stackId: STACK_ID })).toEqual({
    outcome: "refused",
    reason: "jobs_unavailable",
    message: COMPILE_JOBS_UNAVAILABLE_MESSAGE,
  });
});

it("builds no port in file mode and a port when a database is configured", async () => {
  expect(compileJobMcpPortFor({ AKS_DATABASE_URL: "", DATABASE_URL: "" })).toBeUndefined();
  await withCompileStack(async (harness) => {
    assertDatabase(harness);
    const port = compileJobMcpPortFor({
      ...process.env,
      AKS_DATABASE_URL: harness.url,
      DATABASE_URL: harness.url,
    });
    expect(typeof port).toBe("function");
  });
}, 60_000);
