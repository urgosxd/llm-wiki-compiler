/**
 * @file packages/foundation/test/graph-events/event-store.test.ts
 * @description The append-only store against a real database: what an append writes and refuses,
 * and what the two reads return in which order.
 *
 * ## Why these are integration tests and not a recording handle
 *
 * Every rule asserted here is a rule the DATABASE decides: `seq` and `recorded_at` are produced by
 * the row, the stream-version conflict is a unique constraint, ordering is `order by`, and the
 * upcast chain only matters because a row can hold an older or newer `schema_version` than this
 * build reads. A recording handle would assert the SQL text this file wrote -- a tautology -- and
 * say nothing about whether Postgres accepts it or what it returns. So the suite owns a throwaway
 * container (`event-store-harness.ts`) and the store talks to a real server.
 *
 * ## Why the appender's tenant is the transaction's binding
 *
 * `append` writes `stack_id` from `app.stack_id` rather than from a parameter, so a caller cannot
 * write an event into a Stack its transaction is not bound to. The suite therefore runs through
 * `inTransaction`, which binds exactly as every production caller does.
 *
 * ## Why one flat list of `it` calls and no `describe` blocks
 *
 * The house rule caps a function at 39 lines excluding comments and blanks, and a `describe`
 * callback is a function: a nested block long enough to group these cases is a violation the gate
 * reports. The test names therefore carry the grouping (`append:`, `readStream:`, `readFrom:`) and
 * the file has no block that can grow past the cap.
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";

import {
  ConcurrencyError,
  EventAppendError,
  UpcastError,
  createEventStore,
  type EventStore,
} from "@repo/foundation/graph-events";
import {
  bindTenant,
  countEvents,
  createStack,
  deferred,
  graphEvent,
  inStackTransaction,
  inTransaction,
  startEventStoreHarness,
  waitForBlockedInsert,
  type EventStoreHarness,
} from "./event-store-harness.js";

/** The driver's own `timestamptz` text, which the contract passes through untouched. */
const RECORDED_AT_TEXT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d+\+\d{2}$/;

/** A lowercase uuid, as `gen_random_uuid` renders one. */
const EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The harness this suite owns, and the store built over it. */
let harness: EventStoreHarness;
let store: EventStore;

beforeAll(async () => {
  harness = await startEventStoreHarness();
  store = createEventStore(harness.db);
}, 120_000);

afterAll(async () => {
  await harness.stop();
}, 60_000);

/** Run one append and hand back either its result or what it threw, without narrowing to `any`. */
async function attempt(run: () => Promise<unknown>): Promise<{ value?: unknown; error?: unknown }> {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
}

it("append: returns the values the row owns, in the order the batch stated", async () => {
  const stored = await inTransaction(harness, (tx) =>
    store.append(tx, [graphEvent("node-append", 1), graphEvent("node-append", 2)]),
  );

  expect(stored.map((event) => event.streamVersion)).toEqual([1, 2]);
  expect(stored[0]?.stackId).toBe(harness.stackId);
  expect(stored[0]?.eventId).toMatch(EVENT_ID);
  expect(stored[0]?.seq).toMatch(/^\d+$/);
  expect(stored[0]?.recordedAt).toMatch(RECORDED_AT_TEXT);
  expect(stored[0]?.occurredAt).toEqual(new Date("2026-01-02T03:04:05.678Z"));
  expect(Number(stored[1]?.seq)).toBeGreaterThan(Number(stored[0]?.seq));
});

it("append: round-trips every column of the row it wrote", async () => {
  const appender = graphEvent("node-shape", 1, {
    graphKind: "wiki",
    streamKind: "edge",
    eventType: "edge.curated",
    jobId: "job-7",
    payload: { from: "alpha", to: "beta" },
    metadata: { jobId: "job-7", documentId: "doc-3", model: "extractor", sourceHash: "sha-abc" },
    occurredAt: new Date("2025-05-06T07:08:09.101Z"),
  });
  await inTransaction(harness, (tx) => store.append(tx, [appender]));

  const rows = await store.readStream(harness.stackId, "edge", "node-shape");

  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    graphKind: "wiki",
    streamKind: "edge",
    streamKey: "node-shape",
    streamVersion: 1,
    eventType: "edge.curated",
    schemaVersion: 1,
    jobId: "job-7",
    payload: { from: "alpha", to: "beta" },
    metadata: { jobId: "job-7", documentId: "doc-3", model: "extractor", sourceHash: "sha-abc" },
  });
  expect(rows[0]?.occurredAt).toBeInstanceOf(Date);
  expect(rows[0]?.occurredAt.toISOString()).toBe("2025-05-06T07:08:09.101Z");
  expect(rows[0]?.recordedAt).toMatch(RECORDED_AT_TEXT);
});

it("append: refuses an empty batch and writes nothing", async () => {
  const before = await countEvents(harness);
  const { error } = await attempt(() => inTransaction(harness, (tx) => store.append(tx, [])));

  expect(error).toBeInstanceOf(EventAppendError);
  expect((error as EventAppendError).reason).toBe("empty-batch");
  expect(await countEvents(harness)).toBe(before);
});

it("append: refuses a new stream whose first event is not version 1", async () => {
  const before = await countEvents(harness);
  const { error } = await attempt(() =>
    inTransaction(harness, (tx) => store.append(tx, [graphEvent("node-must-start-at-one", 2)])),
  );

  const refusal = error as EventAppendError;
  expect(refusal).toBeInstanceOf(EventAppendError);
  expect([refusal.reason, refusal.expectedVersion, refusal.actualVersion]).toEqual([
    "version-gap",
    1,
    2,
  ]);
  expect(await countEvents(harness)).toBe(before);
});

it("append: refuses a gap inside the batch and writes none of it", async () => {
  const before = await countEvents(harness);
  const { error } = await attempt(() =>
    inTransaction(harness, (tx) =>
      store.append(tx, [graphEvent("node-gap", 1), graphEvent("node-gap", 3)]),
    ),
  );

  const refusal = error as EventAppendError;
  expect(refusal.reason).toBe("version-gap");
  expect([refusal.streamKey, refusal.expectedVersion, refusal.actualVersion]).toEqual([
    "node-gap",
    2,
    3,
  ]);
  expect(await countEvents(harness)).toBe(before);
});

it("append: continues an existing stream at the version after its last one", async () => {
  await inTransaction(harness, (tx) => store.append(tx, [graphEvent("node-continue", 1)]));
  const stored = await inTransaction(harness, (tx) =>
    store.append(tx, [graphEvent("node-continue", 2), graphEvent("node-continue", 3)]),
  );
  expect(stored.map((event) => event.streamVersion)).toEqual([2, 3]);

  const { error } = await attempt(() =>
    inTransaction(harness, (tx) => store.append(tx, [graphEvent("node-continue", 5)])),
  );
  expect((error as EventAppendError).expectedVersion).toBe(4);
});

it("append: refuses a transaction that carries no tenant binding", async () => {
  const before = await countEvents(harness);
  const { error } = await attempt(() =>
    harness.db.transaction((tx) => store.append(tx, [graphEvent("node-unbound", 1)])),
  );

  expect(error).toBeInstanceOf(EventAppendError);
  expect((error as EventAppendError).reason).toBe("unbound-tenant");
  expect(await countEvents(harness)).toBe(before);
});

it("append: keeps a batch out of the log when the caller's transaction rolls back", async () => {
  const before = await countEvents(harness);
  const { error } = await attempt(() =>
    inTransaction(harness, async (tx) => {
      await store.append(tx, [graphEvent("node-rolled-back", 1)]);
      throw new Error("the projection refused, so the events must not survive it");
    }),
  );

  expect((error as Error).message).toContain("the projection refused");
  expect(await countEvents(harness)).toBe(before);
  expect(await store.readStream(harness.stackId, "node", "node-rolled-back")).toEqual([]);
});

it("append: turns the version the database refused into a ConcurrencyError", async () => {
  await inTransaction(harness, (tx) => store.append(tx, [graphEvent("node-race", 1)]));
  const held = deferred<void>();
  const release = deferred<void>();
  const winner = harness.db.transaction(async (tx) => {
    await bindTenant(tx, harness.stackId);
    await store.append(tx, [graphEvent("node-race", 2)]);
    held.settle(undefined);
    await release.promise;
  });

  await held.promise;
  const loser = attempt(() =>
    inTransaction(harness, (tx) => store.append(tx, [graphEvent("node-race", 2)])),
  );
  await waitForBlockedInsert(harness);
  release.settle(undefined);
  await winner;
  const { error } = await loser;

  const conflict = error as ConcurrencyError;
  expect(conflict).toBeInstanceOf(ConcurrencyError);
  expect([conflict.streamKey, conflict.streamVersion, conflict.streamKind]).toEqual([
    "node-race",
    2,
    "node",
  ]);
  expect(conflict.sqlState).toBe("23505");
  expect(await store.readStream(harness.stackId, "node", "node-race")).toHaveLength(2);
});

it("readStream: returns one stream in version order and nothing from another stream", async () => {
  await inTransaction(harness, (tx) =>
    store.append(tx, [
      graphEvent("node-order", 1),
      graphEvent("node-other", 1),
      graphEvent("node-order", 2),
      graphEvent("node-order", 3),
    ]),
  );

  const rows = await store.readStream(harness.stackId, "node", "node-order");

  expect(rows.map((row) => row.streamVersion)).toEqual([1, 2, 3]);
  expect(rows.every((row) => row.streamKey === "node-order")).toBe(true);
  expect(rows.every((row) => row.stackId === harness.stackId)).toBe(true);
  const emptyStack = await createStack(harness.db);
  expect(await store.readStream(emptyStack, "node", "node-order")).toEqual([]);
});

it("readStream: refuses an event whose schema version this build cannot read", async () => {
  // Its own Stack: a version this build cannot read poisons every whole-log read that meets it,
  // which is the point -- so it must not be met by the replay assertions below.
  const futureStack = await createStack(harness.db);
  await harness.db.execute(sql`
    insert into public.graph_events
      (stack_id, graph_kind, stream_kind, stream_key, stream_version, event_type,
       schema_version, payload, occurred_at)
    values (${futureStack}, 'kg', 'node', 'node-from-the-future', 1, 'node.declared',
            99, '{"key":"future"}'::jsonb, now())`);

  const { error } = await attempt(() =>
    store.readStream(futureStack, "node", "node-from-the-future"),
  );

  expect(error).toBeInstanceOf(UpcastError);
  expect((error as UpcastError).reason).toBe("unreadable-schema-version");
});

it("readFrom: returns one graph's log in registration order and not the other graph's", async () => {
  const replayStack = await createStack(harness.db);
  await inStackTransaction(harness, replayStack, (tx) =>
    store.append(tx, [
      graphEvent("replay-kg-1", 1, { graphKind: "kg" }),
      graphEvent("replay-wiki-1", 1, { graphKind: "wiki" }),
      graphEvent("replay-kg-2", 1, { graphKind: "kg" }),
      graphEvent("replay-wiki-2", 1, { graphKind: "wiki" }),
    ]),
  );

  const kg = await store.readFrom(replayStack, "kg", "0");
  const wiki = await store.readFrom(replayStack, "wiki", "0");
  const seqs = kg.map((row) => Number(row.seq));

  expect(kg.map((row) => row.streamKey)).toEqual(["replay-kg-1", "replay-kg-2"]);
  expect(wiki.map((row) => row.streamKey)).toEqual(["replay-wiki-1", "replay-wiki-2"]);
  expect(kg.every((row) => row.graphKind === "kg")).toBe(true);
  expect(seqs).toEqual([...seqs].sort((left, right) => left - right));
});

it("readFrom: treats the cursor as exclusive, so a resume does not re-read an event", async () => {
  const cursorStack = await createStack(harness.db);
  await inStackTransaction(harness, cursorStack, (tx) =>
    store.append(tx, [
      graphEvent("replay-cursor-1", 1, { graphKind: "kg" }),
      graphEvent("replay-cursor-2", 1, { graphKind: "kg" }),
    ]),
  );

  const all = await store.readFrom(cursorStack, "kg", "0");
  const resumed = await store.readFrom(cursorStack, "kg", all[all.length - 1]?.seq ?? "0");

  expect(all.map((row) => row.streamKey)).toEqual(["replay-cursor-1", "replay-cursor-2"]);
  expect(resumed).toEqual([]);
  expect(await store.readFrom(cursorStack, "kg", all[0]?.seq ?? "0")).toHaveLength(all.length - 1);
});

it("readFrom: reads only the Stack it was given", async () => {
  const otherStack = await createStack(harness.db);
  await inStackTransaction(harness, otherStack, (tx) =>
    store.append(tx, [graphEvent("replay-other-stack", 1, { graphKind: "kg" })]),
  );

  const harnessLog = await store.readFrom(harness.stackId, "kg", "0");
  const otherLog = await store.readFrom(otherStack, "kg", "0");

  expect(otherLog.map((row) => row.streamKey)).toEqual(["replay-other-stack"]);
  expect(harnessLog.every((row) => row.streamKey !== "replay-other-stack")).toBe(true);
});
