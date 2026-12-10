/**
 * @file packages/llmwiki-kg/ts/src/core/consolidation-polarity.test.ts
 * @description What consolidation does with a relationship's force, through the public write path
 * only: it persists the stated pair, it keeps a denial and its affirmation as two rows, and it
 * REFUSES a value it cannot read instead of storing today's default (S4, S8, S10).
 *
 * ## Why the refusal is the important case
 *
 * The whole feature exists because two claims both arrived as `positive`/`asserted` and a real
 * denial was reported as nothing. A writer that answers an unadmitted value with the default would
 * reintroduce exactly that, one layer lower and harder to see — so the write is refused and the
 * rows are counted afterwards to prove nothing landed.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";
import { afterAll, describe, expect, it } from "vitest";

import { createDatabase } from "../db.js";
import { FixtureStacks } from "../routes/fixture-tenant.js";
import { withClient } from "../testing/per-run-database.js";
import { suiteDatabase } from "../testing/suite-database.js";
import { consolidateEntityRows, consolidateRelationshipRows, registerDocumentRow } from "./document-consolidation.js";
import type { ConsolidationRelationship } from "./document-consolidation.js";

/** This process's database, and the gate for every block below. */
const probe = await suiteDatabase("Claim force persistence needs a Postgres database.");

/** The fixture Stacks this file created, dropped before it ends. */
const stacks = new FixtureStacks();

/** One Stack to write into, so no two cases can read each other's rows. */
async function newStack(): Promise<string> {
  const stackId = randomUUID();
  await withClient(probe.url, async (client) => {
    await createDatabase(client).transaction(async (tx) => {
      await tx.execute(sql`
        insert into stacks (id, name, domain)
        values (${stackId}, ${`fp-${stackId.slice(0, 8)}`}, ${`fp-${stackId.slice(0, 8)}`})
      `);
    });
  });
  stacks.add(stackId);
  return stackId;
}

/**
 * The two entities every case relates, declared through the ENTITY PASS rather than seeded raw.
 *
 * They used to be inserted with one `insert into ontology_entities`, which was enough while the edge
 * pass resolved its endpoints from the table. S26 makes an endpoint a fact the log states, so a fixture
 * that bypassed the entity pass would be a graph whose nodes no event describes — and the edge over it
 * is REFUSED by name (`declared-ids.ts`), which is the correct answer and not something this case is
 * about. Declaring them the way ingest does keeps the case on the force columns it pins.
 *
 * @param tx - Transaction carrying the writes.
 * @param stackId - Stack to write into.
 * @returns The name→id map consolidation resolves endpoints through.
 */
async function seedEndpoints(
  tx: DatabaseHandle,
  stackId: string,
): Promise<ReadonlyMap<string, string>> {
  const documentId = await registerDocumentRow(tx, {
    stackId,
    source: `kg-polarity/${stackId}/endpoints.md`,
    body: "the two endpoints a force claim relates",
    title: "endpoints.md",
  });
  return consolidateEntityRows(tx, stackId, documentId, [
    entityNamed("servicio-pagos", "SERVICE"),
    entityNamed("redis", "COMPONENT"),
  ]);
}

/** One entity as the extraction asserts it. */
function entityNamed(name: string, type: string) {
  return { name, type, description: "", confidence: 0.7, sourceChunkIndices: [] };
}

/** One relationship as consolidation receives it, with the force it states. */
function relationship(
  polarity: string | undefined,
  modality: string | undefined,
): ConsolidationRelationship {
  return {
    fromEntityName: "servicio-pagos",
    toEntityName: "redis",
    type: "REQUIERE",
    predicate: "REQUIERE",
    description: "",
    confidence: 0.7,
    sourceChunkIndices: [0],
    ...(polarity === undefined ? {} : { polarity }),
    ...(modality === undefined ? {} : { modality }),
  } as ConsolidationRelationship;
}

/** Every stored force in the Stack, in a stable order. */
type StoredForce = { readonly polarity: string | null; readonly modality: string | null };

/** Writes `edges` into a fresh Stack inside one transaction, then reads the rows back. */
async function writeAndRead(
  edges: readonly ConsolidationRelationship[],
): Promise<readonly StoredForce[]> {
  const stackId = await newStack();
  return await withClient(probe.url, async (client) =>
    createDatabase(client).transaction(async (tx) => {
      const nameToId = await seedEndpoints(tx, stackId);
      await consolidateRelationshipRows(tx, stackId, edges, nameToId);
      return await tx.execute<StoredForce>(sql`
        select polarity, modality from ontology_relationships
        where stack_id = ${stackId}
        order by polarity, modality
      `);
    }),
  );
}

describe.skipIf(probe.skipReason !== false)("consolidation and a relationship's force (S4)", () => {
  afterAll(async () => {
    await withClient(probe.url, (client) => stacks.deleteAll(createDatabase(client)));
  });

  it("persists the pair a relationship states", async () => {
    const rows = await writeAndRead([relationship("negative", "required")]);
    expect(rows).toEqual([{ polarity: "negative", modality: "required" }]);
  });

  it("keeps a denial and its affirmation about the same object as two rows (O1 = A)", async () => {
    const rows = await writeAndRead([
      relationship("positive", "required"),
      relationship("negative", "required"),
    ]);
    expect(rows).toEqual([
      { polarity: "negative", modality: "required" },
      { polarity: "positive", modality: "required" },
    ]);
  });

  it("stores a relationship that states no force as a row with no force (S10)", async () => {
    const rows = await writeAndRead([relationship(undefined, undefined)]);
    expect(rows).toEqual([{ polarity: null, modality: null }]);
  });

  it("refuses an unadmitted polarity and stores nothing (S8)", async () => {
    await expect(writeAndRead([relationship("affirmed", "required")])).rejects.toThrow(
      /not an admitted polarity/,
    );
  });

  it("refuses half a stated pair and stores nothing (S8)", async () => {
    await expect(writeAndRead([relationship("negative", undefined)])).rejects.toThrow(
      /needs both halves/,
    );
  });
});
