/**
 * @file packages/foundation/test/graph-events/replay.test.ts
 * @description What a replay answers, folded over the corpus against a real database: the order it
 * consumes the log in, the graph it refuses to leave, the `seq` gap it tolerates, the window it
 * honours, and the property that folds the same log twice into the same state.
 *
 * ## Why the corpus is folded here instead of a hand-built event list
 *
 * A replay is only as good as the log it reads, and a log of one node and one edge would not
 * distinguish "filters by `graph_kind`" from "reads everything" — the foreign row has to sit INSIDE
 * the window, and a `seq` gap has to be produced by a real rolled-back append rather than typed as
 * a string. `event-corpus.ts` builds exactly that, from the contract's own stream-key builders, and
 * this file is where it is folded: a fixture nobody folds is not evidence.
 *
 * ## Why the arity test exists, and what it can and cannot see
 *
 * Spec S7's counterpart on the write side is that a step may read the event and the state it was
 * given, and nothing else -- not the clock, not the database, not the read model. A signature
 * cannot prove purity, but it can prove the harness hands the projector exactly two arguments, and
 * that is the half a later refactor would break first (a third `context` argument is how a read
 * model reaches a projection). So the harness is observed from inside `apply`, where a wider call
 * would be counted.
 */
import { afterAll, beforeAll, expect, expectTypeOf, it } from "vitest";

import {
  createEventStore,
  replayAll,
  type EventStore,
  type EventSeq,
  type Projector,
  type StoredEvent,
} from "@repo/foundation/graph-events";
import {
  CORPUS_COMMITTED,
  CORPUS_GRAPH_KIND,
  CORPUS_STREAMS,
  corpusProjector,
  seedEventCorpus,
  type SeededCorpus,
} from "./event-corpus.js";
import { startEventStoreHarness, type EventStoreHarness } from "./event-store-harness.js";

/** A state that records the registration order the replay consumed, and nothing else. */
interface TraceState {
  readonly seqs: readonly EventSeq[];
}

/**
 * A projector that keeps the `seq` of every event it was handed, in the order it was handed them.
 *
 * Not idempotent by design -- it is the ORDER device, used once per test, while
 * {@link corpusProjector} is the state that must survive a second pass.
 *
 * @returns A projector over {@link TraceState}.
 */
function traceProjector(): Projector<TraceState> {
  return {
    name: "replay-trace",
    initialState: () => ({ seqs: [] }),
    apply(state, event) {
      return { seqs: [...state.seqs, event.seq] };
    },
  };
}

/** The harness this suite owns, the store over it, and the seeded corpus. */
let harness: EventStoreHarness;
let store: EventStore;
let seeded: SeededCorpus;

beforeAll(async () => {
  harness = await startEventStoreHarness();
  store = createEventStore(harness.db);
  seeded = await seedEventCorpus(store, harness);
}, 180_000);

afterAll(async () => {
  await harness.stop();
}, 60_000);

it("declares apply as a function of exactly the state and the event", () => {
  expectTypeOf<Projector<number>["apply"]>().parameters.toEqualTypeOf<
    [number, StoredEvent<unknown>]
  >();
});

it("folds the log in seq order and reports the last seq it consumed", async () => {
  const outcome = await replayAll(store, traceProjector(), {
    stackId: seeded.stackId,
    graphKind: CORPUS_GRAPH_KIND,
  });

  expect(outcome.consumed).toBe(CORPUS_COMMITTED.length);
  expect(outcome.lastSeq).toBe(seeded.committedSeqs[seeded.committedSeqs.length - 1]);
  expect(outcome.state.seqs).toEqual(seeded.committedSeqs);
  const ascending = outcome.state.seqs.map(Number);
  expect(ascending).toEqual([...ascending].sort((left, right) => left - right));
});

it("hands the projector exactly two arguments per event", async () => {
  const arities: number[] = [];
  const recorder: Projector<number> = {
    name: "replay-arity",
    initialState: () => 0,
    apply: (...args: [number, StoredEvent<unknown>]) => {
      arities.push(args.length);
      return args[0] + 1;
    },
  };

  const outcome = await replayAll(store, recorder, {
    stackId: seeded.stackId,
    graphKind: CORPUS_GRAPH_KIND,
  });

  expect(outcome.state).toBe(CORPUS_COMMITTED.length);
  expect(arities).toEqual(CORPUS_COMMITTED.map(() => 2));
});

it("never folds an event of the other graph kind, which sits inside the window", async () => {
  const kgWindow = await replayAll(store, traceProjector(), {
    stackId: seeded.stackId,
    graphKind: CORPUS_GRAPH_KIND,
  });
  const kg = await replayAll(store, corpusProjector(), {
    stackId: seeded.stackId,
    graphKind: CORPUS_GRAPH_KIND,
  });
  const wiki = await replayAll(store, corpusProjector(), {
    stackId: seeded.stackId,
    graphKind: "wiki",
  });

  expect(kgWindow.state.seqs).not.toContain(seeded.otherGraphSeq);
  expect(Number(seeded.otherGraphSeq)).toBeLessThan(Number(kgWindow.lastSeq));
  expect(Object.keys(wiki.state.lastEventType)).toEqual([CORPUS_STREAMS.ada]);
  expect(wiki.state.lastEventType[CORPUS_STREAMS.ada]).toBe("page.compiled");
  expect(kg.state.lastEventType[CORPUS_STREAMS.ada]).toBe("node.declared");
});

it("tolerates the seq gap a rolled-back append leaves, and folds every committed event", async () => {
  const { gap } = seeded;
  const outcome = await replayAll(store, traceProjector(), {
    stackId: seeded.stackId,
    graphKind: CORPUS_GRAPH_KIND,
  });

  expect(Number(gap.after)).toBeGreaterThan(Number(gap.before) + 1);
  expect(outcome.state.seqs).toEqual(seeded.committedSeqs);
  expect(outcome.consumed).toBe(CORPUS_COMMITTED.length);
  expect(gap.before).toBe(seeded.committedSeqs[1]);
});

it("treats fromSeq as an exclusive cursor and upToSeq as an inclusive bound", async () => {
  const resumed = await replayAll(store, traceProjector(), {
    stackId: seeded.stackId,
    graphKind: CORPUS_GRAPH_KIND,
    fromSeq: seeded.committedSeqs[1],
  });
  const bounded = await replayAll(store, traceProjector(), {
    stackId: seeded.stackId,
    graphKind: CORPUS_GRAPH_KIND,
    upToSeq: seeded.committedSeqs[2],
  });

  expect(resumed.state.seqs).toEqual(seeded.committedSeqs.slice(2));
  expect(resumed.lastSeq).toBe(seeded.committedSeqs[seeded.committedSeqs.length - 1]);
  expect(bounded.state.seqs).toEqual(seeded.committedSeqs.slice(0, 3));
  expect(bounded.lastSeq).toBe(seeded.committedSeqs[2]);
});

it("folds nothing, and reports the cursor it started from, when the window is empty", async () => {
  const lastSeq = seeded.committedSeqs[seeded.committedSeqs.length - 1] ?? "0";
  const outcome = await replayAll(store, corpusProjector(), {
    stackId: seeded.stackId,
    graphKind: CORPUS_GRAPH_KIND,
    fromSeq: lastSeq,
  });

  expect(outcome.consumed).toBe(0);
  expect(outcome.lastSeq).toBe(lastSeq);
  expect(outcome.state).toEqual(corpusProjector().initialState());
});

it("leaves the same state when the same log is folded twice into one projection", async () => {
  const projector = corpusProjector();
  const once = await replayAll(store, projector, {
    stackId: seeded.stackId,
    graphKind: CORPUS_GRAPH_KIND,
  });
  const twice = await replayAll(store, projector, {
    stackId: seeded.stackId,
    graphKind: CORPUS_GRAPH_KIND,
  });

  expect(twice.state).toEqual(once.state);
  expect(twice.state.lastEventType[CORPUS_STREAMS.collaboration]).toBe("edge.retired");
  expect(twice.state.lastEventType[CORPUS_STREAMS.correspondence]).toBe("edge.created");
  expect(twice.state.lastEventType[CORPUS_STREAMS.admiration]).toBe("edge.created");
  expect(Object.keys(twice.state.lastEventType)).toHaveLength(5);
});
