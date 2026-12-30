/**
 * @file packages/api/src/host/compile-jobs/compile-job-routes.ts
 * @description The three additive host routes for compile jobs (S6): accept a recompile job,
 * list recent compile jobs of one Stack (capped at 50), and read one job's derived view.
 *
 * The routes live on the mutation mount because S6 keeps all three dispatches in
 * `packages/api/src/host/api.ts` beside `/api/ingest/jobs`; the mount applies the origin policy
 * before any handler runs. The unwired answer is settled BEFORE Stack settlement, so a host with
 * no compile-job store or runner answers 503 `jobs_unavailable` exactly as the ingest job reads
 * do. The callers are small because the mount owns the origin policy and Stack prologue and
 * passes both in, keeping one policy and one Stack authority across every route.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseHandle } from "@repo/foundation";
import { resolveIngestJobStuckAfterMs, type JobStatusOptions } from "@repo/wiki/job-status";
import {
  unnamedStackRefusal,
  writeJson,
  writeJsonError,
  writeStackRefusal,
} from "@repo/wiki/viewer-respond";
import type { ViewerServerConfig } from "@repo/wiki/viewer-server";
import { respondToThrow } from "../api-resolutions.js";
import { settleCompileMode } from "../api-compile-mode.js";
import {
  listCompileJobs,
  readCompileJob,
} from "../../../../wiki/src/services/compile-jobs/store.js";
import { compileJobViewOf } from "../../../../wiki/src/services/compile-jobs/view.js";
import {
  acceptAsyncCompile,
  COMPILE_JOBS_UNAVAILABLE_MESSAGE,
  type CompileJobAcceptDeps,
} from "./api-compile-jobs.js";

/** Prefix under which this mount addresses one compile job. */
const COMPILE_JOB_PATH_PREFIX = "/api/compile/jobs/";

/** Cap a durable compile-job listing returns, matching the ingest list cap (50). */
const COMPILE_JOBS_LIST_LIMIT = 50;

/** Route dependencies this module reads: the origin bind and the compile-job bag. */
export interface CompileJobRouteHostDeps {
  readonly viewerConfig?: ViewerServerConfig;
  readonly compileJobs?: CompileJobAcceptDeps;
}

/** Origin-policy predicate the mutation mount supplies, so one policy governs both mounts. */
export type OriginPolicyCheck = (
  req: IncomingMessage,
  res: ServerResponse,
  deps: CompileJobRouteHostDeps,
) => boolean;

/** The Stack-settlement prologue the mutation mount supplies (shape 400, authority refusals). */
export type StackSettlement = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<{ readonly value?: string } | undefined>;

/** Write the 503 a host without compile-job wiring answers with. */
function writeCompileJobsUnavailable(res: ServerResponse): void {
  writeJsonError(res, 503, "jobs_unavailable", COMPILE_JOBS_UNAVAILABLE_MESSAGE);
}

/** The clock and stuck bound a compile-job read derives statusReason/stalledSince from. */
function statusOptionsFor(deps: CompileJobAcceptDeps): JobStatusOptions {
  return {
    now: (deps.now ?? (() => new Date()))(),
    stuckAfterMs: deps.stuckAfterMs ?? resolveIngestJobStuckAfterMs(),
  };
}

/** Settle the request's Stack after readiness, or answer the unnamed refusal. */
async function settledStackOf(
  req: IncomingMessage,
  res: ServerResponse,
  settleStack: StackSettlement,
): Promise<string | undefined> {
  const named = await settleStack(req, res);
  if (named === undefined) return undefined;
  if (named.value !== undefined) return named.value;
  writeStackRefusal(res, unnamedStackRefusal());
  return undefined;
}

/**
 * Parse the job id a single-job compile path addresses, or `undefined` for another path.
 *
 * A nested path or a percent-escape is not this route's request, mirroring the ingest recovery
 * parser; an empty remainder is claimed so it answers 404 `job_not_found` like the viewer read.
 *
 * @param pathname - Request path, already parsed.
 * @returns The raw job id (possibly empty), or `undefined` for a path this module does not serve.
 */
function compileJobIdFromPath(pathname: string): string | undefined {
  if (!pathname.startsWith(COMPILE_JOB_PATH_PREFIX)) return undefined;
  const raw = pathname.slice(COMPILE_JOB_PATH_PREFIX.length);
  if (raw.includes("/") || raw.includes("%")) return undefined;
  return raw;
}

/**
 * `POST /api/compile/jobs` — create a durable compile job and answer 202.
 *
 * Guard order: the unwired check runs BEFORE Stack settlement, so an unwired host answers
 * 503 without a database lookup; the Stack prologue settles the tenant next; then `?mode=`
 * settles (400 `invalid_request` for any value outside `changed`/`all`, last occurrence
 * wins), BEFORE the lock or any job row exists. The acceptance lock, 409 busy and detached
 * runner belong to {@link acceptAsyncCompile}; a throw is mapped to the mount's envelope.
 *
 * @param root - Project root the run mutates.
 * @param req - Incoming request, for its query string.
 * @param res - Response the 202 or refusal is written to.
 * @param deps - Compile-job deps; absent selects the 503 refusal.
 * @param settleStack - The mount's Stack-settlement prologue.
 */
async function handleCompileJobCreate(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
  deps: CompileJobAcceptDeps | undefined,
  settleStack: StackSettlement,
): Promise<void> {
  if (deps?.db === undefined || deps.runCompileJob === undefined) {
    writeCompileJobsUnavailable(res);
    return;
  }
  const stackId = await settledStackOf(req, res, settleStack);
  if (stackId === undefined) return;
  const settledMode = settleCompileMode(req, res);
  if (settledMode === undefined) return;
  try {
    await acceptAsyncCompile({ root, stackId, res, ...settledMode }, deps);
  } catch (error) {
    respondToThrow(res, root, error);
  }
}

/** Shared guard for the two read handlers: 503 when unwired, Stack settlement, error envelope. */
async function withCompileJobStore(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
  deps: CompileJobAcceptDeps | undefined,
  settleStack: StackSettlement,
  run: (db: DatabaseHandle, stackId: string, storeDeps: CompileJobAcceptDeps) => Promise<void>,
): Promise<void> {
  if (deps === undefined || deps.db === undefined) {
    writeCompileJobsUnavailable(res);
    return;
  }
  const stackId = await settledStackOf(req, res, settleStack);
  if (stackId === undefined) return;
  try {
    await run(deps.db, stackId, deps);
  } catch (error) {
    respondToThrow(res, root, error);
  }
}

/**
 * `GET /api/compile/jobs` — list recent compile jobs of one Stack, newest first, capped at 50.
 *
 * @param root - Project root, for the mount's error envelope.
 * @param req - Incoming request, for its query string.
 * @param res - Response the list or refusal is written to.
 * @param deps - Compile-job deps; absent selects the 503 refusal.
 * @param settleStack - The mount's Stack-settlement prologue.
 */
async function handleCompileJobList(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
  deps: CompileJobAcceptDeps | undefined,
  settleStack: StackSettlement,
): Promise<void> {
  await withCompileJobStore(root, req, res, deps, settleStack, async (db, stackId, storeDeps) => {
    const jobs = await listCompileJobs(db, stackId, COMPILE_JOBS_LIST_LIMIT);
    const options = statusOptionsFor(storeDeps);
    writeJson(res, 200, { jobs: jobs.map((job) => compileJobViewOf(job, stackId, options)) });
  });
}

/**
 * `GET /api/compile/jobs/:id` — one compile-job view with its derived status attached.
 *
 * @param root - Project root, for the mount's error envelope.
 * @param jobId - The job id the path addresses.
 * @param req - Incoming request, for its query string.
 * @param res - Response the view or refusal is written to.
 * @param deps - Compile-job deps; absent selects the 503 refusal.
 * @param settleStack - The mount's Stack-settlement prologue.
 */
async function handleCompileJobRead(
  root: string,
  jobId: string,
  req: IncomingMessage,
  res: ServerResponse,
  deps: CompileJobAcceptDeps | undefined,
  settleStack: StackSettlement,
): Promise<void> {
  await withCompileJobStore(root, req, res, deps, settleStack, async (db, stackId, storeDeps) => {
    if (jobId === "") {
      writeJsonError(res, 404, "job_not_found", "no compile job ''");
      return;
    }
    const job = await readCompileJob(db, stackId, jobId);
    if (job === undefined) {
      writeJsonError(res, 404, "job_not_found", `no compile job '${jobId}'`);
      return;
    }
    writeJson(res, 200, compileJobViewOf(job, stackId, statusOptionsFor(storeDeps)));
  });
}

/**
 * Claim the compile-job routes and answer them, or report that the request is not ours.
 *
 * Origin policy always runs first, before readiness or Stack settlement, so an unacceptable
 * origin is refused 403 without revealing whether this host wires compile jobs. The exact
 * branch text and the prefix constant below are what `packages/api/src/parity/openapi-ingest/
 * host-routes.ts` extracts, keeping the live surface and the contract in step.
 *
 * @param root - Project root the handlers act on.
 * @param req - Incoming request.
 * @param res - Response to write when handled.
 * @param pathname - Request path, already parsed.
 * @param deps - Mount deps carrying the origin bind and the compile-job bag.
 * @param passesOrigin - The mount's origin-policy predicate.
 * @param settleStack - The mount's Stack-settlement prologue.
 * @returns True when this module owned the request.
 */
export async function claimCompileJobRoutes(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  deps: CompileJobRouteHostDeps,
  passesOrigin: OriginPolicyCheck,
  settleStack: StackSettlement,
): Promise<boolean> {
  if (req.method === "POST" && pathname === "/api/compile/jobs") {
    if (!passesOrigin(req, res, deps)) return true;
    await handleCompileJobCreate(root, req, res, deps.compileJobs, settleStack);
    return true;
  }
  if (req.method === "GET" && pathname === "/api/compile/jobs") {
    if (!passesOrigin(req, res, deps)) return true;
    await handleCompileJobList(root, req, res, deps.compileJobs, settleStack);
    return true;
  }
  const jobId = req.method === "GET" ? compileJobIdFromPath(pathname) : undefined;
  if (jobId === undefined) return false;
  if (!passesOrigin(req, res, deps)) return true;
  await handleCompileJobRead(root, jobId, req, res, deps.compileJobs, settleStack);
  return true;
}
