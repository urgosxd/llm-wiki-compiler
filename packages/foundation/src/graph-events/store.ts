/**
 * @file packages/foundation/src/graph-events/store.ts
 * @description The event store's surface: append into the caller's transaction, and read in
 * registration order. Declarations only -- T3 is the implementation.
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
 * The database says the same thing twice on its own side: `migration_graph_events.sql` grants
 * `llmwiki_app` SELECT and INSERT on `public.graph_events` and creates no DELETE policy, so an
 * unprivileged session can delete no row -- not because the application declined to ask, but
 * because no policy permits it.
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
 * ## Why the reads take `seq` as text
 *
 * `seq` is `int8` and the driver returns it as TEXT -- the same reason `StoredEvent.seq` is a
 * string. A resume cursor is passed back in the form it was read, so no caller has to round a
 * 64-bit registration order through a float it cannot hold.
 *
 * ## Why `readFrom` takes no graph kind
 *
 * It is the raw tape: one Stack's log from a `seq` forward, in registration order. Filtering by
 * `graph_kind` is what a per-graph replay does with it, and it is deliberately not encoded here --
 * a derived projection that consumes both graphs is a real case, and the index that serves the
 * per-graph scan (`graph_events_replay_idx`) makes the filter cheap at the call site.
 */
import type { DatabaseHandle } from "../index.js";
import type { GraphEventEnvelope, StoredEvent, StreamKind } from "./types.js";

/**
 * The append-only log both graphs write.
 *
 * One implementation (T3) and one row per event; the interface exists so the callers state what
 * they need without owning the SQL, and so the append-only half is a property of the type.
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
   * A duplicate `(stackId, streamKind, streamKey, streamVersion)` is refused by the database's
   * unique constraint rather than by a read-then-write check here (spec S5), so two writers racing
   * on one stream cannot both win.
   *
   * @param tx - The caller's transaction handle.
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
   * Read a Stack's log forward from a registration order, across both graphs.
   *
   * `seq` may contain gaps -- a rolled-back transaction's values are consumed and returned to
   * nobody -- so a checkpoint is a high-water mark, never a row count (spec S4).
   *
   * @param stackId - The tenant whose log is read.
   * @param sinceSeq - Read events whose `seq` is greater than this, as the driver's text. `"0"` reads from the start.
   * @returns The events in registration order.
   * @typeParam TPayload - The caller's assertion about the payload.
   */
  readFrom<TPayload = unknown>(
    stackId: string,
    sinceSeq: string,
  ): Promise<readonly StoredEvent<TPayload>[]>;
}
