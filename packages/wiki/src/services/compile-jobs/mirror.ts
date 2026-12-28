/**
 * @file src/services/compile-jobs/mirror.ts
 * @description Best-effort mirror of compile-job transitions, on the ingest mirror queue.
 *
 * It reuses `createIngestJobMirrorQueue` (per-job ordering, bounded flush) rather than
 * growing a second queue: the host already flushes that queue at shutdown. The Stack
 * each job was created in is remembered per job so later transitions carry no tenant
 * of their own, and a failed write reaches `onError` without turning into a failed
 * compile job.
 */
import type { DatabaseHandle } from "@repo/foundation";
import {
  createIngestJobMirrorQueue,
  resolveMirrorFlushTimeoutMs,
  type IngestJobMirrorQueue,
} from "../ingest/jobs/durable-registry.js";
import { saveCompileJob } from "./store.js";
import type { CompileJob } from "./types.js";

/** What the compile mirror needs beyond the job snapshots it is handed. */
export interface CompileJobMirrorOptions {
  /** Handle used for the mirror writes. */
  readonly db: DatabaseHandle;
  /** Fallback tenant when a job's own Stack is not known. */
  readonly stackId?: string;
  /** Resolves a job's Stack by inspecting the snapshot, before the fallback. */
  readonly stackIdFor?: (job: CompileJob) => string | undefined;
  /** Called when a mirror write fails; never rethrown. */
  readonly onError?: (error: unknown) => void;
  /** Shared queue to use instead of a private one. */
  readonly queue?: IngestJobMirrorQueue;
}

/** The mirror seam the compile orchestrator and host routes build once per host. */
export interface CompileJobMirror {
  /**
   * Queue one snapshot write for a compile job.
   *
   * @param job - The snapshot this transition produced.
   * @param stackId - The Stack the job belongs to; remembered for later transitions.
   */
  mirror(job: CompileJob, stackId?: string): void;
  /**
   * Await in-flight mirror writes up to a bound.
   *
   * @param timeoutMs - Bound; defaults to the ingest mirror flush timeout.
   * @returns Job ids left unwritten when the bound expired; empty when all landed.
   */
  flushMirror(timeoutMs?: number): Promise<readonly string[]>;
}

/**
 * Build one compile-job mirror over the shared ingest queue seam.
 *
 * @param options - Database handle, tenant fallback, error sink and optional queue.
 * @returns The mirror.
 */
export function createCompileJobMirror(options: CompileJobMirrorOptions): CompileJobMirror {
  const report = (error: unknown): void => {
    if (options.onError === undefined) return;
    try {
      options.onError(error);
    } catch {
      return;
    }
  };
  const stacksByJob = new Map<string, string>();
  const queue = options.queue ?? createIngestJobMirrorQueue();
  const stackIdOf = (job: CompileJob): string | undefined =>
    stacksByJob.get(job.id) ?? options.stackIdFor?.(job) ?? options.stackId;
  const mirror = (job: CompileJob, stackId?: string): void => {
    if (stackId !== undefined) stacksByJob.set(job.id, stackId);
    const owner = stackIdOf(job);
    if (owner === undefined) {
      report(new Error(`compile job ${job.id} has no Stack to mirror into`));
      return;
    }
    queue.track(job.id, () => saveCompileJob(options.db, owner, job).catch(report));
  };
  return {
    mirror,
    flushMirror(timeoutMs) {
      return queue.flush(timeoutMs ?? resolveMirrorFlushTimeoutMs());
    },
  };
}
