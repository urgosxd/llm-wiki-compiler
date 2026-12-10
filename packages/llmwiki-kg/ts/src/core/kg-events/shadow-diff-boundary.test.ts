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
 * about a source that is then forgotten. This case is that boundary written down as numbers, and it
 * had TWO halves after T11:
 *
 * 1. **The graph rows are still there, closed, and the log states it.** The node and the edge keep
 *    their rows with `retired_at` set, the log gains `NodeRetired` / `EdgeRetired`, and both graph
 *    surfaces of the diff stay EMPTY in both directions. Before T11 this case asserted the opposite
 *    — the rows were gone while the log still declared them, `nodes.logNotInTable.count === 2` — and
 *    that assertion was the alarm S20c answered.
 * 2. **The attribution rows are NOT still there.** `stack_documents` carries no validity mark, its
 *    delete is out of this task's scope, and the four `on delete cascade` children go with it — so
 *    the log still states two node attributions and one edge attribution that no row holds any more.
 *    `entityAttribution.logNotInTable` and `edgeAttribution.logNotInTable` are that number, and they
 *    are the reason the attribution half of S20c is BLOCKED rather than met: a "row survives with its
 *    attribution" pin cannot be written while the document delete destroys the attribution instead.
 *
 * The file is deliberately still an ALARM: when the document side gains a mark, half 2 goes green
 * and this case names the change instead of the record's claim rotting in prose.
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
  "the forget path closes validity and states it, while the attribution surface stays red (S7, S20b, S20c)",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, FORGOTTEN);

    // The precondition the case would otherwise be true about for the wrong reason: the rows exist,
    // and the log holds the declarations that put them there.
    const before = await driver.countsOf(stackId);
    expect(before).toEqual({ entities: 2, edges: 1, events: expect.any(Number) });
    const logBefore = await readKgLog(probe.url, stackId);

    await forget(probe.url, stackId, `kg-shadow/${stackId}/${FORGOTTEN.label}.md`);

    // The rows are STILL THERE — a delete would answer zero here — and the log states each closure.
    const after = await driver.countsOf(stackId);
    expect(after.entities).toBe(2);
    expect(after.edges).toBe(1);
    const logAfter = await readKgLog(probe.url, stackId);
    expect(logAfter.map((event) => event.eventType).slice(logBefore.length)).toEqual([
      "EdgeRetired",
      "NodeRetired",
      "NodeRetired",
    ]);

    // The two GRAPH surfaces agree in both directions, and the ATTRIBUTION surfaces are the ones
    // the document cascade empties: two node attributions and one edge attribution left the tables
    // while the log still states them.
    const measured = await measureShadowDiff(probe.url, stackId);
    console.log(describeMeasurement(measured));
    expect(measured.empty).toBe(false);
    expect(measured.diff.nodes).toEqual({ logNotInTable: noRows(), tableNotInLog: noRows() });
    expect(measured.diff.edges).toEqual({ logNotInTable: noRows(), tableNotInLog: noRows() });
    expect(measured.diff.entityAttribution.logNotInTable.count).toBe(2);
    expect(measured.diff.edgeAttribution.logNotInTable.count).toBe(1);
    expect(measured.diff.entityAttribution.tableNotInLog.count).toBe(0);
    expect(measured.diff.edgeAttribution.tableNotInLog.count).toBe(0);
  },
);

/** The empty side of a comparison: nothing differs, and nothing is quoted. */
function noRows(): { readonly count: number; readonly sample: readonly string[] } {
  return { count: 0, sample: [] };
}
