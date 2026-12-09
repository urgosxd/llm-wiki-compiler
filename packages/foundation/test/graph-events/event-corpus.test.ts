/**
 * @file packages/foundation/test/graph-events/event-corpus.test.ts
 * @description The corpus's own two claims: every stream key is DERIVED, and the re-typed edge is a
 * new stream rather than an update (spec S3).
 *
 * ## Why the corpus needs a test of its own
 *
 * A fixture that quietly drifted would make every replay suite measure the drift instead of the
 * replay: a hand-written key that stopped matching `stream-key.ts`, or a re-typing that reused the
 * first edge's key, would still fold into a plausible state. So the derivation is re-run here from
 * the raw identities and compared against what the corpus states, and the re-typed edge is proven to
 * open its own stream at its own version 1.
 *
 * Nothing here touches a database: these are facts about the fixture, and the database half -- the
 * gap, the isolation, the fold -- belongs to `replay.test.ts`, which seeds it.
 */
import { expect, it } from "vitest";

import { STREAM_KEY_COMPONENT_SEPARATOR, edgeStreamKey, nodeStreamKey } from "@repo/foundation/graph-events";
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
  expect(CORPUS_STREAMS.enginePage).toBe(nodeStreamKey(CORPUS_IDENTITIES.enginePage));
  expect(CORPUS_STREAMS.ada).toBe("ada lovelace");
  expect(CORPUS_STREAMS.collaboration).toContain(STREAM_KEY_COMPONENT_SEPARATOR);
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
  expect(versions.size).toBe(5);
});

it("assigns the other graph kind to a stream of its own, so the filter can be observed", () => {
  const other = EVENT_CORPUS.otherGraphKind[0]?.envelope;
  const kgKeys = CORPUS_COMMITTED.map((event) => event.envelope.streamKey);

  expect(other?.graphKind).toBe("wiki");
  expect(kgKeys).not.toContain(other?.streamKey);
  expect(EVENT_CORPUS.otherGraphKind).toHaveLength(1);
  expect(CORPUS_COMMITTED.every((event) => event.envelope.graphKind === "kg")).toBe(true);
});

it("builds the same corpus every time it is asked", () => {
  expect(buildEventCorpus()).toEqual(buildEventCorpus());
  expect(buildEventCorpus()).toEqual(EVENT_CORPUS);
  expect(CORPUS_COMMITTED.map((event) => event.label)).toEqual([
    "ada-declared",
    "babbage-declared",
    "collaboration-created",
    "correspondence-created",
    "collaboration-retired",
  ]);
});
