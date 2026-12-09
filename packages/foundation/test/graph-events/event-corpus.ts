/**
 * @file packages/foundation/test/graph-events/event-corpus.ts
 * @description The deterministic event corpus every graph-event suite folds: two nodes, an edge
 * created, the same edge re-typed (a NEW stream), that edge retired, a `seq` gap left by a
 * rolled-back append, and one event of the other `graph_kind`.
 *
 * ## Why this is built from the contract's own builders and never from strings
 *
 * A hand-written `stream_key` is a second definition of stream identity that agrees with
 * `stream-key.ts` until the day it does not: the normalization rules (trim, collapse whitespace
 * runs, lowercase) and the JSON-array composite are exactly the parts a hand-written literal cannot
 * check, and a corpus whose keys are literals would keep passing while the real derivation moved.
 * So every key here comes from `nodeStreamKey`/`edgeStreamKey` over the raw identities in
 * {@link CORPUS_IDENTITIES}, and the re-typed edge is a different key because the derivation says
 * so, not because two literals were typed differently (spec S3).
 *
 * ## What each segment is for
 *
 * - `beforeRollback` / `afterRollback` are committed, in that order, and together they are the kg
 *   graph's whole history: five events over four streams.
 * - `rolledBack` is appended BETWEEN the two and then the transaction is rolled back. The row never
 *   exists, so the log is not wrong -- but the identity counter is not transactional, so the values
 *   it consumed are gone and `afterRollback`'s first `seq` is more than one past `beforeRollback`'s
 *   last. That gap is spec S4's own subject, and it is produced here by the database rather than
 *   stated as a string.
 * - `otherGraphKind` is one `wiki` event registered BETWEEN the rolled-back append and
 *   `afterRollback`, i.e. INSIDE the kg graph's `seq` window. Interleaving it is the point: a
 *   replay that filtered by `graph_kind` would still produce a plausible-looking result if the
 *   foreign row sat at the end of the log, and a replay that forgot to filter is only caught when
 *   the row is in the middle.
 *
 * ## Why the other graph REUSES a kg stream key
 *
 * The uniqueness the schema implements is `(stack_id, graph_kind, stream_kind, stream_key,
 * stream_version)`, so `graph_kind` is part of the stream's identity: the two graphs are two
 * identity spaces even though they share this log. The wiki event therefore reuses the SAME identity
 * string as a kg node, at the SAME stream version -- the pair proves the two spaces coexist rather
 * than demonstrating that a fixture can avoid the collision. Under the previous key, which omitted
 * `graph_kind`, this pairing was unwritable: the second append was refused as a version conflict,
 * and the isolation it proves is now the key's, not a filter's alone.
 *
 * ## The null composite component is stated here ON PURPOSE
 *
 * One edge (`admiration`) states `polarity: null` and `modality: null`, so its key carries two JSON
 * `null` elements. That case used to be unappendable -- the previous encoding marked absence with a
 * sentinel beginning `U+0000`, and Postgres refuses that character in a `text` value, measured as
 * `invalid byte sequence for encoding "UTF8": 0x00` (SQLSTATE 22021) from the stream-version probe
 * `append` runs before its insert. The encoding is now a JSON array, which escapes control
 * characters, so the case that could not be stored is in the corpus where a regression in the
 * encoding fails this fixture instead of being rediscovered by a caller.
 */
import { edgeStreamKey, nodeStreamKey, type Projector } from "@repo/foundation/graph-events";
import { SCHEMA_VERSION } from "@repo/foundation/graph-events";
import type {
  EventSeq,
  GraphEventEnvelope,
  GraphKind,
  StoredEvent,
} from "@repo/foundation/graph-events";
import { createStack, inStackTransaction, type EventStoreHarness } from "./event-store-harness.js";
import type { EventStore } from "@repo/foundation/graph-events";

/** The raw identities the corpus states, before any derivation. */
export const CORPUS_IDENTITIES = {
  /** The first node's identity, spelled with the case and spacing the derivation normalizes. */
  ada: "  Ada   Lovelace ",
  /** The second node's identity. */
  babbage: "Charles Babbage",
  /** The edge as first stated: A collaborated with B. */
  collaboration: {
    from: "Ada Lovelace",
    to: "Charles Babbage",
    type: "collaborated with",
    polarity: "positive",
    modality: "asserted",
  },
  /** The SAME two nodes re-typed: A corresponded with B. A different claim, so a different stream. */
  correspondence: {
    from: "Ada Lovelace",
    to: "Charles Babbage",
    type: "corresponded with",
    polarity: "positive",
    modality: "asserted",
  },
  /** The SAME two nodes with NO polarity and NO modality: the composite that used to be unappendable. */
  admiration: {
    from: "Ada Lovelace",
    to: "Charles Babbage",
    type: "admired",
    polarity: null,
    modality: null,
  },
} as const;

/** The stream keys the contract's own builders derive from {@link CORPUS_IDENTITIES}. */
export const CORPUS_STREAMS = {
  ada: nodeStreamKey(CORPUS_IDENTITIES.ada),
  babbage: nodeStreamKey(CORPUS_IDENTITIES.babbage),
  collaboration: edgeStreamKey(CORPUS_IDENTITIES.collaboration),
  correspondence: edgeStreamKey(CORPUS_IDENTITIES.correspondence),
  admiration: edgeStreamKey(CORPUS_IDENTITIES.admiration),
} as const;

/** One corpus event: the label that says which fact it is, and the envelope that states it. */
export interface CorpusEvent {
  /** What this event is, in the corpus's own vocabulary (`ada-declared`, `collaboration-retired`). */
  readonly label: string;
  /** The event itself, ready to append. */
  readonly envelope: GraphEventEnvelope<Record<string, unknown>>;
}

/** The corpus, split by what the seeder must do with each part. */
export interface EventCorpus {
  /** Committed kg events that come BEFORE the rolled-back append. */
  readonly beforeRollback: readonly CorpusEvent[];
  /** Appended and then rolled back, so the rows never exist and their `seq` values never return. */
  readonly rolledBack: readonly CorpusEvent[];
  /** Committed kg events that come AFTER the rolled-back append and the other graph's event. */
  readonly afterRollback: readonly CorpusEvent[];
  /** One event of the other `graph_kind`, registered inside the kg graph's `seq` window. */
  readonly otherGraphKind: readonly CorpusEvent[];
}

/**
 * One corpus event, with everything but its identity and version defaulted.
 *
 * The defaults are stated once so a reader can tell the corpus's varying facts (identity, version,
 * event type, graph) from its fixed ones (provenance, schema version).
 *
 * @param label - What this event is, in the corpus's vocabulary.
 * @param streamKey - The stream key the contract's builders derived.
 * @param streamVersion - The version this event registers.
 * @param overrides - The fields this event states differently.
 * @returns The labelled event.
 */
function corpusEvent(
  label: string,
  streamKey: string,
  streamVersion: number,
  overrides: Partial<GraphEventEnvelope<Record<string, unknown>>> = {},
): CorpusEvent {
  const envelope: GraphEventEnvelope<Record<string, unknown>> = {
    graphKind: "kg",
    streamKind: "node",
    streamKey,
    streamVersion,
    eventType: "node.declared",
    schemaVersion: SCHEMA_VERSION,
    jobId: "job-corpus",
    payload: { label, streamKey, streamVersion },
    metadata: {
      jobId: "job-corpus",
      documentId: "doc-corpus",
      model: "corpus-fixture",
      sourceHash: `sha256:${label}`,
    },
    occurredAt: new Date("2026-02-01T09:00:00.000Z"),
    ...overrides,
  };
  return { label, envelope };
}

/**
 * One corpus event with its `occurred_at` moved.
 *
 * Every event gets its own instant, in registration order, so a suite that confused `occurred_at`
 * with `seq` would be reading a different order rather than the same one twice (S4).
 *
 * @param event - The event to move.
 * @param second - Its position in `occurred_at`, from zero.
 * @returns The event, with only that instant changed.
 */
function atSecond(event: CorpusEvent, second: number): CorpusEvent {
  const suffix = String(second).padStart(2, "0");
  return {
    label: event.label,
    envelope: { ...event.envelope, occurredAt: new Date(`2026-02-01T09:00:${suffix}.000Z`) },
  };
}

/**
 * Build the corpus.
 *
 * A function rather than a frozen object so a suite can prove the corpus is deterministic by
 * building it twice and comparing, and so no suite can mutate the copy another suite reads.
 *
 * @returns The corpus, in the order the seeder must append it.
 */
export function buildEventCorpus(): EventCorpus {
  const steps: readonly CorpusEvent[] = [
    corpusEvent("ada-declared", CORPUS_STREAMS.ada, 1),
    corpusEvent("babbage-declared", CORPUS_STREAMS.babbage, 1),
    corpusEvent("ada-renamed-by-a-rolled-back-append", CORPUS_STREAMS.ada, 2, {
      eventType: "node.renamed",
    }),
    corpusEvent("collaboration-created", CORPUS_STREAMS.collaboration, 1, {
      streamKind: "edge",
      eventType: "edge.created",
    }),
    corpusEvent("correspondence-created", CORPUS_STREAMS.correspondence, 1, {
      streamKind: "edge",
      eventType: "edge.created",
    }),
    corpusEvent("admiration-created", CORPUS_STREAMS.admiration, 1, {
      streamKind: "edge",
      eventType: "edge.created",
    }),
    corpusEvent("collaboration-retired", CORPUS_STREAMS.collaboration, 2, {
      streamKind: "edge",
      eventType: "edge.retired",
    }),
  ].map((event, index) => atSecond(event, index));
  const wiki = corpusEvent("ada-page-compiled", CORPUS_STREAMS.ada, 1, {
    graphKind: "wiki",
    eventType: "page.compiled",
  });
  return {
    beforeRollback: steps.slice(0, 2),
    rolledBack: steps.slice(2, 3),
    afterRollback: steps.slice(3),
    otherGraphKind: [atSecond(wiki, steps.length)],
  };
}

/** The corpus every suite folds. Rebuilt on import, never mutated by a suite. */
export const EVENT_CORPUS: EventCorpus = buildEventCorpus();

/** Every event the seed commits into the kg graph, in registration order. */
export const CORPUS_COMMITTED: readonly CorpusEvent[] = [
  ...EVENT_CORPUS.beforeRollback,
  ...EVENT_CORPUS.afterRollback,
];

/** What a seeded corpus reports back, so a suite asserts on observations instead of on strings. */
export interface SeededCorpus {
  /** The Stack the corpus events belong to: its own, so no other suite's rows are in the window. */
  readonly stackId: string;
  /** The `seq` of every committed kg event, in registration order. */
  readonly committedSeqs: readonly EventSeq[];
  /** The two committed `seq` values the rolled-back append sat between. */
  readonly gap: { readonly before: EventSeq; readonly after: EventSeq };
  /** The `seq` of the one event belonging to the other `graph_kind`. */
  readonly otherGraphSeq: EventSeq;
}

/** Thrown to force a transaction's rollback, and caught by the seeder so no suite sees it. */
class CorpusRollback extends Error {}

/**
 * Seed the corpus into a Stack of its own, in the order that makes its facts observable.
 *
 * The order is the corpus: the rolled-back append must come after the first batch and before the
 * other graph's event, because both of those facts are about what happened around it.
 *
 * @param store - The store under test.
 * @param harness - The throwaway database the corpus is seeded into.
 * @returns The Stack and the `seq` values the assertions are about.
 * @throws When a segment states a different graph or stream kind, so the corpus is not miscounted.
 */
export async function seedEventCorpus(
  store: EventStore,
  harness: EventStoreHarness,
): Promise<SeededCorpus> {
  const stackId = await createStack(harness.db);
  const before = await appendAll(store, harness, stackId, EVENT_CORPUS.beforeRollback);
  await appendAndRollBack(store, harness, stackId, EVENT_CORPUS.rolledBack);
  const other = await appendAll(store, harness, stackId, EVENT_CORPUS.otherGraphKind);
  const after = await appendAll(store, harness, stackId, EVENT_CORPUS.afterRollback);
  const committedSeqs = [...before, ...after].map((event) => event.seq);
  const gap = { before: before[before.length - 1]?.seq ?? "0", after: after[0]?.seq ?? "0" };
  const otherGraphSeq = other[0]?.seq ?? "0";
  return { stackId, committedSeqs, gap, otherGraphSeq };
}

/**
 * Append one segment inside a transaction bound to the seeded Stack.
 *
 * @param store - The store under test.
 * @param harness - The throwaway database.
 * @param stackId - The Stack the segment belongs to.
 * @param events - The segment.
 * @returns The stored events.
 */
async function appendAll(
  store: EventStore,
  harness: EventStoreHarness,
  stackId: string,
  events: readonly CorpusEvent[],
): Promise<readonly StoredEvent<Record<string, unknown>>[]> {
  return inStackTransaction(harness, stackId, (tx) =>
    store.append(
      tx,
      events.map((event) => event.envelope),
    ),
  );
}

/**
 * Append one segment and roll the transaction back.
 *
 * The append itself is not expected to fail: what is borrowed from the database is the identity
 * values the INSERT consumed, which no rollback returns.
 *
 * @param store - The store under test.
 * @param harness - The throwaway database.
 * @param stackId - The Stack the segment belongs to.
 * @param events - The segment that must not survive.
 * @throws When the append failed on its own terms, rather than by this function's rollback.
 */
async function appendAndRollBack(
  store: EventStore,
  harness: EventStoreHarness,
  stackId: string,
  events: readonly CorpusEvent[],
): Promise<void> {
  try {
    await inStackTransaction(harness, stackId, async (tx) => {
      await store.append(
        tx,
        events.map((event) => event.envelope),
      );
      throw new CorpusRollback("the corpus rolls this append back on purpose");
    });
  } catch (error) {
    if (error instanceof CorpusRollback) return;
    throw error;
  }
}

/** A projection state that is idempotent per stream key, and therefore safe to fold twice. */
export interface CorpusState {
  /** Per stream key: the event type last applied to it. */
  readonly lastEventType: Readonly<Record<string, string>>;
  /** Per stream key: the highest stream version applied to it. */
  readonly lastVersion: Readonly<Record<string, number>>;
}

/**
 * The fold a replay runs over the corpus.
 *
 * It keys on the stream identity (`streamKey` plus `streamVersion`) and never on a count, which is
 * what makes a second pass over the same log leave the same state.
 *
 * @returns A projector with a fresh state each time it is asked for one.
 */
export function corpusProjector(): Projector<CorpusState> {
  return {
    name: "corpus-positions",
    initialState: () => ({ lastEventType: {}, lastVersion: {} }),
    apply(state, event: StoredEvent<unknown>): CorpusState {
      const applied = state.lastVersion[event.streamKey] ?? 0;
      if (event.streamVersion < applied) return state;
      if (event.streamVersion === applied && state.lastEventType[event.streamKey] === event.eventType) {
        return state;
      }
      return {
        lastEventType: { ...state.lastEventType, [event.streamKey]: event.eventType },
        lastVersion: { ...state.lastVersion, [event.streamKey]: event.streamVersion },
      };
    },
  };
}

/** The graph every event in {@link CORPUS_COMMITTED} belongs to. */
export const CORPUS_GRAPH_KIND: GraphKind = "kg";
