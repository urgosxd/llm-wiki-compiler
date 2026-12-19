/**
 * @file src/services/ingest/jobs/registry.ts
 * @description The in-process store of async ingest jobs: create, advance, read.
 *
 * ## Why memory, and what that costs
 *
 * Job state lives in the process that accepted the request. This was a decision,
 * not a shortcut: ingestion already requires the project mutation lock, which is
 * a filesystem lock under `.llmwiki/`, so two processes cannot ingest the same
 * project at once anyway. A durable store would have to be either a Postgres
 * table -- and a `queued` job cannot live inside a transaction that has not opened
 * yet -- or a file per transition, which buys nothing while the lock already
 * serializes the work.
 *
 * The accepted cost is explicit: if the process dies mid-job, the in-memory job
 * is gone. What survives is the FAILURE record, written by
 * `./failure-log.ts`, so a restart can still answer "why did this upload never
 * appear". A job that vanished because it was in flight is not the same as one
 * that vanished silently, and only the second is a real problem.
 *
 * ## Bounded, so a long-running host cannot leak
 *
 * Two independent bounds:
 *
 *   - {@link MAX_JOBS} caps the number of retained jobs. On overflow the OLDEST
 *     settled job is dropped first; an in-flight job is never evicted, because
 *     dropping one would orphan a running ingest from its own status surface.
 *   - {@link JOB_TTL_MS} drops settled jobs older than the window. The sweep runs
 *     lazily on read instead of on a timer: a background `setInterval` would keep
 *     the Node event loop alive and prevent a one-shot CLI process from exiting,
 *     which is a real regression for a project that is mostly a CLI.
 *
 * ## Immutability is what makes a snapshot safe to serve
 *
 * Every transition REPLACES the job record rather than mutating it. A reader that
 * got a snapshot keeps a consistent view even if a transition lands between its
 * read and its serialization; a mutating store would let a handler serialize half
 * of one state and half of another.
 */

import { ulid } from "../../../utils/ulid.js";
import type { DimensionOutcome } from "../../../dimensions/outcome.js";
import {
  queuedCompileState,
  queuedIngestState,
  type AttemptRecord,
  type CompileDimensionState,
  type IngestDimensionState,
  type IngestJob,
  type IngestOntologyContract,
  type JobLintState,
  type JobLintSteps,
} from "./types.js";

/** How many jobs are retained before the oldest settled one is evicted. */
export const MAX_JOBS = 200;

/** How long a SETTLED job stays readable, in milliseconds (one hour). */
const JOB_TTL_MS = 60 * 60 * 1000;

/** States after which a job will not change again. */
const SETTLED_INGEST = new Set(["succeeded", "unchanged", "failed"]);

/**
 * True when the job can no longer transition.
 *
 * A job is settled only when BOTH dimensions are terminal-or-absent: an ingest
 * that succeeded while its compile is still `running` is not finished, and
 * evicting it would delete the status of work that is still happening.
 *
 * Exported so a suite can ask THIS predicate whether a state is terminal instead of
 * keeping a second copy of the status lists, which is the copy that would drift.
 *
 * @param job - The snapshot to classify.
 * @returns True when neither dimension can move again.
 */
export function isSettled(job: IngestJob): boolean {
  if (!SETTLED_INGEST.has(job.ingest.status)) return false;
  return job.compile.status === "skipped"
    || job.compile.status === "succeeded"
    || job.compile.status === "failed"
    || job.compile.status === "busy";
}

/** The registry surface the HTTP layer and the pipelines use. */
export interface JobRegistry {
  /**
   * Mint and store a job in its `queued` state.
   *
   * `stackId` is the Stack the caller named, when it named one. It rides on the
   * creation call rather than on the registry because one host serves several Stacks
   * and the choice belongs to the request. Omitted, the job belongs to no Stack: the host
   * refuses that request by name instead of substituting the Stack its own environment
   * names.
   *
   * `ontologyContract` is the EFFECTIVE admission contract the request settled, when it
   * settled one. It rides on the creation call for the same reason `stackId` does: the work
   * runs after the response is answered, so the record is the only thing that can carry it to
   * the runner and to a client reading the snapshot. Omitted means "no contract was named",
   * which is the legacy shape and runs the default.
   */
  create(source: string, now: Date, stackId?: string, ontologyContract?: IngestOntologyContract): IngestJob;
  /** Current snapshot of `id`, or `undefined` when unknown, evicted, or expired. */
  get(id: string): IngestJob | undefined;
  /** Every retained job, newest first. */
  list(): readonly IngestJob[];
  /** Replace `id`'s ingest dimension. No-op for an unknown id. */
  patchIngest(id: string, patch: IngestPatch, now: Date): void;
  /** Replace `id`'s compile dimension. No-op for an unknown id. */
  patchCompile(id: string, patch: Partial<CompileDimensionState>, now: Date): void;
  /** Replace `id`'s attempt list. No-op for an unknown id. */
  patchAttempts(id: string, attempts: readonly AttemptRecord[], now: Date): void;
  /**
   * Attach the per-dimension report to `id`. No-op for an unknown id.
   *
   * A REQUIRED member of this contract, deliberately. The report exists because a value
   * that could not distinguish "absent" from "failed" was silently useless, so a registry
   * that quietly dropped it would reproduce the defect this field was added to fix. Making
   * it required means the next implementer fails a type-check instead of going quiet --
   * which is why every implementation of this interface, including the delegating literal
   * in `packages/api/src/host/server.ts`, carries the method.
   *
   * @param id - Job to patch.
   * @param dimensions - One outcome per known dimension, from the ingest that settled it.
   * @param now - Instant of this transition.
   */
  patchDimensions(id: string, dimensions: readonly DimensionOutcome[], now: Date): void;
  /** Drop every job. Test seam only. */
  clear(): void;
}

/**
 * The recovery operation a live registry offers BESIDE {@link JobRegistry}.
 *
 * ## Why this is not a member of `JobRegistry`
 *
 * Not every `JobRegistry` can drop a job: a host that serves one wrapper per Stack builds its
 * registry as a delegating object over those wrappers (`packages/api/src/host/server.ts`), and
 * making `delete` required there would either force that surface to invent an answer or change
 * a contract it has not decided yet. Kept as a separate capability, a caller that needs the
 * operation asks for it by name, and a registry that cannot drop a job simply does not offer it.
 *
 * ## Why it is the RECOVERY operation, not a test seam
 *
 * {@link JobRegistry.clear} drops everything and exists for suites; this one removes a single job
 * because an operator asked for it. The durable row is not this method's business: `delete.ts`
 * deletes that at the version it decided on and only then asks the registry to drop the entry,
 * so a surface never shows a cleared live view for a delete that did not happen.
 */
export interface JobRegistryRecovery {
  /** Drop `id` from the live view. No-op for an unknown id. */
  delete(id: string): void;
}

/** A live registry that can also drop one job on request. */
export type RecoverableJobRegistry = JobRegistry & JobRegistryRecovery;

/**
 * Evict the oldest settled job until the store is under {@link MAX_JOBS}.
 *
 * In-flight jobs are skipped rather than counted as evictable. If every retained
 * job is in flight the store is allowed to exceed the cap: dropping live work to
 * satisfy a memory bound would break the feature's whole purpose.
 */
function evictOverflow(jobs: Map<string, IngestJob>): void {
  if (jobs.size <= MAX_JOBS) return;
  const settled = [...jobs.values()].filter(isSettled);
  for (const job of settled) {
    if (jobs.size <= MAX_JOBS) return;
    jobs.delete(job.id);
  }
}

/** Drop settled jobs whose last transition is older than {@link JOB_TTL_MS}. */
function evictExpired(jobs: Map<string, IngestJob>, now: Date): void {
  const cutoff = now.getTime() - JOB_TTL_MS;
  for (const job of [...jobs.values()]) {
    if (!isSettled(job)) continue;
    if (Date.parse(job.updatedAt) < cutoff) jobs.delete(job.id);
  }
}

/**
 * What one ingest-dimension transition may carry.
 *
 * `lint` rides HERE, beside the dimension's own fields, rather than on a member of its own, and
 * for the reason `dimensions` travels the same way: the refusal that produces it settles the
 * ingest half in the SAME transition (`run.ts` patches `status: failed` and the lint state from
 * one caught error), so two calls would let a reader observe a failed job that has not yet said
 * why. The split is done by {@link JobRegistry.patchIngest}, which merges everything else into the
 * dimension and emits `lint` on the record.
 */
export type IngestPatch = Partial<IngestDimensionState> & {
  /**
   * The lint phase, supplied only by a run a verdict refused.
   *
   * OPTIONAL and additive: every existing caller passes only `IngestDimensionState` fields, and a
   * patch that omits it leaves whatever the record already carries untouched — a job never loses
   * its lint state to a later transition.
   */
  readonly lint?: JobLintSteps | JobLintState;
};

/** Apply a partial patch to a job record, always advancing `updatedAt`. */
function withPatch(
  job: IngestJob,
  patch: {
    ingest?: Partial<IngestDimensionState>;
    compile?: Partial<CompileDimensionState>;
    dimensions?: readonly DimensionOutcome[];
    lint?: JobLintSteps | JobLintState;
  },
  now: Date,
): IngestJob {
  return {
    ...job,
    updatedAt: now.toISOString(),
    ingest: patch.ingest === undefined ? job.ingest : { ...job.ingest, ...patch.ingest },
    compile: patch.compile === undefined ? job.compile : mergeCompile(job.compile, patch.compile),
    // The report is added EXPLICITLY and is NOT carried by the spread above: that spread
    // merges the two HALVES (`ingest`, `compile`) into the record, while `dimensions` is a
    // top-level field of its own. It is emitted here from the patch, and it survives later
    // transitions because `...job` re-emits whatever the record already carries. Omitted
    // rather than set to `undefined` when the patch does not mention it, so a job that never
    // had a report keeps NO key.
    ...(patch.dimensions === undefined ? {} : { dimensions: patch.dimensions }),
    // Same reason as `dimensions`: `lint` is a top-level field of the record, so the spread of
    // `job.ingest` above cannot carry it. Omitted rather than set to `undefined` when the patch
    // does not mention it, so a job no verdict refused keeps NO key at all.
    ...(patch.lint === undefined ? {} : { lint: patch.lint }),
  };
}

/**
 * Merge a compile patch, honouring an explicit `undefined` as a DELETION.
 *
 * A plain spread cannot remove a field: `{ ...old, detail: undefined }` leaves a
 * present-but-undefined key, which serializes away but reads as "set to nothing"
 * rather than "never set". `detail` must be genuinely absent, never an empty or
 * zeroed object, or a consumer could render "0 chunks" for a stage that embedded
 * nothing. Every other field keeps the overwrite semantics the spread gives it.
 *
 * The distinction is KEY PRESENCE, not value: a patch that never mentions `detail`
 * (a status transition, which is most of them) must leave it alone. Testing the
 * value instead deleted the cardinality on every settle, so the count vanished the
 * moment the run finished — exactly when an operator wants to read it.
 */
function mergeCompile(
  current: CompileDimensionState,
  patch: Partial<CompileDimensionState>,
): CompileDimensionState {
  const merged = { ...current, ...patch };
  if ("detail" in patch && patch.detail === undefined) delete merged.detail;
  // The per-dimension entries merge BY KEY, and that is not an optimization: each dimension's own
  // compile is reported by whoever performs it -- the coordinator reports the KG's write, the job
  // runner reports the compiler walk -- so two writers hold disjoint entries of one map. A whole-map
  // replace would make the second writer erase the first dimension's compile from the record.
  if (patch.dimensions !== undefined) {
    merged.dimensions = { ...current.dimensions, ...patch.dimensions };
  }
  return merged;
}

/**
 * Build a fresh in-memory job registry.
 *
 * One instance per host (or per test), never a module-level singleton: a singleton
 * would share jobs across two hosts in one process and across test files, and the
 * leak would look like a feature until two projects collided.
 *
 * @returns A registry with no jobs.
 */
export function createJobRegistry(): RecoverableJobRegistry {
  const jobs = new Map<string, IngestJob>();

  return {
    create(source, now, stackId, ontologyContract) {
      const at = now.toISOString();
      const job: IngestJob = {
        id: `ing_${ulid()}`,
        source,
        createdAt: at,
        updatedAt: at,
        ingest: queuedIngestState(),
        compile: queuedCompileState(),
        // Spread only when a contract was named: a job created without one keeps the
        // snapshot shape it always had, which is what a legacy row reads back as.
        ...(ontologyContract === undefined ? {} : { ontologyContract }),
      };
      jobs.set(job.id, job);
      evictOverflow(jobs);
      return job;
    },

    get(id) {
      evictExpired(jobs, new Date());
      return jobs.get(id);
    },

    list() {
      evictExpired(jobs, new Date());
      return [...jobs.values()]
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    },

    patchIngest(id, patch, now) {
      const job = jobs.get(id);
      if (job === undefined) return;
      // Split because the patch carries one TOP-LEVEL field (`lint`) beside the dimension's own:
      // spreading it whole into `job.ingest` would hide the lint state inside the ingest half.
      const { lint, ...ingest } = patch;
      jobs.set(id, withPatch(job, { ingest, ...(lint === undefined ? {} : { lint }) }, now));
    },

    patchCompile(id, patch, now) {
      const job = jobs.get(id);
      if (job === undefined) return;
      jobs.set(id, withPatch(job, { compile: patch }, now));
    },

    patchAttempts(id, attempts, now) {
      const job = jobs.get(id);
      if (job === undefined) return;
      jobs.set(id, withPatch(job, { ingest: { attempts } }, now));
    },

    patchDimensions(id, dimensions, now) {
      const job = jobs.get(id);
      if (job === undefined) return;
      jobs.set(id, withPatch(job, { dimensions }, now));
    },

    delete(id) {
      jobs.delete(id);
    },

    clear() {
      jobs.clear();
    },
  };
}
