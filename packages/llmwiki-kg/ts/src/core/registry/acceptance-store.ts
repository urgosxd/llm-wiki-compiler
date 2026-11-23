/**
 * @file packages/llmwiki-kg/ts/src/core/registry/acceptance-store.ts
 * @description The contradiction acceptance store: record the evidence set a decision covered, answer
 * whether that decision still holds, and reopen a decided case when its evidence has moved (S4).
 *
 * ## The rule this module exists for
 *
 * An acceptance records the set of evidence identities it covered. When that set changes, the
 * acceptance is STALE and the finding re-reports. Without it, one accept taken while a contradiction
 * was small silences it forever while sources keep arriving behind the decision — an acceptance that
 * outlives its justification, which is a bug rather than a policy.
 *
 * The comparison is on the `ev1:` fingerprint `@repo/foundation` derives from the sorted deduped
 * set, never on the identity array: the array is canonicalised so a reordered or duplicated listing
 * is not a change, and the fingerprint is the same value the wiki resolution store compares against,
 * so the two sides of the product cannot disagree about whether a decision is out of date.
 *
 * ## Three answers, not two
 *
 * `live` is "the recorded fingerprint is the current one". `stale` is everything else. A case with no
 * acceptance is `absent` — its own outcome, because folding it into `stale` would report "the
 * decision went out of date" about a decision nobody ever took. Only `live` silences a finding; both
 * of the others re-report.
 *
 * ## Who re-reports
 *
 * Nobody here. This module REPORTS that a finding must re-report (`mustReport`) and records the
 * transition that says the decision was questioned; the caller that owns the report loop raises the
 * finding again. The registry writes cases, acceptances and their history, and nothing else — no
 * graph column, no delete, no resolver action (S5).
 *
 * ## Why accepting is one transaction and one row
 *
 * Accepting both records the acceptance and moves the case to `resolved`, and it does them in the
 * caller's single transaction, so a reader never sees a decision recorded with the case still open.
 * The acceptance row is single per case (`unique_acceptance_per_case`): accepting again REPLACES it,
 * so there is exactly one live decision per case and no history of superseded fingerprints to
 * reconcile.
 *
 * A case that is already decided cannot jump to `resolved` — the lifecycle says a decided case
 * returns to review before it is decided again — so accepting walks `pathToState` and records each
 * step, with the caller's reason on the `resolved` record. Softening the matrix for this caller
 * would erase the record that the earlier decision was questioned, which is the history a human
 * needs when the same disagreement comes back.
 *
 * ## Why tenancy is bound with the existing helper
 *
 * These tables are `force row level security` and the acceptance policy reads the row's own
 * `stack_id`, which a composite foreign key keeps equal to its case's tenant. {@link bindTenant} is
 * the mechanism the rest of this package already uses, and `set_config(..., true)` is
 * transaction-local — which is why every function here takes a transaction and not a pool.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import { bindTenant } from "../stack_resolver.js";
import {
  appendTransition,
  caseNotFound,
  readCase,
  writeState,
} from "./case-rows.js";
import { evidenceChangeOf, evidenceChangeReason, evidenceSetOf } from "./evidence.js";
import type { EvidenceIdentitySet } from "./evidence.js";
import { blankReasonRefusal, pathToState } from "./lifecycle.js";
import type {
  AcceptCaseInput,
  AcceptCaseOutcome,
  AcceptanceVerdict,
  CaseAcceptance,
  CaseTransition,
  ContradictionCase,
  RefreshCaseOutcome,
  RegistryStack,
} from "./types.js";

/** The acceptance columns every read and write returns, so one mapper covers all of them. */
const ACCEPTANCE_COLUMNS = "id, case_id, evidence_ids, evidence_fingerprint, accepted_at";

/** The states in which a case carries a decision — the only ones new evidence can invalidate. */
const DECIDED_STATES: readonly string[] = ["resolved", "unresolved", "false_positive"];

/**
 * The reason an intermediate step of a re-taken decision records.
 *
 * It is deliberately not the caller's reason: their reason is the DECISION, and this step is the
 * mechanical return to review that the lifecycle requires before that decision can be recorded.
 */
const RETURN_TO_REVIEW_REASON =
  "the case returned to review so a new acceptance could be decided over the current evidence";

/**
 * One `contradiction_acceptances` row as the driver hands it back, before mapping.
 *
 * An ALIAS rather than an interface, for the reason `./case-rows.js` states: drizzle's `execute`
 * constrains its row type to `Record<string, unknown>`, which only object-type aliases satisfy
 * implicitly.
 */
type AcceptanceRow = {
  readonly id: string;
  readonly case_id: string;
  readonly evidence_ids: readonly string[];
  readonly evidence_fingerprint: string;
  readonly accepted_at: string;
};

/**
 * Map one stored acceptance row.
 *
 * @param row - The driver's row.
 * @returns The acceptance as a reader sees it.
 */
function asAcceptance(row: AcceptanceRow): CaseAcceptance {
  return {
    id: row.id,
    caseId: row.case_id,
    evidenceIds: [...row.evidence_ids],
    evidenceFingerprint: row.evidence_fingerprint,
    acceptedAt: row.accepted_at,
  };
}

/**
 * The acceptance this Stack holds for a case, or `undefined` when none was ever recorded.
 *
 * @param tx - Transaction the read runs in.
 * @param stackId - The Stack the acceptance must belong to.
 * @param caseId - The case whose decision is wanted.
 * @returns The stored acceptance, or `undefined`.
 */
async function readAcceptance(
  tx: Database,
  stackId: string,
  caseId: string,
): Promise<CaseAcceptance | undefined> {
  const rows = await tx.execute<AcceptanceRow>(sql`
    select ${sql.raw(ACCEPTANCE_COLUMNS)}
    from contradiction_acceptances
    where stack_id = ${stackId} and case_id = ${caseId}
  `);
  const row = rows[0];
  return row === undefined ? undefined : asAcceptance(row);
}

/**
 * Record the acceptance for a case, replacing any earlier one.
 *
 * The insert conflicts on `case_id` and updates the evidence set and the fingerprint in place, so
 * the unique `(case_id)` slot holds exactly one live decision and the row's id survives a
 * replacement. `accepted_at` moves with the new decision; nothing else about the row is touched.
 *
 * @param tx - Transaction the acceptance is written in.
 * @param stackId - The Stack the case belongs to.
 * @param caseId - The case being accepted.
 * @param evidence - The canonical set and the fingerprint derived from it.
 * @returns The stored acceptance.
 */
async function writeAcceptance(
  tx: Database,
  stackId: string,
  caseId: string,
  evidence: EvidenceIdentitySet,
): Promise<CaseAcceptance> {
  const rows = await tx.execute<AcceptanceRow>(sql`
    insert into contradiction_acceptances
      (case_id, stack_id, evidence_ids, evidence_fingerprint, accepted_at)
    values (${caseId}, ${stackId}, ${JSON.stringify(evidence.evidenceIds)}::jsonb,
            ${evidence.evidenceFingerprint}, clock_timestamp())
    on conflict (case_id) do update
      set evidence_ids = excluded.evidence_ids,
          evidence_fingerprint = excluded.evidence_fingerprint,
          accepted_at = excluded.accepted_at
    returning ${sql.raw(ACCEPTANCE_COLUMNS)}
  `);
  const row = rows[0];
  if (row === undefined) throw new Error(`the acceptance for case ${caseId} was not stored`);
  return asAcceptance(row);
}

/**
 * Walk a case to `resolved`, recording every step, with the caller's reason on the decision.
 *
 * @param tx - Transaction the walk runs in.
 * @param stackId - The Stack the case belongs to.
 * @param current - The case as it was read.
 * @param reason - Why the case is resolved, as the caller stated it.
 * @returns The case in `resolved`.
 */
async function walkToResolved(
  tx: Database,
  stackId: string,
  current: ContradictionCase,
  reason: string,
): Promise<ContradictionCase> {
  let from = current.state;
  let latest = current;
  for (const to of pathToState(current.state, "resolved")) {
    const moved = await writeState(tx, stackId, current.id, to);
    await appendTransition(tx, {
      caseId: moved.id,
      fromState: from,
      toState: moved.state,
      reason: to === "resolved" ? reason : RETURN_TO_REVIEW_REASON,
      recordedAt: moved.updatedAt,
    });
    from = moved.state;
    latest = moved;
  }
  return latest;
}

/**
 * Accept a case: record the evidence set it covered and move it to `resolved`, in one transaction.
 *
 * @param tx - Transaction the decision is taken in, with this Stack's content only.
 * @param stack - The Stack the disagreement belongs to.
 * @param input - The case, the evidence identities covered, and the reason.
 * @returns The resolved case and the stored acceptance, or the refusal.
 */
export async function acceptCase(
  tx: Database,
  stack: RegistryStack,
  input: AcceptCaseInput,
): Promise<AcceptCaseOutcome> {
  const blank = blankReasonRefusal(input.reason);
  if (blank !== undefined) return { ok: false, refusal: blank };
  await bindTenant(tx, stack.id, null);
  const current = await readCase(tx, stack.id, { id: input.caseId });
  if (current === undefined) return { ok: false, refusal: caseNotFound(input.caseId) };
  const decided = await walkToResolved(tx, stack.id, current, input.reason);
  const acceptance = await writeAcceptance(tx, stack.id, current.id, evidenceSetOf(input.evidenceIds));
  return { ok: true, case: decided, acceptance };
}

/**
 * Does the decision recorded for a case still cover the evidence it stands on now?
 *
 * @param tx - Transaction the read runs in, with this Stack's content only.
 * @param stack - The Stack the disagreement belongs to.
 * @param caseId - The case whose decision is asked about.
 * @param evidenceIds - Every evidence identity behind the case NOW.
 * @returns `live`, `stale`, or `absent`, each saying whether the finding must re-report.
 */
export async function acceptanceStateOf(
  tx: Database,
  stack: RegistryStack,
  caseId: string,
  evidenceIds: readonly string[],
): Promise<AcceptanceVerdict> {
  await bindTenant(tx, stack.id, null);
  const acceptance = await readAcceptance(tx, stack.id, caseId);
  if (acceptance === undefined) return { status: "absent", mustReport: true };
  const current = evidenceSetOf(evidenceIds);
  if (acceptance.evidenceFingerprint === current.evidenceFingerprint) {
    return { status: "live", acceptance, mustReport: false };
  }
  return {
    status: "stale",
    acceptance,
    currentFingerprint: current.evidenceFingerprint,
    mustReport: true,
  };
}

/**
 * Record the reopening of a decided case whose evidence has moved.
 *
 * Only a `stale` acceptance invalidates a decision, and only a decided case has one to invalidate: a
 * case already in `reopened` says its decision was questioned, so a second refresh records nothing,
 * and a case that is still `detected` or `under_review` has no decision that could be out of date.
 *
 * @param tx - Transaction the reopening is recorded in.
 * @param stackId - The Stack the case belongs to.
 * @param current - The case as it was read.
 * @param recorded - The evidence identities the acceptance covered.
 * @param evidenceIds - Every evidence identity behind the case now.
 * @returns The case, and the record appended when one was.
 */
async function reopenIfStale(
  tx: Database,
  stackId: string,
  current: ContradictionCase,
  recorded: readonly string[],
  evidenceIds: readonly string[],
): Promise<{ readonly case: ContradictionCase; readonly transition: CaseTransition | undefined }> {
  if (!DECIDED_STATES.includes(current.state)) return { case: current, transition: undefined };
  const reason = evidenceChangeReason(evidenceChangeOf(recorded, evidenceIds));
  const moved = await writeState(tx, stackId, current.id, "reopened");
  const transition = await appendTransition(tx, {
    caseId: moved.id,
    fromState: current.state,
    toState: moved.state,
    reason,
    recordedAt: moved.updatedAt,
  });
  return { case: moved, transition };
}

/**
 * Refresh a case against its current evidence, reopening it when its decision no longer holds.
 *
 * The reason recorded names the change — how many identities arrived and which — so a human reading
 * the case's history can see what invalidated a decision they took.
 *
 * `reopened → under_review` is the caller's next move, not this function's: taking the case back
 * under review is a decision about who looks at it, and this store only records what the evidence
 * did.
 *
 * @param tx - Transaction the refresh runs in, with this Stack's content only.
 * @param stack - The Stack the disagreement belongs to.
 * @param caseId - The case to refresh.
 * @param evidenceIds - Every evidence identity behind the case NOW.
 * @returns The case, the verdict, and the record appended when one was; or the refusal.
 */
export async function refreshCase(
  tx: Database,
  stack: RegistryStack,
  caseId: string,
  evidenceIds: readonly string[],
): Promise<RefreshCaseOutcome> {
  await bindTenant(tx, stack.id, null);
  const current = await readCase(tx, stack.id, { id: caseId });
  if (current === undefined) return { ok: false, refusal: caseNotFound(caseId) };
  const verdict = await acceptanceStateOf(tx, stack, caseId, evidenceIds);
  const reopened =
    verdict.status === "stale"
      ? await reopenIfStale(tx, stack.id, current, verdict.acceptance.evidenceIds, evidenceIds)
      : { case: current, transition: undefined };
  return {
    ok: true,
    case: reopened.case,
    verdict,
    transition: reopened.transition,
    refreshed: reopened.transition !== undefined,
  };
}
