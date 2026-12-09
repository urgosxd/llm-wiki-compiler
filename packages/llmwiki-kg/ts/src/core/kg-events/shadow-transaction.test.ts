/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/shadow-transaction.test.ts
 * @description T5's two transaction claims, observed: the events and the projection rows are ONE
 * transaction (S8), and a stream version another writer took is the typed `ConcurrencyError` S5
 * designs, never a raw driver refusal.
 *
 * ## Why the atomicity case needs a CONTROL beside it
 *
 * "Both are absent after the failure" is also true of a build that appends nothing at all, so a
 * test that only asserts the absence is green for the wrong reason. The control case therefore
 * asserts the same writes leave rows AND events when nothing fails, and the failure case states the
 * same numbers as zeros. One case cannot pass while the other's premise is false.
 *
 * ## Why the two conflicts are staged differently
 *
 * They are different refusals, and the difference is the point.
 *
 * - INSIDE one transaction the store refuses a repeated version BEFORE any statement runs: it reads
 *   the streams it is about to touch through the caller's own transaction, which can see this
 *   transaction's uncommitted appends, and reports `version-gap`. That is the bug an emitter
 *   without a version map would produce, and it is caught early.
 * - ACROSS two transactions the chain read cannot see the other session's uncommitted row, so the
 *   loser reaches the unique index and blocks until the winner commits. The DATABASE then refuses
 *   it, and the store translates SQLSTATE `23505` on
 *   `graph_events_graph_stream_version_key` into `ConcurrencyError` — which is the only race a
 *   caller may retry, and the reason the SQLSTATE must not surface as itself.
 */
import { afterAll, describe, expect, it } from "vitest";

import { ConcurrencyError, EventAppendError, nodeStreamKey } from "@repo/foundation/graph-events";

import { suiteDatabase } from "../../testing/suite-database.js";
import {
  edge,
  node,
  raceOneStream,
  repeatVersionOne,
  shadowDriver,
  sqlStateOf,
  writeWithRefusedSupport,
} from "./shadow-emission-harness.js";

/** This process's database, and the gate for the block below. */
const probe = await suiteDatabase("The shadow-emission transaction suite needs a Postgres database.");

/** The observer for this process's database, and the fixtures it owns. */
const driver = shadowDriver(probe.url);

afterAll(async () => {
  if (probe.skipReason === false) await driver.dropFixtureStacks();
});

describe.skipIf(probe.skipReason !== false)("the log and the projection are one transaction", () => {
  it("lands the projection rows and the events together when nothing fails", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, {
      label: "first",
      nodes: [node("Alpha"), node("Beta")],
      edges: [edge("Alpha", "Beta", "RELATES_TO")],
    });

    expect(await driver.countsOf(stackId)).toEqual({ entities: 2, edges: 1, events: 8 });
  });

  it("leaves neither the rows nor the events when the support insert is refused", async () => {
    const stackId = await driver.newStack();
    const refusal = await writeWithRefusedSupport(probe.url, stackId);

    expect(sqlStateOf(refusal)).toBe("23503");
    expect(await driver.countsOf(stackId)).toEqual({ entities: 0, edges: 0, events: 0 });
  });
});

describe.skipIf(probe.skipReason !== false)("a stream version is refused by the contract, not raw", () => {
  it("refuses a repeated version inside one transaction as a version gap", async () => {
    const stackId = await driver.newStack();
    const refusal = (await repeatVersionOne(probe.url, stackId)) as EventAppendError;

    expect(refusal).toBeInstanceOf(EventAppendError);
    expect([refusal.reason, refusal.expectedVersion, refusal.actualVersion]).toEqual([
      "version-gap",
      2,
      1,
    ]);
    expect(sqlStateOf(refusal)).toBeUndefined();
  });

  it("raises the typed ConcurrencyError when two transactions race on one stream", async () => {
    const stackId = await driver.newStack();
    const refusal = (await raceOneStream(probe.url, stackId)) as ConcurrencyError;

    expect(refusal).toBeInstanceOf(ConcurrencyError);
    expect([refusal.name, refusal.streamKey, refusal.streamVersion]).toEqual([
      "ConcurrencyError",
      nodeStreamKey("racing subject"),
      1,
    ]);
    expect(refusal.sqlState).toBe("23505");
    expect((refusal as unknown as { code?: string }).code).toBeUndefined();
    expect(await driver.eventsOf(stackId)).toHaveLength(1);
  });
});
