/**
 * @file packages/api/src/host/compile-jobs/api-compile-jobs.ts
 * @description Host-side async acceptance seam for a compile job.
 *
 * It follows the ingest acceptance route's order: refuse before a job exists, take the
 * compile lock first, create the durable row, answer 202, and only then run the work
 * detached from the response. The five-step orchestrator is a SEAM (`runCompileJob`) so
 * this module names no T4 code; the host supplies it once T4 exists.
 *
 * The lock is the KG stack compile lock: `packages/api` is the sanctioned joiner, so the
 * wiki and KG sides stay independent and the compile job excludes a concurrent
 * `compile-kg` for the same Stack. The held lock is released when the detached run
 * finishes, whatever the runner did.
 */
import type { ServerResponse } from "node:http";
import type { DatabaseHandle } from "@repo/foundation";
import { resolveIngestJobStuckAfterMs, type JobStatusOptions } from "@repo/wiki/job-status";
import type { IngestJobMirrorQueue } from "@repo/wiki/job-durable-registry";
import type { CompileMode } from "@repo/wiki/utils-types";
import { writeJson, writeJsonError } from "@repo/wiki/viewer-respond";
import {
  defaultCompileLock,
  stackCompileLockKey,
  type CompileLock,
  type HeldCompileLocks,
} from "../../../../llmwiki-kg/ts/src/core/compile-lock.js";
import { createCompileJobMirror } from "../../../../wiki/src/services/compile-jobs/mirror.js";
import { createCompileJob } from "../../../../wiki/src/services/compile-jobs/store.js";
import type { CompileJob } from "../../../../wiki/src/services/compile-jobs/types.js";
import {
  compileJobAcceptedOf,
  compileJobViewOf,
} from "../../../../wiki/src/services/compile-jobs/view.js";

/** What the host answers when it cannot track compile jobs. */
export const COMPILE_JOBS_UNAVAILABLE_MESSAGE = "this host does not track compile jobs";

/** What a held compile lock answers with, matching `POST /api/compile`. */
const BUSY_MESSAGE = "another compile is in progress";

/** What the background runner is handed once the 202 has been written. */
export interface CompileJobRunContext {
  /** Project root the run mutates. */
  readonly root: string;
  /** Stack the accepted job belongs to. */
  readonly stackId: string;
  /** Resolved compile mode the accepted job carries; steps forward it. */
  readonly mode: CompileMode;
  /** The accepted snapshot (`running` with five queued steps). */
  readonly job: CompileJob;
  /** Queue one transition snapshot for durable write, in per-job order. */
  readonly commit: (next: CompileJob) => void;
  /** Await the mirror writes queued for this job, up to the shared bound. */
  readonly flush: () => Promise<readonly string[]>;
}

/** Background work seam; T4 supplies the five-step orchestrator. */
export type CompileJobRunner = (context: CompileJobRunContext) => Promise<void>;

/** What acceptance needs from the host. */
export interface CompileJobAcceptDeps {
  /** Durable store handle; absent selects the 503 refusal. */
  readonly db?: DatabaseHandle;
  /** Shared mirror queue; a private one is built when absent. */
  readonly queue?: IngestJobMirrorQueue;
  /** Compile lock; the KG stack compile lock when absent. */
  readonly compileLock?: CompileLock;
  /** Background runner seam; absent selects the 503 refusal. */
  readonly runCompileJob?: CompileJobRunner;
  /** Clock used for the job's creation instant. */
  readonly now?: () => Date;
  /** Reading bound for the derived status; resolved from the shared env when absent. */
  readonly stuckAfterMs?: number;
  /** Error sink for background failures; never rethrown. */
  readonly onError?: (error: unknown) => void;
}

/** One request to accept a compile job for a Stack. */
export interface CompileJobAcceptRequest {
  /** Project root the run mutates. */
  readonly root: string;
  /** Stack that owns the job; the caller settles its authority first. */
  readonly stackId: string;
  /** Explicit compile mode; absent lets the store apply the `changed` default. */
  readonly mode?: CompileMode;
  /** Response the 202 or refusal is written to. */
  readonly res: ServerResponse;
}

/** Everything the detached half needs, narrowed non-optional by the caller. */
interface DetachedRun {
  readonly request: CompileJobAcceptRequest;
  readonly deps: CompileJobAcceptDeps;
  readonly db: DatabaseHandle;
  readonly runner: CompileJobRunner;
  readonly job: CompileJob;
  readonly held: HeldCompileLocks;
}

/** Report a background failure to the sink without ever throwing from the sink. */
function reportError(error: unknown, onError?: (error: unknown) => void): void {
  if (onError === undefined) return;
  try {
    onError(error);
  } catch {
    return;
  }
}

/** Release a held lock, reporting a failure instead of rejecting the caller. */
async function releaseQuietly(
  held: HeldCompileLocks,
  onError?: (error: unknown) => void,
): Promise<void> {
  try {
    await held.release();
  } catch (error) {
    reportError(error, onError);
  }
}

/** Flush queued mirror writes, reporting a failure instead of rejecting the run. */
async function flushQuietly(
  context: CompileJobRunContext,
  onError?: (error: unknown) => void,
): Promise<void> {
  try {
    await context.flush();
  } catch (error) {
    reportError(error, onError);
  }
}

/** Run the injected background work detached, flushing and releasing when it ends. */
async function runDetached(
  runner: CompileJobRunner,
  context: CompileJobRunContext,
  held: HeldCompileLocks,
  onError?: (error: unknown) => void,
): Promise<void> {
  try {
    await runner(context);
  } catch (error) {
    reportError(error, onError);
  } finally {
    await flushQuietly(context, onError);
    await releaseQuietly(held, onError);
  }
}

/** Build the detached context and launch it without awaiting the work. */
function launchDetached(run: DetachedRun): void {
  const mirror = createCompileJobMirror({
    db: run.db,
    stackId: run.request.stackId,
    queue: run.deps.queue,
    onError: run.deps.onError,
  });
  const context: CompileJobRunContext = {
    root: run.request.root,
    stackId: run.request.stackId,
    mode: run.job.mode,
    job: run.job,
    commit: (next) => mirror.mirror(next, run.request.stackId),
    flush: () => mirror.flushMirror(),
  };
  void runDetached(run.runner, context, run.held, run.deps.onError);
}

/** The clock and bound a fresh view derives its read-time status from. */
function statusOptionsOf(now: Date, deps: CompileJobAcceptDeps): JobStatusOptions {
  return { now, stuckAfterMs: deps.stuckAfterMs ?? resolveIngestJobStuckAfterMs() };
}

/** Create the durable job, answer 202, and start the detached run holding the lock. */
async function acceptUnderLock(
  request: CompileJobAcceptRequest,
  deps: CompileJobAcceptDeps,
  db: DatabaseHandle,
  runner: CompileJobRunner,
  held: HeldCompileLocks,
): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  const job = await createCompileJob(db, request.stackId, {
    now,
    ...(request.mode === undefined ? {} : { mode: request.mode }),
  });
  const view = compileJobViewOf(job, request.stackId, statusOptionsOf(now, deps));
  writeJson(request.res, 202, compileJobAcceptedOf(view));
  launchDetached({ request, deps, db, runner, job, held });
}

/**
 * Accept a compile request: lock, create the durable job, answer 202, run detached.
 *
 * A held lock answers 409 `busy` and creates NO job. A host without a durable store or
 * runner seam answers 503 before the lock is even asked. The 202 body is the accepted
 * payload derived from the view: the job is `running` with five `queued` steps.
 *
 * @param request - Project root, Stack and response.
 * @param deps - Database, lock, runner and optional queue/clock seams.
 * @returns Resolves once the 202 (or refusal) is written; the runner is NOT awaited.
 */
export async function acceptAsyncCompile(
  request: CompileJobAcceptRequest,
  deps: CompileJobAcceptDeps,
): Promise<void> {
  const db = deps.db;
  const runner = deps.runCompileJob;
  if (db === undefined || runner === undefined) {
    writeJsonError(request.res, 503, "jobs_unavailable", COMPILE_JOBS_UNAVAILABLE_MESSAGE);
    return;
  }
  const lock = deps.compileLock ?? defaultCompileLock;
  const held = await lock.tryAcquire([stackCompileLockKey(request.stackId)]);
  if (held === undefined) {
    writeJsonError(request.res, 409, "busy", BUSY_MESSAGE);
    return;
  }
  try {
    await acceptUnderLock(request, deps, db, runner, held);
  } catch (error) {
    await releaseQuietly(held, deps.onError);
    throw error;
  }
}
