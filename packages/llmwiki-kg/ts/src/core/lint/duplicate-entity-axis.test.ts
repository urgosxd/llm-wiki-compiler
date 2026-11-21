/**
 * @file packages/llmwiki-kg/ts/src/core/lint/duplicate-entity-axis.test.ts
 * @description S7, A7's axis record: a REFUSAL, always, because an exact duplicate entity is
 * unrepresentable under the schema's unique identity constraint — so there is no rule, no
 * detector, and no query behind this record.
 *
 * ## Why a refusal and not a rule that happens to find nothing
 *
 * `A7` is the precedent the rest of this lint was written against: a check that cannot fire is a
 * false zero. The test therefore asserts the record's whole shape — `no-verificado`, both figures
 * fixed at `0`, no items — because a `0` under `measured` is exactly the claim this axis must
 * never make.
 *
 * ## Why the reason is compared with the shipped constant and not only quoted
 *
 * The reason is what the record is FOR, and it is served once, from `./axis-identity.ts`, under
 * the same axis id. Comparing it with the exported constant is the only assertion that fails if
 * this module invents a second wording, and it fails whether the divergence is one character or
 * one paragraph. No query is expected either: the refusal is knowledge about the schema, not a
 * result about the data, which is why these cases need no fixture at all.
 */
import { describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import {
  DUPLICATE_ENTITY_AXIS,
  DUPLICATE_ENTITY_REASON,
} from "./axis-identity.js";
import { measureDuplicateEntities } from "./duplicate-entity-axis.js";

/** The axis id A7 is served under, pinned VERBATIM. */
const PINNED_AXIS = "A7-duplicate-entity";

/**
 * The refusal, pinned VERBATIM.
 *
 * Written out rather than compared with itself: this sentence is the whole record — the figures
 * are fixed at `0` by the shared constructor and say nothing on their own — so the module and
 * this string must be edited as one act. It is ported here from the suite beside the module that
 * used to own the reason, which is deleted: without a literal, a reason that changed while being
 * copied into `./axis-identity.ts` would agree with itself and no consumer would notice.
 */
const PINNED_REASON =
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

describe("A7 — a duplicate entity is unrepresentable, so the record refuses", () => {
  it("reports no-verificado under the axis id the health report already serves", async () => {
    const record = await withClient(freshDatabaseUrl(), async (client) =>
      measureDuplicateEntities(createDatabase(client), "no-stack-is-read"),
    );

    expect(record.axis).toBe(PINNED_AXIS);
    expect(record.axis).toBe(DUPLICATE_ENTITY_AXIS);
    expect(record.state).toBe("no-verificado");
    expect(record.count).toBe(0);
    expect(record.population).toBe(0);
    expect(record.items).toEqual([]);
    expect(Object.keys(record).sort()).toEqual(
      ["axis", "count", "items", "population", "reason", "state"].sort(),
    );
  });

  it("carries the shipped reason verbatim, never a second wording of it", async () => {
    const record = await withClient(freshDatabaseUrl(), async (client) =>
      measureDuplicateEntities(createDatabase(client), "no-stack-is-read"),
    );

    expect(record.reason).toBe(PINNED_REASON);
    expect(record.reason).toBe(DUPLICATE_ENTITY_REASON);
    // The clauses a reader depends on, asserted one by one: a reworded reason that still matched
    // by value is exactly the change this pin exists to force someone to read.
    expect(record.reason).toContain(
      "an exact duplicate entity is unrepresentable under the unique identity constraint",
    );
    expect(record.reason).toContain("unique_identity_per_stack UNIQUE (stack_id, identity_key)");
    expect(record.reason).toContain("fill_identity_key");
    expect(record.reason).toContain("lower(btrim(name))");
    expect(record.reason).toContain("db/schema.sql:519-521");
    expect(record.reason).toContain("claim a search that could not have found anything");
  });
});
