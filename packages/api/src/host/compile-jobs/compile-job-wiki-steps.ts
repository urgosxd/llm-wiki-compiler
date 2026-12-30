/**
 * @file packages/api/src/host/compile-jobs/compile-job-wiki-steps.ts
 * @description The wiki-owned compile-job steps: `wiki`, `lintCorpus` and the unwired `prose`
 * placeholder.
 *
 * The wiki step compiles through `compileAndReport` with the compile-only observer bundle so
 * the pipeline's own stage boundaries reach the durable job. The corpus lint calls the SAME
 * `lint(root, env)` entry point `POST /api/lint` calls and records its findings through the
 * shared compile-job lint reducers. `prose` stays a seam: T5 supplies the real adapter, and
 * until one is wired the step answers `skipped` with an explicit reason rather than a
 * silent `ok`.
 */
import { lintVerdict } from "@repo/foundation";
import { compileAndReport } from "@repo/wiki/compiler";
import type { CompileResult } from "@repo/wiki/utils-types";
import { lint } from "../../../../wiki/src/linter/index.js";
import type { LintSummary } from "../../../../wiki/src/linter/types.js";
import { compileReportOf } from "../compile-report.js";
import {
  compileDimensionLintOf,
  compileJobLintOf,
} from "../../../../wiki/src/services/compile-jobs/lint.js";
import { compileJobObserverFor } from "./compile-job-observer.js";
import type { CompileJobStep, CompileStepOutcome } from "./compile-job-seams.js";

/** What the wiki step may override (its compiler entry point, for deterministic suites). */
export interface WikiStepDeps {
  /** Compiler entry point; defaults to the real `compileAndReport`. */
  readonly compileWiki?: typeof compileAndReport;
}

/** What the corpus lint step may override. */
export interface LintCorpusStepDeps {
  /** Linter entry point; defaults to the real `lint`. */
  readonly lintCorpus?: typeof lint;
}

/**
 * Turn the wiki compile result into the `wiki` step outcome.
 *
 * @param result - Structured result `compileAndReport` returned.
 * @returns The settled step outcome, including the dimension report.
 */
function outcomeFromCompileResult(result: CompileResult): CompileStepOutcome {
  const counts = {
    compiled: result.compiled,
    skipped: result.skipped,
    deleted: result.deleted,
    concepts: result.concepts.length,
    pages: result.pages.length,
    errors: result.errors.length,
  };
  if (result.busy === true) {
    return {
      status: "busy",
      summary: "wiki compile did not start: another compile is in progress",
      counts,
      reasons: ["another compile is in progress"],
    };
  }
  const dimensions = compileReportOf(result);
  if (result.errors.length > 0) {
    return {
      status: "failed",
      summary: `wiki compile reported ${result.errors.length} error(s)`,
      counts,
      reasons: result.errors,
      dimensions,
    };
  }
  return {
    status: "ok",
    summary: `wiki compiled ${result.compiled}, skipped ${result.skipped}, deleted ${result.deleted}`,
    counts,
    reasons: [],
    dimensions,
  };
}

/** Build the `wiki` step: compile through `compileAndReport` with the compile observer seam. */
export function createWikiStep(deps: WikiStepDeps = {}): CompileJobStep {
  return async (context) => {
    const observer = compileJobObserverFor({
      jobId: context.jobId,
      clock: context.now,
      publish: context.publish,
    });
    const compile = deps.compileWiki ?? compileAndReport;
    const result = await compile(context.root, {
      env: context.env,
      jobObserver: observer,
      mode: context.mode,
    });
    return outcomeFromCompileResult(result);
  };
}

/**
 * Turn a corpus lint summary into the `lintCorpus` step outcome and its lint snapshot.
 *
 * @param summary - Lint summary the wiki linter returned.
 * @returns The settled step outcome carrying the wiki dimension's capped lint page.
 */
function outcomeFromLintSummary(summary: LintSummary): CompileStepOutcome {
  const findings = summary.results.map((finding) => ({
    ...finding,
    dimension: "wiki" as const,
  }));
  const verdict = lintVerdict(findings);
  const review = verdict.decision === "review";
  const lint = compileJobLintOf({
    verdict: verdict.decision,
    byDimension: { wiki: compileDimensionLintOf(findings, review) },
    findingsByDimension: new Map([["wiki", findings]]),
  });
  return {
    status: review ? "warning" : "ok",
    summary: review
      ? `corpus lint flagged ${verdict.causes.length} blocking finding(s)`
      : `corpus lint reported ${findings.length} finding(s)`,
    counts: {
      findings: findings.length,
      errors: summary.errors,
      warnings: summary.warnings,
      info: summary.info,
    },
    reasons: review ? [`corpus lint verdict: review (${verdict.causes.length} blocking)`] : [],
    lint,
  };
}

/** Build the `lintCorpus` step: run `lint(root, env)` and record the capped lint snapshot. */
export function createLintCorpusStep(deps: LintCorpusStepDeps = {}): CompileJobStep {
  return async (context) => {
    const runLint = deps.lintCorpus ?? lint;
    const summary = await runLint(context.root, context.env);
    return outcomeFromLintSummary(summary);
  };
}

/**
 * The `prose` step before T5 wires its adapter: explicit non-silent skip, never a silent ok.
 *
 * @returns The skipped outcome naming the missing seam.
 */
export const unwiredProseStep: CompileJobStep = async () => ({
  status: "skipped",
  summary: "prose step skipped: no prose adapter is wired for this compile job",
  counts: {},
  reasons: ["prose step is not wired: no prose adapter was configured for this compile job"],
});
