/**
 * @file packages/api/src/host/compile-jobs/compile-job-runner.ts
 * @description The in-process five-step compile-job orchestrator (S2): `wiki`, `kg`,
 * `lintKg`, `lintCorpus`, `prose`, in that exact order.
 *
 * Every transition is committed into the durable snapshot through the accepted run's
 * `commit` seam (the T2 mirror), so a reader sees the running step, its interim progress
 * and each settled outcome between steps. A failed or timed-out step marks the remaining
 * steps `skipped` with an explicit reason rather than leaving them silently `ok`, and the
 * overall status maps deterministically: any failed/busy step makes the job `failed`, any
 * skipped/warning step without a failure makes it `partial`, otherwise `done`.
 *
 * Deadlines are per step, resolved once per run from the run environment with programmatic
 * overrides winning (`compile-job-deadlines.ts`), and enforced by racing the step promise against
 * its timer: expiry marks the step `failed` with an explicit reason, ignores any late progress
 * or settlement from the abandoned promise, and lets the job finish deterministically.
 */
import type { DatabaseHandle } from "@repo/foundation";
import { buildIngestEnv } from "@repo/wiki/ingest-env";
import { compileAndReport } from "@repo/wiki/compiler";
import { lint } from "../../../../wiki/src/linter/index.js";
import type {
  CompileJob,
  CompileJobStatus,
  CompileStep,
  CompileStepName,
} from "../../../../wiki/src/services/compile-jobs/types.js";
import type { CompileLock } from "../../../../llmwiki-kg/ts/src/core/compile-lock.js";
import type { CompileJobRunContext, CompileJobRunner } from "./api-compile-jobs.js";
import {
  resolveCompileJobDeadlines,
  type CompileJobDeadlines,
} from "./compile-job-deadlines.js";
import { createKgStep, createLintKgStep } from "./compile-job-kg-steps.js";
import { mergeCompileJobLint } from "./compile-job-kg-lint.js";
import type {
  CompileJobStep,
  CompileJobStepContext,
  CompileJobStepOverrides,
  CompileStepOutcome,
  CompileStepProgress,
} from "./compile-job-seams.js";
import {
  createLintCorpusStep,
  createWikiStep,
  unwiredProseStep,
} from "./compile-job-wiki-steps.js";

export type {
  CompileJobStep,
  CompileJobStepOverrides,
  CompileStepOutcome,
} from "./compile-job-seams.js";

/** The ordered step names, in the order this orchestrator runs them (S2). */
const STEP_NAMES: readonly CompileStepName[] = ["wiki", "kg", "lintKg", "lintCorpus", "prose"];

/** What `createCompileJobRunner` may inject beyond the accepted run's context. */
export interface CompileJobRunnerDeps {
  /** Database handle for the KG and lint steps; absent leaves those steps failing explicitly. */
  readonly db?: DatabaseHandle;
  /** Environment for the run; defaults to `buildIngestEnv(stackId)` (carries `AKS_STACK_ID`). */
  readonly env?: NodeJS.ProcessEnv;
  /** Per-name step substitutes; omitted names keep the real default step. */
  readonly steps?: CompileJobStepOverrides;
  /** Per-step deadline overrides in milliseconds; wins over the env and the built-in defaults. */
  readonly deadlinesMs?: Partial<Record<CompileStepName, number>>;
  /** Clock used for transition timestamps; defaults to `() => new Date()`. */
  readonly now?: () => Date;
  /** Shared compile lock the KG step delegates document keys to. */
  readonly compileLock?: CompileLock;
  /** Wiki compiler entry point override (deterministic suites). */
  readonly compileWiki?: typeof compileAndReport;
  /** Corpus linter entry point override (deterministic suites). */
  readonly lintCorpus?: typeof lint;
}

/** Input one step execution needs from the loop. */
interface RunStepInput {
  readonly name: CompileStepName;
  readonly step: CompileJobStep;
  readonly context: CompileJobRunContext;
  readonly jobId: string;
  readonly db?: DatabaseHandle;
  readonly env: NodeJS.ProcessEnv;
  readonly clock: () => Date;
  readonly deadlinesMs: CompileJobDeadlines;
  readonly publish: (progress: CompileStepProgress) => void;
}

/** The message of whatever a step threw. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The outcome recorded when a step threw instead of settling. */
function failureOutcome(name: CompileStepName, error: unknown): CompileStepOutcome {
  const message = messageOf(error);
  return {
    status: "failed",
    summary: `step '${name}' failed: ${message}`,
    counts: {},
    reasons: [message],
  };
}

/** The outcome recorded when a step outlives its deadline. */
function timeoutOutcome(name: CompileStepName, deadlineMs: number): CompileStepOutcome {
  const reason = `deadline exceeded: step '${name}' did not finish within ${deadlineMs}ms`;
  return {
    status: "failed",
    summary: `step '${name}' timed out after ${deadlineMs}ms`,
    counts: {},
    reasons: [reason],
  };
}

/** The overall job status the settled steps map to. */
function compileJobStatusOf(steps: readonly CompileStep[]): CompileJobStatus {
  if (steps.some((step) => step.status === "failed" || step.status === "busy")) return "failed";
  if (steps.some((step) => step.status === "skipped" || step.status === "warning")) return "partial";
  return "done";
}

/** Build the five default steps from the runner's injected collaborators. */
function defaultSteps(deps: CompileJobRunnerDeps): Record<CompileStepName, CompileJobStep> {
  return {
    wiki: createWikiStep({ compileWiki: deps.compileWiki }),
    kg: createKgStep({ db: deps.db, compileLock: deps.compileLock }),
    lintKg: createLintKgStep({ db: deps.db }),
    lintCorpus: createLintCorpusStep({ lintCorpus: deps.lintCorpus }),
    prose: unwiredProseStep,
  };
}

/** Execute one step under its deadline, ignoring late progress after settlement. */
async function runStep(input: RunStepInput): Promise<CompileStepOutcome> {
  let active = true;
  const stepContext: CompileJobStepContext = {
    root: input.context.root,
    stackId: input.context.stackId,
    jobId: input.jobId,
    mode: input.context.mode,
    env: input.env,
    ...(input.db === undefined ? {} : { db: input.db }),
    now: input.clock,
    publish: (progress) => {
      if (active) input.publish(progress);
    },
  };
  const work = Promise.resolve()
    .then(() => input.step(stepContext))
    .catch((error: unknown) => failureOutcome(input.name, error));
  const deadlineMs = input.deadlinesMs[input.name];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<CompileStepOutcome>((resolve) => {
    timer = setTimeout(() => resolve(timeoutOutcome(input.name, deadlineMs)), deadlineMs);
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    active = false;
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Snapshot with the step at `index` marked running and the job stamped at `at`. */
function startedSnapshot(job: CompileJob, index: number, at: string): CompileJob {
  const steps = job.steps.map((step, i) =>
    i === index
      ? {
          ...step,
          status: "running" as const,
          startedAt: at,
          endedAt: null,
          summary: "",
          counts: {},
          reasons: [],
        }
      : step,
  );
  return { ...job, updatedAt: at, steps };
}

/** Snapshot with interim progress folded into the still-running step. */
function progressSnapshot(
  job: CompileJob,
  index: number,
  progress: CompileStepProgress,
  at: string,
): CompileJob {
  const steps = job.steps.map((step, i) =>
    i === index
      ? {
          ...step,
          summary: progress.summary ?? step.summary,
          counts: progress.counts ?? step.counts,
        }
      : step,
  );
  return { ...job, updatedAt: at, steps };
}

/** Snapshot recording one settled step outcome, plus any dimensions/lint it produced. */
function settledSnapshot(
  job: CompileJob,
  index: number,
  outcome: CompileStepOutcome,
  at: string,
): CompileJob {
  const steps = job.steps.map((step, i) =>
    i === index
      ? {
          ...step,
          status: outcome.status,
          endedAt: at,
          summary: outcome.summary,
          counts: outcome.counts ?? {},
          reasons: outcome.reasons ?? [],
        }
      : step,
  );
  return {
    ...job,
    updatedAt: at,
    steps,
    ...(outcome.dimensions === undefined ? {} : { dimensions: outcome.dimensions }),
    ...(outcome.lint === undefined ? {} : { lint: mergeCompileJobLint(job.lint, outcome.lint) }),
  };
}

/** Snapshot recording a step skipped because an earlier step failed. */
function skippedSnapshot(
  job: CompileJob,
  index: number,
  failed: CompileStepName,
  at: string,
): CompileJob {
  const reason = `previous step '${failed}' failed`;
  const steps = job.steps.map((step, i) =>
    i === index
      ? {
          ...step,
          status: "skipped" as const,
          startedAt: null,
          endedAt: at,
          summary: `skipped: ${reason}`,
          counts: {},
          reasons: [reason],
        }
      : step,
  );
  return { ...job, updatedAt: at, steps };
}

/** Run the five steps sequentially against one accepted compile-job context. */
async function runCompileJob(
  deps: CompileJobRunnerDeps,
  context: CompileJobRunContext,
): Promise<void> {
  const clock = deps.now ?? (() => new Date());
  const env = deps.env ?? buildIngestEnv(context.stackId);
  const deadlinesMs = resolveCompileJobDeadlines(env, deps.deadlinesMs);
  const steps = { ...defaultSteps(deps), ...deps.steps };
  let job = context.job;
  let failed: CompileStepName | undefined;
  const commit = (next: CompileJob): void => {
    job = next;
    context.commit(next);
  };
  for (const [index, name] of STEP_NAMES.entries()) {
    if (failed !== undefined) {
      commit(skippedSnapshot(job, index, failed, clock().toISOString()));
      continue;
    }
    commit(startedSnapshot(job, index, clock().toISOString()));
    const outcome = await runStep({
      name,
      step: steps[name],
      context,
      jobId: job.id,
      db: deps.db,
      env,
      clock,
      deadlinesMs,
      publish: (progress) => commit(progressSnapshot(job, index, progress, clock().toISOString())),
    });
    if (outcome.status === "failed" || outcome.status === "busy") failed = name;
    commit(settledSnapshot(job, index, outcome, clock().toISOString()));
  }
  commit({ ...job, status: compileJobStatusOf(job.steps), updatedAt: clock().toISOString() });
}

/**
 * Create the compile-job runner implementing T3's `CompileJobRunner` seam.
 *
 * @param deps - Database/clock/lock and per-name step seams; all optional.
 * @returns A runner `acceptAsyncCompile` can execute detached.
 */
export function createCompileJobRunner(deps: CompileJobRunnerDeps = {}): CompileJobRunner {
  return (context) => runCompileJob(deps, context);
}
