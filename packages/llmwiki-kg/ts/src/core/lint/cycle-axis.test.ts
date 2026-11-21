/**
 * @file packages/llmwiki-kg/ts/src/core/lint/cycle-axis.test.ts
 * @description S5, A10's one record: a REFUSAL carrying the ontology's silence, with no DFS, no
 * query and no engine behind it.
 *
 * ## Why the whole shape is pinned and not only the reason
 *
 * A refusal is only honest while its figures are absent: a `count` of `0` under `measured` is
 * the false zero this axis exists to prevent, and a `population` a reader could divide by is the
 * same lie wearing a denominator. So the case below asserts the state, both figures, the empty
 * item list and the key set — every place a repair could turn a refusal into a result — beside
 * the reason, which is the record's whole content.
 *
 * ## Why the reason is compared twice
 *
 * The sentence is quoted verbatim here and compared with the exported constant: a module that
 * reworded it would pass one assertion and fail the other, which is the only way a test can hold
 * a string that no consumer can otherwise check.
 */
import { describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import { GRAPH_CYCLES_AXIS, NO_ACYCLIC_TYPE_REASON, measureGraphCycles } from "./cycle-axis.js";

/** The axis id A10 is served under, pinned VERBATIM. */
const PINNED_AXIS = "A10-graph-cycles";

/** The refusal, pinned VERBATIM: the ontology declares no acyclic relationship type. */
const PINNED_REASON =
  "the ontology declares no acyclic relationship type, so cycle validation is unavailable";

describe("A10 — no relationship type is declared acyclic, so the record refuses", () => {
  it("reports no-verificado under its own axis id, carrying the reason and no readable figure", async () => {
    const record = await withClient(freshDatabaseUrl(), async (client) =>
      measureGraphCycles(createDatabase(client), "no-stack-is-read"),
    );

    expect(record.axis).toBe(PINNED_AXIS);
    expect(record.axis).toBe(GRAPH_CYCLES_AXIS);
    expect(record.state).toBe("no-verificado");
    expect(record.count).toBe(0);
    expect(record.population).toBe(0);
    expect(record.items).toEqual([]);
    // A refusal names no population: there is nothing it was measured against.
    expect(record.populationLabel).toBeUndefined();
    expect(record.reason).toBe(PINNED_REASON);
    expect(record.reason).toBe(NO_ACYCLIC_TYPE_REASON);
    expect(Object.keys(record).sort()).toEqual(
      ["axis", "count", "items", "population", "reason", "state"].sort(),
    );
  });
});
