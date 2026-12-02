/**
 * @file packages/llmwiki-kg/ts/src/schema-relationship-polarity.test.ts
 * @description What the claim-force migration ALLOWS, once it is applied (S4, S8, S10).
 *
 * Four facts, all driven through the public SQL surface:
 *
 * - the two columns exist and a row may state no force at all;
 * - the closed vocabularies are enforced at the database, so a value no guard can key on cannot
 *   be stored;
 * - two assertions that differ ONLY in force are two rows, which is the whole point of O1 = A;
 * - a row that states no force still deduplicates against another row that states none, which is
 *   what `nulls not distinct` is for and what keeps a legacy re-ingest from doubling the graph.
 *
 * Every refusal also proves the counters did not move: a constraint that throws after a partial
 * write is a different bug from one that refuses the row.
 */
import { describe, expect, it } from "vitest";

import {
  freshDatabaseUrl,
  newStack,
  twoEntities,
} from "./schema-open-classification-harness.js";
import { withClient } from "./testing/per-run-database.js";
import type { Sql } from "postgres";

/** The columns a row may state, as the migration declares them. */
interface ForceColumn {
  readonly column_name: string;
  readonly is_nullable: string;
}

/** The six-column slot a writer now names, written twice for one identity. */
type UpsertSlot = { readonly stackId: string; readonly from: string; readonly to: string };

/** One upsert naming the target every writer uses, so the second call collides and updates. */
async function upsertEdge(client: Sql, slot: UpsertSlot, polarity: string | null): Promise<void> {
  const modality = polarity === null ? null : "required";
  await client`
    insert into ontology_relationships
      (stack_id, from_entity_id, to_entity_id, type, polarity, modality, confidence)
    values (${slot.stackId}, ${slot.from}, ${slot.to}, 'REQUIERE', ${polarity}, ${modality}, 0.7)
    on conflict (stack_id, from_entity_id, to_entity_id, type, polarity, modality)
    do update set confidence = 0.9`;
}

/** How many relationship rows the Stack holds, read after a refusal. */
async function rowCount(client: Sql, stackId: string): Promise<number> {
  const rows = await client<{ count: number }[]>`
    select count(*)::int as count from ontology_relationships where stack_id = ${stackId}`;
  return rows[0]?.count ?? -1;
}

describe("the claim-force columns", () => {
  it("exist on ontology_relationships and admit an absent force", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const columns = await client<ForceColumn[]>`
        select column_name, is_nullable from information_schema.columns
        where table_name = 'ontology_relationships'
          and column_name in ('polarity', 'modality')
        order by column_name`;
      expect(columns).toEqual([
        { column_name: "modality", is_nullable: "YES" },
        { column_name: "polarity", is_nullable: "YES" },
      ]);
    });
  });

  it("refuses a polarity outside the vocabulary and stores nothing", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await newStack(client, "polarity-vocabulary");
      const [from, to] = await twoEntities(client, stackId, ["Payments", "Redis"]);
      await expect(
        client`
          insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type, polarity)
          values (${stackId}, ${from}, ${to}, 'REQUIERE', 'affirmed')`,
      ).rejects.toThrow(/valid_relationship_polarity/);
      expect(await rowCount(client, stackId)).toBe(0);
    });
  });

  it("refuses a modality outside the vocabulary and stores nothing", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await newStack(client, "modality-vocabulary");
      const [from, to] = await twoEntities(client, stackId, ["Payments", "Redis"]);
      await expect(
        client`
          insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type, modality)
          values (${stackId}, ${from}, ${to}, 'REQUIERE', 'obligatory')`,
      ).rejects.toThrow(/valid_relationship_modality/);
      expect(await rowCount(client, stackId)).toBe(0);
    });
  });
});

describe("the uniqueness rules over the force (O1 = A)", () => {
  it("keeps an affirmation and its denial about the same object as two rows", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await newStack(client, "polarity-both-rows");
      const [from, to] = await twoEntities(client, stackId, ["Payments", "Redis"]);
      await client`
        insert into ontology_relationships
          (stack_id, from_entity_id, to_entity_id, type, polarity, modality)
        values
          (${stackId}, ${from}, ${to}, 'REQUIERE', 'positive', 'required'),
          (${stackId}, ${from}, ${to}, 'REQUIERE', 'negative', 'required')`;
      const rows = await client<{ polarity: string }[]>`
        select polarity from ontology_relationships
        where stack_id = ${stackId} order by polarity`;
      expect(rows.map((row) => row.polarity)).toEqual(["negative", "positive"]);
    });
  });
});

describe("the dedupe a legacy writer still relies on", () => {
  it("still folds two rows that state no force into one identity", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await newStack(client, "polarity-null-dedupe");
      const [from, to] = await twoEntities(client, stackId, ["Payments", "Redis"]);
      await client`
        insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
        values (${stackId}, ${from}, ${to}, 'REQUIERE')`;
      await expect(
        client`
          insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
          values (${stackId}, ${from}, ${to}, 'REQUIERE')`,
      ).rejects.toThrow(/duplicate key value/);
      expect(await rowCount(client, stackId)).toBe(1);
    });
  });

  it("resolves the six-column upsert target every writer now names", async () => {
    await withClient(freshDatabaseUrl(), async (client) => {
      const stackId = await newStack(client, "polarity-upsert-target");
      const [from, to] = await twoEntities(client, stackId, ["Payments", "Redis"]);
      for (const polarity of ["positive", "positive", null]) {
        await upsertEdge(client, { stackId, from, to }, polarity);
      }
      expect(await rowCount(client, stackId)).toBe(2);
      const stored = await client<{ confidence: number }[]>`
        select confidence from ontology_relationships
        where stack_id = ${stackId} and polarity = 'positive'`;
      // The second call collided and updated instead of inserting.
      expect(stored[0]?.confidence).toBeCloseTo(0.9);
    });
  });
});
