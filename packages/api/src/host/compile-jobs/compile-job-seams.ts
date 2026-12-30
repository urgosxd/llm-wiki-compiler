/**
 * @file packages/api/src/host/compile-jobs/compile-job-seams.ts
 * @description The step seams a compile job runs through.
 *
 * Each of the five ordered steps is one `CompileJobStep`: a function handed the run's
 * context that answers the outcome recorded in the job's step snapshot. The default
 * steps live beside this file (`compile-job-wiki-steps.ts`, `compile-job-kg-steps.ts`);
 * tests inject substitutes through `CompileJobStepOverrides`, and T5 supplies the prose
 * adapter through the same seam.
 */
import type { DatabaseHandle } from "@repo/foundation";
import type { CompileMode } from "@repo/wiki/utils-types";
import type { DimensionOutcome } from "../../../../wiki/src/dimensions/outcome.js";
import type {
  CompileJobLint,
  CompileStepName,
  CompileStepStatus,
} from "../../../../wiki/src/services/compile-jobs/types.js";

/** The statuses a SETTLED step can report (the running/queued pair is orchestrator-owned). */
export type CompileStepOutcomeStatus = Exclude<CompileStepStatus, "running" | "queued">;

/** Interim progress a running step may publish into the durable job. */
export interface CompileStepProgress {
  /** Replacement summary while the step is still running. */
  readonly summary?: string;
  /** Replacement numeric counts while the step is still running. */
  readonly counts?: Readonly<Record<string, number>>;
}

/** What one settled step contributes to the compile-job snapshot. */
export interface CompileStepOutcome {
  /** Settled status from the contract vocabulary. */
  readonly status: CompileStepOutcomeStatus;
  /** Human summary of what the step did. */
  readonly summary: string;
  /** Numeric counts the step measured, when any. */
  readonly counts?: Readonly<Record<string, number>>;
  /** Explicit reasons for a non-ok outcome (failures, skips, findings). */
  readonly reasons?: readonly string[];
  /** Dimension report the step produced (the wiki compile), when it has one. */
  readonly dimensions?: readonly DimensionOutcome[];
  /** Lint snapshot the step produced (the corpus lint), when it has one. */
  readonly lint?: CompileJobLint;
}

/** The context every step seam receives. */
export interface CompileJobStepContext {
  /** Project root the run mutates. */
  readonly root: string;
  /** Stack the accepted job belongs to. */
  readonly stackId: string;
  /** Identity of the compile job being updated. */
  readonly jobId: string;
  /** Compile mode the accepted job carries; wiki and kg steps forward it. */
  readonly mode: CompileMode;
  /** Environment resolved for this run; carries the Stack id. */
  readonly env: NodeJS.ProcessEnv;
  /** Database handle when the host supplied one. */
  readonly db?: DatabaseHandle;
  /** Clock the run reads for its timestamps. */
  readonly now: () => Date;
  /** Publish interim progress for the running step into the durable job. */
  readonly publish: (progress: CompileStepProgress) => void;
}

/** One step implementation; resolves with the outcome the snapshot records. */
export type CompileJobStep = (context: CompileJobStepContext) => Promise<CompileStepOutcome>;

/** Per-name step overrides; omitted names fall back to the real step. */
export type CompileJobStepOverrides = Partial<Record<CompileStepName, CompileJobStep>>;
