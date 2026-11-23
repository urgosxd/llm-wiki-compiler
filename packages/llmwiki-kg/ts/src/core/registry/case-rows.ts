/**
 * @file packages/llmwiki-kg/ts/src/core/registry/case-rows.ts
 * @description The persistence plumbing two registry stores share: the case and transition column
 * lists, the row-to-value mappers, the tenant-scoped case read, and the two writes a state change is
 * made of — one statement for the case row, one append for the history record.
 *
 * ## Why this is its own module
 *
 * The case store opens and moves cases; the acceptance store decides one and reopens it when its
 * evidence has moved. Both write the SAME two rows through the SAME two statements, and a second
 * copy of "stamp `updated_at` with `clock_timestamp()`, then append the record with that instant" is
 * exactly the duplicate that drifts: one copy would keep the case's timestamp and its history record
 * in step and the other would not, and nothing would say which. So the statements live here once and
 * both stores call them.
 *
 * What is NOT here: the lifecycle matrix (that is `./lifecycle.js`), the key derivation (that is
 * `./case-key.js`), and the evidence derivation (that is `./evidence.js`). This module decides
 * nothing — it moves values in and out of Postgres.
 *
 * ## Why these are exported from the file and not from the package
 *
 * `./index.js` publishes the registry's surface and deliberately does not re-export this module: a
 * caller that could name {@link writeState} could move a case without recording why, which is the
 * one property S3 exists to keep. It is imported by the two stores and by nothing else.
 *
 * ## Why the timestamps are written here
 *
 * There is no trigger on these tables. The case's `updated_at` and the transition's `recorded_at`
 * are written explicitly and are the SAME value, so a case's timestamp and the history row that
 * explains it cannot disagree. `clock_timestamp()` rather than `now()`: `now()` is the TRANSACTION
 * timestamp, so two transitions inside one transaction would share an instant and the append-only
 * history would have no order to read back. Opening a case uses `now()`, because it writes the first
 * row of that case's history and there is nothing before it to be ordered against.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import type { SemanticClassification } from "../semantic/types.js";
import { bindTenant } from "../stack_resolver.js";
import { blankReasonRefusal, isCaseState } from "./lifecycle.js";
import type {
  CaseState,
  CaseTransition,
  ContradictionCase,
  RegistryRefusal,
  RegistryStack,
} from "./types.js";

/** The case columns every read and write returns, so one mapper covers all of them. */
export const CASE_COLUMNS = [
  "id",
  "stack_id",
  "contradiction_key",
  "state",
  "classification",
  "confidence",
  "claim_a_id",
  "claim_b_id",
  "detected_at",
  "updated_at",
].join(", ");

/** The transition columns every read and write returns. */
export const TRANSITION_COLUMNS = "id, case_id, from_state, to_state, reason, recorded_at";

/**
 * One `contradiction_cases` row as the driver hands it back, before mapping.
 *
 * An ALIAS rather than an interface: drizzle's `execute` constrains its row type to
 * `Record<string, unknown>`, and only aliases of object types get TypeScript's implicit index
 * signature. An interface here is the same shape and does not type-check.
 */
export type CaseRow = {
  readonly id: string;
  readonly stack_id: string;
  readonly contradiction_key: string;
  readonly state: string;
  readonly classification: string;
  readonly confidence: number;
  readonly claim_a_id: string;
  readonly claim_b_id: string;
  readonly detected_at: string;
  readonly updated_at: string;
};

/** One `contradiction_case_transitions` row as the driver hands it back, before mapping. */
export type TransitionRow = {
  readonly id: string;
  readonly case_id: string;
  readonly from_state: string | null;
  readonly to_state: string;
  readonly reason: string;
  readonly recorded_at: string;
};

/** What appending one transition record needs. */
export interface TransitionRecord {
  /** The case being recorded. */
  readonly caseId: string;
  /** The state the case left; `null` for the opening record. */
  readonly fromState: CaseState | null;
  /** The state the case entered. */
  readonly toState: CaseState;
  /** Why, as the caller stated it. */
  readonly reason: string;
  /** The instant the change is recorded at, which is also the case's `updated_at`. */
  readonly recordedAt: string;
}

/**
 * Map one stored case row.
 *
 * The classification is carried as the caller's own vocabulary rather than re-validated here: the
 * column holds what the store was told, and a second copy of the seven arms in this file is the
 * duplication that would drift from `core/semantic/types.ts`.
 *
 * @param row - The driver's row.
 * @returns The case as a reader sees it.
 */
export function asCase(row: CaseRow): ContradictionCase {
  if (!isCaseState(row.state)) {
    throw new Error(`contradiction_cases.state holds "${row.state}", which is not one of the six states`);
  }
  return {
    id: row.id,
    stackId: row.stack_id,
    contradictionKey: row.contradiction_key,
    state: row.state,
    classification: row.classification as SemanticClassification,
    confidence: Number(row.confidence),
    claimAId: row.claim_a_id,
    claimBId: row.claim_b_id,
    detectedAt: row.detected_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Map one stored transition row.
 *
 * A `null` `from_state` is the opening record, not a missing value.
 *
 * @param row - The driver's row.
 * @returns The record as a reader sees it.
 */
export function asTransition(row: TransitionRow): CaseTransition {
  if (!isCaseState(row.to_state) || (row.from_state !== null && !isCaseState(row.from_state))) {
    throw new Error(`contradiction_case_transitions holds a state outside the six: ${row.to_state}`);
  }
  return {
    id: row.id,
    caseId: row.case_id,
    fromState: row.from_state,
    toState: row.to_state,
    reason: row.reason,
    recordedAt: row.recorded_at,
  };
}

/**
 * The refusal for a case id this Stack does not hold.
 *
 * @param caseId - The id the caller named.
 * @returns The refusal, naming the id so the caller can see what it asked for.
 */
export function caseNotFound(caseId: string): RegistryRefusal {
  return {
    code: "case_not_found",
    caseId,
    message: `this Stack holds no contradiction case with id ${caseId}`,
  };
}

/**
 * The case `match` names in this Stack, or `undefined` when there is none.
 *
 * The Stack is part of the predicate, not only of the bound tenant: row-level security is the
 * boundary, and this is the second half of it, so a caller reading through a role that bypasses
 * row-level security still cannot see another Stack's case.
 *
 * @param tx - Transaction the read runs in.
 * @param stackId - The Stack the case must belong to.
 * @param match - The case's own id, or the key it is identified by.
 * @returns The stored case, or `undefined`.
 */
export async function readCase(
  tx: Database,
  stackId: string,
  match: { readonly id: string } | { readonly key: string },
): Promise<ContradictionCase | undefined> {
  const columns = sql.raw(CASE_COLUMNS);
  const rows =
    "id" in match
      ? await tx.execute<CaseRow>(sql`
          select ${columns} from contradiction_cases
          where stack_id = ${stackId} and id = ${match.id}
        `)
      : await tx.execute<CaseRow>(sql`
          select ${columns} from contradiction_cases
          where stack_id = ${stackId} and contradiction_key = ${match.key}
        `);
  const row = rows[0];
  return row === undefined ? undefined : asCase(row);
}

/** The case a write is about, or the refusal that stops the write before anything is stored. */
export type CaseWritePrologue =
  | { readonly ok: true; readonly case: ContradictionCase }
  | { readonly ok: false; readonly refusal: RegistryRefusal };

/**
 * The three checks every case write makes first: a reason that says something, this Stack's tenant,
 * and a case that exists here.
 *
 * The ORDER is the point and it is why this is one function rather than three calls per store. A
 * blank reason is refused before the tenant is bound and before the case is read, so the caller
 * reads their own mistake instead of a constraint violation from Postgres, and a refusal leaves the
 * case's state and its history exactly as they were. The tenant is bound before the read because
 * the read is row-level-secured, and the read carries the Stack in its predicate as well, so a role
 * that bypasses row-level security still cannot see another Stack's case.
 *
 * Both stores write cases and both need exactly this prologue; a copy in each is the drift this
 * module exists to prevent, and a copy that reversed two of the steps would still compile.
 *
 * @param tx - Transaction the write runs in, with this Stack's content only.
 * @param stack - The Stack the case must belong to.
 * @param caseId - The case the caller named.
 * @param reason - Why the write is happening; a blank one is refused here.
 * @returns The case to write against, or the refusal that stops the write.
 */
export async function beginCaseWrite(
  tx: Database,
  stack: RegistryStack,
  caseId: string,
  reason: string,
): Promise<CaseWritePrologue> {
  const blank = blankReasonRefusal(reason);
  if (blank !== undefined) return { ok: false, refusal: blank };
  await bindTenant(tx, stack.id, null);
  const current = await readCase(tx, stack.id, { id: caseId });
  if (current === undefined) return { ok: false, refusal: caseNotFound(caseId) };
  return { ok: true, case: current };
}

/**
 * Append one transition record. Append only: nothing here updates or removes a record.
 *
 * @param tx - Transaction the record is written in.
 * @param record - What happened and when.
 * @returns The stored record.
 */
export async function appendTransition(
  tx: Database,
  record: TransitionRecord,
): Promise<CaseTransition> {
  const rows = await tx.execute<TransitionRow>(sql`
    insert into contradiction_case_transitions
      (case_id, from_state, to_state, reason, recorded_at)
    values (${record.caseId}, ${record.fromState}, ${record.toState}, ${record.reason},
            ${record.recordedAt})
    returning ${sql.raw(TRANSITION_COLUMNS)}
  `);
  const row = rows[0];
  if (row === undefined) throw new Error("the transition insert returned no row");
  return asTransition(row);
}

/**
 * Move a case's state and stamp its `updated_at`, in one statement.
 *
 * @param tx - Transaction the move runs in.
 * @param stackId - The Stack the case belongs to.
 * @param caseId - The case to move.
 * @param to - The state the lifecycle already allowed.
 * @returns The case after the move.
 */
export async function writeState(
  tx: Database,
  stackId: string,
  caseId: string,
  to: CaseState,
): Promise<ContradictionCase> {
  const rows = await tx.execute<CaseRow>(sql`
    update contradiction_cases set state = ${to}, updated_at = clock_timestamp()
    where id = ${caseId} and stack_id = ${stackId}
    returning ${sql.raw(CASE_COLUMNS)}
  `);
  const row = rows[0];
  if (row === undefined) throw new Error(`the case ${caseId} left this Stack mid-transition`);
  return asCase(row);
}
