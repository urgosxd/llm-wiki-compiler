/**
 * @file packages/foundation/src/graph-events/replay.ts
 * @description The replay/rebuild harness: fold one graph's committed log through a
 * {@link Projector}, and — for the projections that can lag — resume from and advance a row in
 * `public.projection_checkpoints` inside the caller's own transaction.
 *
 * ## What a replay is, and the two things it may never do
 *
 * A replay is a fold: a starting state, one event at a time, in registration order (`seq`
 * ascending). Its result must be a function of the LOG and of the projection code, never of when it
 * ran or of what the read model currently holds. That gives two prohibitions, both of them spec
 * requirements rather than style:
 *
 * - **It never reads a read model.** `apply` receives the state it built and one event, and nothing
 *   else — no clock, no handle, no "what is stored now". A step that consulted the current
 *   projection would make each rebuild depend on the projection produced by the previous one, so a
 *   projection bug would become a permanent reinterpretation of history instead of a defect a
 *   rebuild repairs (spec S7). The signature is the enforcement: {@link replayAll} hands the
 *   projector exactly those two arguments, and `test/graph-events/replay.test.ts` observes the
 *   arity from inside `apply`.
 * - **It never invents events.** The fold reads what `EventStore.readFrom` returns, which is a
 *   Stack's log for one `graph_kind` in `seq` order. The filter is the store's, not this module's,
 *   because a per-graph projection that folded the other graph's rows would hold facts its read
 *   model must never contain (spec S2).
 *
 * Determinism follows from those two, and it is the property a rebuild is FOR: the same log folded
 * by the same code yields the same state, so rebuilding is a way to check a projection rather than
 * a way to change it.
 *
 * ## Why the PRIMARY graph's projection has no checkpoint (spec S8)
 *
 * The primary projection is written in the SAME transaction that appends the events. There is no
 * outbox and no asynchronous consumer, so there is nothing to catch up on and no place for a
 * checkpoint to be behind: if the transaction commits, the projection is at the log's head; if it
 * rolls back, neither the events nor the projection exist. A checkpoint on that path would be a
 * second source of truth about how far the primary graph had got, and its only possible values
 * would be "the same commit" — a row that can disagree with reality and does not need to exist.
 *
 * That is why {@link replayAll} is a pure fold with no checkpoint, and why the checkpointed wrapper
 * is a SEPARATE function rather than a flag: a caller who wants a checkpoint is by definition
 * building something derived.
 *
 * ## Why the DERIVED projections and rebuilds do take one
 *
 * They can lag, they can be dropped and rebuilt, and they can be built by a process that is not the
 * one that appended the events. So they need a high-water mark to resume from — and the mark is
 * `seq`, never a row count: `seq` may contain GAPS, because the identity counter is not
 * transactional and a rolled-back transaction's values are returned to nobody (spec S4). A replay
 * that treated `seq` as a count would skip events after every rollback in the log's history, which
 * is the failure the gap in the test corpus exists to catch.
 *
 * ## Why the checkpoint is written on the CALLER's transaction
 *
 * {@link replayFromCheckpoint} takes a `tx`, folds, then writes the projection's rows and the
 * checkpoint row on that same transaction. A checkpoint written on its own connection would survive
 * a rollback of the projection and report a projection that was never built — a read model that is
 * silently behind its own checkpoint, which no later rebuild would notice. So both writes move
 * together or neither does, and the test that proves it does so by rolling the transaction back and
 * looking at what is left.
 *
 * The fold itself reads the log through the STORE's handle rather than through `tx`: the log is
 * append-only and already committed, and a derived projection is by definition behind the appends
 * still in flight. A caller that wanted a projection to see its own uncommitted events would be
 * writing the primary projection instead, which is S8's shape and not this one's.
 *
 * ## Why `fromSeq` is exclusive and `upToSeq` inclusive
 *
 * `fromSeq` is a resume CURSOR, and every cursor in this package is the `seq` of an event that has
 * already been consumed — `readFrom`'s bound is exclusive for exactly that reason, so a checkpoint
 * holding `last_seq` can be handed straight back without re-folding the event at that `seq` or
 * skipping the one after it. `upToSeq` bounds a rebuild to a prefix ("build up to what happened
 * before the incident"), so it names the last event to INCLUDE.
 *
 * Both are `EventSeq` — the driver's text form of a `bigint` — and are compared as `bigint`, never
 * as text: `"10"` sorts before `"9"` lexicographically, and a text comparison would silently
 * reorder the log past the ninth event.
 */
import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "../index.js";
import type { Projector } from "./projector.js";
import type { EventStore } from "./store.js";
import type { EventSeq, GraphKind, StoredEvent } from "./types.js";

/** The cursor a replay starts from when the caller states none: nothing has been consumed yet. */
export const REPLAY_START: EventSeq = "0";

/** What log window to fold, and through which projection. */
export interface ReplayRequest {
  /** The Stack whose log is folded. Bound first, as every read in this schema is. */
  readonly stackId: string;
  /** Which graph's events are folded. The other graph's rows are never returned by the store. */
  readonly graphKind: GraphKind;
  /** Fold events whose `seq` is GREATER than this cursor. Defaults to {@link REPLAY_START}. */
  readonly fromSeq?: EventSeq;
  /** Fold events whose `seq` is LESS THAN OR EQUAL TO this bound. Defaults to the log's head. */
  readonly upToSeq?: EventSeq;
}

/** What one replay consumed, and what it produced. */
export interface ReplayOutcome<TState> {
  /** The state every folded event produced, starting from `projector.initialState()`. */
  readonly state: TState;
  /** How many events were folded. Zero means the window was empty. */
  readonly consumed: number;
  /**
   * The `seq` of the last event folded, or the cursor the replay started from when it folded none.
   *
   * The second case is why this is a cursor and not "the last consumed event": a caller resuming
   * from a checkpoint needs an unchanged value to write back, and `null` would make every empty
   * resume look like a lost position.
   */
  readonly lastSeq: EventSeq;
}

/** A projection that writes its own state, plus the checkpointed wrapper's other half. */
export interface CheckpointedProjection<TState, TPayload = unknown> {
  /** The projection this wrapper folds: its name is the `projection_name` the checkpoint keys on. */
  readonly projector: Projector<TState, TPayload>;
  /**
   * Write the folded state onto the caller's transaction.
   *
   * Called at most once per replay, only when at least one event was folded, and on the SAME
   * transaction the checkpoint is written on — see the header for what that buys.
   *
   * @param state - The state the fold produced.
   * @param tx - The caller's transaction, already bound to a Stack.
   */
  persist(state: TState, tx: DatabaseHandle): Promise<void>;
}

/** What a checkpointed replay needs: the log window, plus the transaction both writes join. */
export interface CheckpointedReplayRequest {
  /** The caller's transaction. The projection's rows and the checkpoint are written on it. */
  readonly tx: DatabaseHandle;
  /** The Stack whose log is folded and whose checkpoint is read and written. */
  readonly stackId: string;
  /** Which graph's events are folded. */
  readonly graphKind: GraphKind;
  /** An upper bound for the rebuild, as in {@link ReplayRequest.upToSeq}. */
  readonly upToSeq?: EventSeq;
}

/** What a checkpointed replay did, and where it left the mark. */
export interface CheckpointedReplayOutcome<TState> extends ReplayOutcome<TState> {
  /** The `last_seq` the run found, which is where its fold started. */
  readonly resumedFrom: EventSeq;
  /** The `last_seq` the row holds after the run: its previous value when nothing was folded. */
  readonly checkpoint: EventSeq;
}

/**
 * Fold one graph's committed log through one projection.
 *
 * No checkpoint is read or written: spec S8 puts the primary projection in the appending
 * transaction, and a pure fold is what a derived projection is built out of. See the header.
 *
 * @param store - The log to fold.
 * @param projector - The projection code. Receives only the state and one event.
 * @param request - The Stack, the graph, and the optional window.
 * @returns The final state, the events folded, and the cursor to resume from.
 * @typeParam TState - The projection's own state.
 * @typeParam TPayload - The caller's assertion about the payload it expects back.
 */
export async function replayAll<TState, TPayload = unknown>(
  store: EventStore,
  projector: Projector<TState, TPayload>,
  request: ReplayRequest,
): Promise<ReplayOutcome<TState>> {
  const cursor = request.fromSeq ?? REPLAY_START;
  const events = await store.readFrom<TPayload>(request.stackId, request.graphKind, cursor);
  const window = withinUpperBound(events, request.upToSeq);
  let state = projector.initialState();
  for (const event of window) state = projector.apply(state, event);
  return { state, consumed: window.length, lastSeq: lastEventSeq(window, cursor) };
}

/**
 * Fold a derived projection forward from its checkpoint, then advance the checkpoint.
 *
 * The checkpoint's `last_seq` is read on `tx`, so the mark this run resumes from is the one the
 * caller's transaction sees; the new mark is written on the same `tx` after `persist`, so a rollback
 * moves neither. A run that folds nothing writes nothing: a projection with no new events is not a
 * projection that moved.
 *
 * @param store - The log to fold.
 * @param projection - The projection code and its write step.
 * @param request - The transaction, the Stack, the graph and the optional bound.
 * @returns The final state, what was folded, and the checkpoint before and after.
 * @typeParam TState - The projection's own state.
 * @typeParam TPayload - The caller's assertion about the payload it expects back.
 */
export async function replayFromCheckpoint<TState, TPayload = unknown>(
  store: EventStore,
  projection: CheckpointedProjection<TState, TPayload>,
  request: CheckpointedReplayRequest,
): Promise<CheckpointedReplayOutcome<TState>> {
  const projectionName = projection.projector.name;
  const resumedFrom = await readCheckpoint(request.tx, request.stackId, projectionName);
  // The bound is spelled by the spread, not by an explicit `undefined`: under
  // `exactOptionalPropertyTypes` a replay with no upper bound must omit the member, and
  // `withinUpperBound` already treats an absent bound as "no bound".
  const outcome = await replayAll(store, projection.projector, {
    stackId: request.stackId,
    graphKind: request.graphKind,
    fromSeq: resumedFrom,
    ...(request.upToSeq === undefined ? {} : { upToSeq: request.upToSeq }),
  });
  if (outcome.consumed === 0) return { ...outcome, resumedFrom, checkpoint: resumedFrom };
  await projection.persist(outcome.state, request.tx);
  const checkpoint = await writeCheckpoint(request.tx, request.stackId, projectionName, outcome.lastSeq);
  return { ...outcome, resumedFrom, checkpoint };
}

/**
 * The part of an ordered log inside a replay's upper bound.
 *
 * `readFrom` returns events in `seq` order and takes only an exclusive lower bound, so the upper one
 * is applied here, and applied as a `bigint` comparison rather than as text.
 *
 * @param events - The events the store returned, in `seq` order.
 * @param upToSeq - The inclusive upper bound, or `undefined` for no bound.
 * @returns The events at or below the bound.
 * @typeParam TPayload - The caller's assertion about the payload.
 */
function withinUpperBound<TPayload>(
  events: readonly StoredEvent<TPayload>[],
  upToSeq: EventSeq | undefined,
): readonly StoredEvent<TPayload>[] {
  if (upToSeq === undefined) return events;
  return events.filter((event) => compareSeq(event.seq, upToSeq) <= 0);
}

/**
 * The cursor a fold hands back: the last `seq` it folded, or the one it started from.
 *
 * @param window - The events that were folded, in `seq` order.
 * @param cursor - The cursor the fold started from.
 * @returns The resume cursor.
 * @typeParam TPayload - The caller's assertion about the payload.
 */
function lastEventSeq<TPayload>(
  window: readonly StoredEvent<TPayload>[],
  cursor: EventSeq,
): EventSeq {
  return window[window.length - 1]?.seq ?? cursor;
}

/**
 * Compare two registration orders as the 64-bit integers they are.
 *
 * @param left - One `seq`, in the driver's text form.
 * @param right - The other.
 * @returns A negative number, zero or a positive number, as `sort` expects.
 */
function compareSeq(left: EventSeq, right: EventSeq): number {
  const leftValue = BigInt(left);
  const rightValue = BigInt(right);
  if (leftValue === rightValue) return 0;
  return leftValue < rightValue ? -1 : 1;
}

/**
 * The high-water mark a projection holds, or {@link REPLAY_START} when it has never run.
 *
 * Read on the caller's transaction, so the mark and the projection's rows are one view.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack the projection belongs to.
 * @param projectionName - The projection's stable name.
 * @returns The `last_seq`, as the driver's text.
 */
async function readCheckpoint(
  tx: DatabaseHandle,
  stackId: string,
  projectionName: string,
): Promise<EventSeq> {
  const rows = await tx.execute<{ last_seq: EventSeq }>(sql`
    select last_seq::text as last_seq from public.projection_checkpoints
    where stack_id = ${stackId} and projection_name = ${projectionName}`);
  return rows[0]?.last_seq ?? REPLAY_START;
}

/**
 * Move a projection's high-water mark forward, and never backward.
 *
 * `greatest` is the invariant, not a nicety: a rebuild bounded by an older `upToSeq`, or a second
 * process holding an older view, must not be able to un-consume events another run already folded.
 * A checkpoint is a mark into an append-only log, so the only movement it may make is forward
 * (spec S4).
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack the projection belongs to.
 * @param projectionName - The projection's stable name.
 * @param lastSeq - The `seq` this run folded up to.
 * @returns The mark the row holds after the write.
 * @throws Error when the upsert returned no row, which no upsert can do.
 */
async function writeCheckpoint(
  tx: DatabaseHandle,
  stackId: string,
  projectionName: string,
  lastSeq: EventSeq,
): Promise<EventSeq> {
  const rows = await tx.execute<{ last_seq: EventSeq }>(sql`
    insert into public.projection_checkpoints (stack_id, projection_name, last_seq)
    values (${stackId}, ${projectionName}, ${lastSeq}::bigint)
    on conflict (stack_id, projection_name) do update
      set last_seq = greatest(public.projection_checkpoints.last_seq, excluded.last_seq),
          updated_at = now()
    returning last_seq::text as last_seq`);
  const written = rows[0]?.last_seq;
  if (written === undefined) {
    throw new Error(
      `the checkpoint of projection "${projectionName}" returned no row, which no upsert can do`,
    );
  }
  return written;
}
