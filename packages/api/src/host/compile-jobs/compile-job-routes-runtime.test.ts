/**
 * @file packages/api/src/host/compile-jobs/compile-job-routes-runtime.test.ts
 * @description T6/S6/S7: per-step deadline and partial status observed through reads, the
 * engine-off prose skip with no vendor call, and the host boot reap + route wiring.
 */
import { afterEach, expect, it, vi } from "vitest";
import { rm } from "node:fs/promises";
import { buildViewerSnapshot } from "@repo/wiki/viewer-snapshot";
import { startHost, type HostHandle } from "../server.js";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import type { CompileJob } from "../../../../wiki/src/services/compile-jobs/types.js";
import { createProseStep } from "./compile-job-prose-step.js";
import type { CompileJobStep } from "./compile-job-seams.js";
import {
  compileRouteDepsForTest,
  settledView,
  stackQuery,
  stepNamed,
  testLock,
  waitForView,
  withCompileRouteEnv,
  acceptJob,
} from "./compile-job-routes-harness.js";
import { createCompileJob, readCompileJob } from "../../../../wiki/src/services/compile-jobs/store.js";
import { scratchProjectRoot } from "../../../../../test/fixtures/host-scratch.js";
import { stackHarnessRunner } from "../../../../../test/fixtures/stack-harness.js";

/** A run over throwaway Stacks labelled for this file. */
const withCompileStack = stackHarnessRunner("compile-job-routes-runtime");

/** A step that never settles, for the deadline case. */
const hangingStep: CompileJobStep = () => new Promise(() => undefined);

/** Assert the boot-reaped job is still listed and explained on the live host route. */
async function expectBootReaped(
  handle: HostHandle,
  harness: KgPostgresHarness,
  job: CompileJob,
  longAgo: string,
): Promise<void> {
  const res = await fetch(
    `http://${handle.host}:${handle.port}/api/compile/jobs${stackQuery(harness.stackId)}`,
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { jobs: Record<string, unknown>[] };
  expect(body.jobs).toHaveLength(1);
  expect(body.jobs[0]).toMatchObject({
    id: job.id,
    kind: "compile",
    stackId: harness.stackId,
    status: "failed",
    statusReason: {
      reason: `abandoned: no update since ${longAgo}; the process that owned it stopped`,
      kind: "derived",
    },
  });
  expect((await readCompileJob(harness.db, harness.stackId, job.id))?.status).toBe("failed");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("marks an expired per-step deadline failed and the later steps skipped, observed via GET", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      const deps = compileRouteDepsForTest(
        harness,
        testLock(),
        { wiki: hangingStep },
        { deadlinesMs: { wiki: 10 } },
      );
      const jobId = await acceptJob(deps, harness.stackId);
      const view = await waitForView(deps, harness.stackId, jobId, settledView);
      const deadline = "deadline exceeded: step 'wiki' did not finish within 10ms";
      expect(view["status"]).toBe("failed");
      expect(stepNamed(view, "wiki")).toMatchObject({ status: "failed", reasons: [deadline] });
      for (const name of ["kg", "lintKg", "lintCorpus", "prose"] as const) {
        expect(stepNamed(view, name)).toMatchObject({
          status: "skipped",
          reasons: ["previous step 'wiki' failed"],
        });
      }
      expect(view["statusReason"]).toEqual({ reason: deadline, kind: "observed" });
    });
  });
}, 60_000);

it("skips prose with an explicit engine-off reason, no vendor call, and a partial read status", async () => {
  await withCompileStack(async (harness) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await withCompileRouteEnv(
      harness,
      { LLMWIKI_CONTRADICTION_ENGINE: undefined, TYPESAFE_API_KEY: "   " },
      async () => {
        const deps = compileRouteDepsForTest(harness, testLock(), { prose: createProseStep() });
        const jobId = await acceptJob(deps, harness.stackId);
        const view = await waitForView(deps, harness.stackId, jobId, settledView);
        expect(view["status"]).toBe("partial");
        const prose = stepNamed(view, "prose");
        expect(prose["status"]).toBe("skipped");
        expect(prose["summary"]).toContain('scope "all"');
        expect(prose["reasons"]).toEqual([
          'prose step skipped: contradiction engine is off (LLMWIKI_CONTRADICTION_ENGINE is not "1")',
          'prose step skipped: contradiction engine is off (TYPESAFE_API_KEY is empty)',
        ]);
        expect(stepNamed(view, "lintCorpus")["status"]).toBe("ok");
        expect(fetchSpy).not.toHaveBeenCalled();
      },
    );
  });
}, 60_000);

it("reaps a stalled compile job at host boot and serves it through the wired host route", async () => {
  await withCompileStack(async (harness) => {
    const root = await scratchProjectRoot("compile-job-boot-");
    const longAgo = "2020-01-01T00:00:00.000Z";
    try {
      await withCompileRouteEnv(harness, { LLMWIKI_INGEST_JOB_STUCK_AFTER_MS: "1000" }, async () => {
        const job = await createCompileJob(harness.db, harness.stackId, { now: new Date(longAgo) });
        const handle = await startHost({
          viewerSnapshot: await buildViewerSnapshot(root),
          port: 0,
          projectRoot: root,
          includeGraph: false,
        });
        try {
          await expectBootReaped(handle, harness, job, longAgo);
        } finally {
          await handle.close();
        }
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}, 60_000);
