/**
 * @file packages/api/src/host/compile-jobs/compile-job-observer.ts
 * @description Adapts the compile pipeline's own observer bundle to a compile job.
 *
 * The bundle itself is NOT rebuilt here: `compileOnlyObserver` (the wiki module every
 * compile-only caller uses) owns which channels exist and how the pipeline's `timeStage`
 * boundaries reach a reporter. This file only supplies the registry sink it writes
 * through, translating `patchCompile` calls into the running `wiki` step's summary and
 * counts so the durable compile job records the stages the pipeline actually reached.
 */
import {
  compileOnlyObserver,
} from "../../../../wiki/src/services/ingest/jobs/compile-observer.js";
import type { JobRegistry } from "../../../../wiki/src/services/ingest/jobs/registry.js";
import type {
  CompileDimensionState,
  IngestJobObserver,
} from "../../../../wiki/src/services/ingest/jobs/types.js";
import type { CompileStepProgress } from "./compile-job-seams.js";

/** What the observer needs from the running step. */
export interface CompileJobObserverInput {
  /** Job identity handed to the reporter. */
  readonly jobId: string;
  /** Clock the reporter stamps with. */
  readonly clock: () => Date;
  /** Sink that updates the running `wiki` step in the durable job. */
  readonly publish: (progress: CompileStepProgress) => void;
}

/** Mutable mirror of the progress fields the reporter publishes. */
interface ObserverState {
  summary: string;
  readonly counts: Record<string, number>;
}

/** Replace the projection's `completed`/`total` pair from a progress update. */
function applyProgress(progress: CompileDimensionState["progress"], state: ObserverState): void {
  delete state.counts["completed"];
  delete state.counts["total"];
  if (progress === null) return;
  state.counts["completed"] = progress.completed;
  state.counts["total"] = progress.total;
}

/** Replace the projection's `chunks`/`requests` pair from a detail update. */
function applyDetail(detail: CompileDimensionState["detail"], state: ObserverState): void {
  delete state.counts["chunks"];
  delete state.counts["requests"];
  if (detail === undefined || detail === null) return;
  if (detail.chunks !== undefined) state.counts["chunks"] = detail.chunks;
  if (detail.requests !== undefined) state.counts["requests"] = detail.requests;
}

/** Translate one observer patch into a progress publication. */
function applyObserverPatch(
  patch: Partial<CompileDimensionState>,
  state: ObserverState,
  publish: (progress: CompileStepProgress) => void,
): void {
  if (patch.stage !== undefined) state.summary = `stage: ${patch.stage}`;
  if (patch.progress !== undefined) applyProgress(patch.progress, state);
  // The reporter clears detail by sending `detail: undefined` with the key present.
  if ("detail" in patch) applyDetail(patch.detail, state);
  publish({ summary: state.summary, counts: { ...state.counts } });
}

/**
 * Build the observer bundle a compile job's `wiki` step hands `compileAndReport`.
 *
 * @param input - Job identity, clock and publication sink.
 * @returns The bundle `compileOnlyObserver` builds, wired to the running step.
 */
export function compileJobObserverFor(input: CompileJobObserverInput): IngestJobObserver {
  const state: ObserverState = { summary: "", counts: {} };
  const registry = {
    patchCompile(_id: string, patch: Partial<CompileDimensionState>): void {
      applyObserverPatch(patch, state, input.publish);
    },
  } as unknown as JobRegistry;
  return compileOnlyObserver(registry, input.jobId, input.clock);
}
