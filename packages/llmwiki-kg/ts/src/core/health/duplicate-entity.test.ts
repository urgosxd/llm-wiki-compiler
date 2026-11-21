/**
 * @file packages/llmwiki-kg/ts/src/core/health/duplicate-entity.test.ts
 * @description A7, duplicate entity: the axis that REFUSES. Duplicate identity is not a
 * deferred check, it is an inexpressible one, and this suite pins the refusal so no later
 * edit can quietly turn it into a zero.
 *
 * ## Why the cases pin a refusal instead of a finding
 *
 * Every other maintenance axis is judged by what it counts. This one cannot be: the question
 * "which two entities in this Stack are the same thing" has no representable answer, because
 * `unique_identity_per_stack` plus the `fill_identity_key` trigger forbid the pair before any
 * reader could see it. A bisected pair of fixtures — one carrying the condition, one clean —
 * is therefore impossible to write, and pretending otherwise would mean building a check that
 * can never fire. What CAN be pinned is the record: its state, its figures, its reason and its
 * shape. Those are the four ways a refusal could silently degrade into a zero.
 *
 * ## Why the reason is pinned as a literal
 *
 * The reason is the entire content of this record — the figures are fixed at 0 by the shared
 * constructor and say nothing on their own. Comparing it with the module's own constant would
 * be comparing it with itself, so the sentence is written out here: editing the reason and
 * editing this string have to be the same act. The clauses that make it actionable are then
 * asserted one by one, because a reworded reason that still matches by value is exactly the
 * change this pin exists to force someone to read.
 *
 * ## Why the write pin is a fingerprint and not an absence of statements
 *
 * "It issues no query" is a claim about the source; a smuggled read that normalized a name, or
 * a future cache warmed on first call, would leave the source claim intact and still touch a
 * table. So the pin brackets the call with the same full-row digest the sibling suites use,
 * over the same six tables, with a populated Stack so the digests are of real rows.
 */
import { describe, expect, it } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import {
  createPopulatedStack,
  divergedTables,
  fingerprintStackTables,
} from "./health-harness.js";
import {
  DUPLICATE_ENTITY_AXIS,
  DUPLICATE_ENTITY_REASON,
  measureDuplicateEntities,
} from "./duplicate-entity.js";

/**
 * The refusal, pinned VERBATIM.
 *
 * Written out rather than compared with itself: this sentence is the whole record, so the
 * module and this string must be edited as one act, and the assertions below name the clauses
 * a reader depends on.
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

/** Run the axis over a Stack, the way the route will: one connection, one handle. */
async function measure(stackId: string): Promise<HealthAxisRecord> {
  return await withClient(freshDatabaseUrl(), async (client) =>
    measureDuplicateEntities(createDatabase(client), stackId),
  );
}

describe("A7 — duplicate entity: a refusal, never a zero", () => {
  it("reports no-verificado with no figures at all, even over a populated Stack", async () => {
    const stack = await createPopulatedStack("a7-refusal");

    const axis = await measure(stack.stackId);

    // Not `measured-empty`: there were rows to look at, and the refusal is about the QUESTION.
    expect(axis.state).toBe("no-verificado");
    // The fixed figures of a refusal, asserted rather than assumed: a reader must never be
    // able to mistake them for a count of zero duplicates found.
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(0);
    expect(axis.items).toEqual([]);
    expect(axis.populationLabel).toBeUndefined();
  });
});

describe("A7 — duplicate entity: the reason is the record", () => {
  it("states the constraint, the trigger, the homonym fix, and why a zero would lie", async () => {
    const stack = await createPopulatedStack("a7-reason");

    const axis = await measure(stack.stackId);

    expect(axis.reason).toBe(PINNED_REASON);
    expect(axis.reason).toBe(DUPLICATE_ENTITY_REASON);
    expect(axis.reason).toContain("unrepresentable under the unique identity constraint");
    expect(axis.reason).toContain("unique_identity_per_stack UNIQUE (stack_id, identity_key)");
    expect(axis.reason).toContain("fill_identity_key");
    expect(axis.reason).toContain("lower(btrim(name))");
    expect(axis.reason).toContain("db/schema.sql:519-521");
    expect(axis.reason).toContain("claim a search that could not have found anything");
  });
});

describe("A7 — duplicate entity: the record's shape carries no severity", () => {
  it("carries exactly the refused shape's keys, one module owns the id", async () => {
    const stack = await createPopulatedStack("a7-shape");

    const axis = await measure(stack.stackId);

    expect(axis.axis).toBe("A7-duplicate-entity");
    expect(axis.axis).toBe(DUPLICATE_ENTITY_AXIS);
    expect(Object.keys(axis).sort()).toEqual(
      ["axis", "count", "items", "population", "reason", "state"].sort(),
    );
  });
});

describe("A7 — measuring duplicates writes nothing", () => {
  it("leaves every graph table byte-identical around the measurement", async () => {
    const stack = await createPopulatedStack("a7-write-pin");

    const { before, axis, after } = await withClient(freshDatabaseUrl(), async (client) => {
      const before = await fingerprintStackTables(client, stack.stackId);
      const axis = await measureDuplicateEntities(createDatabase(client), stack.stackId);
      const after = await fingerprintStackTables(client, stack.stackId);
      return { before, axis, after };
    });

    // The fixture is populated, so the pin is not a statement about empty tables.
    expect(before.ontology_entities.rows).toBeGreaterThan(0);
    expect(axis.state).toBe("no-verificado");
    expect(divergedTables(before, after)).toEqual([]);
    expect(after).toEqual(before);
  });
});
