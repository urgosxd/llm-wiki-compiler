/**
 * @file packages/foundation/test/graph-events/stream-identity-uniqueness.test.ts
 * @description What the stream-version unique constraint partitions on: `(stack_id, graph_kind,
 * stream_kind, stream_key, stream_version)`, which makes the two graphs two identity spaces.
 *
 * ## Why `graph_kind` has to be in the key, observed rather than argued
 *
 * Both graphs are compiled from the same sources, so a wiki page and a KG entity may carry the same
 * identity string -- and a corpus that states a different identity for each graph cannot tell
 * "the graphs are separate identity spaces" from "the fixture avoided the collision". The suite
 * therefore writes ONE identity at ONE stream version under BOTH `graph_kind`s and requires two
 * rows. Under the previous key, `(stack_id, stream_kind, stream_key, stream_version)`, the second
 * append is refused before the database sees it: the version-chain check finds the first graph's
 * version 1 and demands version 2. Bypass that check and the database refuses it too --
 * `duplicate key value violates unique constraint "graph_events_stream_version_key"`, SQLSTATE
 * `23505` -- which `append` translates into `ConcurrencyError`, telling the caller to re-read a
 * stream that never moved.
 *
 * ## Why the chain is asserted per graph, not only the two rows
 *
 * Excluding `graph_kind` from the constraint is one way to let two graphs share an identity and
 * exactly the wrong one: it would let a wiki event continue a KG stream's version chain, so a replay
 * of one graph would find versions another graph produced. The second case below states the chain
 * the store must enforce instead: each graph continues at its OWN last version, and a gap in one
 * graph's chain is refused on that graph's terms.
 */
import { expect, it } from "vitest";

import {
  EventAppendError,
  nodeStreamKey,
  type EventStore,
} from "@repo/foundation/graph-events";
import { countEvents, graphEvent, inTransaction } from "./event-store-harness.js";
import { useEventStoreSuite } from "./event-store-suite.js";

/** The one identity both graphs state, so a collision would be the graphs', not the fixture's. */
const SHARED_IDENTITY = nodeStreamKey("  Ada   Lovelace ");

/** The suite's throwaway database and the store over it. */
const suite = useEventStoreSuite();

/**
 * Run one append and hand back what it threw, without narrowing to `any`.
 *
 * @param run - The append to attempt.
 * @returns The thrown value, or `null` when nothing was thrown.
 */
async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
}

/**
 * Append one event into the suite's Stack.
 *
 * @param key - The stream key.
 * @param version - The stream version.
 * @param graphKind - Which graph the event belongs to.
 * @returns The stored events.
 */
function appendTo(
  key: string,
  version: number,
  graphKind: "kg" | "wiki",
): Promise<unknown> {
  return inTransaction(suite.harness, (tx) =>
    suite.store.append(tx, [graphEvent(key, version, { graphKind })]),
  );
}

/**
 * One graph's log for the suite's Stack.
 *
 * @param graphKind - Which graph's events are wanted.
 * @returns The events, in registration order.
 */
function logOf(graphKind: "kg" | "wiki"): ReturnType<EventStore["readFrom"]> {
  return suite.store.readFrom(suite.harness.stackId, graphKind, "0");
}

it("append: holds one identity at version 1 in BOTH graphs without a lost race", async () => {
  const before = await countEvents(suite.harness);
  await appendTo(SHARED_IDENTITY, 1, "kg");
  await appendTo(SHARED_IDENTITY, 1, "wiki");

  const kg = await logOf("kg");
  const wiki = await logOf("wiki");

  expect([kg[0]?.graphKind, kg[0]?.streamVersion]).toEqual(["kg", 1]);
  expect([wiki[0]?.graphKind, wiki[0]?.streamVersion]).toEqual(["wiki", 1]);
  expect(await countEvents(suite.harness)).toBe(before + 2);
  expect(kg).toHaveLength(1);
  expect(wiki).toHaveLength(1);
});

it("append: keeps each graph's version chain separate from the other graph's", async () => {
  const key = nodeStreamKey("Grace Hopper");
  await appendTo(key, 1, "kg");
  await appendTo(key, 1, "wiki");
  await appendTo(key, 2, "kg");
  await appendTo(key, 2, "wiki");
  const error = await failure(() => appendTo(key, 4, "wiki"));

  const refusal = error as EventAppendError;
  expect(refusal).toBeInstanceOf(EventAppendError);
  expect([refusal.reason, refusal.expectedVersion, refusal.actualVersion]).toEqual([
    "version-gap",
    3,
    4,
  ]);
  const kg = await logOf("kg");
  expect(kg.filter((row) => row.streamKey === key).map((row) => row.streamVersion)).toEqual([1, 2]);
});
