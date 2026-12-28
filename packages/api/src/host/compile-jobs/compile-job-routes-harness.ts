/**
 * @file packages/api/src/host/compile-jobs/compile-job-routes-harness.ts
 * @description Test-only doubles and environment control for the compile-job route suites.
 *
 * It lives beside the routes it drives for the same reason `recovery-host.ts` does: a file
 * under `test/` may not import `packages/api/src`, so the host-side request/response stubs
 * and Stack environment swap are shared here instead of copied into every suite.
 */
import type { IncomingMessage } from "node:http";
import { vi } from "vitest";
import type { ApiDeps } from "../api.js";
import { handleApiRequest } from "../api.js";
import { recordingResponse } from "../../../../../test/fixtures/ingest-job-status-surface.js";
import { AKS_VAR } from "../../graph-dsn-harness.js";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import type { CompileLock } from "../../../../llmwiki-kg/ts/src/core/compile-lock.js";
import type {
  CompileStepName,
} from "../../../../wiki/src/services/compile-jobs/types.js";
import type { CompileJobAcceptDeps } from "./api-compile-jobs.js";
import { createCompileJobRunner, type CompileJobRunnerDeps } from "./compile-job-runner.js";
import type {
  CompileJobStep,
  CompileJobStepOverrides,
} from "./compile-job-seams.js";

/** The bind config the origin policy compares against in route suites. */
export const TEST_BIND = { host: "127.0.0.1", port: 4173 } as const;

/** The Host header a legitimate request to {@link TEST_BIND} carries. */
const TEST_HOST = "127.0.0.1:4173";

/** Project root handed to route handlers; fake steps never touch it. */
const ROUTE_ROOT = "/tmp/compile-job-routes-root";

/** Creation instant fixed for route suites that pin the accepted body. */
export const AT = "2024-06-01T00:00:00.000Z";

/** The five ordered step names every accepted job carries. */
export const STEP_NAMES: readonly CompileStepName[] = ["wiki", "kg", "lintKg", "lintCorpus", "prose"];

/** A clock pinned at {@link AT}. */
export const fixedNow = (): Date => new Date(AT);

/** One in-process route answer. */
export interface RouteAnswer {
  readonly status: number;
  readonly body: string;
  readonly json: Record<string, unknown>;
  readonly handled: boolean;
}

/** Call handleApiRequest with a recording response and minimal request stub. */
export async function answerRoute(
  method: string,
  url: string,
  deps: ApiDeps,
  headers: Record<string, string> = {},
  root: string = ROUTE_ROOT,
): Promise<RouteAnswer> {
  const recorded = recordingResponse();
  const req = { method, url, headers: { host: TEST_HOST, ...headers } } as unknown as IncomingMessage;
  const handled = await handleApiRequest(root, req, recorded.res, deps);
  const body = recorded.body();
  return {
    status: recorded.statusCode(),
    body,
    json: body === "" ? {} : (JSON.parse(body) as Record<string, unknown>),
    handled,
  };
}

/** Run `body` with the harness environment installed and every key restored afterwards. */
async function withHarnessEnv<T>(
  harness: KgPostgresHarness,
  overrides: Record<string, string | undefined>,
  body: () => Promise<T>,
): Promise<T> {
  const saved = { ...process.env };
  process.env[AKS_VAR] = harness.url;
  process.env["AKS_STACK_ID"] = harness.stackId;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await body();
  } finally {
    process.env = saved;
  }
}

/** Query string naming one Stack on a compile-job route. */
export function stackQuery(stackId: string): string {
  return `?stackId=${encodeURIComponent(stackId)}`;
}

/** Run a route case against a reachable harness with its Stack environment installed. */
export async function withCompileRouteEnv<T>(
  harness: KgPostgresHarness,
  overrides: Record<string, string | undefined>,
  body: () => Promise<T>,
): Promise<T> {
  if (!harness.reachable) throw new Error("no database reached this worker: the route is void");
  return withHarnessEnv(harness, overrides, body);
}

/** POST one compile job for a Stack and return the accepted job id. */
export async function acceptJob(deps: ApiDeps, stackId: string): Promise<string> {
  const accepted = await answerRoute("POST", `/api/compile/jobs${stackQuery(stackId)}`, deps);
  if (accepted.status !== 202) throw new Error(`POST compile job answered ${accepted.status}`);
  return String(accepted.json["jobId"]);
}

/** A compile lock double that records the keys asked and counts releases. */
export function testLock(allow = true) {
  const asked: (readonly string[])[] = [];
  let releases = 0;
  return {
    asked,
    releases: () => releases,
    tryAcquire: async (keys: readonly string[]) => {
      asked.push(keys);
      if (!allow) return undefined;
      return { release: async () => { releases += 1; } };
    },
  } satisfies CompileLock & { asked: (readonly string[])[]; releases: () => number };
}

/** Five ok step fakes with optional per-name replacements. */
export function okSteps(overrides: CompileJobStepOverrides = {}): CompileJobStepOverrides {
  const steps: Partial<Record<CompileStepName, CompileJobStep>> = {};
  for (const name of STEP_NAMES) {
    steps[name] = async () => ({ status: "ok", summary: `${name} done`, counts: {} });
  }
  return { ...steps, ...overrides };
}

/** Host deps wired to a real runner with the given lock and step overrides. */
export function compileRouteDepsForTest(
  harness: KgPostgresHarness,
  lock: CompileLock,
  steps: CompileJobStepOverrides = {},
  runnerExtra: Partial<CompileJobRunnerDeps> = {},
): ApiDeps {
  const merged = { ...okSteps(), ...steps };
  const runner = createCompileJobRunner({ db: harness.db, compileLock: lock, steps: merged, ...runnerExtra });
  const compileJobs: CompileJobAcceptDeps = {
    db: harness.db,
    compileLock: lock,
    runCompileJob: runner,
    now: fixedNow,
  };
  return { viewerConfig: TEST_BIND, compileJobs };
}

/** True when a job view is no longer `running`. */
export function settledView(view: Record<string, unknown>): boolean {
  return typeof view["status"] === "string" && view["status"] !== "running";
}

/** One step record of a job view by step name. */
export function stepNamed(view: Record<string, unknown>, name: CompileStepName): Record<string, unknown> {
  const steps = Array.isArray(view["steps"]) ? (view["steps"] as Record<string, unknown>[]) : [];
  const step = steps.find((candidate) => candidate["name"] === name);
  if (step === undefined) throw new Error(`job view carries no step '${name}'`);
  return step;
}

/** Poll one job through GET /api/compile/jobs/:id until `settled` accepts its view. */
export async function waitForView(
  deps: ApiDeps,
  stackId: string,
  jobId: string,
  settled: (view: Record<string, unknown>) => boolean = settledView,
): Promise<Record<string, unknown>> {
  let view: Record<string, unknown> = {};
  await vi.waitFor(
    async () => {
      const answer = await answerRoute("GET", `/api/compile/jobs/${jobId}${stackQuery(stackId)}`, deps);
      if (answer.status !== 200) throw new Error(`GET compile job answered ${answer.status}`);
      view = answer.json;
      if (!settled(view)) throw new Error(`compile job still ${String(view["status"])}`);
    },
    { timeout: 15_000, interval: 25 },
  );
  return view;
}
