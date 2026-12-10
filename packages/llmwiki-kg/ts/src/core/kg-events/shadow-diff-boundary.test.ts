/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/shadow-diff-boundary.test.ts
 * @description S7, S20b and S20c at the boundary the acceptance criterion still cannot cover: a
 * forget CLOSES validity instead of deleting, the log states it, and the ATTRIBUTION surface is
 * where the diff stays red because the `stack_documents` delete still cascades its attribution rows
 * away.
 *
 * ## What this file is for
 *
 * `shadow-diff.test.ts` measures a faithful log over the document-extraction corpus and says nothing
 * about a source that is then forgotten. This case is that boundary written down as numbers, and
 * after S21's second half it is ONE half instead of two:
 *
 * **A forget closes validity, keeps every row, and says so — on all four surfaces.** The node, the
 * edge and the document keep their rows with `retired_at` / `forgotten_at` set, the attribution rows
 * keep theirs with `detached_at` set, and the log gains `NodeRetired` / `EdgeRetired` /
 * `DocumentDetached`. The diff is then EMPTY in both directions on the graph surfaces AND on the
 * attribution surfaces, because a closed attribution is what a read is served on neither side.
 *
 * What this file pinned before, and no longer does: `nodes.logNotInTable.count === 2` (the graph
 * half, before T11 closed it) and then `entityAttribution.logNotInTable.count === 2` /
 * `edgeAttribution.logNotInTable.count === 1` (the attribution half, while `stack_documents` carried
 * no mark and its delete cascaded). Both numbers were the DEFECT, and each went green when the fact
 * changed — the assertions moved with the fact, not the other way round.
 *
 * ## Why `origin` holds two nodes and one edge
 *
 * The count asserted is per surface, and the point is the RETIREMENT, not the merge rules those other
 * corpora cover. Two nodes with one support each plus the edge between them is the whole of the rule:
 * `retireGraphRowsOnlySupportedBy` closes exactly the entities nothing else supports,
 * `retireRelationshipsOnlySupportedBy` closes exactly the edge this source alone stated, and the
 * attribution rows cascade away with the document row.
 */
import { afterAll, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import type { Database } from "../../db.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import { withClient } from "../../testing/per-run-database.js";
import { forgetDocumentRows } from "../document-consolidation.js";
import { edge, node, shadowDriver } from "./shadow-emission-harness.js";
import type { DocumentWrite } from "./shadow-emission-harness.js";
import { describeMeasurement, measureShadowDiff, readKgLog } from "./shadow-diff.js";

/** This process's database, and the gate every case below shares. */
const probe = await suiteDatabase("The shadow-diff boundary suite needs a Postgres database.");

/** The observer for this process's database, and the fixtures it owns. */
const driver = shadowDriver(probe.url);

/** `true` when there is no database to observe, which is a declared skip and never a pass. */
const skipped = probe.skipReason !== false;

afterAll(async () => {
  if (!skipped) await driver.dropFixtureStacks();
});

/** The document the case forgets: two declarations and the edge between them. */
const FORGOTTEN: DocumentWrite = {
  label: "origin",
  nodes: [node("Alpha"), node("Beta")],
  edges: [edge("Alpha", "Beta", "RELATES_TO")],
};

/**
 * Forget `source`'s document row the way production does, in one transaction.
 *
 * The storage path is the driver's own convention (`kg-shadow/<stack>/<label>.md`), used here as a
 * literal so this file names the source it forgets instead of deriving it from the harness.
 *
 * @param url - This process's suite database.
 * @param stackId - Stack the source belongs to.
 * @param source - Source identity recorded at ingest time.
 */
function forget(url: string, stackId: string, source: string): Promise<void> {
  return withClient(url, (client) =>
    createDatabase(client).transaction((tx: Database) => forgetDocumentRows(tx, stackId, source)),
  );
}

it.skipIf(skipped)(
  "a forget closes validity, keeps every row and states it, so the diff is empty on all four surfaces (S7, S20b, S20c, S21)",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, FORGOTTEN);

    // The precondition the case would otherwise be true about for the wrong reason: the rows exist,
    // and the log holds the declarations that put them there.
    const before = await driver.countsOf(stackId);
    expect(before).toEqual({ entities: 2, edges: 1, events: expect.any(Number) });
    const logBefore = await readKgLog(probe.url, stackId);

    await forget(probe.url, stackId, `kg-shadow/${stackId}/${FORGOTTEN.label}.md`);

    // The rows are STILL THERE — a delete would answer zero here — and the log states each closure:
    // three retirements, one detachment per attribution, and the document's own validity (S23).
    // Sorted, because the detachment statement is an `update … returning` and the order it closes
    // rows in is the planner's business.
    const after = await driver.countsOf(stackId);
    expect(after.entities).toBe(2);
    expect(after.edges).toBe(1);
    const appended = (await readKgLog(probe.url, stackId)).slice(logBefore.length);
    expect(appended.map((event) => event.eventType).sort()).toEqual([
      "DocumentDetached",
      "DocumentDetached",
      "DocumentDetached",
      "DocumentForgotten",
      "EdgeRetired",
      "NodeRetired",
      "NodeRetired",
    ]);

    // Every surface agrees in both directions, attribution included: a closed attribution is on
    // neither side, because the projection presents `documents − detached` and the live read serves
    // `detached_at is null`.
    const measured = await measureShadowDiff(probe.url, stackId);
    console.log(describeMeasurement(measured));
    expect(measured.empty).toBe(true);
    expect(measured.diff.nodes).toEqual({ logNotInTable: noRows(), tableNotInLog: noRows() });
    expect(measured.diff.edges).toEqual({ logNotInTable: noRows(), tableNotInLog: noRows() });
    expect(measured.diff.entityAttribution).toEqual({ logNotInTable: noRows(), tableNotInLog: noRows() });
    expect(measured.diff.edgeAttribution).toEqual({ logNotInTable: noRows(), tableNotInLog: noRows() });
  },
);

/** The empty side of a comparison: nothing differs, and nothing is quoted. */
function noRows(): { readonly count: number; readonly sample: readonly string[] } {
  return { count: 0, sample: [] };
}
