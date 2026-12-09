/**
 * @file packages/foundation/src/graph-events/projector.ts
 * @description What a projection is: a name, a starting state, and one pure step per event.
 *
 * ## Why this is an interface and not a base class
 *
 * The two graphs build different read models -- wiki pages and curated links on one side, entities
 * and relationships on the other -- and they share no state shape, so the only thing worth
 * publishing is the CONTRACT a replay writes against. A base class would drag an inheritance tree
 * across a dimension boundary that has no other coupling; an interface is what the harness in T4
 * folds over, and it leaves every projection free to be a plain function, a closure or an object.
 *
 * ## The two rules `apply` must obey, and why each one is load-bearing
 *
 * **`apply` depends only on the event.** Not on the clock, not on the database, not on the current
 * read model. This is spec S7's counterpart on the write side: a replay must produce the same state
 * from the same log, so a step that reads "now" or "what is stored" makes the read model depend on
 * WHEN it was built rather than on what happened. The one thing a step may read is the state the
 * previous step produced, which is what makes the fold a fold.
 *
 * **`apply` is idempotent per stream key.** Re-delivering the same event for the same `streamKey`
 * must leave the state unchanged. The log itself holds no duplicate `(stream, version)`, so this is
 * not protection against a repeated INSERT: it is protection against a REBUILD. A checkpoint can
 * lag, an operator can re-run a rebuild from an older `last_seq`, and a step that blindly appended
 * to a list would double every entry on the second pass -- a corruption that reads as data rather
 * than as an error, and that no later rebuild repairs. So a step keys on the stream identity
 * (`streamKey` plus `streamVersion` where the projection needs the order) instead of counting.
 *
 * ## What a projector is NOT
 *
 * It is not where the primary graph's write happens. Spec S8 puts that projection in the SAME
 * transaction that appends the events, so it has no checkpoint and no replay behind it; a projector
 * describes the derived projections and rebuilds that `projection_checkpoints` exists for. Its
 * {@link Projector.name} is the `projection_name` such a checkpoint row is keyed on, which is why
 * it must be stable across deploys: renaming a projector orphans its checkpoint and starts its next
 * rebuild from zero.
 */
import type { StoredEvent } from "./types.js";

/**
 * One derived projection, as a replay folds it.
 *
 * @typeParam TState - The projection's own state. Opaque here; the two dimensions differ.
 * @typeParam TPayload - The event body this projection reads. `unknown` by default, because a
 * projection usually consumes several event types and narrows per `eventType`.
 */
export interface Projector<TState, TPayload = unknown> {
  /**
   * The stable name this projection is checkpointed under.
   *
   * It is the `projection_name` in `public.projection_checkpoints`, so it identifies the projection
   * across deploys, processes and rebuilds.
   */
  readonly name: string;

  /**
   * The state before any event has been applied.
   *
   * A factory rather than a value: a rebuild must start from a state no previous run could have
   * mutated, and a shared object would carry the last projection's rows into the next one.
   *
   * @returns A fresh empty state.
   */
  initialState(): TState;

  /**
   * Fold one event into the state.
   *
   * Pure with respect to the event and idempotent per stream key -- see the header for why both are
   * required and what breaks without them.
   *
   * @param state - The state produced by every earlier event.
   * @param event - One event, at the version this build reads (upcast before it arrives).
   * @returns The next state. May be the same object when the event does not touch this projection.
   */
  apply(state: TState, event: StoredEvent<TPayload>): TState;
}
