/**
 * @file packages/api/src/host/compile-jobs/compile-job-prose-step.ts
 * @description The compile-job `prose` adapter (S3): wraps the KG prose pass into the
 * orchestrator's step seam for a recompile-all job.
 *
 * ## Scope is explicit: `"all"` for a recompile-all compile job
 *
 * The compile job recompiles the whole Stack, so the prose adapter hands the pass
 * `PROSE_AUDIT_CHANGE_SET` (`{ scope: "all" }`), the same change set the explicit backfill audit
 * route uses. The compile-time hook (`withProsePass`) keeps `{ scope: "changed", pageSlugs:
 * [compiled page] }` for compile-kg/doc-compile; only this adapter asks for the whole Stack.
 *
 * ## Engine off is an observable skip, never a silent no-op
 *
 * `contradictionRuntime` is off when `LLMWIKI_CONTRADICTION_ENGINE !== "1"` or
 * `TYPESAFE_API_KEY` is empty. The step answers `skipped` with the explicit reason naming the
 * open door, reads no candidate port, opens no connection and calls no vendor.
 *
 * ## Cost bound
 *
 * One pass bills at most `min(LLMWIKI_CONTRADICTION_MAX_PAIRS, unique pending pairs post-dedupe)`
 * JEV calls (default ceiling 200), and a pair whose derived finding id is already stored is
 * skipped before billing. Lowering `LLMWIKI_CONTRADICTION_MAX_PAIRS` lowers the bound; the
 * ceiling and the effective bound are recorded in the step's counts and summary.
 *
 * ## Findings stay in the contradiction table
 *
 * The pass persists findings through the existing `kg_contradiction_findings` store path and
 * `GET /stacks/:id/contradictions` serves them. This step records counts only; it does NOT
 * duplicate the prose findings DTO inside the compile job.
 *
 * ## Own deadline and explicit errors
 *
 * The step enforces its own injectable deadline (default 180 s, matching the orchestrator's prose
 * deadline) and answers `failed` with an explicit reason on expiry. A pass failure is no longer
 * swallowed here: it becomes `failed` with `counts.errors = 1` and the error reason, while the
 * compile-time `withProsePass` hook keeps its historical swallow for compile-kg.
 */
import type { DatabaseHandle } from "@repo/foundation";
import type { ProseCandidatesPort } from "@repo/foundation/prose-candidates-port";
import type { Database as KgDatabase, TransactionRunner } from "@repo/kg/db";
import { parseContradictionEngineConfig } from "../../../../llmwiki-kg/ts/src/core/contradiction/engine-config.js";
import {
  PROSE_AUDIT_CHANGE_SET,
  runProseContradictionPassDetailed,
} from "../../../../llmwiki-kg/ts/src/core/contradiction/prose-pass.js";
import type { ProsePassOutcome } from "../../../../llmwiki-kg/ts/src/core/contradiction/prose-pass.js";
import { contradictionRuntime } from "../../../../llmwiki-kg/ts/src/core/lint/contradiction-runtime.js";
import type { ContradictionRuntime } from "../../../../llmwiki-kg/ts/src/core/lint/contradiction-runtime.js";
import { proseCandidatesPortFor } from "../../../../wiki/src/dimensions/activation.js";
import { withTenant } from "../../../../wiki/src/dimensions/wiki/page-store.js";
import type { CompileJobStep, CompileStepOutcome } from "./compile-job-seams.js";

/** Default own deadline for the prose step in milliseconds. */
const PROSE_DEADLINE_MS = 180_000;

/** Counts reported when the engine is off and the step read nothing. */
const ENGINE_OFF_COUNTS: Readonly<Record<string, number>> = {
  pagesEvaluated: 0,
  claimsEvaluated: 0,
  pairsJudged: 0,
  findingsCreated: 0,
  findingsUpdated: 0,
  errors: 0,
};

/** Unique sentinel returned when the step's deadline expires first. */
const EXPIRED = Symbol("prose-step-deadline");

/** What the prose step may inject (database, runtime, port and its own deadline). */
export interface ProseStepDeps {
  /** Database handle; defaults to the step context's handle. */
  readonly db?: DatabaseHandle;
  /** Engine runtime; defaults to `contradictionRuntime(context.env)`. */
  readonly runtime?: ContradictionRuntime;
  /** Candidate port; defaults to the wiki-side reader over the handle. */
  readonly port?: ProseCandidatesPort;
  /** Own deadline in milliseconds; defaults to 180_000. */
  readonly timeoutMs?: number;
}

/** The reasons the engine runtime answered `undefined`, naming each open door. */
function engineOffDetails(env: NodeJS.ProcessEnv): readonly string[] {
  const details: string[] = [];
  if (!parseContradictionEngineConfig(env).enabled) {
    details.push('LLMWIKI_CONTRADICTION_ENGINE is not "1"');
  }
  if ((env["TYPESAFE_API_KEY"]?.trim() ?? "") === "") {
    details.push("TYPESAFE_API_KEY is empty");
  }
  return details;
}

/** The explicit non-silent skip outcome for a deployment with no contradiction engine. */
function engineOffOutcome(env: NodeJS.ProcessEnv): CompileStepOutcome {
  const details = engineOffDetails(env);
  const reasons = details.map(
    (detail) => `prose step skipped: contradiction engine is off (${detail})`,
  );
  return {
    status: "skipped",
    summary: `prose step (scope "all") skipped: contradiction engine is off (${details.join("; ")})`,
    counts: ENGINE_OFF_COUNTS,
    reasons,
  };
}

/** Flatten the pass counters and the effective cost bound into numeric step counts. */
function countsOf(outcome: ProsePassOutcome, maxPairs: number): Readonly<Record<string, number>> {
  const { summary, counters } = outcome;
  return {
    pagesEvaluated: counters.pagesEvaluated,
    claimsEvaluated: counters.claimsEvaluated,
    candidatesRead: summary.candidatesRead,
    pairsDeduped: counters.pairsDeduped,
    pairsJudged: summary.pairsJudged,
    pairsDroppedByCap: counters.pairsDroppedByCap,
    droppedDecidable: counters.droppedByClass.decidable,
    droppedUndecidable: counters.droppedByClass.undecidable,
    findingsCreated: counters.findingsCreated,
    findingsUpdated: counters.findingsUpdated,
    findingsKept: summary.findingsKept,
    maxPairs,
    billablePairCeiling: Math.min(maxPairs, counters.pairsDeduped),
    errors: counters.errors,
  };
}

/** The settled outcome of a prose pass that ran, recording counts and the cost bound. */
function successOutcome(outcome: ProsePassOutcome, maxPairs: number): CompileStepOutcome {
  const { summary, counters } = outcome;
  const billable = Math.min(maxPairs, counters.pairsDeduped);
  const kept = summary.findingsKept;
  const text =
    `prose pass (scope "all") evaluated ${counters.pagesEvaluated} page(s) and ` +
    `${counters.claimsEvaluated} claim(s): ${counters.findingsCreated} finding(s) created, ` +
    `${counters.findingsUpdated} updated, ${summary.pairsJudged} pair(s) judged, ` +
    `${counters.pairsDroppedByCap} dropped by cap; cost bound <= ${billable} JEV call(s) ` +
    `(LLMWIKI_CONTRADICTION_MAX_PAIRS=${maxPairs}). Findings persist in the contradiction ` +
    `table and are served by GET /stacks/:id/contradictions; this step records counts only ` +
    `and does not duplicate the prose findings DTO.`;
  const reasons =
    kept > 0
      ? [
          `prose pass kept ${kept} contradiction finding(s) ` +
            `(${counters.findingsCreated} created, ${counters.findingsUpdated} updated)`,
        ]
      : [];
  return {
    status: kept > 0 ? "warning" : "ok",
    summary: text,
    counts: countsOf(outcome, maxPairs),
    reasons,
  };
}

/** The failure outcome for a pass that threw, with the error counted and named. */
function failedOutcome(error: unknown): CompileStepOutcome {
  const message = error instanceof Error ? error.message : String(error);
  return {
    status: "failed",
    summary: `prose step failed: ${message}`,
    counts: { errors: 1 },
    reasons: [message],
  };
}

/** The failure outcome for a prose step with no database handle to run on. */
function unavailableOutcome(): CompileStepOutcome {
  return {
    status: "failed",
    summary: "prose step failed: no database handle configured",
    counts: { errors: 1 },
    reasons: ["the prose step needs a database handle"],
  };
}

/** The failure outcome for a step that outlived its own deadline. */
function timeoutOutcome(deadlineMs: number): CompileStepOutcome {
  const reason = `deadline exceeded: step 'prose' did not finish within ${deadlineMs}ms`;
  return {
    status: "failed",
    summary: `prose step timed out after ${deadlineMs}ms`,
    counts: { errors: 1 },
    reasons: [reason],
  };
}

/** Race one pass against its deadline, keeping late rejections from going unhandled. */
async function withinDeadline<T>(
  work: Promise<T>,
  deadlineMs: number,
): Promise<T | typeof EXPIRED> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<typeof EXPIRED>((resolve) => {
    timer = setTimeout(() => resolve(EXPIRED), deadlineMs);
  });
  void work.catch(() => undefined);
  try {
    return await Promise.race([work, expiry]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Build the `prose` step: scope `"all"`, explicit engine-off skip, counted errors and own deadline.
 *
 * @param deps - Optional database handle, runtime, candidate port and deadline override.
 * @returns The `prose` step seam for the compile-job orchestrator.
 */
export function createProseStep(deps: ProseStepDeps = {}): CompileJobStep {
  return async (context) => {
    try {
      const runtime = deps.runtime ?? contradictionRuntime(context.env);
      if (runtime === undefined) return engineOffOutcome(context.env);
      const db = deps.db ?? context.db;
      if (db === undefined) return unavailableOutcome();
      const port = deps.port ?? proseCandidatesPortFor(db);
      const run: TransactionRunner = (fn) =>
        withTenant(db, context.stackId, (tx) => fn(tx as unknown as KgDatabase));
      const work = runProseContradictionPassDetailed(
        run,
        context.stackId,
        port,
        PROSE_AUDIT_CHANGE_SET,
        { runtime },
      );
      const timeoutMs = deps.timeoutMs ?? PROSE_DEADLINE_MS;
      const settled = await withinDeadline(work, timeoutMs);
      if (settled === EXPIRED) return timeoutOutcome(timeoutMs);
      return successOutcome(settled, runtime.config.maxPairs);
    } catch (error) {
      return failedOutcome(error);
    }
  };
}
