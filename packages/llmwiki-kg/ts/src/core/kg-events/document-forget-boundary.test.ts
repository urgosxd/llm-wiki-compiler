/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/document-forget-boundary.test.ts
 * @description S23's conditions as a boundary of their own: the mark and its fact move only together
 * (S23c), the green comes from the event and not from a surface that stopped looking (S23d), the
 * fifth compared column can fail on its own (S23e), and the one revival asymmetry this change found
 * is pinned as the flip's decision instead of being inherited silently.
 *
 * ## Why these four live beside `document-forget.test.ts` and `shadow-diff-validity.test.ts`
 *
 * The other two answer "what does the writer state" and "can each compared column fail". These answer
 * the questions the Manager's ruling numbered: atomicity of the mark and the fact (S23c's "same
 * transaction, never a second path"), the REASON `document-detach.test.ts`'s assertion is green
 * (S23d: because the fact is stated), the fifth column pinned in the direction the corpus case does not
 * take (S23e: the tables marking a document the log never forgot), and the divergence that is NOT
 * this change's — measured, never asserted away.
 *
 * ## What the fourth case is NOT
 *
 * It is not a defect S23 introduced. `forget → re-ingest` diverges on node `confidence` and it does so
 * at `13d1480d`, before this round: the write path re-opens the attribution row, counts it as a NEW
 * contribution and bumps the column by R3's `+0.05`, while the fold gates R3 on `contributors` — a set
 * that still holds the document, because the document never stopped having contributed. The case
 * measures the pair and says so; deciding which side is right is the flip's, not this round's.
 */
import { sql } from "drizzle-orm";

import { afterAll, expect, it } from "vitest";

import { suiteDatabase } from "../../testing/suite-database.js";
import { forgetDocumentRow, forgetDocumentRows } from "../document-consolidation.js";
import { detachDocumentAttributions } from "./attribution-detach.js";
import {
  documentSourceOf,
  inTransaction,
  node,
  shadowDriver,
} from "./shadow-emission-harness.js";
import type { DocumentWrite } from "./shadow-emission-harness.js";
import { describeMeasurement, measureShadowDiff, readKgLog } from "./shadow-diff.js";
import type { ShadowMeasurement } from "./shadow-diff.js";
import { initialKgState, kgGraphProjector } from "./index.js";
import type { KgGraphState } from "./index.js";

/** This process's database, and the gate every case below shares. */
const probe = await suiteDatabase("The document-forget boundary suite needs a Postgres database.");

/** The observer for this process's database, and the fixtures it owns. */
const driver = shadowDriver(probe.url);

/** `true` when there is no database to observe, which is a declared skip and never a pass. */
const skipped = probe.skipReason !== false;

afterAll(async () => {
  if (!skipped) await driver.dropFixtureStacks();
});

/** The document every case forgets: one declaration and no edge, so the numbers stay small. */
const LEAVING: DocumentWrite = { label: "leaving", nodes: [node("Leaving")] };

/** The synthetic rollback the atomicity probe carries its observation out of the transaction with. */
class SyntheticRollback extends Error {
  constructor(readonly observed: { readonly events: number; readonly marked: string | null }) {
    super("synthetic rollback after the mark and the fact");
  }
}

/** Fold the Stack's committed log, the way a rebuild does. */
async function foldLog(stackId: string): Promise<KgGraphState> {
  const events = await readKgLog(probe.url, stackId);
  return events.reduce((state, event) => kgGraphProjector.apply(state, event), initialKgState());
}

/** The document's own validity mark, read off the table rather than inferred. */
async function documentState(
  stackId: string,
): Promise<{ readonly id: string; readonly forgotten: boolean }[]> {
  return inTransaction(probe.url, async (tx) =>
    (
      await tx.execute<{ id: string; forgotten: boolean }>(sql`
        select id, (forgotten_at is not null) as forgotten
        from stack_documents
        where stack_id = ${stackId}
        order by id
      `)
    ).map((row) => ({ id: row.id, forgotten: row.forgotten })),
  );
}

/** The empty side of a comparison: nothing differs, and nothing is quoted. */
const NO_DIFFERENCE = { logNotInTable: { count: 0, sample: [] }, tableNotInLog: { count: 0, sample: [] } };

/** All four surfaces agree in both directions, spelled once so a mismatch prints the difference. */
const ALL_EMPTY = {
  nodes: NO_DIFFERENCE,
  edges: NO_DIFFERENCE,
  entityAttribution: NO_DIFFERENCE,
  edgeAttribution: NO_DIFFERENCE,
};

/**
 * B2's surface as it stood before S22 is blind to the validity marks: a mutation that only moves a
 * mark must leave the narrow scope at `0/0`, or the red is not attributable to the mark alone.
 *
 * @param measured - What the measurement observed.
 */
function expectNarrowBlind(measured: ShadowMeasurement): void {
  expect(measured.narrow).toEqual(ALL_EMPTY);
}

/** Forget one source the way production does, in one transaction. */
function forget(stackId: string, source: string): Promise<void> {
  return inTransaction(probe.url, (tx) => forgetDocumentRows(tx, stackId, source));
}

it.skipIf(skipped)(
  "the mark and its fact move ONLY together: one commits with the other, and a mark without its event reds (S23c)",
  async () => {
    // (i) ATOMICITY. Both are visible inside the transaction and neither survives its rollback, which
    // is what "the same transaction" has to mean for a mark and a fact that may not come apart.
    const atomic = await driver.newStack();
    const written = await driver.writeDocument(atomic, LEAVING);
    const before = (await readKgLog(probe.url, atomic)).length;
    const failure = await inTransaction(probe.url, async (tx) => {
      await forgetDocumentRows(tx, atomic, documentSourceOf(atomic, LEAVING.label));
      const events = await tx.execute<{ eventType: string }>(sql`
        select event_type as "eventType" from public.graph_events
        where stack_id = ${atomic} and event_type = 'DocumentForgotten'`);
      const marks = await tx.execute<{ mark: string | null }>(sql`
        select forgotten_at::text as mark from stack_documents where id = ${written.documentId}::uuid`);
      throw new SyntheticRollback({ events: events.length, marked: marks[0]?.mark ?? null });
    }).then(
      () => null,
      (error: unknown) => error,
    );
    if (!(failure instanceof SyntheticRollback)) {
      throw new Error(`the probe threw something else: ${String(failure)}`);
    }
    expect(failure.observed.events).toBe(1);
    expect(failure.observed.marked).not.toBeNull();
    expect((await readKgLog(probe.url, atomic)).length).toBe(before);

    // (ii) NO SECOND PATH. The closure alone closes the attribution and states NO document fact — a
    // state the log describes truthfully, because the document did not leave — and marking the row
    // directly, with no event, is the defect the boundary answers for.
    const drifted = await driver.newStack();
    await driver.writeDocument(drifted, LEAVING);
    await inTransaction(probe.url, async (tx) => {
      await detachDocumentAttributions(tx, drifted, { source: documentSourceOf(drifted, LEAVING.label) });
      await tx.execute(sql`update stack_documents set forgotten_at = now()
        where stack_id = ${drifted} and forgotten_at is null`);
    });
    const measured = await measureShadowDiff(probe.url, drifted);
    console.log(describeMeasurement(measured));

    expect(measured.empty).toBe(false);
    expectNarrowBlind(measured);
    expect(measured.diff.entityAttribution.logNotInTable.count).toBe(1);
    expect(measured.diff.entityAttribution.tableNotInLog.count).toBe(1);
    expect(measured.diff.entityAttribution.tableNotInLog.sample[0]).toContain("detached=true");
    expect(measured.diff.entityAttribution.tableNotInLog.sample[0]).toContain("forgotten=true");
    expect(measured.diff.entityAttribution.logNotInTable.sample[0]).toContain("forgotten=false");
  },
);

it.skipIf(skipped)(
  "the green comes from the EVENT: a production forget is empty on both scopes because both sides say closed (S23d)",
  async () => {
    const stackId = await driver.newStack();
    const written = await driver.writeDocument(stackId, LEAVING);
    // The single-row form, which is the path `DELETE /stacks/:stackId/documents/:doc_id` takes.
    await inTransaction(probe.url, (tx) => forgetDocumentRow(tx, stackId, written.documentId));

    const state = await foldLog(stackId);
    const measured = await measureShadowDiff(probe.url, stackId);
    console.log(describeMeasurement(measured));

    // The reason the empty is worth anything: the projection KNOWS the document left, it is not empty
    // of subjects, and the table's own mark agrees with it.
    expect([...state.forgottenDocuments]).toEqual([written.documentId]);
    expect(state.nodes.size).toBe(1);
    expect(await documentState(stackId)).toEqual([{ id: written.documentId, forgotten: true }]);
    expect(measured.events).toBeGreaterThan(0);
    expect(measured.empty).toBe(true);
    expect(measured.emptyNarrow).toBe(true);
  },
);

it.skipIf(skipped)(
  "the fifth column fails on its own in the OTHER direction: a document the log never forgot, marked (S23e)",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, LEAVING);
    // The log says this document never left; the tables say it did. The existing corpus case forges
    // the mirror of this (a forgotten document re-opened), so the column is pinned from both sides.
    await inTransaction(probe.url, (tx) =>
      tx.execute(sql`update stack_documents set forgotten_at = now()
        where stack_id = ${stackId} and forgotten_at is null`),
    );
    const measured = await measureShadowDiff(probe.url, stackId);
    console.log(describeMeasurement(measured));

    expectNarrowBlind(measured);
    // `detached` agrees (false on both sides): the only disagreeing cell is the document's mark.
    expect(measured.diff.entityAttribution.logNotInTable.count).toBe(1);
    expect(measured.diff.entityAttribution.tableNotInLog.count).toBe(1);
    expect(measured.diff.entityAttribution.logNotInTable.sample[0]).toContain("detached=false");
    expect(measured.diff.entityAttribution.logNotInTable.sample[0]).toContain("forgotten=false");
    expect(measured.diff.entityAttribution.tableNotInLog.sample[0]).toContain("forgotten=true");
    expect(measured.diff.nodes.logNotInTable.count).toBe(0);
  },
);

it.skipIf(skipped)(
  "forget then re-ingest diverges on `confidence`, and it is PRE-EXISTING at 13d1480d, not S23's (the flip's decision)",
  async () => {
    const stackId = await driver.newStack();
    const written = await driver.writeDocument(stackId, LEAVING);
    const declared = await inTransaction(probe.url, async (tx) =>
      (
        await tx.execute<{ confidence: number }>(sql`
          select confidence::real as confidence from ontology_entities
          where stack_id = ${stackId} and identity_key = ${"leaving"}`)
      )[0]?.confidence,
    );
    await forget(stackId, documentSourceOf(stackId, LEAVING.label));
    // The same bytes come back: `registerDocumentRow` revives the row (clears `forgotten_at`), the
    // attribution is re-opened, and the entity upsert bumps the column.
    await driver.writeDocument(stackId, LEAVING);

    const state = await foldLog(stackId);
    const table = await inTransaction(probe.url, async (tx) =>
      (
        await tx.execute<{ confidence: number }>(sql`
          select confidence::real as confidence from ontology_entities
          where stack_id = ${stackId} and identity_key = ${"leaving"}`)
      )[0]?.confidence,
    );

    // MEASURED, and recorded rather than asserted away: the write path treats the re-opened row as a
    // NEW contribution and applies R3's `+0.05`, while the fold gates R3 on `contributors`, which
    // still holds the document. Both sides are "faithful" to a different rule about revival.
    console.log(
      `forget->re-ingest confidence: declared=${String(declared)} table=${String(table)} fold=${String(
        state.nodes.get("leaving")?.confidence,
      )}`,
    );
    expect(declared).toBeCloseTo(0.7, 6);
    expect(table).toBeCloseTo(0.75, 6);
    expect(state.nodes.get("leaving")?.confidence).toBeCloseTo(0.7, 6);
    // And the row this divergence is physically about is the one the forget had marked.
    expect((await documentState(stackId)).map((row) => row.id)).toEqual([written.documentId]);
  },
);
