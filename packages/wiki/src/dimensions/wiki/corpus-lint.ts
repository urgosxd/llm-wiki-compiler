/**
 * @file src/dimensions/wiki/corpus-lint.ts
 * @description The wiki dimension's POST-COMMIT corpus lint: a full `lint()` over the wiki, run
 * after the transaction has committed, under an explicit wall-clock budget, and unable to fail the
 * ingest it follows.
 *
 * ## Why this cannot run inside the write transaction
 *
 * The dimension already judges the document it just wrote from inside the transaction
 * (`store-dimension.ts`, `classifyDocumentThreats`), and that stays: it is a pure regex scan over
 * text already in memory, so it costs no filesystem read and holds no connection. A CORPUS walk is a
 * different cost class — it enumerates every page, reads every source file and resolves every link —
 * and a throw inside the transaction would roll back an ingest that has already committed its rows.
 * So the corpus lint runs from `CommittedWrite.afterCommit`, whose scope is `{ tx: undefined }` by
 * construction: there is no live handle to run it on.
 *
 * ## Why a failure here is NOT a failure
 *
 * The rows are committed. Two things can go wrong and neither may cost the ingest:
 *
 *   1. the lint THROWS — caught, and the run records `lint-failed` with the bounded message;
 *   2. the lint outlives its budget — abandoned, and the run records `lint-timeout`.
 *
 * In both cases the job settles exactly as it would have, and the dimension's page declares itself
 * NOT MEASURED instead of claiming a clean corpus. That distinction is the whole point of the second
 * outcome: an empty finding list is what a clean lint produces, so "the linter found nothing" and
 * "the linter never finished" would otherwise be the same value.
 *
 * ## Abandoning means "stop waiting", and that is stated rather than implied
 *
 * CPU work is not interruptible in this runtime. When the budget expires this module stops AWAITING
 * the lint and discards whatever it eventually produces; it cannot stop the lint. A pathological walk
 * therefore still burns its worker until it returns. The budget bounds how long an INGEST CALLER
 * waits, never how much CPU a bad corpus can consume — which is why the default has to be generous
 * enough that a healthy corpus never reaches it.
 */

import type { LintResult, LintSummary } from "../../linter/types.js";
import { lintRunOf } from "../../services/ingest/jobs/types.js";
import type { LintRunSettlement } from "../../services/ingest/jobs/types.js";
import type { AfterCommitLintOutcome } from "../types.js";
import { RESOLVED_WITHOUT_RESULT_DETAIL, rejectionDetail } from "./not-measured-detail.js";

/**
 * Wall-clock budget for the corpus lint that runs after an ingest has committed.
 *
 * ## The justification, against the one measurement this feature has
 *
 * The measured full-corpus lint of 200 pages took `187,80 ms`. `5_000` is ~26,6x that figure, and the
 * headroom is deliberate rather than arbitrary: the fitted curve from the same measurement session,
 * `t ~= -5,10 + 0,612n + 0,001764n^2`, predicts ~2,37 s at 1 000 pages and ~4,88 s at 1 500 pages, so
 * this default absorbs a corpus roughly 7,5x larger than the one actually measured while still
 * bounding a pathological corpus or a stuck filesystem to a delay no ingest caller would read as a
 * hang.
 *
 * ## And `187,80 ms` is a FLOOR, so exhausting this budget is legitimate
 *
 * The synthetic corpora that produced that figure carry the fixture's shape at `973 B` per page
 * against a real Stack's `2.525 B`, with constant link density, so a real corpus does more work per
 * page than the measurement did. A slower real corpus CAN exhaust this budget, and that is not a
 * defect in the number — it is why the override exists. Raising it is a deployment decision about how
 * long an ingest may wait, and nothing here decides that for an operator.
 */
// Exported as part of this feature's own contract: the budget and its override name are what an
// operator and a test pin, and nothing in production reads them except the resolver below.
export const CORPUS_LINT_BUDGET_MS = 5_000;

/**
 * Environment variable overriding {@link CORPUS_LINT_BUDGET_MS}, in milliseconds.
 *
 * Read on every post-commit lint rather than captured at construction, because the environment a
 * dimension was built with is the run's environment and an operator changing the budget should not
 * have to restart the process to have it noticed.
 */
export const CORPUS_LINT_BUDGET_ENV = "LLMWIKI_CORPUS_LINT_BUDGET_MS";

/**
 * The largest delay a Node timer accepts, in milliseconds: `2**31 - 1`.
 *
 * `setTimeout` stores its delay in a 32-bit signed integer, so a larger one OVERFLOWS and Node fires
 * it after **1 ms** (`TimeoutOverflowWarning: ... does not fit into a 32-bit signed integer. Timeout
 * duration was set to 1.`). An override that big would therefore abandon every lint before it
 * started and report a healthy corpus as `lint-timeout` -- the exact failure the one-millisecond
 * clamp closes at the other end, so the resolver caps here for the same reason it floors there.
 */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * What one budgeted attempt produced.
 *
 * Tagged on the PRESENCE of a settlement, never on the value it carried: a promise can reject with
 * `undefined` or `null`, so probing `error !== undefined` reads that rejection as a success and
 * reports an unmeasured corpus as a complete measurement. Only `"timeout"` means the budget
 * expired, only `"error"` means the work rejected, and `"ok"` means it really resolved -- so a
 * rejection that carried nothing still cannot be mistaken for a measurement.
 */
type TimedSettlement<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "error"; readonly error: unknown }
  | { readonly kind: "timeout" };

/**
 * The budget to use, from the environment when it names one and the default otherwise.
 *
 * The override is TOLERATED rather than validated: a garbage, absent or non-positive value falls back
 * to {@link CORPUS_LINT_BUDGET_MS} instead of throwing, because a lint budget is not worth failing an
 * ingest over and an operator who mistyped one should get the default, not a lost write.
 *
 * @param env - The run's environment.
 * @returns The budget in milliseconds, bounded to `[1, 2_147_483_647]` -- never a delay a Node timer
 *   would overflow into firing after one millisecond.
 */
export function corpusLintBudgetMs(env: NodeJS.ProcessEnv): number {
  const parsed = Number(env[CORPUS_LINT_BUDGET_ENV]);
  // Bounded at BOTH ends, because both ends collapse to the same failure: a delay a 32-bit timer
  // cannot hold does not mean "wait longer", it means Node fires after 1 ms, so an unbounded
  // override abandons every lint exactly as a zero budget does. Clamped UP rather than merely
  // floored for the same reason: `Math.floor` answers `0` for any `0 < v < 1`, and a zero budget
  // makes `settleWithin` abandon every lint before it is given a chance to run.
  return Number.isFinite(parsed) && parsed > 0
    ? Math.min(MAX_TIMER_DELAY_MS, Math.max(1, Math.floor(parsed)))
    : CORPUS_LINT_BUDGET_MS;
}

/**
 * Settle `work` within `budgetMs`, reporting which of the three outcomes happened.
 *
 * ## The four guarantees this function is
 *
 *   1. the timer is `clearTimeout`-ed once the work settles first, so no stray handle survives the run;
 *   2. the timer is `unref`-ed, guarded because the return type is not guaranteed to be a Node timer,
 *      so a pending budget can never keep the process alive;
 *   3. an abandoned rejection gets a handler BEFORE the race, so a lint that rejects after the budget
 *      expired cannot surface as an unhandled rejection and kill the process;
 *   4. no error escapes: a rejection is returned as data, never thrown.
 *
 * @param work - The promise to bound. It keeps running if it loses the race; see the file header.
 * @param budgetMs - How long to wait before abandoning it.
 * @returns The value, the rejection, or `timedOut: true`.
 */
async function settleWithin<T>(work: Promise<T>, budgetMs: number): Promise<TimedSettlement<T>> {
  void work.catch(() => undefined);
  let timer: (ReturnType<typeof setTimeout> & { unref?: () => void }) | undefined;
  const expiry = new Promise<TimedSettlement<T>>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), budgetMs);
    timer.unref?.();
  });
  const settled: Promise<TimedSettlement<T>> = work.then(
    (value): TimedSettlement<T> => ({ kind: "ok", value }),
    (error: unknown): TimedSettlement<T> => ({ kind: "error", error }),
  );
  try {
    return await Promise.race([settled, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The corpus walk itself, imported LAZILY so composing a dimension does not evaluate the linter.
 *
 * The dynamic import is not an optimisation, it is what keeps this module out of the cycle the linter
 * orchestrator closes (`linter/index.ts` reaches `../dimensions/wiki/page-source-seam.js`, and
 * `activation.ts` reaches this file): a STATIC edge here made `activation.js` un-importable from a
 * suite that mocks it, which is how the corpus lint would have taken the dimension out of every test
 * that composes one. Loading it here also means a route that never runs a corpus lint never pays for
 * the rule registry, and an import failure is a REJECTION this caller already reports as
 * `lint-failed` rather than a throw at construction.
 *
 * @param root - Project root the corpus is read from.
 * @param env - The run's environment, which the lint resolves its own tenant from.
 * @returns The lint summary.
 */
function lintCorpus(root: string, env: NodeJS.ProcessEnv): Promise<LintSummary> {
  return import("../../linter/index.js").then((linter) => linter.lint(root, env));
}

/**
 * The findings a resolved lint carries, or `undefined` when it resolved without a result.
 *
 * `LintSummary` declares `results` as required, so this guards a TypeScript-level promise against a
 * runtime that does not keep it -- a linter answering `undefined`, or an object with no `results`
 * array. That case has measured nothing, and reporting zero findings for it is the same forbidden
 * reading as treating a value-less rejection as a measurement: an empty result presented as measured.
 *
 * @param value - Whatever the lint resolved with, whatever it claims to be.
 * @returns The findings, or `undefined` when the value carries no `results` array.
 */
function resolvedResults(value: unknown): readonly LintResult[] | undefined {
  const results = (value as { readonly results?: unknown } | undefined)?.results;
  return Array.isArray(results) ? (results as readonly LintResult[]) : undefined;
}

/**
 * Run the wiki corpus lint after the commit, and never throw.
 *
 * The single entry point the wiki dimension's `afterCommit` uses, so the failure legs and the
 * measured leg are one shape on the wire: a completed lint answers its findings, an exhausted budget
 * answers `lint-timeout`, a throw answers `lint-failed`, and a resolution that carries no `results`
 * answers `lint-failed` too -- because it measured nothing. The caller stores the outcome; it does
 * not branch on it, because nothing about this report may change what the ingest did.
 *
 * @param root - Project root the corpus is read from.
 * @param env - The run's environment: the lint resolves its own tenant from it, and it carries the
 *   budget override.
 * @returns The report, complete or explicitly not measured. Never a rejection.
 */
export async function lintCorpusAfterCommit(
  root: string,
  env: NodeJS.ProcessEnv,
): Promise<AfterCommitLintOutcome> {
  const budgetMs = corpusLintBudgetMs(env);
  // THE LEDGER'S ENTRY CLOCK, read here because no other frame knows when THIS run started. The exit
  // read happens inside `lintRunOf`, so the two instants and `durationMs` are one measurement and no
  // consumer ever subtracts the strings.
  const startedAt = Date.now();
  const settlement = await settleWithin(lintCorpus(root, env), budgetMs);
  const outcome = outcomeOf(settlement, budgetMs);
  const rulesRun = await dispatchedRuleEntries();
  // The run records ITSELF, at the site that measured it: which lint, how many entries it dispatched,
  // its clock pair, and how it ended. Nothing downstream infers any of that from the findings.
  return rulesRun === undefined
    ? outcome
    : {
        ...outcome,
        lintRun: lintRunOf(
          { dimension: "wiki", scope: "corpus", rulesRun },
          startedAt,
          lintRunSettlementOf(outcome),
        ),
      };
}

/**
 * How the budgeted attempt reads as a report, which is also the shape the ledger row is mapped from.
 *
 * @param settlement - What the budgeted race produced.
 * @param budgetMs - The budget it ran under, named in the timeout sentence.
 * @returns The report, complete or explicitly not measured.
 */
function outcomeOf(settlement: TimedSettlement<LintSummary>, budgetMs: number): AfterCommitLintOutcome {
  switch (settlement.kind) {
    case "timeout":
      return {
        dimension: "wiki",
        notMeasured: {
          reason: "lint-timeout",
          detail: `the corpus lint exceeded its ${budgetMs} ms budget`,
        },
      };
    case "error":
      return {
        dimension: "wiki",
        notMeasured: { reason: "lint-failed", detail: rejectionDetail(settlement.error) },
      };
    case "ok": {
      const results = resolvedResults(settlement.value);
      return results === undefined
        ? {
            dimension: "wiki",
            notMeasured: { reason: "lint-failed", detail: RESOLVED_WITHOUT_RESULT_DETAIL },
          }
        : { dimension: "wiki", findings: results };
    }
  }
}

/**
 * The ledger's settlement for one report, mapped off the outcome this run produced.
 *
 * The two failure spellings are this source's and the ledger's respectively: `lint-timeout` -- the
 * existing {@link DimensionNotMeasuredReason} for a run that outlived its budget -- becomes
 * `skipped-budget`, `lint-failed` becomes `failed`, and the bounded `detail` each already carries
 * becomes the row's `reason` unchanged, so a cause is never restated in a second wording. A completed
 * lint reports how many findings it produced and NO reason, because `completed` is the one value that
 * must not claim one.
 *
 * @param outcome - The report this run is about to carry.
 * @returns The settlement the ledger row is built from.
 */
function lintRunSettlementOf(outcome: AfterCommitLintOutcome): LintRunSettlement {
  if (outcome.notMeasured === undefined) {
    return { outcome: "completed", findings: outcome.findings?.length ?? 0 };
  }
  const { reason, detail } = outcome.notMeasured;
  return { outcome: reason === "lint-timeout" ? "skipped-budget" : "failed", findings: 0, reason: detail };
}

/**
 * How many rule entries the corpus lint dispatches, derived in the registry from its own lists.
 *
 * Read through the same LAZY import {@link lintCorpus} uses, for the same cycle reason: a static edge
 * to `linter/index.ts` makes `activation.js` un-importable from a suite that mocks it. The run that
 * just settled already loaded that module, so this is a cache hit and never a second evaluation.
 *
 * @returns The dispatched-entry count, which is 17 on the registries shipped today but is never
 *   written as that number here. Entries, not ids: one entry may report several ids. `undefined` when
 *   the registry could not be read, which drops the ledger row instead of inventing a count.
 */
async function dispatchedRuleEntries(): Promise<number | undefined> {
  try {
    const linter = await import("../../linter/index.js");
    return linter.DISPATCHED_RULE_ENTRY_COUNT;
  } catch {
    // A LEDGER ROW IS A REPORT, and a report may never be the reason an ingest fails: this lint
    // deliberately cannot reject, and a registry that cannot answer (a caller that replaced the
    // module wholesale) gets NO row rather than a fabricated count. The report itself is unaffected.
    return undefined;
  }
}
