/**
 * @file packages/llmwiki-kg/ts/src/core/registry/case-store.ts
 * @description The contradiction case store: open a case for a caller-supplied claim pair, move it
 * through the lifecycle, and read its change history back. It writes nothing else, ever.
 *
 * ## What this module is allowed to be
 *
 * A case records a DIAGNOSIS. Nothing here supersedes a document or a relationship, touches
 * `superseded_at`, or writes to any graph or wiki table: the resolver that acts on a decision is a
 * separate unit, and keeping the two apart is what makes "the registry did not change the graph" a
 * property of the code rather than a promise in a document (S5). There is also no delete path — not
 * for a case, not for its transitions, not for cleanup — because S3 says a case is never deleted, and
 * a helper that exists only for tests is the same escape hatch with a comment on it.
 *
 * ## Why opening is idempotent on the key, and the row is canonical
 *
 * Retrieval arrives in iteration 3 and pairs arrive from the caller (S7), so the same disagreement
 * will be handed over more than once, from either direction, by more than one ingest. An open that
 * inserted a second row would ask the human the same question twice; an open that rewrote the
 * existing row would lose a decision already taken. So the insert either wins the unique
 * `(stack_id, contradiction_key)` slot or loses it to a row that is already there, and the loser
 * returns that row unchanged with no transition recorded. The unique slot is per STACK, not global:
 * two Stacks that happen to hold the same claim identities have two disagreements, and one Stack's
 * decision must not silence the other's.
 *
 * `claim_a_id`/`claim_b_id` are stored in the order `orderClaimPair` returned, so the stored row is
 * identical whichever direction the caller used (S2). The ids the ASSESSMENT carries stay in the
 * caller's order; only the case row and the key are canonical.
 *
 * ## Why the timestamps are written where they are
 *
 * There is no trigger on these tables. The case's `updated_at` and the transition's `recorded_at`
 * are written explicitly and are the SAME value, so a case's timestamp and the history row that
 * explains it cannot disagree. That write lives in `./case-rows.js`, together with the rest of the
 * plumbing the acceptance store also needs, so one statement is what both stores call rather than
 * two copies that drift.
 *
 * ## Why tenancy is bound with the existing helper
 *
 * These three tables are `force row level security` and their policies read
 * `current_setting('app.stack_id')`. {@link bindTenant} is the mechanism the rest of this package
 * already uses for exactly that, and `set_config(..., true)` is transaction-local, which is why every
 * function here takes a transaction and not a pool.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import { bindTenant } from "../stack_resolver.js";
import {
  CASE_COLUMNS,
  TRANSITION_COLUMNS,
  appendTransition,
  asCase,
  asTransition,
  caseNotFound,
  readCase,
  writeState,
} from "./case-rows.js";
import type { CaseRow, TransitionRow } from "./case-rows.js";
import { caseIdentityOf } from "./case-key.js";
import type { CaseIdentity } from "./case-key.js";
import { blankReasonRefusal, transitionRefusal } from "./lifecycle.js";
import type {
  CaseTransition,
  ContradictionCase,
  OpenCaseInput,
  OpenCaseOutcome,
  RegistryStack,
  TransitionCaseInput,
  TransitionCaseOutcome,
} from "./types.js";

/**
 * Insert the opening `detected` row, or lose to the case that already holds the key.
 *
 * @returns The new case, or `undefined` when `(stack_id, contradiction_key)` was already taken.
 */
async function insertDetectedCase(
  tx: Database,
  stackId: string,
  identity: CaseIdentity,
  input: OpenCaseInput,
): Promise<ContradictionCase | undefined> {
  const rows = await tx.execute<CaseRow>(sql`
    insert into contradiction_cases
      (stack_id, contradiction_key, state, classification, confidence, claim_a_id, claim_b_id,
       detected_at, updated_at)
    values (${stackId}, ${identity.contradictionKey}, 'detected', ${input.classification},
            ${input.confidence}, ${identity.claimAId}, ${identity.claimBId}, now(), now())
    on conflict (stack_id, contradiction_key) do nothing
    returning ${sql.raw(CASE_COLUMNS)}
  `);
  const row = rows[0];
  return row === undefined ? undefined : asCase(row);
}

/**
 * Open a case for a claim pair, or return the one that already exists for it.
 *
 * Opening writes the first record of the case's history: `null → detected`, with the caller's
 * reason. A second open of the same pair in the same Stack returns the stored case unchanged and
 * records NO transition — nothing changed, so nothing is appended.
 *
 * @param tx - Transaction the case is opened in, with this Stack's content only.
 * @param stack - The Stack the disagreement belongs to.
 * @param input - The caller's pair, the assessment fields the table stores, and the reason.
 * @returns The case, whether this call created it, or the refusal for a blank reason.
 */
export async function openCase(
  tx: Database,
  stack: RegistryStack,
  input: OpenCaseInput,
): Promise<OpenCaseOutcome> {
  const blank = blankReasonRefusal(input.reason);
  if (blank !== undefined) return { ok: false, refusal: blank };
  await bindTenant(tx, stack.id, null);
  const identity = caseIdentityOf(input.claimAId, input.claimBId);
  const created = await insertDetectedCase(tx, stack.id, identity, input);
  if (created === undefined) {
    const existing = await readCase(tx, stack.id, { key: identity.contradictionKey });
    if (existing === undefined) {
      throw new Error(`the case key ${identity.contradictionKey} is taken but unreadable`);
    }
    return { ok: true, case: existing, opened: false };
  }
  await appendTransition(tx, {
    caseId: created.id,
    fromState: null,
    toState: created.state,
    reason: input.reason,
    recordedAt: created.updatedAt,
  });
  return { ok: true, case: created, opened: true };
}

/**
 * Move a case to another state, recording why.
 *
 * Both refusals — a blank reason and a move the lifecycle does not allow — are decided before
 * anything is written, so a refused call leaves the case's state and its history exactly as they
 * were. The order matters: a blank reason is refused even when the move itself is illegal, because
 * the reason is the part the caller can fix.
 *
 * @param tx - Transaction the move runs in, with this Stack's content only.
 * @param stack - The Stack the case belongs to.
 * @param input - The case, the state asked for, and the reason.
 * @returns The moved case and the record appended, or the refusal.
 */
export async function transitionCase(
  tx: Database,
  stack: RegistryStack,
  input: TransitionCaseInput,
): Promise<TransitionCaseOutcome> {
  const blank = blankReasonRefusal(input.reason);
  if (blank !== undefined) return { ok: false, refusal: blank };
  await bindTenant(tx, stack.id, null);
  const current = await readCase(tx, stack.id, { id: input.caseId });
  if (current === undefined) return { ok: false, refusal: caseNotFound(input.caseId) };
  const refusal = transitionRefusal(current.state, input.to);
  if (refusal !== undefined) return { ok: false, refusal };
  const moved = await writeState(tx, stack.id, current.id, input.to);
  const transition = await appendTransition(tx, {
    caseId: moved.id,
    fromState: current.state,
    toState: moved.state,
    reason: input.reason,
    recordedAt: moved.updatedAt,
  });
  return { ok: true, case: moved, transition };
}

/**
 * One case's history, oldest first: the opening record, then every state change.
 *
 * A transition has no `stack_id` of its own — it inherits its tenant through the case it records —
 * so the Stack is part of the predicate rather than a column, which is the same shape the table's
 * policy uses.
 *
 * @param tx - Transaction the history is read in.
 * @param stack - The Stack the case belongs to.
 * @param caseId - The case whose history is wanted.
 * @returns The records, in the order they were made.
 */
export async function listTransitions(
  tx: Database,
  stack: RegistryStack,
  caseId: string,
): Promise<readonly CaseTransition[]> {
  await bindTenant(tx, stack.id, null);
  const rows = await tx.execute<TransitionRow>(sql`
    select ${sql.raw(TRANSITION_COLUMNS)}
    from contradiction_case_transitions
    where case_id = ${caseId}
      and exists (
        select 1 from contradiction_cases
        where contradiction_cases.id = ${caseId}
          and contradiction_cases.stack_id = ${stack.id}
      )
    order by recorded_at asc, id asc
  `);
  return rows.map(asTransition);
}
