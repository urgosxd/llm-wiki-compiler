/**
 * @file src/services/compile-jobs/types.ts
 * @description The durable compile-job snapshot stored on `wiki.compile_job`.
 *
 * Shaped for the orchestrator (T4) and the host routes (T6): one immutable record per
 * transition, carrying the ordered step snapshots, the lint snapshot and the dimension
 * outcomes. `kind`, `source` and `stackId` are constants/tenant columns rather than
 * duplicated inside the jsonb payload, and `statusReason`/`stalledSince` are attached
 * by a READ (see `status.ts`), never persisted.
 */
import type { LintDecision } from "@repo/foundation";
import type { CompileMode } from "../../utils/types.js";
import type { DimensionOutcome } from "../../dimensions/outcome.js";
import type { DimensionName } from "../../dimensions/types.js";
import type {
  DimensionFindingsPage,
  DimensionLintState,
  JobStatusReason,
} from "../ingest/jobs/types.js";

/** Terminal and in-flight states a compile job can be in. */
export type CompileJobStatus = "running" | "done" | "failed" | "busy" | "partial";

/** The five ordered steps the contract names. */
export type CompileStepName = "wiki" | "kg" | "lintKg" | "lintCorpus" | "prose";

/** The vocabulary one step reports. */
export type CompileStepStatus =
  | "ok"
  | "warning"
  | "skipped"
  | "failed"
  | "busy"
  | "running"
  | "queued";

/** The ordered step names, in the order the orchestrator runs them. */
const COMPILE_STEP_NAMES: readonly CompileStepName[] = [
  "wiki",
  "kg",
  "lintKg",
  "lintCorpus",
  "prose",
];

/** One step snapshot as stored in `wiki.compile_job.steps`. */
export interface CompileStep {
  readonly name: CompileStepName;
  readonly status: CompileStepStatus;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly summary: string;
  readonly counts: Readonly<Record<string, number>>;
  readonly reasons: readonly string[];
}

/**
 * A step that has not started yet.
 *
 * @param name - Step identity.
 * @returns The queued snapshot with empty counts and reasons.
 */
function queuedCompileStep(name: CompileStepName): CompileStep {
  return {
    name,
    status: "queued",
    startedAt: null,
    endedAt: null,
    summary: "",
    counts: {},
    reasons: [],
  };
}

/** The five queued steps a fresh compile job starts with. */
export function queuedCompileSteps(): readonly CompileStep[] {
  return COMPILE_STEP_NAMES.map(queuedCompileStep);
}

/** The lint snapshot stored in `wiki.compile_job.lint`. */
export interface CompileJobLint {
  readonly verdict: LintDecision;
  readonly byDimension: Readonly<Partial<Record<DimensionName, DimensionLintState>>>;
  readonly findingsByDimension: Readonly<Partial<Record<DimensionName, DimensionFindingsPage>>>;
}

/** The stored snapshot, rewritten whole on every transition. */
export interface CompileJob {
  readonly id: string;
  readonly status: CompileJobStatus;
  /** The compile mode the job was accepted with; default `changed`. */
  readonly mode: CompileMode;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly steps: readonly CompileStep[];
  readonly lint: CompileJobLint;
  readonly dimensions: readonly DimensionOutcome[];
  /** Attached by a read; never persisted by the store. */
  readonly statusReason?: JobStatusReason;
  /** Attached by a read; never persisted by the store. */
  readonly stalledSince?: string;
}

/** What a caller may override when creating a compile job. */
export interface CreateCompileJobInput {
  readonly status?: CompileJobStatus;
  readonly mode?: CompileMode;
  readonly steps?: readonly CompileStep[];
  readonly lint?: CompileJobLint;
  readonly dimensions?: readonly DimensionOutcome[];
  readonly now?: Date;
}
