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
 * It is not a defect S23 introduced. `forget → re-ingest` diverged on node `confidence` and it did
 * so at `13d1480d`, before the round that measured it: the write path re-opened the attribution row,
 * counted it as a NEW contribution and bumped the column by R3's `+0.05`, while the fold gated R3
 * on `contributors` — a set that still holds the document, because the document never stopped having
 * contributed. This round DECIDES it (S24a) instead of inheriting it: revival is not a new
 * contribution, so the write path's bump is the defect that was fixed, and the case now asserts the
 * pair is EQUAL at the declared `0.7`. `confidence` is a compared column, so whichever side the flip
 * kept would have become permanent.
 */
import { sql } from "drizzle-orm";

import { afterAll, expect, it } from "vitest";

import { forgetDocumentRow, forgetDocumentRows } from "../document-consolidation.js";
import { detachDocumentAttributions } from "./attribution-detach.js";
import {
  documentMarks,
  documentSourceOf,
  foldedLog,
  inTransaction,
  node,
  shadowFixtureContext,
} from "./shadow-emission-harness.js";
import type { DocumentWrite } from "./shadow-emission-harness.js";
import { measureAndDescribe, readKgLog } from "./shadow-diff.js";
import type { ShadowMeasurement } from "./shadow-diff.js";

/** This process's database, its observer and the skip gate, in one place. */
const context = await shadowFixtureContext(
  "The document-forget boundary suite needs a Postgres database.",
);
const { driver, skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/** The document every case forgets: one declaration and no edge, so the numbers stay small. */
const LEAVING: DocumentWrite = { label: "leaving", nodes: [node("Leaving")] };

/** The synthetic rollback the atomicity probe carries its observation out of the transaction with. */
class SyntheticRollback extends Error {
  constructor(readonly observed: { readonly events: number; readonly marked: string | null }) {
    super("synthetic rollback after the mark and the fact");
  }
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

/**
 * The document's mark alone disagrees, on ONE subject: 1/1 on the entity surface, narrow blind.
 *
 * @param measured - What the measurement observed.
 */
function expectDocumentMarkDiffers(measured: ShadowMeasurement): void {
  expectNarrowBlind(measured);
  expect(measured.diff.entityAttribution.logNotInTable.count).toBe(1);
  expect(measured.diff.entityAttribution.tableNotInLog.count).toBe(1);
}

/** Forget one source the way production does, in one transaction. */
function forget(stackId: string, source: string): Promise<void> {
  return inTransaction(context.url, (tx) => forgetDocumentRows(tx, stackId, source));
}

it.skipIf(skipped)(
  "the mark and its fact move ONLY together: one commits with the other, and a mark without its event reds (S23c)",
  async () => {
    // (i) ATOMICITY. Both are visible inside the transaction and neither survives its rollback, which
    // is what "the same transaction" has to mean for a mark and a fact that may not come apart.
    const atomic = await driver.newStack();
    const written = await driver.writeDocument(atomic, LEAVING);
    const before = (await readKgLog(context.url, atomic)).length;
    const failure = await inTransaction(context.url, async (tx) => {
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
    expect((await readKgLog(context.url, atomic)).length).toBe(before);

    // (ii) NO SECOND PATH. The closure alone closes the attribution and states NO document fact — a
    // state the log describes truthfully, because the document did not leave — and marking the row
    // directly, with no event, is the defect the boundary answers for.
    const drifted = await driver.newStack();
    await driver.writeDocument(drifted, LEAVING);
    await inTransaction(context.url, async (tx) => {
      await detachDocumentAttributions(tx, drifted, { source: documentSourceOf(drifted, LEAVING.label) });
      await tx.execute(sql`update stack_documents set forgotten_at = now()
        where stack_id = ${drifted} and forgotten_at is null`);
    });
    const measured = await measureAndDescribe(context.url, drifted);

    expect(measured.empty).toBe(false);
    expectDocumentMarkDiffers(measured);
    // The closure AGREES, and it agrees as an INSTANT (S35c): both sides carry the same `detached_at`
    // value, which is what a boolean could not have told us. The only disagreeing cell is the
    // document's own mark.
    expect(measured.diff.entityAttribution.tableNotInLog.sample[0]).toMatch(/detached_at="20/);
    expect(measured.diff.entityAttribution.logNotInTable.sample[0]).toMatch(/detached_at="20/);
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
    await inTransaction(context.url, (tx) => forgetDocumentRow(tx, stackId, written.documentId));

    const state = await foldedLog(context.url, stackId);
    const measured = await measureAndDescribe(context.url, stackId);

    // The reason the empty is worth anything: the projection KNOWS the document left, it is not empty
    // of subjects, and the table's own mark agrees with it.
    expect([...state.forgottenDocuments]).toEqual([written.documentId]);
    expect(state.nodes.size).toBe(1);
    expect(await documentMarks(context.url, stackId)).toEqual([{ id: written.documentId, forgotten: true }]);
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
    await inTransaction(context.url, (tx) =>
      tx.execute(sql`update stack_documents set forgotten_at = now()
        where stack_id = ${stackId} and forgotten_at is null`),
    );
    const measured = await measureAndDescribe(context.url, stackId);

    // `detached_at` agrees (NULL on both sides, an attribution nobody closed): the only disagreeing
    // cell is the document's mark.
    expectDocumentMarkDiffers(measured);
    expect(measured.diff.entityAttribution.logNotInTable.sample[0]).toContain("detached_at=null");
    expect(measured.diff.entityAttribution.logNotInTable.sample[0]).toContain("forgotten=false");
    expect(measured.diff.entityAttribution.tableNotInLog.sample[0]).toContain("forgotten=true");
    expect(measured.diff.nodes.logNotInTable.count).toBe(0);
  },
);

it.skipIf(skipped)(
  "forget then re-ingest keeps `confidence`, because a revival is not a new contribution (S24a)",
  async () => {
    const stackId = await driver.newStack();
    const written = await driver.writeDocument(stackId, LEAVING);
    const declared = await inTransaction(context.url, async (tx) =>
      (
        await tx.execute<{ confidence: number }>(sql`
          select confidence::real as confidence from ontology_entities
          where stack_id = ${stackId} and identity_key = ${"leaving"}`)
      )[0]?.confidence,
    );
    await forget(stackId, documentSourceOf(stackId, LEAVING.label));
    // The same source comes back: `registerDocumentRow` addresses that row by its path and revives
    // it (clears `forgotten_at`), the attribution is re-opened, and the entity upsert re-opens the node.
    await driver.writeDocument(stackId, LEAVING);

    const state = await foldedLog(context.url, stackId);
    const table = await inTransaction(context.url, async (tx) =>
      (
        await tx.execute<{ confidence: number }>(sql`
          select confidence::real as confidence from ontology_entities
          where stack_id = ${stackId} and identity_key = ${"leaving"}`)
      )[0]?.confidence,
    );

    // DECIDED, not inherited (S24a). `confidence` is a COMPARED column, so the flip makes whichever
    // rule it keeps permanent, and the two sides disagreed: the write path counted the re-opened
    // attribution as a NEW contribution and applied R3's `+0.05`, while the fold gated R3 on
    // `contributors` — a set that still holds the document, because the document never stopped
    // having contributed. The fold's rule is the one kept, and the reason is what `confidence`
    // means: "how many documents agree", never "how many times we tried". A document that leaves
    // and returns the same text is ONE agreement however often it cycles, so a bump per revival
    // would let a single source reach 1.0 by churn alone. The write path is the side that was wrong
    // (`graph-support.ts`'s three-outcome contribution), and the pair below is now equal.
    console.log(
      `forget->re-ingest confidence: declared=${String(declared)} table=${String(table)} fold=${String(
        state.nodes.get("leaving")?.confidence,
      )}`,
    );
    expect(declared).toBeCloseTo(0.7, 6);
    expect(table).toBeCloseTo(0.7, 6);
    expect(state.nodes.get("leaving")?.confidence).toBeCloseTo(0.7, 6);
    // And the row this measurement is physically about is the one the forget had marked, so the
    // agreement is about a revival and not about a Stack that never forgot anything.
    expect((await documentMarks(context.url, stackId)).map((row) => row.id)).toEqual([written.documentId]);
  },
);
