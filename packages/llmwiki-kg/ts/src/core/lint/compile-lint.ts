/**
 * @file packages/llmwiki-kg/ts/src/core/lint/compile-lint.ts
 * @description The ingest lint's ONE entry point: it owns which phase runs and which transaction
 * each phase runs in, so the compile calls the linter and the linter calls its gate and its engine.
 *
 * ## Why this module exists
 *
 * The compile seam used to call the lint layer twice — the DETERMINISTIC gate inside its write
 * transaction, and the semantic assessment after that transaction had committed — which made the
 * COMPILE the module orchestrating lint: it held the phase order, the boundaries between them and
 * the knowledge of which of them may hold a transaction. That is the ownership this module takes
 * over, and it is why a thin wrapper that merely hid one of those calls would have been wrong.
 *
 * The two calls have OPPOSITE transaction requirements, and that tension is the whole reason a
 * single entry point has to own both:
 *
 * - the deterministic verdict must run INSIDE the transaction that wrote the graph, because a
 *   second transaction is a different snapshot: under READ COMMITTED a lint on its own connection
 *   cannot see this one's uncommitted rows and would clear a Stack over rows that are about to
 *   land;
 * - {@link assessCommittedContradictions} must run with NO transaction open, because it bills the
 *   vendor over HTTP: a transaction held across it would hold a connection and its locks across a
 *   network request (S44).
 *
 * ## The one deliberate outward edge, stated rather than hidden
 *
 * This module lives in `core/lint/` because that is where a lint orchestrator belongs, and it
 * takes ONE edge out to `routes/ingest/verdict-gate.js` for the deterministic gate. The
 * alternative — receiving that gate as an injected body from the compile — would put a lint entry
 * point back into the seam this change exists to clear: the seam would still be choosing when the
 * gate runs, one hop of indirection later. The gate is the lint's own judgement, so the lint holds
 * it.
 *
 * No cycle is closed by that edge: `verdict-gate.ts` imports `FindingReader` from core lint as a
 * TYPE ONLY (`import type`, `verdict-gate.ts:95`), erased at runtime, and nothing imports this
 * module back.
 *
 * ## The phases, and where each one runs
 *
 * 1. tx1 — `write`, then the deterministic verdict over the rows that write just produced, then
 *    `refuse`. The callback returning is the commit; `refuse` throwing IS the rollback, so a
 *    refusal discards every row of tx1 and reaches neither a classifier nor a vendor.
 * 2. NO transaction open — the change set from the prepared rows, then
 *    {@link assessCommittedContradictions}, called DIRECTLY because both live in `core/lint/`: the
 *    linter triggers the engine, literally. The assessment's own short READ transaction stays its
 *    own and closes before the first billed request.
 * 3. NO transaction open — `between`, the interim step the compile needs before persistence.
 * 4. tx2 — `persist`: the findings and verdicts the assessment reported, together with the
 *    compile's own final step, so a finding is stored with the decisions about the same graph or
 *    not at all.
 *
 * This module writes nothing itself and decides nothing about findings: it is the phase contract.
 * Every phase body, and the values they exchange, belong to the caller.
 */

import type { Database, TransactionRunner } from "../../db.js";
import { evaluateVerdictOnTransaction } from "../../routes/ingest/verdict-gate.js";
import type { FindingReader, VerdictOutcome } from "../../routes/ingest/verdict-gate.js";
import type { GraphChange } from "../contradiction/types.js";
import { assessCommittedContradictions } from "./semantic-contradiction.js";
import type { CommittedAssessmentDeps, ContradictionAssessment } from "./semantic-contradiction.js";

/**
 * What one compile hands the orchestrator: the runner, the finding port and the four phase bodies.
 *
 * The RUNNER is this request's, not any body's: the orchestrator decides which phase gets a
 * transaction, and a body that opened its own would be reopening the seam this module closes.
 */
export interface LintCompileRequest<TPrepared, TBetween, TPersisted> {
  /** How this deployment opens a short transaction. The orchestrator decides who gets one. */
  readonly run: TransactionRunner;
  /** The Stack the deterministic verdict is decided over: the request path's own. */
  readonly stackId: string;
  /** How the deterministic verdict reads the Stack's findings, on the transaction tx1 holds. */
  readonly readFindings: FindingReader;
  /** tx1's main body: the graph write, on the transaction the orchestrator opened for it. */
  readonly write: (tx: Database) => Promise<TPrepared>;
  /**
   * tx1's last step: apply the verdict, by throwing when it refuses.
   *
   * A callback that throws is what makes the runner discard tx1, so the refusal and the rollback
   * are one act rather than two steps that could disagree.
   */
  readonly refuse: (verdict: VerdictOutcome) => void;
  /** Phase two's first half: the change set the billed assessment judges, from prepared rows. */
  readonly changeOf: (prepared: TPrepared) => GraphChange;
  /**
   * What varies per compile in the assessment's dependencies.
   *
   * The runner is deliberately NOT part of what a body supplies: the orchestrator fills it with
   * the one runner it was given, so no phase can hand the assessment a second runner or a
   * different one.
   */
  readonly assess: (prepared: TPrepared) => Omit<CommittedAssessmentDeps, "run">;
  /**
   * Phase three: the interim step the compile needs before persistence, with nothing open.
   *
   * It receives the assessment because it is the compile's first chance to read it; a body that
   * does not need it simply ignores it.
   */
  readonly between: (
    prepared: TPrepared,
    assessment: ContradictionAssessment,
  ) => TBetween | Promise<TBetween>;
  /** tx2's body: everything it persists, in the one transaction the orchestrator opened. */
  readonly persist: (tx: Database, phases: LintPhaseResults<TPrepared, TBetween>) => Promise<TPersisted>;
}

/** What the phases before persistence produced, handed to tx2 together. */
export interface LintPhaseResults<TPrepared, TBetween> {
  /** What tx1 committed. */
  readonly prepared: TPrepared;
  /** The billed assessment's outcome, findings or the reason there are none. */
  readonly assessment: ContradictionAssessment;
  /** What phase three produced. */
  readonly between: TBetween;
  /** The change set the assessment judged, carried for the evidence fingerprint tx2 stores. */
  readonly change: GraphChange;
}

/** What one compile's lint produced, phase by phase. */
export interface LintCompileResult<TPrepared, TBetween, TPersisted> {
  /** What tx1 committed. */
  readonly prepared: TPrepared;
  /** What the deterministic gate decided over the graph this run wrote, or why it could not. */
  readonly verdict: VerdictOutcome;
  /** What the billed assessment reported, or why it reported nothing. */
  readonly assessment: ContradictionAssessment;
  /** What phase three produced. */
  readonly between: TBetween;
  /** What tx2 committed. */
  readonly persisted: TPersisted;
}

/**
 * Runs the three lint phases of one compile, opening each transaction they need and no other.
 *
 * @param request - The runner, the finding port and the four phase bodies.
 * @returns What each phase produced, and what tx2 committed.
 * @throws Whatever a phase body throws — including the refusal {@link LintCompileRequest.refuse}
 *   raises, which rolls tx1 back before it reaches a caller.
 */
export async function lintCompile<TPrepared, TBetween, TPersisted>(
  request: LintCompileRequest<TPrepared, TBetween, TPersisted>,
): Promise<LintCompileResult<TPrepared, TBetween, TPersisted>> {
  const committed = await request.run(async (tx) => {
    const prepared = await request.write(tx);
    const verdict = await evaluateVerdictOnTransaction(tx, request.readFindings, request.stackId);
    request.refuse(verdict);
    return { prepared, verdict };
  });
  const change = request.changeOf(committed.prepared);
  const assessment = await assessCommittedContradictions(change, {
    ...request.assess(committed.prepared),
    run: request.run,
  });
  const between = await request.between(committed.prepared, assessment);
  const persisted = await request.run((tx) =>
    request.persist(tx, { prepared: committed.prepared, assessment, between, change }),
  );
  return {
    prepared: committed.prepared,
    verdict: committed.verdict,
    assessment,
    between,
    persisted,
  };
}
