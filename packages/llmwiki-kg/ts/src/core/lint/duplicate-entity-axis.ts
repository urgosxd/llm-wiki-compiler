/**
 * @file packages/llmwiki-kg/ts/src/core/lint/duplicate-entity-axis.ts
 * @description A7's axis record: a refusal, always, because an exact duplicate entity is
 * INEXPRESSIBLE under the schema's unique identity constraint rather than absent from the data —
 * so there is no rule, no detector and no query behind this record.
 *
 * ## Why a refusal is the product, and why nothing is detected here
 *
 * `unique_identity_per_stack UNIQUE (stack_id, identity_key)` (`db/schema.sql:524-525`) plus the
 * `fill_identity_key` trigger (`db/schema.sql:572-574`) make two rows with the same folded name
 * impossible in one Stack: PostgreSQL refuses the second row before any reader could see a pair
 * to count. A rule over stored rows therefore could never fire, and a check that cannot fire is a
 * false zero — indistinguishable, to a consumer, from a serious search that found nothing. So A7
 * ships as the refusal the health report already ships, with no findings and no rule: a detector
 * whose only possible output is the empty list is not a detector.
 *
 * ## Why both strings are imported and not retyped
 *
 * The record is already served under `A7-duplicate-entity` with a reason that quotes the
 * constraint, the trigger and the one representable duplicate. Re-pointing that record at this
 * lint must not restate the reasoning in a second wording — a one-character divergence would make
 * one report state two different reasons for one refusal — so the axis id and the reason are
 * IMPORTED from the module that owns them (`./axis-identity.ts`).
 *
 * ## Why the function accepts a handle it never reads
 *
 * Uniformity: every axis in this package is `(tx, stackId)`, and the caller that measures them all
 * should not need a special case for this one. The parameters carry a leading underscore to make
 * the deliberate non-use explicit — reading them would mean answering a question the constraint
 * already closed.
 *
 * Read-only and deterministic (S1): it issues no statement at all.
 */
import { refusedAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";
import { DUPLICATE_ENTITY_AXIS, DUPLICATE_ENTITY_REASON } from "./axis-identity.js";

/**
 * Measure A7 over one Stack: always a refusal, never a zero.
 *
 * There is no branch for "no duplicates" and none for "duplicates found", because neither would
 * be an answer to the question asked: the pair this axis would count cannot be stored. Count and
 * population are fixed at `0` by {@link refusedAxis}, so no caller can render this axis as a
 * clean result — the reason is the whole product.
 *
 * @param _tx - Deliberately unread: no query against this schema can answer the question.
 * @param _stackId - Deliberately unread, for the same reason.
 * @returns The record in `no-verificado`, under the axis id the health report already serves,
 *   carrying the shipped reason the condition is inexpressible.
 */
export function measureDuplicateEntities(_tx: Database, _stackId: string): HealthAxisRecord {
  return refusedAxis({ axis: DUPLICATE_ENTITY_AXIS, reason: DUPLICATE_ENTITY_REASON });
}
