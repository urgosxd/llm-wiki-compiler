/**
 * @file packages/api/src/host/compile-jobs/compile-job-wiring.ts
 * @description Composition of the host's compile-job dependencies: one durable handle, one
 * shared mirror queue, one compile lock for both acceptance and the KG step, and the real
 * five-step runner with the T5 prose adapter wired in (never the unwired placeholder).
 */
import type { DatabaseHandle } from "@repo/foundation";
import type { IngestJobMirrorQueue } from "@repo/wiki/job-durable-registry";
import { createDimensionsDatabase, isDatabaseConfigured } from "@repo/wiki/dimensions-activation";
import { defaultCompileLock, type CompileLock } from "../../../../llmwiki-kg/ts/src/core/compile-lock.js";
import type { CompileJobAcceptDeps } from "./api-compile-jobs.js";
import { createProseStep } from "./compile-job-prose-step.js";
import { createCompileJobRunner, type CompileJobRunnerDeps } from "./compile-job-runner.js";
import type { CompileJobStep } from "./compile-job-seams.js";

/** Runner deps whose prose seam is the real T5 adapter, statically guaranteed. */
export interface WiredCompileJobRunnerDeps extends CompileJobRunnerDeps {
  readonly steps: { readonly prose: CompileJobStep };
}

/**
 * Build the runner deps the host uses: the shared database handle and compile lock plus
 * the real prose adapter (`createProseStep`), so a recompile job runs scope `"all"`.
 *
 * @param db - Durable handle the KG, lint and prose steps read and write through.
 * @param compileLock - Lock instance shared with the acceptance path; defaults to the process lock.
 * @returns Runner dependencies with the prose step wired.
 */
export function compileJobRunnerDepsFor(
  db: DatabaseHandle,
  compileLock: CompileLock = defaultCompileLock,
): WiredCompileJobRunnerDeps {
  return { db, compileLock, steps: { prose: createProseStep() } };
}

/**
 * Build the host's compile-job route deps, or `undefined` in the explicit file mode.
 *
 * The returned bag carries the shared mirror queue (flushed at host shutdown), the one lock
 * instance `acceptAsyncCompile` and the runner both see, and the runner itself.
 *
 * @param env - Environment the host was started with.
 * @param queue - Shared mirror queue the host flushes on close.
 * @param onError - Mirror failure sink, when the host reports one.
 * @returns The route deps, or `undefined` when no database is configured.
 */
export function compileJobRouteDepsFor(
  env: NodeJS.ProcessEnv,
  queue: IngestJobMirrorQueue,
  onError?: (error: unknown) => void,
): CompileJobAcceptDeps | undefined {
  if (!isDatabaseConfigured(env)) return undefined;
  const db = createDimensionsDatabase(env).db;
  const compileLock = defaultCompileLock;
  return {
    db,
    queue,
    compileLock,
    runCompileJob: createCompileJobRunner(compileJobRunnerDepsFor(db, compileLock)),
    ...(onError === undefined ? {} : { onError }),
  };
}
