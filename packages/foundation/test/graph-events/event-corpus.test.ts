/**
 * @file packages/foundation/test/graph-events/event-corpus.test.ts
 * @description The corpus's own claims: every stream key is DERIVED, the re-typed edge is a new
 * stream rather than an update (spec S3), and the edge that states no claim force is really in the
 * fixture.
 *
 * ## Why the corpus needs a test of its own
 *
 * A fixture that quietly drifted would make every replay suite measure the drift instead of the
 * replay: a hand-written key that stopped matching `stream-key.ts`, or a re-typing that reused the
 * first edge's key, would still fold into a plausible state. So the derivation is re-run here from
 * the raw identities and compared against what the corpus states, the re-typed edge is proven to
 * open its own stream at its own version 1, and the null-component edge is proven to be the one
 * that used to be unappendable -- a JSON array with two `null` elements and no raw control
 * character, which is what makes it storable at all.
 *
 * Nothing here touches a database: these are facts about the fixture, and the database half -- the
 * gap, the isolation, the fold -- belongs to `replay.test.ts`, which seeds it.
 */
import { expect, it } from "vitest";

import { edgeStreamKey, nodeStreamKey } from "@repo/foundation/graph-events";
import {
  CORPUS_COMMITTED,
  CORPUS_IDENTITIES,
  CORPUS_STREAMS,
  EVENT_CORPUS,
  buildEventCorpus,
  type CorpusEvent,
} from "./event-corpus.js";

/** Every corpus event, committed and rolled back, in the corpus's own order. */
const EVERY_EVENT: readonly CorpusEvent[] = [
  ...EVENT_CORPUS.beforeRollback,
  ...EVENT_CORPUS.rolledBack,
  ...EVENT_CORPUS.afterRollback,
  ...EVENT_CORPUS.otherGraphKind,
];

it("derives every stream key through the contract's builders", () => {
  expect(CORPUS_STREAMS.ada).toBe(nodeStreamKey(CORPUS_IDENTITIES.ada));
  expect(CORPUS_STREAMS.babbage).toBe(nodeStreamKey(CORPUS_IDENTITIES.babbage));
  expect(CORPUS_STREAMS.collaboration).toBe(edgeStreamKey(CORPUS_IDENTITIES.collaboration));
  expect(CORPUS_STREAMS.correspondence).toBe(edgeStreamKey(CORPUS_IDENTITIES.correspondence));
  expect(CORPUS_STREAMS.admiration).toBe(edgeStreamKey(CORPUS_IDENTITIES.admiration));
  expect(CORPUS_STREAMS.ada).toBe('["ada lovelace"]');
  expect(CORPUS_STREAMS.collaboration).toBe(
    '["ada lovelace","charles babbage","collaborated with","positive","asserted"]',
  );
});

it("states the null-component edge the previous encoding could not store", () => {
  const key = CORPUS_STREAMS.admiration;
  const created = EVERY_EVENT.filter((event) => event.label === "admiration-created");

  expect(key).toBe('["ada lovelace","charles babbage","admired",null,null]');
  expect([...key].some((character) => character.charCodeAt(0) < 0x20)).toBe(false);
  expect(created.map((event) => event.envelope.streamKind)).toEqual(["edge"]);
  expect(created.map((event) => event.envelope.streamVersion)).toEqual([1]);
});

it("opens a NEW stream when the edge is re-typed, rather than updating the first one", () => {
  const created = EVERY_EVENT.filter((event) => event.label === "collaboration-created");
  const retyped = EVERY_EVENT.filter((event) => event.label === "correspondence-created");

  expect(CORPUS_STREAMS.collaboration).not.toBe(CORPUS_STREAMS.correspondence);
  expect(created.map((event) => event.envelope.streamVersion)).toEqual([1]);
  expect(retyped.map((event) => event.envelope.streamVersion)).toEqual([1]);
  expect(retyped[0]?.envelope.eventType).toBe(created[0]?.envelope.eventType);
});

it("states each stream's versions as an unbroken chain from one", () => {
  const versions = new Map<string, number[]>();
  for (const event of EVERY_EVENT) {
    const identity = `${event.envelope.graphKind}\u0000${event.envelope.streamKind}\u0000${event.envelope.streamKey}`;
    versions.set(identity, [...(versions.get(identity) ?? []), event.envelope.streamVersion]);
  }

  for (const chain of versions.values()) {
    expect(chain).toEqual(chain.map((_, index) => index + 1));
  }
  expect(versions.size).toBe(6);
});

it("states one identity string in BOTH graphs at the same stream version", () => {
  const other = EVENT_CORPUS.otherGraphKind[0]?.envelope;
  const kgAda = CORPUS_COMMITTED.filter((event) => event.envelope.streamKey === CORPUS_STREAMS.ada);

  expect(other?.graphKind).toBe("wiki");
  expect(other?.streamKey).toBe(CORPUS_STREAMS.ada);
  expect(other?.streamVersion).toBe(1);
  expect(kgAda.map((event) => event.envelope.streamVersion)).toEqual([1]);
  expect(kgAda.every((event) => event.envelope.graphKind === "kg")).toBe(true);
  expect(EVENT_CORPUS.otherGraphKind).toHaveLength(1);
});

it("builds the same corpus every time it is asked", () => {
  expect(buildEventCorpus()).toEqual(buildEventCorpus());
  expect(buildEventCorpus()).toEqual(EVENT_CORPUS);
  expect(CORPUS_COMMITTED.map((event) => event.label)).toEqual([
    "ada-declared",
    "babbage-declared",
    "collaboration-created",
    "correspondence-created",
    "admiration-created",
    "collaboration-retired",
  ]);
});
