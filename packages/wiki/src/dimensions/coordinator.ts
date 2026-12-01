/**
 * @file src/dimensions/coordinator.ts
 * @description Runs one ingest across every enabled dimension in ONE Postgres
 * transaction, retried up to two attempts, so a failure leaves neither dimension
 * ahead of the other.
 *
 * ## The ordering rule is gone, and that is the point
 *
 * The previous shape committed `wiki` first and `kg` second, because the wiki write
 * was a local file that could be reverted and the graph write was remote. That
 * rationale expired twice over: `wiki` writes rows now, and both dimensions write
 * to the SAME database -- `wiki.pages`, `wiki.source_documents` and
 * `stack_documents` are three tables of one database reached through one pooled
 * client.
 *
 * Inside one transaction atomicity is the transaction's guarantee, so order is free
 * in that respect. It is NOT free as an observable property: the required flow is
 * `ingest -> compile wiki -> compile kg`, so the coordinator puts the dimensions in
 * canonical order before it touches any of them instead of trusting the caller's
 * array (see {@link orderCanonically}). What the coordinator owns instead:
 *
 *   1. **The transaction.** It opens it, binds the Stack on it, and hands it to
 *      every dimension through `CommitScope`. A dimension that opens its own
 *      connection silently breaks atomicity, which is the one rule the port states.
 *      This is the SOLE mechanism: if the transaction commits, every dimension's
 *      rows are there; if it rolls back, none of them are.
 *   2. **The retry.** Up to {@link MAX_TX_ATTEMPTS} attempts of the SAME
 *      transaction body, reusing the prepared handles. Retrying the handles rather
 *      than the run is what keeps a retry free: `prepare` is where the provider
 *      calls live, and it does not run twice.
 *   3. **The failure record.** One structured line on stderr, written after the
 *      rollback. See below.
 *
 * ## Why there is no ingest outbox any more
 *
 * Until this change a durable `ingest_outbox` row was written before the commit so
 * an interrupted run could be finished later by a reconciler at startup. It was
 * removed because, measured against the code, it had stopped carrying any
 * guarantee:
 *
 *   - The row was written INSIDE this transaction, so a rollback erased it. A v3
 *     run could not leave a `pending` row at all; the only `pending` rows in
 *     existence predate the single transaction.
 *   - The startup reconciler's outcome was discarded by its caller, and no CLI
 *     command or endpoint read it, so a `pending` row had no reader.
 *   - The row stored a full copy of every document and body, and only the
 *     reconciler swept `committed` rows -- a CLI-only project never would.
 *   - `failed` rows were written with `on conflict (ingest_id) do update`, so on an
 *     ambiguous commit a row that HAD landed could be relabelled `failed` and never
 *     replayed.
 *   - A replay re-ran `prepare`, which is exactly where the embeddings and
 *     extraction provider calls live.
 *
 * So the table, the reconciler, the startup hook and the full-text copy are gone.
 * The facts a `failed` row used to carry now go to stderr as one JSON object, where
 * an operator already looks.
 *
 * ## What each failure does
 *
 *   - a `prepare` throws                       -> nothing committed, nothing logged;
 *                                                 the caller's own error is the
 *                                                 diagnostic.
 *   - the transaction throws on attempt 1      -> rolled back, retried.
 *   - the transaction throws on both attempts  -> rolled back, one structured line
 *                                                 on stderr, error rethrown. Nothing
 *                                                 landed: the source file was never
 *                                                 touched, since the projection runs
 *                                                 after a commit.
 *   - an `afterCommit` throws                  -> the transaction HAS committed;
 *                                                 rows stay, the projection reports,
 *                                                 error rethrown.
 *   - the process dies at any point            -> the transaction never committed,
 *                                                 so Postgres leaves nothing behind.
 *   - the verdict is `review`                  -> nothing committed and nothing written. The
 *                                                 decision is taken inside the transaction, so the
 *                                                 refusal IS that transaction's rollback, the
 *                                                 prepared handles are discarded, and the run
 *                                                 throws {@link IngestBlockedByThreat}, which names
 *                                                 the findings that refused it. Only a `kg`-origin
 *                                                 `HIGH` reaches it: the wiki dimension has no
 *                                                 blocking tier, so its findings are reported and
 *                                                 never decide a run (see `eligibleOf` in
 *                                                 `./blocking-eligibility.ts`).
 */

import { sql } from "drizzle-orm";
// Kept to one line: this file is at the effective-line cap, and a spread import costs six of them.
import { isHoldable, lintVerdict, type DatabaseHandle, type LintDecision, type LintVerdict } from "@repo/foundation";
import type { LintResult } from "../linter/types.js";
import type { IdentifiedLintResult } from "../linter/finding-id.js";
import { CLASSIFIER_DIMENSION, eligibleOf, structuralRefusalMessageOf } from "./blocking-eligibility.js";
import { reconcileWithReport, stampedFindingsOf, type DimensionFinding } from "./provenance.js";
import type {
  AfterCommitContradictionOutcome, AfterCommitEffect, AfterCommitLintOutcome, CommittedWrite,
  Dimension, DimensionInput, DimensionName, PreparedWrite,
} from "./types.js";
import { KNOWN_DIMENSIONS } from "./activation.js";
import {
  compileObservationOf, reportCompileSettled, reportCompileStart,
  projectWithLintStep,
  type CompileObservation, type DimensionCompileObserver, type DimensionLintObserver,
} from "./compile-observation.js";
import { commitSummariesOf } from "./outcome.js";
import { compileEveryDimension, type DimensionCompileReport } from "./compile-phase.js";

import type { DimensionRunReport } from "./report.js";
import {
  buildReviewHold,
  buildReviewHoldFromStamped,
  type HoldForReview,
  type ReviewHoldPending,
  type ReviewHoldResult,
  type SuppressResolved,
} from "./review-hold.js";
import { lintRunsOf, type AttemptReporter, type LintRun } from "../services/ingest/jobs/types.js";

/** How many times the transaction body is attempted before the ingest fails. */
const MAX_TX_ATTEMPTS = 2;

/**
 * Value of the `event` field on the failure line.
 *
 * Stable and explicit so a log query can select one shape rather than matching on
 * prose, which is the only reason the field exists alongside `outcome`.
 */
const INGEST_FAILED_EVENT = "ingest_failed";

/** One dimension's progress across the whole run. */
interface DimensionRun {
  readonly dimension: Dimension;
  prepared: PreparedWrite | null;
  committed: CommittedWrite | null;
  /**
   * The findings this run's own commit reported, each stamped with THIS dimension's name.
   *
   * Recorded beside `committed` rather than read back out of it, because the stamp is what the
   * verdict gate needs and {@link CommittedWrite.findings} carries no dimension: provenance is a
   * fact about the run, so it is recorded where the run produced it (see {@link recordCommit}).
   */
  reported: readonly DimensionFinding[];
  /**
   * The ledger row this run's own lint wrote about itself, taken from its commit unchanged.
   *
   * Recorded BESIDE `committed` for the same reason `reported` is: the row is a fact about THIS run,
   * so it is captured where the run produced it rather than reconstructed later from counts. Nothing
   * here interprets it -- the coordinator is a carrier, never a producer, of what ran.
   */
  lintRun?: LintRun;
  /**
   * Message of the error this dimension threw, once it threw one.
   *
   * Recorded so the report can name the dimension that ACTUALLY failed instead of
   * blaming every dimension the rollback touched, and cleared at the start of each
   * transaction attempt so a retry that succeeds leaves no stale failure behind.
   */
  failure: string | undefined;
  /**
   * What this dimension's own COMPILE phase produced, once it ran and landed.
   *
   * Kept apart from {@link committed} because they are two different transactions and two different
   * facts: `committed` is what landed with the ingest, this is what the phase produced afterwards.
   * `null` means the phase did not land -- it threw, it refused itself, or the dimension has no phase
   * -- and a `null` here is why the ingest can be `succeeded` while the compile `failed`
   * (`odd/tasks/kg-compile-phase.md` S6).
   */
  compiled: CommittedWrite | null;
  /**
   * Message of the error this dimension's own compile threw, once it threw one.
   *
   * Separate from {@link failure}, which is the INGEST's failure and rolls the ingest back. A value
   * here left the source stored: the compile's own transaction rolled back and nothing else moved.
   */
  compileFailure: string | undefined;
}

/**
 * Record what one dimension's commit reported, stamping its findings with its own name HERE.
 *
 * The stamp happens at the moment the run produces its findings and not at the fold, so the value
 * that decides the verdict is the one the run itself supplied and no later reader has to infer it.
 *
 * @param run - The run whose commit just returned.
 * @param committed - What that commit reported.
 */
function recordCommit(run: DimensionRun, committed: CommittedWrite): void {
  // The row travels with the report: both are facts about this run, taken from the run itself.
  run.committed = committed; run.lintRun = committed.lintRun;
  run.reported = (committed.findings ?? []).map((finding) => ({
    ...finding,
    dimension: run.dimension.name,
  }));
}

/**
 * Forget what a rolled-back attempt committed, findings included.
 *
 * Both fields move together on purpose: a `committed` left behind without its findings would let a
 * stale report reach the next attempt's fold, and findings with no commit are a report about nothing.
 *
 * @param run - The run an attempt left behind.
 */
function clearCommit(run: DimensionRun): void {
  run.committed = null; run.lintRun = undefined; run.reported = [];
}

/**
 * Optional observation hooks for one ingest run.
 *
 * Optional as a WHOLE, with every member optional individually, because the only
 * thing that must never happen is a caller passing attempts without a clock: a run
 * would then record timestamps from a source the caller cannot control. The CLI and
 * the MCP server pass nothing at all and behave exactly as before.
 *
 * The OBSERVERS here cannot change the run's outcome, and that stays true: an
 * observer that throws is the observer's bug, not the ingest's failure, and
 * `service.ts` is what guarantees that by wrapping every call. The one member that is
 * not an observer is {@link IngestDimensionsOptions.classifyThreats}: it is the
 * classifier whose findings join the fold, and it is REPORT-ONLY since the wiki has no
 * blocking tier (see {@link CLASSIFIER_DIMENSION}).
 */
export interface IngestDimensionsOptions {
  // @cite-anchor: classify-threats-option
  /** Observe the transaction's retry attempts. */
  readonly attempts?: AttemptReporter;
  /** Observe each dimension's OWN lint STEP (triggered, running, arrived). No findings cross it. */
  readonly dimensionLint?: DimensionLintObserver;
  /** Observe each dimension's OWN compile (its start, the step it reached, its end). */
  readonly dimensionCompile?: DimensionCompileObserver;
  /** ISO-8601 clock, injected so a test can pin attempt timestamps. */
  readonly now?: () => string;
  /**
   * Classify this ingest's own findings, which join the report the fold judges.
   *
   * IT IS AN OVERRIDE ON THE ROW PATH, NOT THE PRODUCER: the wiki dimension reports this
   * document's lint from its own `commit`, after its compile, and `services/ingest/service.ts` no
   * longer installs a default here. A default beside the dimension's own report would give one
   * document two producers, and every finding would be reported twice. What a supplied classifier
   * adds is a report the caller decides; the service forwards it unchanged.
   *
   * REPORT-ONLY, and that is the human's rule rather than a present gap: a classifier is the wiki
   * linter's output, so what it returns is wiki-origin ({@link CLASSIFIER_DIMENSION}), and a
   * wiki-origin finding is reported and can never form a blocking verdict. A `HIGH` it declares
   * therefore reaches the fold, is counted in the observation the run carries out
   * ({@link IngestLintObservation}), and the run still commits.
   *
   * No production wiki rule declares `HIGH` today (the threat axis reads `LOW` at every severity,
   * because a deterministic finding asks nobody), so what a classifier returns proceeds; the
   * fixtures in `test/lint-threat-blocking.test.ts` are the suppliers that declare one, which is how
   * the report-only rule is observable at all. An absent field means `[]`, and an empty report adds
   * nothing to the fold.
   *
   * The classifier CLASSIFIES and never writes: it receives the input and returns findings.
   * {@link ingestDimensions} is what folds them, which is the one-detector-one-decision split - a
   * lint surface that could decide on its own would be a second gate with its own idea of what
   * blocks.
   */
  readonly classifyThreats?: (input: DimensionInput) => readonly LintResult[];
  /**
   * Hold a refused run's prepared write so a human can justify or reject it later (S1, S4).
   *
   * The coordinator cannot persist a decision itself and must stay report-only: it is
   * dimension-agnostic, so it cannot serialize a concrete `PreparedWrite` handle, and it names no
   * storage. The caller that owns the pending-resolution store supplies this hook instead. It is
   * called with everything the record needs (the stamped findings, the resolution keys, the
   * remediation text and one artifact per prepared run) and must have written the record DURABLY
   * before it resolves: the coordinator discards the prepared handles and throws straight after.
   *
   * ABSENT means today's behaviour, unchanged: the verdict discards the prepared writes and the
   * refusal carries no pending payload at all. PRESENT means the block becomes resolvable — and
   * the commit path is still never reached, in either shape.
   */
  readonly holdForReview?: HoldForReview;
  /**
   * Drop the findings a human has already resolved, before the verdict is computed (S5).
   *
   * The symmetric seam to {@link IngestDimensionsOptions.holdForReview}, and inverted for the same
   * reason: the coordinator is storage-agnostic — it cannot read an acceptance store and names
   * none — so the caller that owns the decisions answers which of these findings are already
   * resolved. The coordinator STAMPS the findings once before calling it and judges exactly the
   * findings that come BACK, which is why a hook that returns an empty list lets the ingest
   * commit: that is the whole point of S5, and the reason this runs BEFORE `lintVerdict` instead
   * of after it. What comes BACK is reconciled with the stamped report by the finding's own `id`
   * ({@link reviewedFindings}), so a hook that answers with COPIES decides the run exactly as one
   * that hands back the objects it was given.
   *
   * The hook READS decisions that already exist and filters a list. It never writes, commits or
   * classifies: a suppressor that could persist something would be a second writer on the path a
   * human's decision already owns.
   *
   * ABSENT means today's behaviour, unchanged: there is no filter, so the report is judged as it
   * arrived and was never stamped on this path.
   */
  readonly suppressResolved?: SuppressResolved;
  /**
   * The wiki corpus lint this run may run, composed by the caller that owns the linter.
   *
   * INJECTED rather than imported, because `linter/index.ts` reaches the dimension factories and a
   * dimension module importing it would close an import cycle. The coordinator only CARRIES it: it is
   * handed to `afterCommit` as a hook, so the dimension still decides when the lint runs -- which is
   * what keeps it after the commit, outside the transaction (S1).
   *
   * ABSENT means this caller composed no corpus lint, and a dimension that would have run one
   * reports itself NOT MEASURED rather than staying silent.
   */

}

/** Result of a successful two-dimension ingest. */
export interface IngestOutcome {
  /** What each dimension reported, keyed by dimension name. */
  readonly summaries: ReadonlyMap<string, string>;
  /**
   * File-write outcome reported by a dimension, if any has one.
   *
   * `ingest` surfaces created / updated / unchanged to its caller, and only a
   * file-backed dimension knows it. Kept separate from `summaries` so callers do
   * not parse presentation text to recover a behavioural value.
   */
  readonly writeStatus?: "created" | "updated" | "unchanged";
  /** Path the file-backed dimension wrote, when one did. */
  readonly artifactPath?: string;
  /**
   * Per-dimension state for this run, one record per dimension it touched.
   *
   * This is the fact the report is derived from, and the reason it exists: a
   * summary can only say "committed", so `summaries` alone cannot tell a dimension
   * that never ran from one that threw. `summaries` stays beside it unchanged for
   * the callers that already read it.
   */
  readonly dimensionRuns: readonly DimensionRunReport[];
  /**
   * What each dimension's own COMPILE phase did, for the dimensions that have one.
   *
   * ABSENT when no dimension on this run has a phase, which is the file-authority route and every run
   * composed of dimensions that finish at their commit. Present otherwise, one entry per phase that
   * RAN -- a phase that never started (an ingest that failed) has no entry, and that absence is the
   * fact, exactly as it is for {@link lint}.
   *
   * This is the field that makes the four-fact shape readable: `dimensionRuns` says what the INGEST
   * wrote, this says what the COMPILE produced, and a run may carry `committed` in the first beside
   * `failed` in the second (`odd/tasks/kg-compile-phase.md` S6).
   */
  readonly dimensionCompiles?: readonly DimensionCompileReport[];
  /**
   * What the lint gate decided about this run, and the findings it decided on.
   *
   * PRESENT only when a classifier was supplied, and ABSENT otherwise - the omission is the
   * information. A run where lint did not execute must stay distinguishable from a run where lint
   * executed and found nothing, and an empty observation would conflate the two.
   *
   * When it is present it is present on EVERY settled run, `proceed` included. The verdict used to
   * be computed here and then discarded, which left a passing run looking exactly like one where
   * the linter never ran; carrying it out is what closes that.
   */
  readonly lint?: IngestLintObservation;
  /**
   * What each dimension's POST-COMMIT lint reported, attributed by dimension, or omitted.
   *
   * Separate from {@link lint} rather than folded into it, and the separation is the fact this field
   * exists to keep: {@link lint} is the report the verdict was computed over INSIDE the transaction,
   * and these reports were produced after it had already committed. Folding them there would make the
   * verdict look computed from findings the gate never saw -- and would let a corpus finding appear to
   * have been eligible to block, which it never was.
   *
   * A LIST rather than one merged value, because every run contributes its own: merging would drop a
   * second dimension's outcome on the floor.
   */
  readonly corpusLint?: readonly AfterCommitLintOutcome[];
  /**
   * What each dimension's POST-COMMIT semantic assessment judged, attributed by dimension, or omitted.
   *
   * Beside {@link corpusLint} and never inside it: a contradiction is a DISJOINT set from the
   * findings the lint fold counts, and folding it there would move `findingCount` and the
   * reconciliation that count owes. The job carries these on a member of their own.
   *
   * ABSENT means no dimension ran an assessment -- never that the graph disagrees nowhere.
   */
  readonly contradictions?: readonly AfterCommitContradictionOutcome[];
}

/**
 * The lint observation one settled ingest carries out to its caller.
 *
 * POST-REVIEW values only, and not a re-derivation over the classifier's raw output: the folded
 * report was reviewed through the caller's suppression filter by {@link judgeCompiledState}.
 *
 * Deliberately narrow: no count by threat level, because a count is a derivation the publishing
 * contract owns; and no `blocked` flag, because a refused run throws and carries its verdict on
 * {@link IngestBlockedByThreat} instead.
 */
export interface IngestLintObservation {
  /** The decision the gate acted on; `proceed` for every run that returns from {@link ingestDimensions}. */
  readonly decision: LintDecision;
  /**
   * The REPORT: every surviving finding, in the run's own order — NOT the population the decision
   * was computed from.
   *
   * That difference IS the rule: {@link IngestLintObservation.decision} is derived from the
   * BLOCKABLE subset alone (the findings whose provenance is in `BLOCKING_DIMENSIONS`,
   * `./blocking-eligibility.ts`),
   * `kg` today), while a wiki-origin finding — the classifier's own output included
   * ({@link CLASSIFIER_DIMENSION}) — is carried here. So `decision: "proceed"` beside a
   * NON-EMPTY `findings` is the rule working, not an inconsistency.
   */
  readonly findings: readonly LintResult[];
  /**
   * Every ledger row this run's own lints wrote about themselves, in the order they ran.
   *
   * ABSENT on a route where no dimension wrote a row (the file authority), PRESENT and empty when
   * dimensions ran and none of them linted. The collection is a concatenation of records the sites
   * produced: nothing here infers a row from a count, a threat bucket or a dimension list.
   */
  readonly lintRuns?: readonly LintRun[];
}

/**
 * A failed ingest that carries the per-dimension state it recorded.
 *
 * After the rollback the rows are gone, so the only thing left to hand an operator
 * is WHICH dimension threw and what it said. The message and the `cause` are
 * unchanged from the bare `Error` this replaces, so a caller that reads either keeps
 * working; {@link dimensionRuns} is the addition.
 */
export class IngestDimensionFailure extends Error {
  constructor(
    message: string,
    options: { cause?: unknown },
    readonly dimensionRuns: readonly DimensionRunReport[],
  ) {
    super(message, options);
    this.name = "IngestDimensionFailure";
  }
}

/**
 * The one spelling of the HELD refusal a `review` verdict produces.
 *
 * Declared once, as a constant, because three parties name this string and none of them may own
 * its wording: the error's message, a test that asserts it character for character, and an
 * operator reading a log. A refusal whose reason lives in two spellings is a reason that starts
 * disagreeing with itself.
 *
 * It says what happened and what unblocks it, and it deliberately carries no count: how many
 * findings caused the refusal is named by {@link IngestBlockedByThreat.verdict}, which the caller
 * holds, so a count in the prose would be a second copy of a value that is already there.
 *
 * It is the DEFAULT and not the only sentence, because a refusal whose causes cannot be HELD has a
 * different thing to say: nothing is waiting to be resolved, so it names its findings and the exits
 * a token could not offer (`structuralRefusalMessageOf`, `./blocking-eligibility.ts`). What a client
 * branches on is `pending`, never this prose.
 */
export const INGEST_BLOCKED_BY_THREAT_MESSAGE =
  // @cite-anchor: blocked-by-threat-message
  "ingest blocked: a high threat requires human review";

/**
 * A refused ingest: the lint verdict said `review`, so no dimension was allowed to complete.
 *
 * A SUBCLASS of {@link IngestDimensionFailure} rather than a new error shape, because the refusal
 * is the same kind of event the coordinator already reports - a run that did not complete, whose
 * rows are gone and whose only remaining fact is the per-dimension state - and a second, parallel
 * failure type would be a second thing every caller has to learn to catch. A caller that catches
 * `IngestDimensionFailure` therefore keeps working unchanged and simply sees a more specific
 * instance; a caller that needs to tell "a dimension broke" from "a verdict refused it" catches
 * this class.
 *
 * The {@link verdict} is what makes the refusal a REASON instead of a complaint: it names the
 * findings that caused it, so a caller does not have to re-run the detectors and is free to
 * disagree with them the second time.
 */
export class IngestBlockedByThreat extends IngestDimensionFailure {
  /**
   * @param verdict - The findings that refused the run.
   * @param dimensionRuns - Per-dimension state, exactly as before this payload existed.
   * @param pending - The durable record's token, keys and remediation, when the run was HELD.
   * Omitted when no hold hook was supplied, and also whenever the causes are not holdable at all
   * (see {@link blockOnVerdict}), so every refusal that existed before the hold seam keeps its
   * shape and a caller that reads only `verdict` is unaffected.
   * @param message - The sentence the refusal carries. Defaults to the constant above, which is the
   * HELD (and unheld-but-holdable) wording; a STRUCTURAL refusal passes its own, because it has to
   * name the findings and the exits a token could not offer.
   */
  constructor(
    readonly verdict: LintVerdict<LintResult>,
    dimensionRuns: readonly DimensionRunReport[],
    readonly pending?: ReviewHoldPending,
    message: string = INGEST_BLOCKED_BY_THREAT_MESSAGE,
    readonly lintRuns?: readonly LintRun[],
  ) {
    super(message, {}, dimensionRuns);
    this.name = "IngestBlockedByThreat";
  }
}

/**
 * A `review` verdict reached INSIDE the write transaction, thrown to roll that transaction back.
 *
 * WHY AN ERROR AND NOT A RETURN VALUE. The verdict is decided after every dimension's `commit`, at
 * which point the only way to make "neither dimension kept anything" true is to make the
 * transaction fail: Postgres undoes both dimensions' rows together, and no compensating `DELETE` is
 * written anywhere (S2.1 forbids one, and a delete could never restore a row it overwrote).
 *
 * WHY IT IS ITS OWN CLASS. {@link attemptWithRetry} retries a thrown transaction body, which is
 * right for a transient failure and wrong here: re-running the body would re-commit both dimensions
 * against a fresh transaction to reach the same refusal. The class is what makes the retry
 * predicate able to tell the two apart and rethrow this one unchanged (S2.2).
 *
 * It never reaches a caller: it is caught one frame up, which discards the prepared handles, persists
 * the hold outside the transaction, and throws {@link IngestBlockedByThreat} with the same payload
 * a refusal has always carried (S2.3).
 */
class IngestReviewRefusal extends Error {
  constructor(
    readonly reviewed: ReviewedFindings,
    readonly verdict: LintVerdict<LintResult>,
  ) {
    super(INGEST_BLOCKED_BY_THREAT_MESSAGE);
    this.name = "IngestReviewRefusal";
  }
}

/**
 * Undo the `prepare` of every dimension that will not commit.
 *
 * Only `prepare` is undone, and that is now the whole story: the dimensions inside
 * one transaction already had their writes rolled back by Postgres, so there is
 * nothing visible left to compensate. What `discard` still covers is a dimension
 * whose `prepare` allocated something OUTSIDE the transaction -- a staged upload, a
 * temp file -- which neither shipped dimension does today but the port allows.
 *
 * A dimension whose `commit` reported success is NOT trusted here. Nothing in the
 * port promises a `discard` reverts a visible write, so a quiet return is recorded
 * as unresolved rather than read as a clean rollback. That misreading once deleted
 * the only record of a half-applied ingest.
 *
 * @param runs - Every dimension this ingest touched.
 * @returns Names of dimensions whose committed work may still be visible.
 */
async function discardPreparedWrites(
  runs: readonly DimensionRun[],
): Promise<string[]> {
  const unresolved: string[] = [];
  for (const run of [...runs].reverse()) {
    if (run.prepared === null) continue;
    try {
      await run.dimension.discard(run.prepared);
      if (run.committed !== null) unresolved.push(run.dimension.name);
    } catch {
      unresolved.push(run.dimension.name);
    }
  }
  return unresolved;
}

/**
 * Run every dimension's commit inside ONE transaction, binding the tenant first.
 *
 * The bind happens HERE rather than in each dimension because the coordinator is
 * the party that knows the Stack and owns the transaction. `set_config(..., true)`
 * is transaction-local, so it cannot leak onto the pooled connection afterwards,
 * and both dimensions may re-bind the same value harmlessly.
 *
 * The judgement of what was just written happens HERE, last, for the reason the port's
 * `findings` member exists: the verdict must be computed over the state every compile produced,
 * which is only reachable on this transaction, and its refusal has to be this transaction's
 * rollback rather than a later undo of committed rows (S1.1, S2.1).
 *
 * @param db - Pooled handle used to open the transaction.
 * @param stackId - Stack every dimension is bound to.
 * @param runs - Dimensions to commit, in order.
 * @param judge - Folds every dimension's reported findings and throws {@link IngestReviewRefusal}
 *   when the verdict refuses the run.
 * @throws When any dimension fails, or when the verdict refuses; either way the transaction
 *   rolls back as a unit.
 */
async function commitInOneTransaction(
  db: DatabaseHandle,
  stackId: string,
  runs: readonly DimensionRun[],
  judge: () => Promise<IngestLintObservation | undefined>,
  observe: CompileObservation,
): Promise<IngestLintObservation | undefined> {
  return db.transaction(async (tx) => {
    const scope = { tx: tx as unknown };
    await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
    for (const run of runs) {
      // `prepare` assigns before this loop, so the guard is defensive.
      if (run.prepared === null) continue;
      try {
        recordCommit(run, await run.dimension.commit(run.prepared, scope));
      } catch (error) {
        // Recorded and rethrown immediately: control flow, retry count and which
        // dimensions run are unchanged, only the post-mortem gains a fact.
        run.failure = errorMessageOf(error);
        throw error;
      }
    }
    return judge();
  });
}

/**
 * Attempt the transaction until it succeeds or the attempts run out.
 *
 * The SAME handles are reused on every attempt, which is what makes a retry cheap:
 * `prepare` holds the chunking, embeddings and extraction, and none of it re-runs.
 * A caller that retried the whole run instead would pay the provider twice to guard
 * a failure the second attempt may not even have.
 *
 * A REFUSAL IS NOT RETRIED (S2.2). The retry exists for a transaction body that failed for a
 * reason a second attempt might not meet. A verdict that refused the run is not one of those: the
 * findings came from the state this very attempt wrote, and re-running it would re-commit both
 * dimensions against a fresh transaction only to refuse them again. So the refusal is rethrown
 * unchanged on the first attempt, and the run costs exactly one.
 *
 * @param db - Pooled handle.
 * @param stackId - Stack every dimension is bound to.
 * @param runs - Dimensions to commit.
 * @param attempts - Optional observer of the attempts.
 * @param now - Clock for the observer.
 * @param judge - Fold of every dimension's reported findings; see {@link commitInOneTransaction}.
 * @returns Whatever the judge produced on the attempt that committed.
 * @throws The LAST attempt's error, after every attempt rolled back, or the first
 *   {@link IngestReviewRefusal} unwrapped and without a second attempt.
 */
async function attemptWithRetry(
  db: DatabaseHandle,
  stackId: string,
  runs: readonly DimensionRun[],
  attempts: AttemptReporter | undefined,
  observe: CompileObservation,
  judge: () => Promise<IngestLintObservation | undefined>,
): Promise<IngestLintObservation | undefined> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_TX_ATTEMPTS; attempt += 1) {
    // A failed attempt leaves partial `committed` values behind; clearing them
    // keeps the post-mortem honest about what actually landed (nothing). The
    // failure message is cleared with them: an attempt that threw followed by a
    // retry that succeeds must report the SECOND outcome, not the first.
    for (const run of runs) {
      clearCommit(run);
      run.failure = undefined;
    }
    attempts?.attemptStarted(attempt, observe.now());
    try {
      const observed = await commitInOneTransaction(db, stackId, runs, judge, observe);
      attempts?.attemptSettled(attempt, observe.now());
      // NOTHING IS SETTLED FOR THE COMPILE HERE ANY MORE. The KG's graph write left this transaction
      // (`odd/tasks/kg-compile-phase.md` S3.b), so this attempt landing says the INGEST succeeded and
      // says nothing about any compile. The phase reports its own settle where it runs.
      return observed;
    } catch (error) {
      attempts?.attemptSettled(attempt, observe.now(), errorMessageOf(error));
      if (error instanceof IngestReviewRefusal) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

/**
 * Reduce a thrown value to the message a job record can serialize.
 *
 * A job record travels as JSON, so it cannot carry the error OBJECT; the message
 * is the part an operator reads and the only part that survives the wire.
 */
function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Report a rolled-back ingest as ONE structured line on stderr.
 *
 * This replaces the `failed` outbox row, which was written after the rollback for
 * exactly this purpose and then read by nobody. The same facts go to stderr as one
 * JSON object per line so an operator can grep for the source that never appeared.
 *
 * Must not throw: the caller is already handling the real failure, and replacing it
 * with a logging error would hide the cause. A line that cannot be written costs
 * the diagnostic, not the error.
 *
 * @param input - Source identity the dimensions were given.
 * @param runs - Dimensions this ingest attempted, in commit order.
 * @param reason - The last attempt's error message.
 */
function reportIngestFailure(
  input: DimensionInput,
  runs: readonly DimensionRun[],
  reason: string,
): void {
  const line = JSON.stringify({
    event: INGEST_FAILED_EVENT,
    outcome: "failed",
    source: input.source,
    dimensions: runs.map((run) => run.dimension.name),
    attempts: MAX_TX_ATTEMPTS,
    error: reason,
  });
  try {
    process.stderr.write(`${line}\n`);
  } catch {
    // Intentionally swallowed; see the doc comment.
  }
}

/**
 * Prepare every dimension, undoing what was prepared if any of them throws.
 *
 * NOTHING WAS EVER WRITTEN when this fails: `prepare` runs before the transaction
 * opens, so there is no row to remove and no work to retry. Only a dimension that
 * allocated something OUTSIDE the transaction needs its `discard`.
 *
 * @param runs - Dimensions to prepare, in commit order.
 * @param input - Source identity every dimension is prepared for.
 * @throws The preparing dimension's own error, unwrapped: it is the diagnostic.
 */
async function prepareEveryDimension(runs: readonly DimensionRun[], input: DimensionInput, observe: CompileObservation): Promise<void> {
  let preparing: DimensionRun | undefined;
  try {
    for (const run of runs) {
      preparing = run;
      // THE KG'S COMPILE BEGINS HERE: its own compile is the graph-producing work, from extraction on.
      reportCompileStart(run.dimension.name, observe);
      run.prepared = await run.dimension.prepare(input);
    }
  } catch (error) {
    // The dimension that threw is the one to name; the others were only prepared.
    if (preparing !== undefined) {
      preparing.failure = errorMessageOf(error);
      reportCompileSettled(preparing.dimension.name, "failed", observe);
    }
    await discardPreparedWrites(runs);
    throw error;
  }
}

/**
 * Commit the run, and on failure clean up, report, and rethrow with context.
 *
 * The thrown message keeps the attempt count and the unresolved suffix because
 * callers and tests read both: "it failed twice" and "this dimension may still be
 * visible" are different facts and collapsing them costs the second one.
 *
 * @param db - Pooled handle used to open the transaction.
 * @param stackId - Stack every dimension is bound to.
 * @param runs - Dimensions to commit, in order.
 * @param input - Source identity, for the failure line.
 * @param attempts - Optional observer of the attempts.
 * @param now - Clock for the observer.
 * @param fold - What the in-transaction fold needs: the classifier's findings, whether one ran, the
 *   caller's suppression hook, and the caller's hold hook.
 * @returns The lint observation the settled run carries, or `undefined` when no classifier was
 *   supplied.
 * @throws The last attempt's error, wrapped with the attempt count.
 * @throws {IngestBlockedByThreat} when the fold refused the run from inside the transaction.
 */
async function commitOrReport(
  db: DatabaseHandle,
  stackId: string,
  runs: readonly DimensionRun[],
  input: DimensionInput,
  attempts: AttemptReporter | undefined,
  fold: VerdictFold,
  observe: CompileObservation,
): Promise<IngestLintObservation | undefined> {
  // @cite-anchor: commit-or-report
  try {
    return await attemptWithRetry(db, stackId, runs, attempts, observe,
      () => judgeCompiledState(stackId, runs, fold));
  } catch (error) {
    if (error instanceof IngestReviewRefusal) {
      // The rollback already undid both dimensions, so nothing landed and no dimension may be
      // reported as committed. The hold is persisted from HERE, after the transaction closed.
      // The ledger rows are captured BEFORE the commit records are forgotten: a refusal happens AFTER
      // the lints ran, so the rows say what ran rather than what landed.
      const rows = lintRunsOf(runs.map((run) => run.lintRun));
      for (const run of runs) clearCommit(run);
      await blockOnVerdict(stackId, error.reviewed, error.verdict, runs, fold.holdForReview, rows);
    }
    const unresolved = await discardPreparedWrites(runs);
    const reason = error instanceof Error ? error.message : String(error);
    reportIngestFailure(input, runs, reason);
    const names = unresolved.length === 0 ? "" : ` (unresolved: ${unresolved.join(", ")})`;
    throw new IngestDimensionFailure(
      `ingest failed after ${MAX_TX_ATTEMPTS} attempts: ${reason}${names}`,
      { cause: error },
      runReportsOf(runs),
    );
  }
}

/**
 * What the verdict is computed over, and the findings already stamped when a hook produced them.
 *
 * `stamped` is present only when a suppression pass ran, and that distinction is the whole reason
 * this shape exists: the hold must be built from the findings the report was STAMPED with, and
 * stamping again would renumber occurrences within a filtered subset (S6). `undefined` therefore
 * means "the folded report, not stamped" — the path with no suppressor, which must stay
 * byte-identical to what it was before the seam existed.
 */
interface ReviewedFindings {
  /** The whole surviving report, in report order: what a refusal reports and a hold carries. */
  readonly findings: readonly LintResult[];
  /**
   * The survivors a blocking verdict may be formed from: the `kg`-origin ones (see
   * `BLOCKING_DIMENSIONS`, `./blocking-eligibility.ts`). Every finding is reported; only these can
   * decide the run.
   *
   * COMPUTED BY {@link eligibleOf} IN EVERY PRODUCER, never recomputed by a reader, so the verdict
   * and the object it is formed from travel together — which is what `docs/high-threat-resolutions.md`
   * documents when it writes `lintVerdict(reviewed.eligible)`.
   */
  readonly eligible: readonly LintResult[];
  readonly stamped: readonly IdentifiedLintResult[] | undefined;
}

/**
 * Run the caller's suppression filter over the report, if there is one.
 *
 * The report is stamped HERE, once, and the survivor list is the same stamped list filtered — so
 * every id in it was computed against the WHOLE report's occurrence numbering. A supplier is never
 * called for an empty report: there is nothing to look up, and reading a decision store to filter
 * nothing would put a filesystem read on every ordinary ingest.
 *
 * A supplier that throws FAILS CLOSED, but NOT the way a throwing classifier does. This function is
 * called from inside the transaction body, so the supplier's error leaves it as the transaction's
 * own failure: the transaction rolls back, the prepared handles are released, and
 * {@link commitOrReport} rethrows it as an {@link IngestDimensionFailure} whose `cause` is the
 * supplier's error. The supplier's message therefore still reaches the caller and is still the
 * diagnostic — it travels as the cause of the reported failure rather than being replaced by a
 * report about the store — but it is WRAPPED, unlike `classifyThreats`, whose throw happens before
 * the transaction opens and is the caller's own error unchanged.
 *
 * PROVENANCE SURVIVES THIS PASS, and it survives as DATA. {@link stampedFindingsOf} stamps the
 * report once, and each stamped copy still carries the `dimension` recorded by the run that produced
 * the finding ({@link DimensionFinding}), so the gate reads a survivor's origin off the value in
 * hand (`stampedDimensionOf`, `./provenance.ts`). NOTHING HERE DEPENDS ON OBJECT IDENTITY: the answer is
 * reconciled with the report by the stable `id` every candidate carries
 * ({@link reconcileWithReport}), so a hook that answers with copies is answered for by the findings
 * they name, and a hook that answers with objects naming nothing is reported and can never block —
 * the safe direction, because an unstated origin may be the wiki, and the wiki has no blocking tier.
 *
 * @param stackId - The Stack this ingest was writing to.
 * @param findings - The folded report, in report order, each finding stamped with its dimension.
 * @param suppressResolved - The caller's filter hook, or `undefined` for no filtering at all.
 * @param runs - Dimensions this ingest touched, in canonical order.
 * @returns The surviving report, the part of it a verdict may be formed from, plus the stamped list
 *   when one was produced.
 */
async function reviewedFindings(
  stackId: string,
  findings: readonly DimensionFinding[],
  suppressResolved: SuppressResolved | undefined,
  runs: readonly DimensionRun[],
): Promise<ReviewedFindings> {
  // @cite-anchor: reviewed-findings-stamping
  if (suppressResolved === undefined || findings.length === 0) {
    return { findings, eligible: eligibleOf(findings), stamped: undefined };
  }
  const stamped = stampedFindingsOf(stackId, findings);
  try {
    const answered = await suppressResolved({ stackId, findings: stamped });
    const survivors = reconcileWithReport(answered, stamped);
    return { findings: survivors, eligible: eligibleOf(survivors), stamped: survivors };
  } catch (error) {
    await discardPreparedWrites(runs);
    throw error;
  }
}

/**
 * What the in-transaction fold runs over, and the two caller hooks it may consult.
 *
 * Grouped rather than threaded as three parameters because all three travel together from
 * {@link ingestDimensions} to the fold and nowhere else: a bundle makes it impossible to pass one
 * of them to the transaction and forget the other two.
 */
interface VerdictFold {
  /**
   * The findings `options.classifyThreats` produced before the transaction opened, each stamped with
   * {@link CLASSIFIER_DIMENSION} as its origin.
   */
  readonly classifierFindings: readonly DimensionFinding[];
  /**
   * Whether a linter ran at all, which is NOT the same fact as what it returned.
   *
   * A linter that ran and found nothing is an observation ("lint ran over this document and nothing
   * was reported"); a run where nothing linted is no observation at all, and the caller must be able
   * to tell them apart. Findings cannot answer this - `[]` is both shapes - so the fact travels here,
   * from the one place that knows: a classifier was supplied, or a `wiki` dimension ran (it always
   * lints from its own `commit`).
   */
  readonly lintRan: boolean;
  /** The caller's suppression filter, or `undefined` for none. */
  readonly suppressResolved: SuppressResolved | undefined;
  /** The caller's hold hook, or `undefined` for the unheld refusal. */
  readonly holdForReview: HoldForReview | undefined;
}

/**
 * Judge the state the transaction just wrote, from inside it, and refuse by throwing.
 *
 * This is S1.1 performed: every dimension ran its OWN linter over its own compile's output and
 * reported what it found, and here those reports are folded with the classifier's through ONE
 * stamping and suppression path, into the ONE verdict that decides the run.
 *
 * ## The verdict is formed from `kg`-origin findings only, and that IS the gate
 *
 * Every finding reaches the report - the fold is what makes the report complete - but
 * {@link lintVerdict} is asked about the `kg`-origin ones alone. The wiki dimension has no blocking
 * tier, so a wiki finding that declared `HIGH` tomorrow would be REPORTED and could not decide the
 * run; only the KG's `HIGH` refuses. Provenance travels with each finding from the run that
 * produced it ({@link DimensionFinding}) and is read off each surviving value
 * (`stampedDimensionOf`, `./provenance.ts`), so this gate never inspects a rule name, a prefix, an object's
 * identity or its position.
 *
 * ## Why the fold is not skipped for an empty report
 *
 * The report this function folds is the classifier's findings plus every dimension's. An empty one
 * cannot produce a different verdict, and {@link reviewedFindings} returns before asking the
 * caller's suppression hook, so every pre-existing run stays byte-identical down to the number of
 * times that hook is asked. It is NOT skipped here, because a classifier that ran and found nothing
 * still owes the caller an observation, and the empty report is exactly that observation.
 *
 * ## What it hands back
 *
 * The observation the settled run carries to its caller, or `undefined` when nothing linted. It is
 * produced HERE because this is the one place the post-review report and the verdict over it exist:
 * a caller that recomputed either would be a second gate with its own idea of what was reviewed.
 *
 * An EMPTY folded report still answers when a linter ran - `{ decision: "proceed", findings: [] }`
 * is "lint ran and found nothing", which is not the `undefined` a run where nothing linted answers -
 * and no suppression hook is consulted for it, because {@link reviewedFindings} returns before it
 * for an empty report.
 *
 * @param stackId - The Stack this ingest is writing to.
 * @param runs - Dimensions this ingest committed on this transaction, in canonical order.
 * @param fold - The classifier's findings, whether any linter ran, and the two caller hooks.
 * @returns The lint observation this run carries, or `undefined` when nothing linted.
 * @throws {IngestReviewRefusal} When the folded verdict refuses the run; the caller rethrows it out
 *   of the transaction body, which is what rolls both dimensions back.
 */
async function judgeCompiledState(
  stackId: string,
  runs: readonly DimensionRun[],
  fold: VerdictFold,
): Promise<IngestLintObservation | undefined> {
  // @cite-anchor: judge-compiled-state
  const folded = [...fold.classifierFindings, ...runs.flatMap((run) => run.reported)];
  const reviewed = await reviewedFindings(stackId, folded, fold.suppressResolved, runs);
  return fold.lintRan ? observationOf(reviewed, lintRunsOf(runs.map((run) => run.lintRun))) : undefined;
}

/**
 * The observation a reviewed report earns, and the ONE place a run's verdict is formed.
 *
 * Two callers now ask it, and that is why it is a function: {@link judgeCompiledState} judges a
 * report folded from a run's own dimensions, and {@link classifierLintObservation} judges a report
 * that is the classifier's alone, on an authority that runs no dimension. The verdict, the refusal
 * it may raise and the observation shape are stated HERE once, so the two authorities cannot
 * disagree about what a document earned.
 *
 * @param reviewed - The surviving report, the blockable part of it, and the stamping the
 *   suppression pass produced.
 * @returns The observation the run carries out; never `undefined`, which is the caller's question.
 * @throws {IngestReviewRefusal} When the blockable part refuses the run. Unreachable for a
 *   classifier-only report: a classifier's findings are wiki-origin, and the wiki never blocks.
 */
function observationOf(reviewed: ReviewedFindings, lintRuns: readonly LintRun[] = []): IngestLintObservation {
  const verdict = lintVerdict(reviewed.eligible);
  if (verdict.decision === "review") throw new IngestReviewRefusal(reviewed, verdict);
  return { decision: verdict.decision, findings: reviewed.findings, ...(lintRuns.length === 0 ? {} : { lintRuns }) };
}
/**
 * Classify one document and answer with the observation it earns, on a route that runs no dimension.
 *
 * THE FILE-AUTHORITY INGEST BRANCH is that route: no Stack is configured, so nothing row-backed
 * runs and no dimension reports anything. What it does have is the document, so it classifies it and
 * judges the report through the SAME derivation {@link judgeCompiledState} uses — the classifier
 * origin, the {@link eligibleOf} filter, {@link lintVerdict} and the observation shape — which is
 * what makes one document produce one observation whichever authority wrote it.
 *
 * IT CANNOT REFUSE A RUN, and not because this function omitted a step: a classifier's findings are
 * wiki-origin ({@link CLASSIFIER_DIMENSION}), so the blockable part is empty by rule and the verdict
 * is `proceed`. The wiki has no blocking tier and this route gains none.
 *
 * The report is NOT stamped with finding ids and no suppression hook is consulted, and neither is a
 * gap: an id is scoped to a Stack (`linter/finding-id.ts`) and an acceptance is recorded against
 * one, while this route has no Stack at all. Minting an id here would be exactly the implicit Stack
 * `stack-authority.ts` refuses to create.
 *
 * @param findings - The classifier's report over this run's own document, in its own order.
 * @param lintRuns - The ledger row the CALLER's classifier site wrote about its own run, or absent
 *   when that site recorded nothing. Passed through rather than rebuilt: the row's clock, count and
 *   outcome belong to the site that measured them, and this function's job is only to hand them to
 *   the same assembly the row-backed path uses. When it is absent the observation is byte-identical
 *   to what this route answered before the ledger existed.
 * @returns The observation the run carries, `proceed` or not, always present.
 */
export function classifierLintObservation(findings: readonly LintResult[], lintRuns: readonly LintRun[] = []): IngestLintObservation {
  const report = stampClassifierFindings(findings);
  return observationOf({ findings: report, eligible: eligibleOf(report), stamped: undefined }, lintRuns);
}

/**
 * Ask the caller's classifier for this ingest's findings, releasing what was prepared if it throws.
 *
 * The findings leave here stamped with {@link CLASSIFIER_DIMENSION}: a classifier is the wiki
 * linter's output, so what it reports is wiki-origin and travels into the fold as report only.
 *
 * A classifier that threw is a FAILURE, not a refusal, and it must leave the run in the state a
 * throwing `prepare` leaves it in: the handles the other dimensions prepared are discarded, and the
 * caller gets the classifier's own error, unwrapped and with no verdict attached - it reached none,
 * and a refusal that cannot name its cause is not a refusal.
 *
 * @param input - Source identity every dimension was prepared for.
 * @param options - The caller's hooks.
 * @param runs - Dimensions this ingest touched, so a throw can release them.
 * @returns The classifier's findings, or `[]` when no classifier was supplied.
 * @throws Whatever the classifier threw, unwrapped.
 */
async function classifyFindingsOf(
  input: DimensionInput,
  options: IngestDimensionsOptions,
  runs: readonly DimensionRun[],
): Promise<readonly DimensionFinding[]> {
  // @cite-anchor: classify-threats-hook
  try {
    return stampClassifierFindings(options.classifyThreats?.(input) ?? []);
  } catch (error) {
    await discardPreparedWrites(runs);
    throw error;
  }
}

/**
 * Stamp a raw classifier report with the origin a classifier's findings always carry.
 *
 * One spelling, because both authorities classify: the row-backed fold stamps here, and
 * {@link classifierLintObservation} stamps the file-authority report with the same value. The
 * origin is not decoration — it is what makes the finding reportable and ineligible to block.
 *
 * @param findings - What the classifier returned, untouched.
 * @returns The same findings in the same order, each carrying {@link CLASSIFIER_DIMENSION}.
 */
const stampClassifierFindings = (findings: readonly LintResult[]): readonly DimensionFinding[] =>
  findings.map((finding) => ({ ...finding, dimension: CLASSIFIER_DIMENSION }));

/**
 * Turn a `review` verdict into the refusal, holding the write when a hook is supplied.
 *
 * THREE shapes, and none of them commits:
 *
 *   - a cause that is not a PERSISTED JUDGEMENT: the prepared handles are discarded and the refusal
 *     is STRUCTURAL — no `pending` payload and no record, because there is nothing a token could
 *     name. Answering such a finding means changing the document or the declaration, so a token
 *     minted for it could never lift the block it was minted for (S1, S2, S6 of
 *     `odd/tasks/wiki-hold-structural-refusal.md`);
 *   - a holdable verdict and no hook: the prepared handles are discarded and the refusal is exactly
 *     what it was before the seam existed (no `pending` payload, the default message);
 *   - a holdable verdict and a hook: the hold is built, the hook is awaited so the record is durable
 *     BEFORE the throw (S4), the handles are discarded because the in-process resources must be
 *     released even though the serializable handle now lives in the record, and the refusal carries
 *     the token.
 *
 * THE STRUCTURAL BRANCH IS THE ONLY FAIL-CLOSED ONE, and that is deliberate: `isHoldable` answers
 * true for a written `provider-judgement` and for nothing else, so an absent provenance mints no
 * token rather than guessing one. A refusal with no answer surface is recoverable by editing a
 * document; a token naming a record nobody wrote is not.
 *
 * A hook that throws FAILS CLOSED: the hold never became durable, so nothing may commit and every
 * prepared handle is released before the hook's own error reaches the caller. That error is
 * propagated unwrapped — it is the diagnostic, and wrapping it would replace the store's reason
 * with a report about the store.
 *
 * @param stackId - The Stack this ingest was writing to.
 * @param reviewed - The list the verdict was computed over, stamped when a filter produced it.
 * @param verdict - The `review` verdict those findings produced.
 * @param runs - Dimensions this ingest touched, in canonical order.
 * @param holdForReview - The caller's hold hook, or `undefined` for the unheld refusal.
 * @throws {IngestBlockedByThreat} Always, once nothing is left to release.
 */
async function blockOnVerdict(
  stackId: string,
  reviewed: ReviewedFindings,
  verdict: LintVerdict<LintResult>,
  runs: readonly DimensionRun[],
  holdForReview: HoldForReview | undefined,
  lintRuns: readonly LintRun[],
): Promise<never> {
  // @cite-anchor: block-on-verdict
  if (!verdict.causes.every(isHoldable)) {
    await discardPreparedWrites(runs);
    const message = structuralRefusalMessageOf(verdict);
    throw new IngestBlockedByThreat(verdict, runReportsOf(runs), undefined, message, lintRuns);
  }
  if (holdForReview === undefined) {
    await discardPreparedWrites(runs);
    throw new IngestBlockedByThreat(verdict, runReportsOf(runs), undefined, INGEST_BLOCKED_BY_THREAT_MESSAGE, lintRuns);
  }
  const hold = reviewed.stamped === undefined
    ? buildReviewHold(stackId, reviewed.findings, runs)
    : buildReviewHoldFromStamped(stackId, reviewed.stamped, runs);
  let held: ReviewHoldResult;
  try {
    held = await holdForReview(hold);
  } catch (error) {
    await discardPreparedWrites(runs);
    throw error;
  }
  await discardPreparedWrites(runs);
  const pending: ReviewHoldPending = {
    token: held.token,
    resolutionKeys: hold.resolutionKeys,
    remediation: hold.remediation,
  };
  throw new IngestBlockedByThreat(verdict, runReportsOf(runs), pending, INGEST_BLOCKED_BY_THREAT_MESSAGE, lintRuns);
}

/**
 * Canonical position of one dimension.
 *
 * A name this build does not know sorts last, which keeps the order total without
 * starting to throw from a sort: the environment switch is where an unknown name is
 * refused, and it refuses before any dimension is built.
 *
 * @param dimension - Dimension to rank.
 * @returns Its index in {@link KNOWN_DIMENSIONS}, or one past the end.
 */
function rankOf(dimension: Dimension): number {
  const rank = KNOWN_DIMENSIONS.indexOf(dimension.name);
  return rank === -1 ? KNOWN_DIMENSIONS.length : rank;
}

/**
 * Put the dimensions in canonical run order: `wiki` before `kg`, always.
 *
 * The sequence `ingest -> compile wiki -> compile kg` is a REQUIREMENT, not an
 * observation. It used to hold only because `resolveDimensions` happens to compose
 * the dimensions in {@link KNOWN_DIMENSIONS} order, so a caller that assembled its
 * own array could invert the flow and nothing would say so. Ordering here makes the
 * guarantee the coordinator's, so no route re-decides it.
 *
 * The sort is stable, so dimensions ranking equally keep their relative order
 * instead of shuffling between runs.
 *
 * @param dimensions - Dimensions in whatever order the caller passed them.
 * @returns The same dimensions, canonically ordered.
 */
function orderCanonically(dimensions: readonly Dimension[]): Dimension[] {
  return [...dimensions].sort((left, right) => rankOf(left) - rankOf(right));
}

/**
 * Reduce one run's mutable progress to the record the report consumes.
 *
 * Order matters: a thrown error is the sharpest fact, then a committed summary, and
 * otherwise no write landed (`declined`).
 *
 * @param run - One dimension's progress.
 * @returns Its per-run record.
 */
function reportOf(run: DimensionRun): DimensionRunReport {
  const name = run.dimension.name;
  if (run.failure !== undefined) return { name, state: "failed", error: run.failure };
  if (run.committed !== null) return { name, state: "committed", summary: run.committed.summary };
  return { name, state: "declined" };
}

/**
 * Collect the per-dimension records for one run, in canonical run order.
 *
 * @param runs - Dimensions this ingest touched, already in canonical order.
 * @returns One record per dimension.
 */
function runReportsOf(runs: readonly DimensionRun[]): DimensionRunReport[] {
  return runs.map((run) => reportOf(run));
}

/**
 * The fold the ingest's verdict is computed from, assembled in one place.
 *
 * THE LINT PHASE EXISTS WHENEVER A LINTER RAN, and on this path one ran in either of two ways: a
 * classifier the caller supplied, or the `wiki` dimension itself — which reports its document's lint
 * from its own `commit`, after its compile (S1). Reading only the classifier would DROP that report:
 * `judgeCompiledState` answers `undefined` when this is false, so a wiki finding measured on the
 * transaction would be reviewed and then discarded. The dimension NAME is the honest question here
 * because the wiki dimension is the one that always lints.
 *
 * @param findings - What the caller's classifier reported, already stamped.
 * @param runs - Dimensions this ingest ran, in canonical order.
 * @param options - The caller's hooks.
 * @returns The fold `commitOrReport` hands the judge.
 */
function verdictFoldOf(
  findings: readonly DimensionFinding[],
  runs: readonly DimensionRun[],
  options: IngestDimensionsOptions,
): VerdictFold {
  return {
    classifierFindings: findings,
    lintRan:
      options.classifyThreats !== undefined || runs.some((run) => run.dimension.name === "wiki"),
    suppressResolved: options.suppressResolved,
    holdForReview: options.holdForReview,
  };
}

/**
 * Run one ingest across the supplied dimensions, atomically and in canonical order.
 *
 * @param db - Tenant-bound database handle; RLS decides which rows are visible.
 * @param stackId - Stack this ingest belongs to, bound on the transaction.
 * @param input - Source identity, title, and document.
 * @param dimensions - Dimensions to write; the coordinator orders them itself.
 * @returns What each dimension reported, plus any projection outcome and, when a classifier was
 *   supplied, the lint observation of this run.
 * @throws {IngestDimensionFailure} when any dimension fails; carries the per-run
 *   state it recorded, and the transaction rolls back as a unit.
 * @throws {IngestBlockedByThreat} when the verdict refuses the run: a `kg`-origin finding reported a
 *   `HIGH` over the state its compile wrote, in which case that transaction is rolled back so
 *   neither dimension keeps anything. The prepared writes are discarded and the verdict names its
 *   causes. A wiki-origin finding - a dimension's own, or one the classifier supplied - is reported
 *   and never refuses.
 * @throws The classifier's OWN error, unwrapped, when `options.classifyThreats` throws. A
 *   classifier that failed reached no verdict, so the run is not refused: it failed exactly as a
 *   throwing `prepare` fails, and the prepared writes are discarded on the way out.
 * @throws An {@link IngestDimensionFailure} whose `cause` is the suppressor's OWN error, when
 *   `options.suppressResolved` throws: no verdict could be reached about findings nobody could
 *   check, so the run fails rather than publishing. The error is wrapped because the suppressor runs
 *   inside the transaction, whose rollback is what releases the prepared writes.
 *
 * The coordinator takes a Stack rather than a project root because an ingest
 * belongs to a Stack: both dimensions are bound to it, and the tenant binding is
 * what makes the rows of two projects sharing one database indistinguishable to
 * each other.
 */
export async function ingestDimensions(
  db: DatabaseHandle,
  stackId: string,
  input: DimensionInput,
  dimensions: readonly Dimension[],
  options: IngestDimensionsOptions = {},
): Promise<IngestOutcome> {
  const runs: DimensionRun[] = orderCanonically(dimensions).map((dimension) => ({
    dimension,
    prepared: null,
    committed: null,
    compiled: null,
    compileFailure: undefined,
    reported: [],
    failure: undefined,
  }));
  const observe = compileObservationOf(options.dimensionCompile, options.dimensionLint,
    options.now ?? (() => new Date().toISOString()));

  await prepareEveryDimension(runs, input, observe);

  // No classifier means `[]`, and an empty report adds nothing to the fold. On the row path the
  // wiki dimension is the producer of this document's lint (it reports from its own `commit`, after
  // its compile), so an absent classifier is the NORMAL production case there and the findings below
  // are empty by design. A classifier's findings travel INTO the transaction with each dimension's
  // own, because they are wiki-origin: reported, never deciding. What comes back is the observation
  // the caller receives, present whenever a linter ran - the caller's classifier, or the wiki
  // dimension.
  const findings = await classifyFindingsOf(input, options, runs);

  const lint = await commitOrReport(db, stackId, runs, input, options.attempts, verdictFoldOf(findings, runs, options), observe);

  // THE COMPILE PHASE, in its own transactions, after the ingest's has committed (`compile-phase.ts`).
  const compiles = await compileEveryDimension(runs, observe);

  // The KG's own lint executes in the post-commit projections, over the graph its compile wrote.
  const projected = await projectWithLintStep(runs.map((run) => ({ committed: run.compiled ?? run.committed })), observe);
  return {
    summaries: commitSummariesOf(runs),
    dimensionRuns: runReportsOf(runs),
    ...(compiles.length === 0 ? {} : { dimensionCompiles: compiles }),
    ...(lint === undefined ? {} : { lint }),
    ...(projected.writeStatus === undefined ? {} : { writeStatus: projected.writeStatus }),
    ...(projected.artifactPath === undefined ? {} : { artifactPath: projected.artifactPath }),
    ...(projected.lint.length === 0 ? {} : { corpusLint: projected.lint }),
    ...(projected.contradictions.length === 0 ? {} : { contradictions: projected.contradictions }),
  };
}
