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
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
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

/** Insert one entity per name, in order, and store one edge from the first to the second. */
async function threeEntities(client: Sql, stackId: string): Promise<readonly KgFinding[]> {
  const names = ["Billing Service", "Payment Gateway", "Ledger"];
  const ids: string[] = [];
  for (const name of names) {
    const rows = await client<{ id: string }[]>`
      insert into ontology_entities (stack_id, name, type)
      values (${stackId}, ${name}, 'SYSTEM') returning id`;
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`entity insert lost ${name}`);
    ids.push(id);
  }
  const [from, to] = ids;
  if (from === undefined || to === undefined) throw new Error("fixture lost an endpoint");
  await client`
    insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
    values (${stackId}, ${from}, ${to}, 'links-0')`;
  return await detectOrphanEntities(createDatabase(client), stackId);
}

describe("A5 — measured over the findings its detector produced", () => {
  it("counts only the findings it was GIVEN, over the entity rows it reads for itself", async () => {
    const { real, none } = await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await newStack(client, "a5-lint-axis-derived");
      const findings = await threeEntities(client, stackId);
      const db = createDatabase(client);
      return {
        real: await measureOrphanEntities(db, stackId, findings),
        none: await measureOrphanEntities(db, stackId, []),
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
    const record = await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await newStack(client, "a5-lint-axis-identity");
      const findings = await threeEntities(client, stackId);
      return await measureOrphanEntities(createDatabase(client), stackId, findings);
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
    expect(Object.keys(record).sort()).toEqual(
      ["axis", "count", "items", "population", "populationLabel", "state"].sort(),
    );
  });
});

describe("A5 — a Stack with no entity row is measured, never refused", () => {
  it("measures nothing as a measurement of nothing, and carries no reason", async () => {
    const record = await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await newStack(client, "a5-lint-axis-empty");
      return await measureOrphanEntities(createDatabase(client), stackId, []);
    });

    expect(record).toBeDefined();
    expect(record.state).toBe("measured-empty");
    expect(record.count).toBe(0);
    expect(record.population).toBe(0);
    expect(record.items).toEqual([]);
    expect(record.reason).toBeUndefined();
  });
});
