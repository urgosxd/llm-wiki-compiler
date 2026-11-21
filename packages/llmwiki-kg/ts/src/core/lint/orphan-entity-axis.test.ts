/**
 * @file packages/llmwiki-kg/ts/src/core/lint/orphan-entity-axis.test.ts
 * @description S7, A5's axis record: the orphans `detectOrphanEntities` found, counted beside
 * every entity row of the Stack they were measured over — a measurement OVER the detector's
 * findings, never a second query of its own.
 *
 * ## Why the axis identity is pinned twice
 *
 * The health report already serves this record under `A5-orphan-entity` with a population label
 * naming entities, and re-pointing it at this measurement must not change either. So both are
 * compared with the constants owned by `./axis-identity.ts` and with a literal written here: a
 * module that retyped the string would pass one assertion and fail the other.
 *
 * ## Why the empty-findings case is the one-detector pin
 *
 * The sharpest proof that the count derives from the findings and not from a re-query is to hand
 * the measurement NO findings over a Stack that really does hold an orphan: the count must be
 * `0` while the population stays the real row count. A measurement that quietly re-queried would
 * report `1` here and would be a second detector wearing a measurement's shape.
 *
 * ## Why the empty Stack is measured and not refused
 *
 * `measuredAxis` derives `measured-empty` from `population === 0`: a Stack with no entity row was
 * measured and found nothing, which is a real result. Refusing it would tell an operator the axis
 * was never measured when it was.
 */
import { describe, expect, it } from "vitest";

import {
  type KgAxisFixture,
  expectMeasuredEmpty,
  expectMeasuredShape,
  withKgAxisFixture,
} from "../../testing/kg-axis-suite.js";
import {
  ORPHAN_ENTITY_AXIS,
  ORPHAN_ENTITY_POPULATION_LABEL,
} from "./axis-identity.js";
import type { KgFinding } from "./findings.js";
import { detectOrphanEntities } from "./orphan-entity.js";
import { measureOrphanEntities } from "./orphan-entity-axis.js";

/** The axis id the shipped health report serves today, pinned VERBATIM. */
const PINNED_AXIS = "A5-orphan-entity";

/** The denominator sentence the shipped health report serves today, pinned VERBATIM. */
const PINNED_POPULATION_LABEL =
  "ontology entities in this Stack, every verdict class, counted once each and checked for a " +
  "relationship row on either side";

/** Store the three entities and one edge from the first to the second, then detect the orphans. */
async function threeEntities(fixture: KgAxisFixture): Promise<readonly KgFinding[]> {
  const names = ["Billing Service", "Payment Gateway", "Ledger"];
  const ids = await fixture.entities(names.map((name) => ({ name })));
  await fixture.relationships(ids, [["links-0", 0, 1]]);
  return await detectOrphanEntities(fixture.db, fixture.stackId);
}

describe("A5 — measured over the findings its detector produced", () => {
  it("counts only the findings it was GIVEN, over the entity rows it reads for itself", async () => {
    const { real, none } = await withKgAxisFixture("a5-lint-axis-derived", async (fixture) => {
      const findings = await threeEntities(fixture);
      return {
        real: await measureOrphanEntities(fixture.db, fixture.stackId, findings),
        none: await measureOrphanEntities(fixture.db, fixture.stackId, []),
      };
    });

    // The Stack really holds one orphan, so the denominator is 3 in both records.
    expect(real.count).toBe(1);
    expect(real.population).toBe(3);
    // Handed no findings, the count is 0 and the population is untouched: the count is the
    // findings', never a re-query's.
    expect(none.count).toBe(0);
    expect(none.population).toBe(3);
  });

  it("serves the record under the axis id and population label the health report serves today", async () => {
    const record = await withKgAxisFixture("a5-lint-axis-identity", async (fixture) => {
      const findings = await threeEntities(fixture);
      return await measureOrphanEntities(fixture.db, fixture.stackId, findings);
    });

    expect(record.axis).toBe(PINNED_AXIS);
    expect(record.axis).toBe(ORPHAN_ENTITY_AXIS);
    expect(record.state).toBe("measured");
    expect(record.count).toBe(1);
    expect(record.population).toBe(3);
    expect(record.populationLabel).toBe(PINNED_POPULATION_LABEL);
    expect(record.populationLabel).toBe(ORPHAN_ENTITY_POPULATION_LABEL);
    expect(record.items).toEqual([
      { id: "Ledger", detail: 'entity "Ledger" has no relationship in this index' },
    ]);
    expectMeasuredShape(record);
  });
});

describe("A5 — a Stack with no entity row is measured, never refused", () => {
  it("measures nothing as a measurement of nothing, and carries no reason", async () => {
    const record = await withKgAxisFixture("a5-lint-axis-empty", async (fixture) =>
      await measureOrphanEntities(fixture.db, fixture.stackId, []),
    );

    expect(record).toBeDefined();
    expectMeasuredEmpty(record);
    expect(record.reason).toBeUndefined();
  });
});
