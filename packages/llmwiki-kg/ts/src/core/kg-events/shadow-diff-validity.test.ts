/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/shadow-diff-validity.test.ts
 * @description S22's boundary: the diffs that report whether a CLOSED row is closed, and the "with and
 * without" numbers that say what widening the surface changed.
 *
 * ## Why the case this file is named for is a MUTATION of the live tables
 *
 * The criterion is "the log rebuilds the tables", so the only way to observe that the boundary can
 * FAIL on a validity column is to make the tables disagree with the log about exactly that column and
 * read the answer. `retired_at = null` on a node the log retired states the disagreement at its
 * smallest: one row, one column, nothing else moved. A case asserting only `empty=true` would be
 * equally satisfied by a comparator that never looked at the column — which is the defect (L28 item 1)
 * this slice exists to close, so the RED is the number the mutation produces.
 *
 * ## Why the mutation reports BOTH scopes in the same case
 *
 * `narrow` is B2's surface as it stood before S22 and `diff` is the widened one, so a case that reds
 * the widened surface while the narrow one stays `0/0` is the whole finding as one measurement: the
 * column was invisible, and it no longer is. Asserting the narrow zeros is what stops a later reader
 * from wondering whether the mutation simply moved something else.
 *
 * **The one column B2's surface was never fully blind to, said plainly.** `detached_at` was already a
 * ROW FILTER there (`detached_at is null`), so mutating it moves a row in or out of B2's relation and
 * B2 reds too — the new column is what says WHICH side of the closure the two disagree about. That is
 * why the attribution cases assert the mark in the quoted sample and not only the count.
 *
 * ## Why the tables are mutated directly instead of through a writer
 *
 * There is no production statement that sets a validity mark to the WRONG value; the defect class is a
 * writer that fails to set it. Forging the disagreement in a fixture Stack is therefore the only
 * honest staging, and every case runs on its own Stack (`driver.newStack()`) so nothing is repaired or
 * inherited between cases. No production file is touched by the mutation.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import { suiteDatabase } from "../../testing/suite-database.js";
import { consolidateBackfeedProposal } from "../consolidation.js";
import { forgetDocumentRows } from "../document-consolidation.js";
import { detachDocumentAttributions } from "./attribution-detach.js";
import { documentSourceOf, inTransaction, node, shadowDriver } from "./shadow-emission-harness.js";
import type { DocumentWrite } from "./shadow-emission-harness.js";
import { DOOMED, ORIGIN, measuredCorpus } from "./writer-corpus-harness.js";
import { measureAndDescribe, readKgLog } from "./shadow-diff.js";
import type { ShadowDiff, ShadowMeasurement, SurfaceDiff } from "./shadow-diff.js";

/** This process's database, and the gate every case below shares. */
const probe = await suiteDatabase("The widened shadow-diff suite needs a Postgres database.");

/** The observer for this process's database, and the fixtures it owns. */
const driver = shadowDriver(probe.url);

/** `true` when there is no database to observe, which is a declared skip and never a pass. */
const skipped = probe.skipReason !== false;

afterAll(async () => {
  if (!skipped) await driver.dropFixtureStacks();
});

/** The empty side of a comparison: nothing differs, and nothing is quoted. */
const NO_DIFFERENCE: SurfaceDiff = { logNotInTable: { count: 0, sample: [] }, tableNotInLog: { count: 0, sample: [] } };

/** All four surfaces agree in both directions, spelled once so a mismatch prints the difference. */
const ALL_EMPTY = {
  nodes: NO_DIFFERENCE,
  edges: NO_DIFFERENCE,
  entityAttribution: NO_DIFFERENCE,
  edgeAttribution: NO_DIFFERENCE,
};

/** Both scopes agree in both directions, which is the state before any mutation. */
function expectBothEmpty(measured: ShadowMeasurement): [ShadowDiff, ShadowDiff] {
  expect(measured.diff).toEqual(ALL_EMPTY);
  expect(measured.narrow).toEqual(ALL_EMPTY);
  return [measured.diff, measured.narrow];
}

/**
 * The DOCUMENT's mark alone on the corpus: the entity surface differs 2/2, the narrow scope is blind.
 *
 * The two cases that stage a forgotten document (one re-opened, one never forgotten) assert the same
 * pair, so a copy in each is a copy that can drift from the surface it describes.
 *
 * @param measured - What the measurement observed.
 */
function expectDocumentMarkDiffers(measured: ShadowMeasurement): void {
  expect(measured.narrow).toEqual(ALL_EMPTY);
  expect(measured.diff.entityAttribution).toEqual({
    logNotInTable: { count: 2, sample: expect.any(Array) },
    tableNotInLog: { count: 2, sample: expect.any(Array) },
  });
}

/** Run one statement against the suite's database, so a case can make the tables lie. */
function forge(url: string, statement: SQL): Promise<void> {
  return inTransaction(url, async (tx) => {
    await tx.execute(statement);
  });
}

/** Clear one node's validity mark, so the tables say OPEN where the log says closed. */
function reopenNode(url: string, stackId: string, identityKey: string): Promise<void> {
  return forge(
    url,
    sql`update ontology_entities set retired_at = null
      where stack_id = ${stackId} and identity_key = ${identityKey}`,
  );
}

/** Clear one edge slot's validity mark, addressed by the two endpoints' identities. */
function reopenEdge(url: string, stackId: string, from: string, to: string): Promise<void> {
  return forge(
    url,
    sql`update ontology_relationships edge set retired_at = null
      from ontology_entities source_entity, ontology_entities target_entity
      where edge.stack_id = ${stackId}
        and source_entity.id = edge.from_entity_id and target_entity.id = edge.to_entity_id
        and source_entity.identity_key = ${from} and target_entity.identity_key = ${to}`,
  );
}

/** Clear one node attribution's closure mark, addressed by the source it came from. */
function reopenAttribution(url: string, stackId: string, identityKey: string, source: string): Promise<void> {
  return forge(
    url,
    sql`update entity_source_documents attribution set detached_at = null
      from ontology_entities entity, stack_documents document
      where attribution.entity_id = entity.id and attribution.document_id = document.id
        and entity.stack_id = ${stackId} and entity.identity_key = ${identityKey}
        and document.storage_path = ${source}`,
  );
}

/** Close one attribution the log never closed: the other direction of the same column. */
function closeAttribution(url: string, stackId: string, identityKey: string, source: string): Promise<void> {
  return forge(
    url,
    sql`update entity_source_documents attribution set detached_at = now()
      from ontology_entities entity, stack_documents document
      where attribution.entity_id = entity.id and attribution.document_id = document.id
        and entity.stack_id = ${stackId} and entity.identity_key = ${identityKey}
        and document.storage_path = ${source}`,
  );
}

/**
 * MOVE one node's retirement instant by a second, keeping the mark SET.
 *
 * This is the mutation `S35d` asks for and the boolean could not see: `retired_at` is still NOT NULL, so
 * `(retired_at is not null)` answers `true` on both sides and the two closures collapse into one. Only a
 * comparison BY VALUE separates two retirements at different instants.
 */
function shiftNodeRetirement(url: string, stackId: string, identityKey: string): Promise<void> {
  return forge(
    url,
    sql`update ontology_entities set retired_at = retired_at + interval '1 second'
      where stack_id = ${stackId} and identity_key = ${identityKey} and retired_at is not null`,
  );
}

/** MOVE one attribution's closure instant by a second, keeping it closed (S35d, the attribution half). */
function shiftAttributionClosure(
  url: string,
  stackId: string,
  identityKey: string,
  source: string,
): Promise<void> {
  return forge(
    url,
    sql`update entity_source_documents attribution
      set detached_at = detached_at + interval '1 second'
      from ontology_entities entity, stack_documents document
      where attribution.entity_id = entity.id and attribution.document_id = document.id
        and entity.stack_id = ${stackId} and entity.identity_key = ${identityKey}
        and document.storage_path = ${source} and attribution.detached_at is not null`,
  );
}

/**
 * The RED of the value comparison: both directions carry a SET instant of the same column, one second
 * apart (S35d). A boolean compared `true` against `true` here, which is the whole reason the widening.
 *
 * @param diff - The surface that moved.
 * @param column - The instant column that moved.
 */
function expectInstantMoved(diff: SurfaceDiff, column: string): void {
  expect(diff.logNotInTable.sample[0]).toMatch(new RegExp(`${column}="20`));
  expect(diff.tableNotInLog.sample[0]).toMatch(new RegExp(`${column}="20`));
  const stated = cellOf(diff.logNotInTable.sample[0] ?? "", column);
  const stored = cellOf(diff.tableNotInLog.sample[0] ?? "", column);
  expect(stated).not.toBe(stored);
  expect(Date.parse(stored) - Date.parse(stated)).toBe(1000);
}

/**
 * Every surface BUT the one a case moved is `0/0`, and B2's narrow scope is blind to the moved column.
 *
 * Extracted because four cases state the same attribution requirement — "the red is this column's alone"
 * — and a copy per case is a copy that can drift from the surface it describes.
 *
 * @param measured - What the measurement observed.
 * @param moved - The one surface the case made disagree.
 */
function expectOnlySurfaceRed(measured: ShadowMeasurement, moved: keyof ShadowDiff): void {
  expect(measured.narrow).toEqual(ALL_EMPTY);
  expect(measured.emptyNarrow).toBe(true);
  for (const [name, diff] of Object.entries(measured.diff)) {
    if (name === moved) continue;
    expect([name, diff]).toEqual([name, NO_DIFFERENCE]);
  }
}

/** One cell's rendered value, read off a `column=value` sample line, without its JSON quotes. */
function cellOf(line: string, column: string): string {
  const matched = new RegExp(`${column}=("?[^,]+"?)`).exec(line);
  return (matched?.[1] ?? "").replaceAll('"', "");
}

/** Clear the document's own validity mark, which leaves the attribution marks alone. */
function reopenDocument(url: string, stackId: string, source: string): Promise<void> {
  return forge(
    url,
    sql`update stack_documents set forgotten_at = null
      where stack_id = ${stackId} and storage_path = ${source}`,
  );
}

/** How many documents the Stack holds as CLOSED, read from the tables and not inferred. */
async function markedDocuments(url: string, stackId: string): Promise<number> {
  const rows = await inTransaction(url, (tx) =>
    tx.execute<{ total: number }>(sql`select count(*)::int as total from stack_documents
      where stack_id = ${stackId} and forgotten_at is not null`),
  );
  return rows[0]?.total ?? -1;
}

/** Forget one source the way production does, in one transaction. */
function forget(url: string, stackId: string, source: string): Promise<void> {
  return inTransaction(url, (tx) => forgetDocumentRows(tx, stackId, source));
}

/** A document that asserts NOTHING, so a forget of it closes no attribution. */
const EMPTY_SOURCE: DocumentWrite = { label: "empty-source" };

/** The document `document-detach.test.ts` detaches: two declarations and the edge between them. */
const LEAVING: DocumentWrite = { label: "halved", nodes: [node("Halved One"), node("Halved Two")] };

it.skipIf(skipped)(
  "a document MARKED without its event reds `forgotten` alone, and B2's surface cannot see it (S22, S23)",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, LEAVING);
    // The second path the Manager's condition 2 forbids, staged as the defect it would be: the
    // closure runs and the document is marked DIRECTLY, with no `DocumentForgotten` stated. Before
    // S23 this was the only reachable shape and the projection INFERRED the mark from the closure;
    // now the fact has its own event, so a writer that marks without stating it is what the
    // boundary catches — which is what makes the emitting writer load-bearing rather than a
    // decoration beside the SQL.
    await inTransaction(probe.url, async (tx) => {
      await detachDocumentAttributions(tx, stackId, {
        source: documentSourceOf(stackId, LEAVING.label),
      });
      await tx.execute(sql`update stack_documents set forgotten_at = now()
        where stack_id = ${stackId} and forgotten_at is null`);
    });
    const measured = await measureAndDescribe(probe.url, stackId);

    expect(measured.empty).toBe(false);
    // B2's surface is blind to the mark, and the disagreement is the DOCUMENT's alone.
    expectDocumentMarkDiffers(measured);
    // S35c: the closure is compared as its INSTANT, and both sides carry it — the disagreement is the
    // document's mark alone.
    expect(measured.diff.entityAttribution.logNotInTable.sample[0]).toMatch(/detached_at="20/);
    expect(measured.diff.entityAttribution.tableNotInLog.sample[0]).toMatch(/detached_at="20/);
    expect(measured.diff.entityAttribution.logNotInTable.sample[0]).toContain("forgotten=false");
    expect(measured.diff.entityAttribution.tableNotInLog.sample[0]).toContain("forgotten=true");
    expect(measured.diff.nodes).toEqual(NO_DIFFERENCE);
  },
);

it.skipIf(skipped)(
  "the widened surface is a gate on the corpus: every validity column agrees, and so does B2's (S22, S22a)",
  async () => {
    const { measured } = await measuredCorpus(probe.url, driver);

    expect(measured.events).toBe(71);
    expect(measured.empty).toBe(true);
    expect(measured.emptyNarrow).toBe(true);
    expectBothEmpty(measured);
    // The surface is not empty of SUBJECTS: the retiree's two nodes and one edge are on both sides
    // with their marks, which is what makes the zeros above a statement about agreeing columns.
    expect([measured.projectedNodes, measured.projectedEdges]).toEqual([9, 5]);
  },
);

it.skipIf(skipped)(
  "a retired row the tables call OPEN reds the nodes surface, and B2's surface cannot see it (S22, S22c)",
  async () => {
    const { measured } = await measuredCorpus(probe.url, driver, (url, stackId) =>
      reopenNode(url, stackId, "solo one"),
    );

    expect(measured.empty).toBe(false);
    expect(measured.narrow).toEqual(ALL_EMPTY);
    expect(measured.emptyNarrow).toBe(true);
    expect(measured.diff.nodes).toEqual({
      logNotInTable: { count: 1, sample: [expect.stringContaining('identity_key="solo one"')] },
      tableNotInLog: { count: 1, sample: [expect.stringContaining('identity_key="solo one"')] },
    });
    // The comparison is the INSTANT (S35c): the projection carries the `NodeRetired` event's own
    // instant and the table carries NULL, which a boolean could only have collapsed to `false`.
    expect(measured.diff.nodes.logNotInTable.sample[0]).toMatch(/retired_at="20/);
    expect(measured.diff.nodes.tableNotInLog.sample[0]).toContain("retired_at=null");
    expectOnlySurfaceRed(measured, "nodes");
  },
);

it.skipIf(skipped)(
  "a retirement MOVED by a second is a different fact: the value comparison bites where a boolean could not (S35d)",
  async () => {
    // S35d's reason for widening, as a number: two closures at different instants used to collapse to
    // one `true`. The mark is still SET on the table side, so nothing about EXISTENCE changed — the
    // projection carries `NodeRetired.occurredAt` and the table carries that instant plus one second.
    const { measured } = await measuredCorpus(probe.url, driver, (url, stackId) =>
      shiftNodeRetirement(url, stackId, "solo one"),
    );

    expect(measured.diff.nodes).toEqual({
      logNotInTable: { count: 1, sample: expect.any(Array) },
      tableNotInLog: { count: 1, sample: expect.any(Array) },
    });
    expectInstantMoved(measured.diff.nodes, "retired_at");
    expectOnlySurfaceRed(measured, "nodes");
  },
);

it.skipIf(skipped)(
  "a closure MOVED by a second reds the attribution surface the same way, and the row stayed CLOSED (S35c, S35d)",
  async () => {
    const { measured } = await measuredCorpus(probe.url, driver, (url, stackId) =>
      shiftAttributionClosure(url, stackId, "solo one", documentSourceOf(stackId, DOOMED.label)),
    );

    // B2's scope filters closed attributions out of BOTH sides, so the widening is what sees this.
    expect(measured.diff.entityAttribution).toEqual({
      logNotInTable: { count: 1, sample: expect.any(Array) },
      tableNotInLog: { count: 1, sample: expect.any(Array) },
    });
    expectInstantMoved(measured.diff.entityAttribution, "detached_at");
    expectOnlySurfaceRed(measured, "entityAttribution");
  },
);

it.skipIf(skipped)("a retired edge slot the tables call OPEN reds the edges surface, and only it (S22)", async () => {
  const { measured } = await measuredCorpus(probe.url, driver, (url, stackId) =>
    reopenEdge(url, stackId, "solo one", "solo two"),
  );

  expect(measured.narrow).toEqual(ALL_EMPTY);
  expect(measured.emptyNarrow).toBe(true);
  expect(measured.diff.edges).toEqual({
    logNotInTable: { count: 1, sample: [expect.stringContaining('from_key="solo one"')] },
    tableNotInLog: { count: 1, sample: [expect.stringContaining('from_key="solo one"')] },
  });
  expect(measured.diff.edges.logNotInTable.sample[0]).toMatch(/retired_at="20/);
  expect(measured.diff.edges.tableNotInLog.sample[0]).toContain("retired_at=null");
  expect(measured.diff.nodes).toEqual(NO_DIFFERENCE);
});

it.skipIf(skipped)(
  "a closed attribution the tables call OPEN reds the surface on the MARK, which B2 saw as a row (S22)",
  async () => {
    const { measured } = await measuredCorpus(probe.url, driver, (url, stackId) =>
      reopenAttribution(url, stackId, "solo one", documentSourceOf(stackId, DOOMED.label)),
    );

    expect(measured.diff.entityAttribution).toEqual({
      logNotInTable: { count: 1, sample: [expect.stringContaining('identity_key="solo one"')] },
      tableNotInLog: { count: 1, sample: [expect.stringContaining('identity_key="solo one"')] },
    });
    // The mark is what the widening added, and S35c makes it the INSTANT: the projection carries the
    // `DocumentDetached` event's instant, the tables carry NULL.
    expect(measured.diff.entityAttribution.logNotInTable.sample[0]).toMatch(/detached_at="20/);
    expect(measured.diff.entityAttribution.tableNotInLog.sample[0]).toContain("detached_at=null");
    // B2 saw the same disagreement as a row appearing on the live side, which is why the number
    // above is the finding and this one is only the shape it took before S22.
    expect(measured.narrow.entityAttribution).toEqual({
      logNotInTable: { count: 0, sample: [] },
      tableNotInLog: { count: 1, sample: [expect.stringContaining('identity_key="solo one"')] },
    });
  },
);

it.skipIf(skipped)(
  "an attribution the tables call CLOSED reds the same surface in the other direction (S22)",
  async () => {
    const { measured } = await measuredCorpus(probe.url, driver, (url, stackId) =>
      closeAttribution(url, stackId, "alpha", documentSourceOf(stackId, ORIGIN.label)),
    );

    expect(measured.diff.entityAttribution.logNotInTable.count).toBe(1);
    expect(measured.diff.entityAttribution.tableNotInLog.count).toBe(1);
    expect(measured.narrow.entityAttribution.tableNotInLog.count).toBe(0);
  },
);

it.skipIf(skipped)(
  "a document the tables call OPEN reds both attribution surfaces: B2's surface is blind to the mark (S22, S23)",
  async () => {
    const { measured } = await measuredCorpus(probe.url, driver, (url, stackId) =>
      reopenDocument(url, stackId, documentSourceOf(stackId, DOOMED.label)),
    );

    expectDocumentMarkDiffers(measured);
    expect(measured.diff.edgeAttribution.logNotInTable.count).toBe(1);
    expect(measured.diff.edgeAttribution.tableNotInLog.count).toBe(1);
    // The FIFTH pinned column, attributable on its own: the attributions agree that they are
    // closed, and the only cell that disagrees is the document's own validity. The projection's
    // value now comes from `DocumentForgotten` (S23) instead of being inferred from `detached`,
    // which is what makes this a rebuild of the column rather than an echo of another one.
    expect(measured.diff.entityAttribution.logNotInTable.sample[0]).toMatch(/detached_at="20/);
    expect(measured.diff.entityAttribution.logNotInTable.sample[0]).toContain("forgotten=true");
    expect(measured.diff.entityAttribution.tableNotInLog.sample[0]).toMatch(/detached_at="20/);
    expect(measured.diff.entityAttribution.tableNotInLog.sample[0]).toContain("forgotten=false");
  },
);

it.skipIf(skipped)(
  "a forgotten document that supported NOTHING is on neither side, and STILL states its fact (S22, S23)",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, EMPTY_SOURCE);
    const empty = await readKgLog(probe.url, stackId);
    await forget(probe.url, stackId, documentSourceOf(stackId, EMPTY_SOURCE.label));
    const measured = await measureAndDescribe(probe.url, stackId);

    // The limit that survives S23 is the KEY's, not the fact's: an attribution surface keyed on
    // `(identity, document)` has no row for a document that attributed nothing, so there is nothing
    // to compare — and the tables and the log agree about exactly that.
    expect(empty).toHaveLength(0);
    expect(await markedDocuments(probe.url, stackId)).toBe(1);
    expect(measured.empty).toBe(true);
    expect(measured.projectedNodes).toBe(0);
    // ... while the log now STATES the departure once, in `DocumentForgotten` (S23), which is what
    // L29 recorded as zero events when the fact was only reachable through an attribution.
    const stated = await readKgLog(probe.url, stackId);
    expect(stated.map((event) => event.eventType)).toEqual(["DocumentForgotten"]);
  },
);

/**
 * Forge every column the inventory excludes, on both tables, in one statement each.
 *
 * @param url - This process's suite database.
 * @param stackId - The corpus Stack being forged.
 */
async function forgeExcludedColumns(url: string, stackId: string): Promise<void> {
  await forge(
    url,
    sql`update ontology_entities
      set properties = '{"forged": true}'::jsonb, verified = not verified,
          created_at = created_at - interval '1 day', last_seen_at = last_seen_at - interval '1 day',
          extracted_at = extracted_at - interval '1 day', updated_at = updated_at - interval '1 day',
          proposed_type = 'FORGED',
          source_kind = 'forged-kind', pipeline = 'forged-pipeline',
          jev_classified_at = now(), classification_updated_at = now()
      where stack_id = ${stackId}`,
  );
  await forge(
    url,
    sql`update ontology_relationships
      set verified = not verified, extracted_at = extracted_at - interval '1 day',
          created_at = created_at - interval '1 day',
          source_kind = 'forged-kind', pipeline = 'forged-pipeline',
          superseded_at = now(), superseded_by = 'forged', superseded_reason = 'forged'
      where stack_id = ${stackId}`,
  );
}

/**
 * The rows really changed — otherwise the zeros below are a statement that matched no row.
 *
 * @param url - This process's suite database.
 * @param stackId - The Stack the forge ran in.
 */
async function expectForged(url: string, stackId: string): Promise<void> {
  const changed = await inTransaction(url, (tx) =>
    tx.execute<{ rows: number }>(sql`
      select count(*)::int as rows from ontology_entities
      where stack_id = ${stackId} and pipeline = 'forged-pipeline' and proposed_type = 'FORGED'
    `),
  );
  expect(changed[0]?.rows).toBeGreaterThan(0);
}

it.skipIf(skipped)(
  "the EXCLUDED columns are excluded on purpose: forging every one of them leaves the surface 0/0 (S22, S23)",
  async () => {
    // `## Compared-column inventory`'s exclusion rows as one measurement: the clock, the review
    // markers, the classification family, the extractor's proposal and the supersession marks are NOT
    // compared by name, and the proof that the exclusion is a decision rather than an omission is
    // that the tables can disagree with the log about all of them while the surface stays empty.
    // `extracted_by_model` is deliberately ABSENT from this mutation since S25 moved it onto the
    // compared surface: it has a case of its own above, where forging it must red the nodes surface.
    // The CLASSIFICATION FAMILY left this mutation for the same reason under S31: it is compared now,
    // so it has its own case (`catalog-compared.test.ts`), where corrupting the fold must red it.
    // What remains here — `properties`, `verified`, `proposed_type`, `source_kind`, `pipeline`, the
    // `jev_*_at` clocks and the supersession marks — is still genuinely excluded.
    const { stackId, measured } = await measuredCorpus(probe.url, driver, forgeExcludedColumns);
    await expectForged(probe.url, stackId);
    expectBothEmpty(measured);
  },
);

it.skipIf(skipped)(
  "an APPROVAL of a retired node re-opens it on BOTH sides: R7's revival, which L28 item 1 measured as missing (S22a)",
  async () => {
    // L28 item 1, as a number instead of a sentence: `core/consolidation.ts`'s approval update
    // clears `retired_at` while the fold's `approveNode` kept `retired: true`, so an approval of a
    // closed node re-opened the ROW and left the PROJECTION closed. The gap survived because
    // `retired_at` was not a compared column until S22 made it one, and it is fatal after the flip,
    // where the projection is the row's only writer — so the revival rule is stated once
    // (`merges.ts`'s R7) and applied by every fold arm that states a subject again.
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, LEAVING);
    await forget(probe.url, stackId, documentSourceOf(stackId, LEAVING.label));

    // The precondition: the forget CLOSED the node, on both sides, so the case below is about a
    // revival and not about a node that was never retired.
    const retired = await measureAndDescribe(probe.url, stackId);
    expectBothEmpty(retired);
    const [closedRow] = await inTransaction(probe.url, (tx) =>
      tx.execute<{ retired: boolean }>(sql`
        select retired_at is not null as retired from ontology_entities
        where stack_id = ${stackId} and identity_key = ${"halved one"}`),
    );
    expect(closedRow?.retired).toBe(true);

    // The backfeed approval of the same identity: the row's arm clears `retired_at` in its own
    // statement, and the fold must re-open its record from the event the same call states.
    await inTransaction(probe.url, (tx) =>
      consolidateBackfeedProposal(tx, stackId, [
        {
          name: "Halved One",
          type: "SYSTEM",
          description: null,
          confidence: 0.5,
          properties: {},
        },
      ], []),
    );

    const measured = await measureAndDescribe(probe.url, stackId);
    const [openRow] = await inTransaction(probe.url, (tx) =>
      tx.execute<{ retired: boolean }>(sql`
        select retired_at is not null as retired from ontology_entities
        where stack_id = ${stackId} and identity_key = ${"halved one"}`),
    );
    expect(openRow?.retired).toBe(false);
    // Both scopes, both directions: the revived row is OPEN in the log as well, so the boundary
    // reports agreement rather than two opinions about the column the flip depends on.
    expectBothEmpty(measured);
  },
);

/**
 * Forge one node's stored model, which is the column S25 moved onto the compared surface.
 *
 * @param url - This process's suite database.
 * @param stackId - The corpus Stack being forged.
 */
function forgeModel(url: string, stackId: string): Promise<void> {
  return forge(
    url,
    sql`update ontology_entities set extracted_by_model = 'forged-model'
      where stack_id = ${stackId} and identity_key = 'alpha'`,
  );
}

it.skipIf(skipped)(
  "the birth-only model is a COMPARED column: a forged one reds the nodes surface and B2's stays 0/0 (S25 step 4)",
  async () => {
    // Step 4 of the Manager's decision, as a number: minting a field and leaving it excluded would
    // have built the answer without the check, because the boundary would report empty while the
    // projection disagreed. `extracted_by_model` therefore enters the COMPARED surface in the same
    // change that mints it, and this is the mutation that shows the gate can fail on it: the tables
    // name a model the log never stated, one row, one column, nothing else moved.
    const { measured } = await measuredCorpus(probe.url, driver, forgeModel);
    const nodes = measured.diff.nodes;
    expect([nodes.logNotInTable.count, nodes.tableNotInLog.count]).toEqual([1, 1]);
    const quoted = [...nodes.logNotInTable.sample, ...nodes.tableNotInLog.sample].join("\n");
    expect(quoted).toContain("extracted_by_model=");
    // B2's surface never compared this column, so the widening is what sees it — and the rest of the
    // widened surface stays empty, which is what makes the red attributable to this column alone.
    expectOnlySurfaceRed(measured, "nodes");
    // Restore is implicit in the next measurement: the corpus's own case is green beside this one.
  },
);
