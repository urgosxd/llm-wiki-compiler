/**
 * @file packages/llmwiki-kg/ts/src/core/health/duplicate-entity.ts
 * @description Axis A7 of the graph health report: is any two entities of one Stack the same
 * thing? The answer is `no-verificado`, always, because the schema cannot represent the
 * condition this axis would count.
 *
 * ## Why this is a refusal and not a deferred feature
 *
 * Deferral would say "not built yet", and that is the wrong claim: there is nothing to build.
 * The check's question is "which two entities are the same thing", and a duplicate of that kind
 * is INEXPRESSIBLE in this schema rather than absent from the data — so no query, now or later,
 * could answer it. `unique_identity_per_stack UNIQUE (stack_id, identity_key)`
 * (`db/schema.sql:524-525`) forbids two rows with the same identity key in one Stack, and the
 * `fill_identity_key` trigger (`db/schema.sql:572-574`) sets a missing key to
 * `lower(btrim(name))` (`db/schema.sql:550-559`). Two entities whose names differ only by case
 * or surrounding whitespace therefore cannot both exist: PostgreSQL refuses the second row
 * before any reader could see a pair to count.
 *
 * ## The one representable duplicate, and why counting it is the false finding
 *
 * Two rows CAN share a folded name while carrying distinct identity keys — `jordan#ctx:legal`
 * and `jordan#ctx:sports` — and `db/schema.sql:519-521` records exactly that as the deliberate
 * FIX for a defect: `unique (stack_id, name)` merged homonyms, so the identity key replaced it.
 * A check that counted those would report a design decision as a defect, and would still never
 * report the exact duplication it names. There is no third case: the constraint plus the
 * trigger exhaust what `identity_key` can be.
 *
 * ## Why the figures are a `0` nobody may read as a measurement
 *
 * The ruling that landed on this axis is one sentence long, and it is why the record exists at
 * all: a check that cannot fire is a false zero. A `0` from a search that could not have found
 * anything is indistinguishable, to a consumer, from a `0` from a serious search over a clean
 * graph — and the second one is the thing worth reporting. So the record states that it did not
 * measure, and its reason says so in words, which is the only representation the shared shape
 * offers: there is no severity field and no fourth state (S6).
 *
 * ## Why the function accepts a handle it never reads
 *
 * Uniformity, exactly as A2 does it: every axis is `(tx, stackId)`, and the route that calls
 * them all should not need a special case for this one. The parameters are named with a leading
 * underscore to make the deliberate non-use explicit — reading them would mean answering a
 * question the constraint already closed.
 *
 * Read-only, deterministic, no model call (S1): it issues no statement at all, and no fold, no
 * normalization and no severity travels with it.
 */
import { refusedAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";

/** This axis's id in the report. One module per axis, so the id has exactly one home. */
export const DUPLICATE_ENTITY_AXIS = "A7-duplicate-entity";

/**
 * Why duplicate identity cannot be counted — the constraint and the trigger, named, then the
 * false zero this refusal exists to prevent.
 *
 * The first clause is the ruling's own words, because the ruling is what changed this axis from
 * a deferred check into a refused record: duplication here is unrepresentable, not unbuilt. It
 * quotes the constraint AND the trigger rather than describing them, so a reader can check the
 * claim without trusting this comment, and it names `db/schema.sql:519-521` for the homonym case
 * so the one representable duplicate is not left looking like an oversight. It ends on the
 * consequence, because a refusal whose reason stops at "impossible" still leaves a consumer free
 * to read the carried `0` as a clean result.
 */
export const DUPLICATE_ENTITY_REASON =
  "an exact duplicate entity is unrepresentable under the unique identity constraint, so no " +
  "query over stored rows can find one. The constraint is `unique_identity_per_stack UNIQUE " +
  "(stack_id, identity_key)` (db/schema.sql:524-525), and the `fill_identity_key` trigger " +
  "(db/schema.sql:572-574) sets that key to `lower(btrim(name))` whenever a writer leaves it " +
  "empty (db/schema.sql:550-559), so two entities whose names differ only by case or " +
  "surrounding whitespace cannot both exist in one Stack: the second row is refused by " +
  "PostgreSQL before any reader could count the pair. The only duplicate this schema CAN " +
  "represent is a disambiguated homonym — two rows sharing a folded name while carrying " +
  "distinct identity keys — and db/schema.sql:519-521 records that as the deliberate fix " +
  "rather than a defect, because `unique (stack_id, name)` merged homonyms and the identity " +
  "key replaced it. Counting those would report a design decision as a defect and would " +
  "still never report the exact duplication this check names. A count of zero here would " +
  "claim a search that could not have found anything.";

/**
 * Measure A7 over one Stack: always a refusal, never a zero.
 *
 * There is no branch for "no duplicates" and none for "duplicates found", because neither would
 * be an answer to the question asked: the population this axis would divide by does not exist.
 * Count and population are fixed at 0 by {@link refusedAxis}, so no caller can render this axis
 * as a clean result.
 *
 * @param _tx - Deliberately unread: no query against this schema can answer the question.
 * @param _stackId - Deliberately unread, for the same reason.
 * @returns The record in `no-verificado`, carrying the reason the condition is inexpressible.
 */
export function measureDuplicateEntities(_tx: Database, _stackId: string): HealthAxisRecord {
  return refusedAxis({ axis: DUPLICATE_ENTITY_AXIS, reason: DUPLICATE_ENTITY_REASON });
}
