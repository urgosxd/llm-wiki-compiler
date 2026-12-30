/**
 * @file packages/api/src/host/compile-jobs/compile-job-routes.test.ts
 * @description T6/S6/S7: the additive `POST /api/compile/jobs` route, its refusals and the
 * unchanged synchronous `POST /api/compile` contract.
 */
import { it, expect } from "vitest";
import { rm } from "node:fs/promises";
import type { ProseCandidatesRequest } from "@repo/foundation/prose-candidates-port";
import { parseContradictionEngineConfig } from "../../../../llmwiki-kg/ts/src/core/contradiction/engine-config.js";
import { acquireLock, releaseLock } from "@repo/wiki/utils-lock";
import type { ApiDeps } from "../api.js";
import { createProseStep } from "./compile-job-prose-step.js";
import type { CompileJobStep } from "./compile-job-seams.js";
import {
  AT,
  STEP_NAMES,
  TEST_BIND,
  answerRoute,
  compileRouteDepsForTest,
  okSteps,
  settledView,
  stackQuery,
  stepNamed,
  testLock,
  waitForView,
  withCompileRouteEnv,
} from "./compile-job-routes-harness.js";
import { listCompileJobs } from "../../../../wiki/src/services/compile-jobs/store.js";
import { stackIdProblem } from "@repo/foundation";
import { scratchProjectRoot } from "../../../../../test/fixtures/host-scratch.js";
import { stackHarnessRunner } from "../../../../../test/fixtures/stack-harness.js";

/** A run over throwaway Stacks labelled for this file. */
const withCompileStack = stackHarnessRunner("compile-job-routes");

/** The five queued step records a fresh 202 payload carries. */
const QUEUED_STEPS = STEP_NAMES.map((name) => ({
  name,
  status: "queued",
  startedAt: null,
  endedAt: null,
  summary: "",
  counts: {},
  reasons: [],
}));

/** A prose step that reaches the candidate port and bills no vendor (empty candidate set). */
function proseWithEmptyPort(seen: ProseCandidatesRequest[]): CompileJobStep {
  const runtime = {
    client: { decide: () => Promise.reject(new Error("vendor must not be called")) },
    model: "jev-test",
    config: parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" }),
  };
  return createProseStep({
    runtime,
    port: { read: (request) => { seen.push(request); return Promise.resolve([]); } },
  });
}

it("answers 202 with the queued view and completes through the wired prose step", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      const seen: ProseCandidatesRequest[] = [];
      const lock = testLock();
      const deps = compileRouteDepsForTest(harness, lock, okSteps({ prose: proseWithEmptyPort(seen) }));
      const accepted = await answerRoute("POST", `/api/compile/jobs${stackQuery(harness.stackId)}`, deps);
      expect(accepted.status).toBe(202);
      expect(accepted.json).toEqual({
        jobId: expect.stringMatching(/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/),
        kind: "compile",
        stackId: harness.stackId,
        status: "queued",
        mode: "changed",
        createdAt: AT,
        steps: QUEUED_STEPS,
      });
      const jobId = String(accepted.json["jobId"]);
      const view = await waitForView(deps, harness.stackId, jobId, settledView);
      expect(view["status"]).toBe("done");
      expect((view["steps"] as { status: string }[]).map((step) => step.status)).toEqual([
        "ok", "ok", "ok", "ok", "ok",
      ]);
      expect(stepNamed(view, "prose")["summary"]).toContain('scope "all"');
      expect(stepNamed(view, "prose")["counts"]).toMatchObject({ billablePairCeiling: 0 });
      expect(seen).toEqual([{ stackId: harness.stackId, changeSet: { scope: "all" } }]);
      expect(lock.releases()).toBe(1);
    });
  });
}, 60_000);

it("answers 409 busy without creating any job when the Stack lock is held", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      const lock = testLock(false);
      const deps = compileRouteDepsForTest(harness, lock);
      const res = await answerRoute("POST", `/api/compile/jobs${stackQuery(harness.stackId)}`, deps);
      expect(res.status).toBe(409);
      expect(res.json).toEqual({ error: { code: "busy", message: "another compile is in progress" } });
      expect(lock.asked).toEqual([[`kg:compile:stack:${harness.stackId}`]]);
      expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([]);
    });
  });
}, 60_000);

it("answers 503 jobs_unavailable before Stack settlement when compile-job deps are unwired", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      const routes: readonly (readonly [string, string])[] = [
        ["POST", "/api/compile/jobs"],
        ["GET", "/api/compile/jobs"],
        ["GET", "/api/compile/jobs/cmp_missing"],
      ];
      for (const [method, route] of routes) {
        const res = await answerRoute(method, route, { viewerConfig: TEST_BIND });
        expect(res.status).toBe(503);
        expect(res.json).toEqual({
          error: { code: "jobs_unavailable", message: "this host does not track compile jobs" },
        });
      }
      const noRunner = await answerRoute(
        "POST",
        `/api/compile/jobs${stackQuery(harness.stackId)}`,
        { compileJobs: { db: harness.db } },
      );
      expect(noRunner.status).toBe(503);
      expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([]);
    });
  });
}, 60_000);

it("rejects cross-site compile-job requests with 403 and creates no job", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      const lock = testLock();
      const deps = compileRouteDepsForTest(harness, lock);
      const routes: readonly (readonly [string, string])[] = [
        ["POST", `/api/compile/jobs${stackQuery(harness.stackId)}`],
        ["GET", `/api/compile/jobs${stackQuery(harness.stackId)}`],
        ["GET", `/api/compile/jobs/cmp_missing${stackQuery(harness.stackId)}`],
      ];
      for (const [method, route] of routes) {
        const res = await answerRoute(method, route, deps, { "sec-fetch-site": "cross-site" });
        expect(res.status).toBe(403);
        expect(res.json).toEqual({
          error: { code: "forbidden", message: "rejected by origin policy" },
        });
      }
      expect(lock.asked).toEqual([]);
      expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([]);
    });
  });
}, 60_000);

it("settles the Stack with the host prologue: 400 malformed, 409 unnamed, 404 absent", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      const deps = compileRouteDepsForTest(harness, testLock());
      const malformed = await answerRoute("POST", "/api/compile/jobs?stackId=not-a-stack", deps);
      expect(malformed.status).toBe(400);
      expect(malformed.json).toEqual({
        error: { code: "invalid_request", message: stackIdProblem("not-a-stack") ?? "" },
      });
      const unnamed = await answerRoute("GET", "/api/compile/jobs", deps);
      expect(unnamed.status).toBe(409);
      expect(unnamed.json).toEqual({
        error: {
          code: "stack_unnamed",
          message: "This request named no Stack, and a database is configured: name one with ?stackId=.",
        },
      });
      const absent = await answerRoute(
        "GET",
        "/api/compile/jobs?stackId=00000000-0000-4000-8000-000000000000",
        deps,
      );
      expect(absent.status).toBe(404);
      expect(absent.json).toEqual({
        error: { code: "unknown_stack", message: "No Stack '00000000-0000-4000-8000-000000000000' exists." },
      });
      expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([]);
    });
  });
}, 60_000);

it("keeps POST /api/compile synchronous: 200 with dimensions, then 409 busy", async () => {
  await withCompileStack(async (harness) => {
    const root = await scratchProjectRoot("compile-job-sync-");
    try {
      await withCompileRouteEnv(harness, {}, async () => {
        const deps: ApiDeps = { viewerConfig: TEST_BIND };
        const ok = await answerRoute("POST", `/api/compile${stackQuery(harness.stackId)}`, deps, {}, root);
        expect(ok.status).toBe(200);
        expect(Array.isArray(ok.json["dimensions"])).toBe(true);
        expect(ok.json["busy"]).not.toBe(true);
        expect(await acquireLock(root, { quiet: true })).toBe(true);
        try {
          const busy = await answerRoute("POST", `/api/compile${stackQuery(harness.stackId)}`, deps, {}, root);
          expect(busy.status).toBe(409);
          expect(busy.json).toEqual({
            error: { code: "busy", message: "another compile is in progress" },
          });
        } finally {
          await releaseLock(root);
        }
        expect(await listCompileJobs(harness.db, harness.stackId)).toEqual([]);
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}, 60_000);
