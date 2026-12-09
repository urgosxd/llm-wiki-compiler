/**
 * @file packages/foundation/test/graph-events/stream-identity-encoding.test.ts
 * @description The stream-key encoding held to the one property only the DATABASE can decide: every
 * key the derivation produces is a value Postgres will store and hand back unchanged.
 *
 * ## Why this suite needs a real server and `stream-key.test.ts` does not
 *
 * `stream-key.test.ts` asserts the derivation's shape; it cannot observe that a `text` column
 * REFUSES `U+0000`. That refusal is the whole of the defect this file exists for: the previous
 * encoding spelled an absent polarity or modality as a sentinel that began with `U+0000`, so an
 * edge that stated neither derived a key no row could hold, and the failure surfaced as
 * `invalid byte sequence for encoding "UTF8": 0x00` (SQLSTATE `22021`) from the version probe
 * `append` runs before its insert -- far from the derivation that caused it.
 *
 * ## Why the components below carry the characters the old scheme reserved
 *
 * A node called `ad\u0000a` or a type containing the old separator was REFUSED, which made the
 * encoding's legality a property of the caller's data. The JSON-array encoding escapes those
 * characters instead, so the two claims are: the key holds no raw control character, and the value
 * survives a write and a read unchanged. Asserting only the first would miss a lossy escape;
 * asserting only the second would pass for a scheme that stored a raw `U+001F` and merely worked.
 */
import { expect, it } from "vitest";

import {
  edgeStreamKey,
  nodeStreamKey,
  type EdgeIdentity,
} from "@repo/foundation/graph-events";
import { graphEvent, inTransaction } from "./event-store-harness.js";
import { useEventStoreSuite, type EventStoreSuite } from "./event-store-suite.js";

/** An edge that states no polarity and no modality: the composite that was unappendable. */
const CLAIMLESS_EDGE: EdgeIdentity = {
  from: "Ada Lovelace",
  to: "Analytical Engine",
  type: "Designed",
  polarity: null,
  modality: null,
};

/** A component carrying `U+0000`, `U+001F`, `U+0019`, a quote and a backslash. */
const HOSTILE_COMPONENT = "ad\u0000a\u001flu\u0019\"x\\y";

/** The harness this suite owns, and the store built over it. */
const suite: EventStoreSuite = useEventStoreSuite();

/** Whether a string carries a character a `text` column cannot hold, or any other control. */
function hasRawControlCharacter(value: string): boolean {
  return [...value].some((character) => character.charCodeAt(0) < 0x20);
}

it("append: stores an edge whose polarity and modality are both null, and reads it back", async () => {
  const key = edgeStreamKey(CLAIMLESS_EDGE);

  const stored = await inTransaction(suite.harness, (tx) =>
    suite.store.append(tx, [graphEvent(key, 1, { streamKind: "edge", eventType: "edge.created" })]),
  );
  const rows = await suite.store.readStream(suite.harness.stackId, "edge", key);

  expect(stored[0]?.streamKey).toBe(key);
  expect(rows).toHaveLength(1);
  expect(rows[0]?.streamKey).toBe(key);
  expect(hasRawControlCharacter(key)).toBe(false);
  expect(JSON.parse(key)).toEqual([
    "ada lovelace",
    "analytical engine",
    "designed",
    null,
    null,
  ]);
});

it("append: stores a component carrying control characters, a quote and a backslash", async () => {
  const key = nodeStreamKey(HOSTILE_COMPONENT);

  await inTransaction(suite.harness, (tx) => suite.store.append(tx, [graphEvent(key, 1)]));
  const rows = await suite.store.readStream(suite.harness.stackId, "node", key);

  expect(hasRawControlCharacter(key)).toBe(false);
  expect(rows).toHaveLength(1);
  expect(rows[0]?.streamKey).toBe(key);
  expect(JSON.parse(key)).toEqual([HOSTILE_COMPONENT]);
});
