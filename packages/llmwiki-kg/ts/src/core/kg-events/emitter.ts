/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/emitter.ts
 * @description Where a payload becomes a stored event: the stream version this TRANSACTION must use,
 * and the append that rides the caller's own transaction.
 *
 * ## Why the store cannot supply the version, and what this module does instead
 *
 * `EventStore.append` joins the caller's transaction, but it publishes no "next version" operation:
 * its reads (`readStream`, `readFrom`) run on the handle the STORE was built over, which in
 * production is the pool and not the transaction in flight. That handle cannot see the appends this
 * transaction has made and not committed, so a version derived from a read through it would state
 * `1` for the second event on a stream in the same transaction — and the second append would lose
 * on `graph_events_graph_stream_version_key` (or, one step earlier, on the store's own chain check).
 * The failure would look like a lost race between two writers when in fact there is only one.
 *
 * Two mechanisms answer it, and both are needed:
 *
 * 1. **A seed read on the CALLER'S `tx`.** The first event a transaction states on a stream asks
 *    `graph_events` for `coalesce(max(stream_version), 0) + 1` through the same handle the append
 *    will use, so it continues the stream as it stands — including this transaction's own
 *    uncommitted appends, which is what makes a fresh emitter per call correct.
 * 2. **An in-memory next-version map.** Every stream this emitter has already appended to keeps its
 *    next version, so the second event of a stream costs no read and cannot disagree with the first.
 *
 * ## Why a `ConcurrencyError` is not caught here
 *
 * It is the contract's designed refusal (S5): another transaction registered this stream version
 * first, the caller lost, and the only correct response is to re-read the stream and append at its
 * next version — which is the caller's decision, not an emitter's. So nothing is caught, retried or
 * translated: a `ConcurrencyError` propagates untouched and takes the transaction with it, which is
 * what keeps a half-written unit of work from being committed. In particular it must never surface
 * as the raw driver refusal (`23505`) it was built from, and it does not: the store does the
 * translation and this module does not unwrap it.
 *
 * ## What this module is NOT
 *
 * It does not decide which event a write states (that is `emissions.ts`, and behind it the write
 * path) and it does not merge anything (that is the fold). It owns two facts only: the version, and
 * the append.
 */
import { sql } from "drizzle-orm";

import { createEventStore } from "@repo/foundation/graph-events";
import type { DatabaseHandle } from "@repo/foundation";
import type { EventStore } from "@repo/foundation/graph-events";

import { kgEnvelope } from "./envelope.js";
import { applyStatedFact } from "./projector.js";
import type { StatedFact } from "./projector.js";
import { streamOf } from "./streams.js";
import type { KgStream } from "./streams.js";
import type { KgGraphState } from "./state.js";
import type { KgEventPayload } from "./vocabulary.js";

/** The one operation the write path needs: state this fact, in the caller's transaction. */
export interface KgEmitter {
  /**
   * Append one event at this stream's next version.
   *
   * @param payload - The event body, whose identity decides its stream.
   * @throws ConcurrencyError when another transaction registered this version first.
   * @throws EventAppendError when the transaction is unbound or the version chain is broken.
   */
  emit(payload: KgEventPayload): Promise<void>;

  /**
   * Append one event AND fold it into the caller's projection.
   *
   * The flip's command sites decide the next fact from the projection (`S5`), and inside one transaction
   * the events a pass has just appended are invisible to a fold that read the log once. This applies the
   * fact the emitter REALLY appended — the same stream key, the same version, the same instant — through
   * the same arms a replay uses, so the decision view and a rebuild cannot disagree.
   *
   * @param state - The projection the caller is deciding from, mutated in place (S30).
   * @param payload - The event body.
   * @returns The same state, with the fact applied.
   * @throws ConcurrencyError when another transaction registered this version first.
   */
  emitAndApply(state: KgGraphState, payload: KgEventPayload): Promise<KgGraphState>;
}

/** What an emitter can be given, both members defaulted. */
export interface KgEmitterOptions {
  /** The store to append through; defaults to one over the caller's transaction. */
  readonly store?: EventStore;
  /** When the fact became true; defaults to the moment of the append. */
  readonly clock?: () => Date;
}

/**
 * Build an emitter for one transaction.
 *
 * @param tx - The caller's transaction, already bound to its Stack by the write path.
 * @param stackId - The Stack the events belong to; the same value the seed read is scoped by.
 * @param options - The store and the clock, both defaulted.
 * @returns The emitter.
 */
export function createKgEmitter(
  tx: DatabaseHandle,
  stackId: string,
  options: KgEmitterOptions = {},
): KgEmitter {
  const store = options.store ?? createEventStore(tx);
  const clock = options.clock ?? (() => new Date());
  const nextVersions = new Map<string, number>();
  return {
    async emit(payload) {
      await append(tx, stackId, store, clock, nextVersions, payload);
    },
    async emitAndApply(state, payload) {
      return applyStatedFact(state, await append(tx, stackId, store, clock, nextVersions, payload));
    },
  };
}

/**
 * Append one payload at its stream's next version, and report the fact it became.
 *
 * The four fields it returns are the ones the append really used, which is what makes folding it a
 * faithful rehearsal of the replay rather than a second, hopeful derivation.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack the events belong to.
 * @param store - The store to append through.
 * @param clock - When this event says the fact became true.
 * @param nextVersions - The in-memory version map for this transaction.
 * @param payload - The event body.
 * @returns The fact, as the fold reads one.
 */
async function append(
  tx: DatabaseHandle,
  stackId: string,
  store: EventStore,
  clock: () => Date,
  nextVersions: Map<string, number>,
  payload: KgEventPayload,
): Promise<StatedFact> {
  const stream = streamOf(payload);
  const identity = streamIdentityOf(stream);
  const version = nextVersions.get(identity) ?? (await seededVersion(tx, stackId, stream));
  const occurredAt = clock();
  await store.append(tx, [kgEnvelope(payload, version, occurredAt)]);
  nextVersions.set(identity, version + 1);
  return { streamKey: stream.streamKey, streamVersion: version, payload, occurredAt };
}

/**
 * The map key for one stream, in a form no two streams can share.
 *
 * The kind travels WITH the key because the two stream spaces are separate: an edge's composite key
 * is also a JSON array, and a node identity that happened to spell one would otherwise be read as
 * the same stream.
 *
 * @param stream - Which kind of subject, and which identity.
 * @returns A key unique to the pair.
 */
function streamIdentityOf(stream: KgStream): string {
  return JSON.stringify([stream.streamKind, stream.streamKey]);
}

/**
 * The version this transaction's first event on a stream must take.
 *
 * Read through the caller's transaction on purpose — see this file's header. `graph_kind` is stated
 * as a literal because this emitter writes the KG graph and nothing else.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack the log is scoped by.
 * @param stream - The stream about to be appended to.
 * @returns The next version, `1` for a stream this Stack has never written.
 */
async function seededVersion(
  tx: DatabaseHandle,
  stackId: string,
  stream: KgStream,
): Promise<number> {
  const rows = await tx.execute<{ next_version: number }>(sql`
    select coalesce(max(stream_version), 0) + 1 as next_version
    from public.graph_events
    where stack_id = ${stackId} and graph_kind = 'kg'
      and stream_kind = ${stream.streamKind} and stream_key = ${stream.streamKey}
  `);
  return rows[0]?.next_version ?? 1;
}
