/**
 * @file src/services/compile-jobs/view.ts
 * @description The wire shape of a compile job (S4) and the 202 acceptance payload (S6).
 *
 * The view is a PROJECTION, not a stored record: `kind`, `source` and `stackId` are
 * compile-job constants and tenant identity rather than columns inside the jsonb
 * snapshot, and `statusReason`/`stalledSince` are attached by the READ through
 * `withCompileJobStatus` and never persisted. Steps are re-projected field by field so
 * the wire shape stays exactly the seven documented keys.
 */
import type { DimensionOutcome } from "../../dimensions/outcome.js";
import type { CompileMode } from "../../utils/types.js";
import type { JobStatusOptions } from "../ingest/jobs/status.js";
import type { JobStatusReason } from "../ingest/jobs/types.js";
import { withCompileJobStatus } from "./status.js";
import type {
  CompileJob,
  CompileJobLint,
  CompileJobStatus,
  CompileStep,
} from "./types.js";

/** The `kind` discriminant every compile-job view carries. */
export const COMPILE_JOB_KIND = "compile";

/** The `source` value a recompile job reports. */
export const COMPILE_JOB_SOURCE = "recompile";

/** A compile job as every reader sees it (S4). */
export interface CompileJobView {
  readonly id: string;
  readonly kind: "compile";
  readonly stackId: string;
  readonly source: "recompile";
  readonly status: CompileJobStatus;
  readonly mode: CompileMode;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly steps: readonly CompileStep[];
  readonly dimensions: readonly DimensionOutcome[];
  readonly lint: CompileJobLint;
  /** Attached by a read when observed or reaped; omitted otherwise. */
  readonly statusReason?: JobStatusReason;
  /** Attached by a read when non-terminal and silent past the bound. */
  readonly stalledSince?: string;
}

/** The 202 body `POST /api/compile/jobs` answers with (S6). */
export interface CompileJobAccepted {
  readonly jobId: string;
  readonly kind: "compile";
  readonly stackId: string;
  readonly status: "queued";
  readonly mode: CompileMode;
  readonly createdAt: string;
  readonly steps: readonly CompileStep[];
}

/**
 * Keep one step in the exact seven-field wire shape.
 *
 * @param step - The stored step snapshot.
 * @returns The step with only the contract's keys.
 */
function stepViewOf(step: CompileStep): CompileStep {
  return {
    name: step.name,
    status: step.status,
    startedAt: step.startedAt,
    endedAt: step.endedAt,
    summary: step.summary,
    counts: step.counts,
    reasons: step.reasons,
  };
}

/**
 * Project one stored compile-job snapshot onto the S4 wire view.
 *
 * @param job - The stored snapshot, as the store read it.
 * @param stackId - Tenant that owns the job.
 * @param options - Clock and bound used for the read-time reason and stall stamp.
 * @returns The view the host routes publish.
 */
export function compileJobViewOf(
  job: CompileJob,
  stackId: string,
  options: JobStatusOptions,
): CompileJobView {
  const derived = withCompileJobStatus(job, options);
  return {
    id: derived.id,
    kind: COMPILE_JOB_KIND,
    stackId,
    source: COMPILE_JOB_SOURCE,
    status: derived.status,
    mode: derived.mode,
    createdAt: derived.createdAt,
    updatedAt: derived.updatedAt,
    steps: derived.steps.map(stepViewOf),
    dimensions: derived.dimensions,
    lint: derived.lint,
    ...(derived.statusReason === undefined ? {} : { statusReason: derived.statusReason }),
    ...(derived.stalledSince === undefined ? {} : { stalledSince: derived.stalledSince }),
  };
}

/**
 * Derive the 202 acceptance payload from the projected view.
 *
 * @param view - The freshly created job's view.
 * @returns The accepted body naming the job and its queued steps.
 */
export function compileJobAcceptedOf(view: CompileJobView): CompileJobAccepted {
  return {
    jobId: view.id,
    kind: view.kind,
    stackId: view.stackId,
    status: "queued",
    mode: view.mode,
    createdAt: view.createdAt,
    steps: view.steps,
  };
}
