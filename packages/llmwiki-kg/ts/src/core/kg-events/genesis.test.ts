/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/genesis.test.ts
 * @description The PRODUCTION condition (S27): a Stack whose rows were written by hand, with no events,
 * aborts the next ingest by name — and stops aborting once the genesis backfill has declared what the
 * estate holds.
 *
 * ## Why this suite seeds raw SQL, which every other suite avoids
 *
 * Because that is the estate: every graph deployed before this feature was written by statements that
 * stated no fact. Every other case in this directory creates its data through the paths that emit, which
 * is exactly the class of defect a suite cannot see — the gate was green while the refusal in front of
 * that data was real. So the rows here are inserted with one `insert` and nothing else, and the sequence
 * measured is abort-then-succeed, in that order.
 *
 * ## What is asserted rather than printed
 *
 * 1. the abort, with the repair text asserted VERBATIM — an unactionable refusal is a second defect, so
 *    the message must name the document to re-ingest or the backfill to run;
 * 2. the genesis's report and the `occurredAt` of every event it appends (T0, one instant for the run);
 * 3. the ingest that failed now SUCCEEDS, and the row it writes carries the seeded endpoints' ids;
 * 4. `replayAgainstLive` reports `total=0` afterwards, which is the claim the genesis exists to make:
 *    the log covers the estate, so the estate is rebuildable.
 */
import { sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";

import { consolidateRelationshipRows, registerDocumentRow } from "../document-consolidation.js";
import type { SupportBearingNames } from "../graph-support.js";
import { backfillGenesis } from "./genesis.js";
import { replayAgainstLive } from "./replay-writer.js";
import { readKgLog } from "./shadow-diff.js";
import { edge, inTransaction, shadowFixtureContext } from "./shadow-emission-harness.js";
import { initialKgState } from "./state.js";
import { kgGraphProjector } from "./projector.js";

/** This process's database, its driver and the skip gate the database-backed cases share. */
const context = await shadowFixtureContext("The genesis suite needs a Postgres database.");
const { driver, skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/** The instant this suite records as T0: the estate was surveyed then, and the log says so. */
const T0 = new Date("2025-01-02T03:04:05.000Z");

/**
 * Seed the two endpoints the way a pre-log deployment wrote them: one `insert`, no events.
 *
 * @param stackId - The Stack to seed.
 * @returns Lower-cased name → the row id the ingest will have to reproduce.
 */
async function seedRows(tx: DatabaseHandle, stackId: string): Promise<Map<string, string>> {
  const rows = await tx.execute<{ readonly id: string; readonly name: string }>(sql`
    insert into ontology_entities (stack_id, name, type) values
      (${stackId}, 'Alpha', 'concept'),
      (${stackId}, 'Beta', 'concept')
    returning id, name`);
  return new Map(rows.map((row) => [row.name.toLowerCase(), row.id]));
}

/**
 * One document row plus the attribution a pre-log ingest would have recorded, when asked.
 *
 * @param tx - Transaction carrying the writes.
 * @param stackId - The Stack to write into.
 * @param attributed - Whether the document claims to support the two seeded rows.
 * @returns The document id, and the map the relationship pass needs.
 */
async function seedDocument(
  tx: DatabaseHandle,
  stackId: string,
  attributed: boolean,
): Promise<{ readonly documentId: string; readonly names: SupportBearingNames }> {
  const names = await seedRows(tx, stackId);
  const documentId = await registerDocumentRow(tx, {
    stackId,
    source: "kg-genesis/alpha.md",
    body: "the estate before the log",
    title: "alpha.md",
  });
  if (attributed) {
    await tx.execute(sql`
      insert into entity_source_documents (entity_id, document_id, stack_id) values
        (${names.get("alpha") ?? ""}, ${documentId}, ${stackId}),
        (${names.get("beta") ?? ""}, ${documentId}, ${stackId})`);
  }
  return { documentId, names: Object.assign(names, { documentId }) };
}

/** The event kinds one Stack's log states, in order, for a case that asserts WHICH facts a run appended. */
async function statedKinds(stackId: string): Promise<readonly string[]> {
  return (await readKgLog(context.url, stackId)).map((event) => event.payload.eventType);
}

/** The one edge this suite's ingest asserts. */
const RELATING = [edge("Alpha", "Beta", "RELATES_TO")];

/**
 * One relationship pass over the seeded endpoints, in its own transaction — the exact call the ingest
 * route makes, so what aborts is the shipped path and not a probe.
 *
 * @param stackId - The Stack to write into.
 * @param names - The entity pass's map, carrying the document.
 * @returns What the pass reported.
 */
async function ingest(stackId: string, names: SupportBearingNames): Promise<unknown> {
  return await inTransaction(context.url, (tx) =>
    consolidateRelationshipRows(tx, stackId, RELATING, names),
  );
}

/** The refusal this suite asserts verbatim: the endpoint by name, then the document to re-ingest. */
const DOCUMENT_REPAIR =
  'the edge endpoint "Alpha" is not declared by this log, so its row id cannot be resolved: ' +
  're-ingest the document that supports it ("alpha.md"), or run the genesis backfill for the ' +
  "Stack (backfillGenesis)";

/** The report a genesis over the two hand-written rows must produce. */
const SEEDED_REPORT = {
  t0: T0.toISOString(),
  declaredNodes: 2,
  declaredEdges: 0,
  attachments: 2,
  detachments: 0,
  retirements: 0,
  forgottenDocuments: 0,
  classifications: 0,
  unstatedCatalog: 0,
  coveredNodes: 0,
  coveredEdges: 0,
  unaddressed: 0,
};

/**
 * The AFTER half: the same failed call now writes the edge, on the SEEDED endpoints' addresses.
 *
 * @param stackId - The Stack the genesis covered.
 * @param names - The entity pass's map, carrying the document.
 */
async function expectIngested(stackId: string, names: SupportBearingNames): Promise<void> {
  await ingest(stackId, names);
  const rows = await inTransaction(context.url, (tx) =>
    tx.execute<{ readonly from: string; readonly to: string }>(sql`
      select from_entity_id as "from", to_entity_id as "to"
      from ontology_relationships where stack_id = ${stackId}`),
  );
  // The foreign keys are the SEEDED ids: the genesis stated the estate's addresses, it did not mint new
  // ones — which is the difference between covering a graph and rewriting it.
  expect(rows).toEqual([{ from: names.get("alpha"), to: names.get("beta") }]);
  // And the estate is REBUILDABLE: the log covers it, so the per-column replay is empty.
  const replay = await replayAgainstLive(context.url, [stackId]);
  expect([replay.total, replay.nodes, replay.edges]).toEqual([0, 2, 1]);
}

it.skipIf(skipped)(
  "an ingest ABORTS on rows the log never declared, and SUCCEEDS after the genesis backfill (S27)",
  async () => {
    const stackId = await driver.newStack();
    const { names } = await inTransaction(context.url, (tx) => seedDocument(tx, stackId, true));

    // BEFORE: the rows exist and no fact describes them, so the shipped path refuses — and the refusal
    // names the repair, which here is the document that supports the rows.
    await expect(ingest(stackId, names)).rejects.toThrow(DOCUMENT_REPAIR);

    // THE GENESIS: one declaration per existing row, dated at the recorded T0.
    const report = await inTransaction(context.url, (tx) => backfillGenesis(tx, stackId, T0));
    expect(report).toEqual(SEEDED_REPORT);

    // Every event the run appended is dated at T0: the genesis is IN the log, not only in the record.
    const log = await readKgLog(context.url, stackId);
    expect(log.length).toBe(4);
    expect(new Set(log.map((event) => event.occurredAt.toISOString()))).toEqual(
      new Set([T0.toISOString()]),
    );

    await expectIngested(stackId, names);
  },
);

it.skipIf(skipped)(
  "the genesis is IDEMPOTENT: a second run appends nothing and states the same T0 (S27)",
  async () => {
    const stackId = await driver.newStack();
    await inTransaction(context.url, (tx) => seedRows(tx, stackId));

    const first = await inTransaction(context.url, (tx) => backfillGenesis(tx, stackId, T0));
    const afterFirst = await readKgLog(context.url, stackId);
    expect(first.declaredNodes).toBe(2);
    expect(afterFirst.length).toBe(first.declaredNodes);

    // Coverage is read from the LOG, so the second run has nothing to state: no marker table, no second
    // source of truth, and therefore nothing that can drift out of step with the log.
    const second = await inTransaction(context.url, (tx) => backfillGenesis(tx, stackId, T0));
    expect(second.declaredNodes).toBe(0);
    expect(second.coveredNodes).toBe(2);
    expect((await readKgLog(context.url, stackId)).length).toBe(afterFirst.length);

    // The fold is not disturbed either: the same two nodes, the same ids.
    const folded = afterFirst.reduce(
      (state, event) => kgGraphProjector.apply(state, event),
      initialKgState(),
    );
    expect([...folded.nodes.keys()].sort()).toEqual(["alpha", "beta"]);
  },
);

it.skipIf(skipped)(
  "a row no document supports is refused as OUTSIDE COVERAGE, naming the backfill (S27)",
  async () => {
    const stackId = await driver.newStack();
    const { names } = await inTransaction(context.url, (tx) => seedDocument(tx, stackId, false));

    await expect(ingest(stackId, names)).rejects.toThrow(
      'the edge endpoint "Alpha" is not declared by this log, so its row id cannot be resolved: ' +
        "the row is outside this log's coverage and no document supports it: run the genesis " +
        "backfill for the Stack (backfillGenesis)",
    );

    // And the repair WORKS: the same call succeeds after it.
    await inTransaction(context.url, (tx) => backfillGenesis(tx, stackId, T0));
    await expect(ingest(stackId, names)).resolves.toBeDefined();
  },
);

it.skipIf(skipped)(
  "a CLOSED row is declared with its retirement, and a closed attribution with its detachment (S27)",
  async () => {
    const stackId = await driver.newStack();
    const { names, documentId } = await inTransaction(context.url, (tx) =>
      seedDocument(tx, stackId, true),
    );
    // The estate as a pre-log deployment could leave it: a retired node, one closed attribution, and a
    // document that left the Stack.
    await inTransaction(context.url, async (tx) => {
      await tx.execute(sql`
        update ontology_entities set retired_at = now() where stack_id = ${stackId} and name = 'Beta'`);
      await tx.execute(sql`
        update entity_source_documents set detached_at = now()
        where stack_id = ${stackId} and entity_id = ${names.get("beta") ?? ""}`);
      await tx.execute(sql`
        update stack_documents set forgotten_at = now() where id = ${documentId}`);
    });

    const report = await inTransaction(context.url, (tx) => backfillGenesis(tx, stackId, T0));
    expect(report.retirements).toBe(1);
    expect(report.detachments).toBe(1);
    expect(report.forgottenDocuments).toBe(1);

    const kinds = await statedKinds(stackId);
    expect(kinds.filter((kind) => kind === "NodeRetired")).toHaveLength(1);
    expect(kinds.filter((kind) => kind === "DocumentDetached")).toHaveLength(1);
    expect(kinds.filter((kind) => kind === "DocumentForgotten")).toHaveLength(1);

    // The rebuilt marks agree with the tables: that is what makes the closure replayable rather than
    // merely stored, and it is the half the boundary compares as `retired` / `detached` / `forgotten`.
    const replay = await replayAgainstLive(context.url, [stackId]);
    expect(replay.total).toBe(0);
  },
);

it.skipIf(skipped)(
  "genesis DECLARES the catalog family, so a rebuilt projection does not lose it invisibly (S31)",
  async () => {
    const stackId = await driver.newStack();
    const names = await inTransaction(context.url, (tx) => seedRows(tx, stackId));
    // The estate as a classifying deployment leaves it: a node decision and an edge decision, the edge
    // table's `compatibility` included. Written by one `update` and one `insert`, with no events.
    await inTransaction(context.url, async (tx) => {
      await tx.execute(sql`
        update ontology_entities set
          classification_state = 'classified', canonical_type = 'SERVICE',
          support_state = 'supported', jev_choice = 'SERVICE', jev_confidence = 0.9,
          jev_top_probability = 0.8, jev_model = 'jev-model-x', catalog_version = 'catalog-v9',
          classifier_version = 'classifier-v9'
        where stack_id = ${stackId} and name = 'Alpha'`);
      await tx.execute(sql`
        insert into ontology_relationships (
          stack_id, from_entity_id, to_entity_id, type,
          classification_state, canonical_type, compatibility, jev_choice, jev_confidence,
          jev_top_probability, jev_model, catalog_version, classifier_version
        ) values (
          ${stackId}, ${names.get("alpha") ?? ""}, ${names.get("beta") ?? ""}, 'RELATES_TO',
          'classified', 'USES', 'compatible', 'USES', 0.7, 0.6, 'jev-model-x', 'catalog-v9',
          'classifier-v9')`);
    });

    const report = await inTransaction(context.url, (tx) => backfillGenesis(tx, stackId, T0));
    expect(report.classifications).toBe(2);
    expect(report.unstatedCatalog).toBe(0);

    const kinds = await statedKinds(stackId);
    expect(kinds.filter((kind) => kind === "NodeClassificationRecorded")).toHaveLength(1);
    expect(kinds.filter((kind) => kind === "EdgeClassificationRecorded")).toHaveLength(1);

    // The claim the family's exclusion used to break: the rebuilt projection holds it, so the compared
    // surface (which includes the ten columns since S31) agrees with the rows.
    const replay = await replayAgainstLive(context.url, [stackId]);
    expect(replay.total).toBe(0);
    const nodes = replay.surfaces.find((surface) => surface.surface === "nodes");
    expect(nodes?.columns.filter((column) => column.column === "jev_model")).toEqual([
      { column: "jev_model", differs: 0 },
    ]);
  },
);
