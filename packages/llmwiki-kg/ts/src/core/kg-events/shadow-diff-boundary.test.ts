/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/shadow-diff-boundary.test.ts
 * @description S7, S13 and B1 at the one boundary the acceptance criterion does NOT cover: the
 * forget path DELETEs rows while the log states nothing about them, so the shadow diff goes RED —
 * and that red is the measurement, not a defect.
 *
 * ## What this file is for
 *
 * `shadow-diff.test.ts` measures a faithful log over B1's population and says nothing about a
 * writer outside it. `core/document-consolidation.ts`'s `forgetDocumentRows` is exactly such a
 * writer: it removes the graph rows a source alone supported, and S3's vocabulary has no event that
 * states a hard delete — `NodeRetired` / `EdgeRetired` close validity and keep the subject, which
 * is a different fact. So a Stack that was ingested and then forgotten holds two entities and a log
 * that still declares them, and `EXCEPT` reports exactly that.
 *
 * This case is the boundary written down as a number: the entities are GONE from the tables, the
 * log's length is UNCHANGED, no event ends in `Retired`, and the diff reports
 * `nodes.logNotInTable.count === 2`.
 *
 * **It stays green until the vocabulary gains a delete event, and turns red the day the log starts
 * carrying the forget path — which is the alarm, not a failure.** Its purpose is that the gap
 * cannot be closed silently: whoever adds that event sees this case and updates the boundary it
 * states, instead of the record's claim rotting in prose.
 *
 * ## Why `origin` here holds two nodes and no edges
 *
 * The count asserted is per surface, and the point is the FORGET, not the merge rules those other
 * corpora cover. Two nodes with one support each are the whole of the rule: `retireGraphRowsOnlySupportedBy`
 * deletes exactly the entities nothing else supports, their attribution rows cascade with the
 * document row, and the log keeps both declarations. An edge would add a second deletion path to
 * reason about without adding a claim.
 */
import { afterAll, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import type { Database } from "../../db.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import { withClient } from "../../testing/per-run-database.js";
import { forgetDocumentRows } from "../document-consolidation.js";
import { node, shadowDriver } from "./shadow-emission-harness.js";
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

/** The document the case forgets: two declarations, each with its own source attribution. */
const FORGOTTEN: DocumentWrite = {
  label: "origin",
  nodes: [node("Alpha"), node("Beta")],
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
  "the forget path removes rows the log still declares, and states no event (S7, S13, B1)",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, FORGOTTEN);

    // The precondition the case would otherwise be true about for the wrong reason: the rows exist,
    // and the log holds the declarations that put them there.
    const before = await driver.countsOf(stackId);
    expect(before.entities).toBe(2);
    const logBefore = await readKgLog(probe.url, stackId);
    expect(logBefore.length).toBeGreaterThan(0);

    await forget(probe.url, stackId, `kg-shadow/${stackId}/${FORGOTTEN.label}.md`);

    // The rows are gone …
    const after = await driver.countsOf(stackId);
    expect(after.entities).toBe(0);
    expect(after.edges).toBe(0);

    // … and the log is exactly what it was: same length, same types, nothing Retired.
    const logAfter = await readKgLog(probe.url, stackId);
    expect(logAfter.length).toBe(logBefore.length);
    expect(logAfter.map((event) => event.eventType)).toEqual(
      logBefore.map((event) => event.eventType),
    );
    expect(logAfter.filter((event) => event.eventType.endsWith("Retired"))).toHaveLength(0);

    // … so the projection built from the log no longer matches the tables, in ONE direction.
    const measured = await measureShadowDiff(probe.url, stackId);
    console.log(describeMeasurement(measured));
    expect(measured.empty).toBe(false);
    expect(measured.diff.nodes.logNotInTable.count).toBe(2);
    expect(measured.diff.nodes.tableNotInLog.count).toBe(0);
  },
);
