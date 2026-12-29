/**
 * @file packages/api/src/host/compile-jobs/compile-job-deadlines.ts
 * @description T8/S9: resolve the compile job's per-step deadlines from the host environment.
 *
 * One resolver owns the precedence chain `deps.deadlinesMs` > env > built-in default. The
 * runner calls it once per accepted job with the same `env` the steps receive, so a host
 * configures every step's bound through `LLMWIKI_COMPILE_JOB_*_DEADLINE_MS` without touching
 * the orchestrator's dependency shape. Programmatic overrides are taken as-is (no re-parse),
 * which keeps the existing `CompileJobRunnerDeps.deadlinesMs` test seam intact.
 *
 * Each variable parses like the rest of the house env contract: the trimmed value must be a
 * positive finite integer; absent, blank, zero, negative, fractional and non-numeric values
 * fall back to the step's built-in default.
 */
import type { CompileStepName } from "../../../../wiki/src/services/compile-jobs/types.js";

/** Environment variable that configures each step's deadline, in milliseconds. */
export const COMPILE_JOB_DEADLINE_ENV: Readonly<Record<CompileStepName, string>> = {
  wiki: "LLMWIKI_COMPILE_JOB_WIKI_DEADLINE_MS",
  kg: "LLMWIKI_COMPILE_JOB_KG_DEADLINE_MS",
  lintKg: "LLMWIKI_COMPILE_JOB_LINT_KG_DEADLINE_MS",
  lintCorpus: "LLMWIKI_COMPILE_JOB_LINT_CORPUS_DEADLINE_MS",
  prose: "LLMWIKI_COMPILE_JOB_PROSE_DEADLINE_MS",
};

/** Built-in per-step deadlines in milliseconds, used when no override or env value applies. */
export const DEFAULT_COMPILE_JOB_DEADLINES_MS: Readonly<Record<CompileStepName, number>> = {
  wiki: 300_000,
  kg: 600_000,
  lintKg: 60_000,
  lintCorpus: 60_000,
  prose: 600_000,
};

/** Resolved per-step deadlines in milliseconds. */
export type CompileJobDeadlines = Readonly<Record<CompileStepName, number>>;

/** Programmatic per-step overrides, applied as-is and winning over the env. */
export type CompileJobDeadlineOverrides = Partial<Record<CompileStepName, number>>;

/**
 * Parse one positive integer deadline from the env, falling back on unusable input.
 *
 * @param env - Environment the run reads; blank or absent means unset.
 * @param name - Variable name to read.
 * @param fallback - Built-in default for the step.
 * @returns The configured positive integer, or `fallback`.
 */
function readDeadlineMs(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Resolve one step's deadline with the documented precedence chain. */
function deadlineFor(
  env: NodeJS.ProcessEnv,
  overrides: CompileJobDeadlineOverrides | undefined,
  name: CompileStepName,
): number {
  const override = overrides?.[name];
  if (override !== undefined) return override;
  return readDeadlineMs(
    env,
    COMPILE_JOB_DEADLINE_ENV[name],
    DEFAULT_COMPILE_JOB_DEADLINES_MS[name],
  );
}

/**
 * Resolve the five per-step compile-job deadlines (S9).
 *
 * @param env - Environment the run receives; unset or unusable variables fall back.
 * @param overrides - Programmatic per-step overrides; any present value wins as-is.
 * @returns Frozen per-step deadlines in milliseconds.
 */
export function resolveCompileJobDeadlines(
  env: NodeJS.ProcessEnv,
  overrides?: CompileJobDeadlineOverrides,
): CompileJobDeadlines {
  return Object.freeze({
    wiki: deadlineFor(env, overrides, "wiki"),
    kg: deadlineFor(env, overrides, "kg"),
    lintKg: deadlineFor(env, overrides, "lintKg"),
    lintCorpus: deadlineFor(env, overrides, "lintCorpus"),
    prose: deadlineFor(env, overrides, "prose"),
  });
}
