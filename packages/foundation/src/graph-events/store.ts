/**
 * @file packages/foundation/src/graph-events/store.ts
 * @description The event store's surface: append into the caller's transaction, and read in
 * registration order. The declarations live here; `event-store.ts` is the one implementation.
 *
 * ## What is published here is what is NOT here
 *
 * Three operations, and no fourth. There is no `update`, no `delete`, no `remove` and no `replace`,
 * because an UPDATE would let the log disagree with the projection it produced and leave no
 * evidence of the disagreement, while a DELETE would erase the only record that a fact was ever
 * stated. A correction is a NEW event at the next `stream_version`, or a new stream for a new
 * identity -- nothing is rewritten. Stating that in the type is stronger than stating it in prose:
 * a consumer of `EventStore` cannot call a write path that does not exist, and a later widening of
 * this interface is a compile error in every test that pins the surface.
 *
 * The database says the same thing twice on its own side, at two layers that fail independently:
 * `migration_graph_events.sql` REVOKES `update` and `delete` on `public.graph_events` from the
 * application role (the grants the tenancy migration already made cannot be subtracted by a later
 * `grant`), and no UPDATE policy and no DELETE policy exists on the table, so even a session that
 * held the privilege would match no policy and reach no row.
 *
 * ## Why `tx` is `DatabaseHandle`
 *
 * Because the primary projection is written in the SAME transaction that appends the events (spec
 * S8), `append` cannot own its transaction: it has to join one. The repository's real transaction
 * type is drizzle's, named `Database` in `packages/llmwiki-kg/ts/src/db.ts:85` and handed to
 * callbacks as `TransactionRunner`'s `tx` at `packages/llmwiki-kg/ts/src/db.ts:164-166` -- a
 * `PostgresJsDatabase<typeof schema>`, i.e. a handle whose only members this tree actually uses are
 * `execute` and `transaction`.
 *
 * That type cannot be named here. This package is the bottom layer and may import none of the
 * three dimensions, so `import type { Database } from "@repo/kg/db"` would be exactly the
 * `foundation -> kg` reach the split exists to prevent -- and it would drag the KG's drizzle schema
 * type into a package that must describe both graphs. So `append` takes
 * {@link DatabaseHandle}, which is this package's own structural description of that handle: it is
 * satisfied by `createDatabase(createClient(url))` with no cast, and the claim is held to where the
 * concrete handle lives (`packages/llmwiki-kg/ts/src/foundation-database-handle.test.ts:9`), since
 * proving it here would mean importing the dimension. A caller therefore passes the `tx` it already
 * holds, and no cast appears at any call site.
 *
 * ## Why the reads take no handle
 *
 * A read has no transaction to join: it is a statement about the log as committed, not about the
 * unit of work in flight. So the handle is the store's, supplied once when it is built
 * (`createEventStore` in `event-store.ts`), and the reads below name only what they ask for. The
 * consequence is stated rather than hidden: a store built over one connection and a transaction
 * from another are two Stacks, and `createEventStore` says so.
 *
 * ## Why the reads take `seq` as text
 *
 * `seq` is `int8` and the driver returns it as TEXT -- the same reason `StoredEvent.seq` is a
 * string. A resume cursor is passed back in the form it was read, so no caller has to round a
 * 64-bit registration order through a float it cannot hold.
 *
 * ## Why `readFrom` names a graph kind
 *
 * It is a Stack's tape FOR ONE GRAPH, from a `seq` forward, in registration order. The log holds
 * both graphs, and a per-graph replay that read the other graph's events would project facts its
 * read model must never hold -- so the filter is part of the signature instead of a habit at the
 * call site, and `graph_events_replay_idx` is exactly `(stack_id, graph_kind, seq)`. A projection
 * that genuinely consumes both graphs calls this twice, which is a decision it has to make on
 * purpose rather than a filter somebody forgot.
 */
import type { DatabaseHandle } from "../index.js";
import type { GraphEventEnvelope, GraphKind, StoredEvent, StreamKind } from "./types.js";

/**
 * The append-only log both graphs write.
 *
 * One implementation (`event-store.ts`, through `createEventStore`) and one row per event; the
 * interface exists so the callers state what they need without owning the SQL, and so the
 * append-only half is a property of the type.
 */
export interface EventStore {
  /**
   * Append events inside the caller's own transaction.
   *
   * The transaction is the caller's because the primary projection must commit or roll back with
   * the events it was built from (spec S8). There is no outbox and no asynchronous consumer: a
   * projection that could lag would need a checkpoint, and the primary graph must never be behind
   * its own log.
   *
   * The Stack the events belong to is the transaction's own `app.stack_id` binding, written to
   * `stack_id` -- not a parameter, because a caller that passed one could pass a Stack its
   * transaction is not bound to, and the row would then be refused by the policy at commit time
   * with nothing useful said.
   *
   * A duplicate `(stackId, streamKind, streamKey, streamVersion)` is refused by the database's
   * unique constraint rather than by a read-then-write check here (spec S5), so two writers racing
   * on one stream cannot both win.
   *
   * @param tx - The caller's transaction handle, already bound to a Stack.
   * @param events - The events to append, in the order they should be registered.
   * @returns The stored events, with the values the row owns (`seq`, `eventId`, `recordedAt`).
   * @typeParam TPayload - The caller's payload type, carried through unchanged.
   */
  append<TPayload>(
    tx: DatabaseHandle,
    events: readonly GraphEventEnvelope<TPayload>[],
  ): Promise<readonly StoredEvent<TPayload>[]>;

  /**
   * Read one stream's whole history, oldest version first.
   *
   * @param stackId - The tenant the stream belongs to. Bound first, as every read in this schema is.
   * @param streamKind - Whether the subject is a node or an edge.
   * @param streamKey - The subject's domain identity, as the stream-key module derives it.
   * @returns The stream's events in `streamVersion` order; empty when the stream does not exist.
   * @typeParam TPayload - The caller's assertion about the payload.
   */
  readStream<TPayload = unknown>(
    stackId: string,
    streamKind: StreamKind,
    streamKey: string,
  ): Promise<readonly StoredEvent<TPayload>[]>;

  /**
   * Read a Stack's log forward from a registration order, for one graph.
   *
   * `seq` may contain gaps -- a rolled-back transaction's values are consumed and returned to
   * nobody -- so a checkpoint is a high-water mark, never a row count (spec S4).
   *
   * @param stackId - The tenant whose log is read.
   * @param graphKind - Which graph's events are wanted; the other graph's rows are not returned.
   * @param sinceSeq - Read events whose `seq` is greater than this, as the driver's text. `"0"` reads from the start.
   * @returns The events in registration order.
   * @typeParam TPayload - The caller's assertion about the payload.
   */
  readFrom<TPayload = unknown>(
    stackId: string,
    graphKind: GraphKind,
    sinceSeq: string,
  ): Promise<readonly StoredEvent<TPayload>[]>;
}
