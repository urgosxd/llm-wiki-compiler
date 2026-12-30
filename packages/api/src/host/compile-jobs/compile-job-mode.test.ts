/**
 * @file packages/api/src/host/compile-jobs/compile-job-mode.test.ts
 * @description T4/S4/S6: `POST /api/compile/jobs` mode contract — default `changed` propagated to
 * the wiki and kg steps, explicit `?mode=all`, last-wins settlement, invalid-enum refusal without
 * a job row or lock, and the pinned guard order.
 */
import { expect, it } from "vitest";
import { stackIdProblem } from "@repo/foundation";
import type { CompileMode } from "@repo/wiki/utils-types";
import { listCompileJobs } from "../../../../wiki/src/services/compile-jobs/store.js";
import type { CompileJobStep, CompileJobStepOverrides } from "./compile-job-seams.js";
import {
  TEST_BIND,
  answerRoute,
  compileRouteDepsForTest,
  settledView,
  stackQuery,
  stepNamed,
  testLock,
  waitForView,
  withCompileRouteEnv,
  type RouteAnswer,
} from "./compile-job-routes-harness.js";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import { stackHarnessRunner } from "../../../../../test/fixtures/stack-harness.js";

/** A run over throwaway Stacks labelled for this file. */
const withCompileStack = stackHarnessRunner("compile-job-mode-routes");

/** The wiki-owned refusal a `mode` outside changed/all earns on this route. */
const MODE_REFUSAL =
  "`mode` must be one of changed, all; any other value names no compile mode, so nothing was compiled.";

/** The unnamed-Stack refusal the mount's prologue writes when no database-less Stack is named. */
const UNNAMED_STACK =
  "This request named no Stack, and a database is configured: name one with ?stackId=.";

/** The mode each recording step observed in its context. */
interface SeenModes {
  wiki?: CompileMode;
  kg?: CompileMode;
}

/** Wiki and kg step overrides recording the mode their step context carried. */
function recordingModeSteps(seen: SeenModes): CompileJobStepOverrides {
  const record = (name: "wiki" | "kg"): CompileJobStep => async (context) => {
    seen[name] = context.mode;
    return { status: "ok", summary: `${name} done`, counts: {} };
  };
  return { wiki: record("wiki"), kg: record("kg") };
}

/** One recorded acceptance: the 202 answer, its settled view and the modes seen by the steps. */
interface RecordedAcceptance {
  readonly accepted: RouteAnswer;
  readonly view: Record<string, unknown>;
  readonly seen: SeenModes;
}

/** POST one compile job through the recording steps and await its settled view. */
async function acceptRecordedJob(
  harness: KgPostgresHarness,
  modeQuery = "",
): Promise<RecordedAcceptance> {
  return withCompileRouteEnv(harness, {}, async () => {
    const seen: SeenModes = {};
    const deps = compileRouteDepsForTest(harness, testLock(), recordingModeSteps(seen));
    const url = `/api/compile/jobs${stackQuery(harness.stackId)}${modeQuery}`;
    const accepted = await answerRoute("POST", url, deps);
    const view = await waitForView(deps, harness.stackId, String(accepted.json["jobId"]), settledView);
    return { accepted, view, seen };
  });
}

it("propagates changed by default to wiki and kg steps and persists it", async () => {
  await withCompileStack(async (harness) => {
    const { accepted, view, seen } = await acceptRecordedJob(harness);

    expect(accepted.status).toBe(202);
    expect(accepted.json["mode"]).toBe("changed");
    expect(seen).toEqual({ wiki: "changed", kg: "changed" });
    expect(view["mode"]).toBe("changed");
    for (const name of ["lintKg", "lintCorpus", "prose"] as const) {
      expect(stepNamed(view, name)).toMatchObject({ status: "ok", summary: `${name} done` });
    }
    const stored = await listCompileJobs(harness.db, harness.stackId);
    expect(stored.map((job) => job.mode)).toEqual(["changed"]);
  });
}, 60_000);

it("propagates ?mode=all to wiki and kg steps and persists it", async () => {
  await withCompileStack(async (harness) => {
    const { accepted, view, seen } = await acceptRecordedJob(harness, "&mode=all");

    expect([accepted.status, accepted.json["mode"], view["mode"]]).toEqual([202, "all", "all"]);
    expect(seen).toEqual({ wiki: "all", kg: "all" });
    expect(stepNamed(view, "prose")).toMatchObject({ status: "ok", summary: "prose done" });
    const stored = await listCompileJobs(harness.db, harness.stackId);
    expect(stored.map((job) => job.mode)).toEqual(["all"]);
  });
}, 60_000);

it("takes the LAST repeated mode query, superseding an earlier invalid value", async () => {
  await withCompileStack(async (harness) => {
    const { accepted, seen } = await acceptRecordedJob(harness, "&mode=bogus&mode=all");

    expect({ status: accepted.status, mode: accepted.json["mode"], seen }).toEqual({
      status: 202,
      mode: "all",
      seen: { wiki: "all", kg: "all" },
    });
  });
}, 60_000);

it("refuses invalid, blank and wrong-case modes with 400 and leaves no job or lock", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      const lock = testLock();
      const deps = compileRouteDepsForTest(harness, lock);
      for (const raw of ["bogus", "", "ALL"]) {
        const url = `/api/compile/jobs${stackQuery(harness.stackId)}&mode=${raw}`;
        const res = await answerRoute("POST", url, deps);
        expect(res.status, `mode=${raw}`).toBe(400);
        expect(res.json).toEqual({ error: { code: "invalid_request", message: MODE_REFUSAL } });
      }
      expect([lock.asked, await listCompileJobs(harness.db, harness.stackId)]).toEqual([[], []]);
    });
  });
}, 60_000);

it("orders guards: unwired 503, then Stack prologue, then mode before the lock", async () => {
  await withCompileStack(async (harness) => {
    await withCompileRouteEnv(harness, {}, async () => {
      const url = "/api/compile/jobs?stackId=not-a-stack&mode=bogus";
      const unwired = await answerRoute("POST", url, { viewerConfig: TEST_BIND });
      expect(unwired.status).toBe(503);

      const lock = testLock();
      const deps = compileRouteDepsForTest(harness, lock);
      const malformed = await answerRoute("POST", url, deps);
      expect([malformed.status, malformed.json["error"]]).toEqual([
        400,
        { code: "invalid_request", message: stackIdProblem("not-a-stack") ?? "" },
      ]);
      const unnamed = await answerRoute("POST", "/api/compile/jobs?mode=bogus", deps);
      expect([unnamed.status, unnamed.json["error"]]).toEqual([
        409,
        { code: "stack_unnamed", message: UNNAMED_STACK },
      ]);
      expect([lock.asked, await listCompileJobs(harness.db, harness.stackId)]).toEqual([[], []]);
    });
  });
}, 60_000);

it("refuses invalid-last, whitespace and valueless ?mode= and GET ignores ?mode=", async () => {
  await withCompileStack(async (harness) => {
    const { accepted, view } = await acceptRecordedJob(harness, "&mode=all");
    await withCompileRouteEnv(harness, {}, async () => {
      const lock = testLock();
      const deps = compileRouteDepsForTest(harness, lock);
      for (const q of ["&mode=all&mode=bogus", "&mode=all&mode=", "&mode=%20", "&mode"]) {
        const res = await answerRoute("POST", `/api/compile/jobs${stackQuery(harness.stackId)}${q}`, deps);
        expect([res.status, res.json], q).toEqual([400, { error: { code: "invalid_request", message: MODE_REFUSAL } }]);
      }
      expect([lock.asked, (await listCompileJobs(harness.db, harness.stackId)).map((j) => j.mode)]).toEqual([[], ["all"]]);
      const list = await answerRoute("GET", `/api/compile/jobs${stackQuery(harness.stackId)}&mode=bogus`, deps);
      expect([list.status, (list.json["jobs"] as Record<string, unknown>[])[0]?.["mode"]]).toEqual([200, "all"]);
      const one = await answerRoute("GET", `/api/compile/jobs/${String(accepted.json["jobId"])}${stackQuery(harness.stackId)}&mode=bogus`, deps);
      expect([one.status, one.json["mode"], view["mode"]]).toEqual([200, "all", "all"]);
    });
  });
}, 60_000);
