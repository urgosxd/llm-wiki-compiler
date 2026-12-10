/**
 * @file packages/foundation/src/graph-events/event-store.ts
 * @description The append-only store's one implementation: append into the caller's transaction,
 * and read a stream or a Stack's log back in registration order.
 *
 * ## The three properties this file exists to hold
 *
 * **It opens no transaction.** `append` takes the caller's `tx` and issues its statements on it, so
 * the events and the primary projection they feed commit or roll back together (spec S8). A store
 * that began its own transaction would make "same transaction" a wish: the projection would be
 * written on a different connection, and a rejected projection would leave the events committed --
 * a log that recorded a fact the read model does not show, with nothing left to reconcile them.
 * The tenant is read from the SAME transaction's `app.stack_id` binding for the same reason: a
 * binding set outside `tx` is gone by the time the statement runs, which is the defect
 * `test/fixtures/role-scoped-db.ts` records from the other side.
 *
 * **It cannot update or delete.** There is no statement in this file for either, and
 * `store.ts` says why the absence is a property of the surface rather than of the author's care.
 * The database states the same two rules independently: `migration_graph_events.sql` revokes
 * `update` and `delete` from the application role, and no UPDATE or DELETE policy exists on the
 * table, so the privilege layer and the policy layer each refuse on their own.
 *
 * **A concurrent append loses to the database, not to a check here.** The unique constraint on
 * `(stack_id, graph_kind, stream_kind, stream_key, stream_version)` is the arbiter (spec S5); this
 * file translates its SQLSTATE `23505` into {@link ConcurrencyError} and does not pre-check whether
 * the version is taken, because a read-then-write check is a race dressed as a rule.
 *
 * ## Why the version chain IS checked here, when the duplicate is not
 *
 * A duplicate is a lost race, and only the database can judge it. A GAP is a caller error the
 * database cannot see: nothing forbids writing version 7 to a stream at version 2, because 7 is
 * unique. So `append` reads the streams it is about to touch and refuses a batch that does not
 * continue them -- `1` for a stream that does not exist yet, `previous + 1` within the batch. The
 * read is one statement for the whole batch and it runs inside the caller's transaction, which is
 * what makes it agree with the unique constraint's own view.
 *
 * The chain is per `(stack, graph_kind, stream_kind, stream_key)`, the same four columns the
 * constraint partitions on, because the two graphs are two identity spaces: a wiki page and a kg
 * entity may legitimately carry one identity string, and each continues its own versions. Checking
 * `(stream_kind, stream_key)` alone would refuse the wiki event as a gap on the kg stream, which is
 * the application-side half of the defect the constraint's columns fix.
 *
 * ## Why `sql` fragments rather than string concatenation
 *
 * Every value below travels as a driver parameter. `DatabaseHandle.execute` accepts a drizzle
 * `SQLWrapper`, `sql` builds one, and the driver binds the values -- so a stream key containing a
 * quote, a payload containing SQL, or a metadata value shaped like a literal is data and never
 * syntax. A plain string would put the caller's payload on the parse side of that line.
 *
 * ## Why `occurred_at` is formatted by the database and `recorded_at` is not
 *
 * `occurred_at` is the appender's instant and the contract types it as a `Date`, so the read has to
 * produce one; asking Postgres for `to_char(... 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')` yields an ISO
 * string that `new Date` parses deterministically, in UTC, independent of `DateStyle` and of the
 * server's zone. Handing the raw text to `new Date` instead would rely on V8's lenient legacy
 * parser accepting `2026-12-09 16:12:38.583485+00`, which is not a format any standard obliges it
 * to accept.
 *
 * `recorded_at` is the database's own instant and the contract types it as text on purpose:
 * `packages/llmwiki-kg/ts/src/db-timestamp.ts` keeps `timestamptz` as raw text so the microseconds
 * survive, and `2026-12-09 16:14:50.808816+00` is what a `Date` would truncate. So it passes
 * through untouched, and a consumer that needs a Date loses that precision deliberately.
 *
 * ## Why appends are a loop of one-row statements
 *
 * One row per statement keeps the returning row's identity unambiguous (`seq` and `event_id` are
 * per-row values a many-row RETURNING would have to be matched back by position), keeps every bound
 * parameter in its own column's context, and costs a round trip the caller's transaction has
 * already paid for by being a transaction. A many-row insert would be a performance argument this
 * layer has no measurement for.
 */
import { sql, type SQL } from "drizzle-orm";

import { applyUpcasters } from "#graph-events-upcast";
import type { DatabaseHandle } from "../index.js";
import type { EventStore } from "./store.js";
import type {
  EventMetadata,
  EventSeq,
  GraphEventEnvelope,
  GraphKind,
  StoredEvent,
  StreamKind,
} from "./types.js";

/** The SQLSTATE Postgres raises for a unique-constraint violation. */
const UNIQUE_VIOLATION = "23505";

/** The constraint spec S5 makes the arbiter of two racing appends. */
const STREAM_VERSION_CONSTRAINT = "graph_events_graph_stream_version_key";

/**
 * The columns every read hands back, in the one place they are named.
 *
 * Two conversions live here rather than in the row mapper, because they are facts about the wire
 * format: `occurred_at` becomes an ISO string (see the header) and `recorded_at` stays as the
 * driver produced it.
 */
const PROJECTION: SQL = sql`seq, stack_id, event_id, graph_kind, stream_kind, stream_key,
  stream_version, event_type, schema_version, job_id, payload, metadata,
  to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as occurred_at,
  recorded_at`;

/** Why an append was refused before the database saw any of it. */
export type AppendRefusal = "empty-batch" | "unbound-tenant" | "version-gap";

/**
 * An append this store refused on its own terms.
 *
 * The three reasons are distinct on purpose, and none of them is a lost race: a lost race is
 * {@link ConcurrencyError}, and the difference is what the caller retries. A gap and an unbound
 * tenant are both bugs in the calling code, and a retry would fail the same way.
 */
export class EventAppendError extends Error {
  /** Which condition was met. */
  readonly reason: AppendRefusal;

  /** The stream whose version chain was broken, for `version-gap`; otherwise `null`. */
  readonly streamKey: string | null;

  /** The version the stream requires next, for `version-gap`; otherwise `null`. */
  readonly expectedVersion: number | null;

  /** The version the refused event stated, for `version-gap`; otherwise `null`. */
  readonly actualVersion: number | null;

  /**
   * @param reason - The condition that stopped the append.
   * @param details - The stream and the two versions, when the reason names them.
   */
  constructor(
    reason: AppendRefusal,
    details: { streamKey?: string; expectedVersion?: number; actualVersion?: number } = {},
  ) {
    super(appendRefusalMessage(reason, details));
    this.name = "EventAppendError";
    this.reason = reason;
    this.streamKey = details.streamKey ?? null;
    this.expectedVersion = details.expectedVersion ?? null;
    this.actualVersion = details.actualVersion ?? null;
  }
}

/**
 * The operator-facing sentence for one append refusal.
 *
 * @param reason - The condition that stopped the append.
 * @param details - The stream and the two versions, when the reason names them.
 * @returns A sentence naming what was expected and what arrived.
 */
function appendRefusalMessage(
  reason: AppendRefusal,
  details: { streamKey?: string; expectedVersion?: number; actualVersion?: number },
): string {
  if (reason === "empty-batch") {
    return "an append needs at least one event: an empty batch states nothing and would open no stream";
  }
  if (reason === "unbound-tenant") {
    return "the transaction carries no app.stack_id binding, so the events have no Stack to belong to; bind it with set_config('app.stack_id', ..., true) inside the same transaction";
  }
  return `stream "${details.streamKey ?? ""}" is at version ${details.actualVersion ?? 0} where the next event must be version ${details.expectedVersion ?? 0}; a stream is a sequence, so a version is never skipped or repeated`;
}

/**
 * Another writer registered this stream version first.
 *
 * Raised from SQLSTATE `23505` on the stream-version constraint, so the winner is whoever committed
 * first and never whoever read last (spec S5). Its {@link sqlState} is carried for a caller that
 * logs a SQLSTATE rather than an error class, and {@link cause} keeps the driver's own error.
 */
export class ConcurrencyError extends Error {
  /** The stream that had already moved on. */
  readonly streamKey: string;

  /** The version this append tried to register. */
  readonly streamVersion: number;

  /** Whether the subject is a node or an edge. */
  readonly streamKind: StreamKind;

  /** The SQLSTATE this error stands for, so a log line keeps the database's own vocabulary. */
  // fallow-ignore-next-line unused-class-member
  readonly sqlState = UNIQUE_VIOLATION;

  /**
   * @param streamKey - The stream that had already moved on.
   * @param streamVersion - The version this append tried to register.
   * @param streamKind - Whether the subject is a node or an edge.
   * @param cause - The driver's own error, kept for diagnosis.
   */
  constructor(streamKey: string, streamVersion: number, streamKind: StreamKind, cause: unknown) {
    super(
      `stream "${streamKey}" already has version ${streamVersion} for this Stack, so this append loses the race; re-read the stream and append at its next version`,
      { cause },
    );
    this.name = "ConcurrencyError";
    this.streamKey = streamKey;
    this.streamVersion = streamVersion;
    this.streamKind = streamKind;
  }
}

/** One row as the projection hands it back, before the contract's shape is rebuilt from it. */
interface EventRow extends Record<string, unknown> {
  readonly seq: EventSeq;
  readonly stack_id: string;
  readonly event_id: string;
  readonly graph_kind: GraphKind;
  readonly stream_kind: StreamKind;
  readonly stream_key: string;
  readonly stream_version: number;
  readonly event_type: string;
  readonly schema_version: number;
  readonly job_id: string | null;
  readonly payload: unknown;
  readonly metadata: EventMetadata;
  readonly occurred_at: string;
  readonly recorded_at: string;
}

/**
 * Build the store over a handle the caller holds.
 *
 * Reads run on `db`; an append runs on the transaction its caller passes, never on `db`. Both are
 * the same database by construction -- a caller that reads through one connection and appends
 * through another has two Stacks, not one store.
 *
 * @param db - The handle reads use. A real `createDatabase(createClient(url))` satisfies it.
 * @returns The append-only store.
 */
export function createEventStore(db: DatabaseHandle): EventStore {
  return {
    append,
    readStream: <TPayload>(stackId: string, streamKind: StreamKind, streamKey: string) =>
      readStreamRows<TPayload>(db, stackId, streamKind, streamKey),
    readFrom: <TPayload>(stackId: string, graphKind: GraphKind, sinceSeq: string) =>
      readFromRows<TPayload>(db, stackId, graphKind, sinceSeq),
  };
}

/**
 * Append events inside the caller's transaction.
 *
 * @param tx - The caller's transaction, already bound to a Stack.
 * @param events - The events, in the order they should be registered.
 * @returns The stored events, with `seq`, `eventId` and `recordedAt` as the database produced them.
 * @throws EventAppendError when the batch is empty, the tenant is unbound, or a version does not continue its stream.
 * @throws ConcurrencyError when another writer registered one of these stream versions first.
 * @typeParam TPayload - The caller's payload type, carried through unchanged.
 */
async function append<TPayload>(
  tx: DatabaseHandle,
  events: readonly GraphEventEnvelope<TPayload>[],
): Promise<readonly StoredEvent<TPayload>[]> {
  if (events.length === 0) throw new EventAppendError("empty-batch");
  const stackId = await boundStackId(tx);
  assertVersionsContinue(events, await lastStreamVersions(tx, stackId, events));
  const stored: StoredEvent<TPayload>[] = [];
  for (const event of events) stored.push(await insertEvent<TPayload>(tx, stackId, event));
  return stored;
}

/**
 * The Stack this transaction is bound to.
 *
 * The predicate every tenant relation in this schema carries, read back as a value: the row's
 * `stack_id` is what the INSERT policy will compare against, so reading it here is what makes the
 * constraint and the policy agree instead of hoping they do.
 *
 * @param tx - The caller's transaction.
 * @returns The bound Stack id.
 * @throws EventAppendError with reason `unbound-tenant` when the setting is absent or empty.
 */
async function boundStackId(tx: DatabaseHandle): Promise<string> {
  const rows = await tx.execute<{ stack_id: string | null }>(
    sql`select nullif(current_setting('app.stack_id', true), '')::uuid as stack_id`,
  );
  const stackId = rows[0]?.stack_id ?? null;
  if (stackId === null) throw new EventAppendError("unbound-tenant");
  return stackId;
}

/**
 * The map key for one stream, in a form no two streams can share.
 *
 * The three dimensions a stream is identified by are encoded as a JSON array, the same shape the
 * stream key itself uses, so the separator cannot be forged by a value and the pair
 * `("a", "b")` -- graph and stream kind -- cannot be read two ways.
 *
 * @param graphKind - Which graph the stream belongs to.
 * @param streamKind - Whether the subject is a node or an edge.
 * @param streamKey - The stream's domain identity.
 * @returns A key unique to the triple.
 */
function streamIdentity(graphKind: GraphKind, streamKind: StreamKind, streamKey: string): string {
  return JSON.stringify([graphKind, streamKind, streamKey]);
}

/**
 * The highest version each of the batch's streams already holds.
 *
 * One statement for the whole batch, and it reads through the caller's transaction so the answer
 * cannot be older than the unique constraint it is about to be judged by.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The bound Stack.
 * @param events - The batch, whose streams are what gets asked about.
 * @returns Highest registered version per {@link streamIdentity}; absent means the stream is new.
 */
async function lastStreamVersions<TPayload>(
  tx: DatabaseHandle,
  stackId: string,
  events: readonly GraphEventEnvelope<TPayload>[],
): Promise<ReadonlyMap<string, number>> {
  const graphs = textArray(events.map((event) => event.graphKind));
  const kinds = textArray(events.map((event) => event.streamKind));
  const keys = textArray(events.map((event) => event.streamKey));
  const rows = await tx.execute<{
    graph_kind: GraphKind;
    stream_kind: StreamKind;
    stream_key: string;
    last_version: number;
  }>(
    sql`select graph_kind, stream_kind, stream_key, max(stream_version) as last_version
        from public.graph_events
        where stack_id = ${stackId}
          and (graph_kind, stream_kind, stream_key) in (select * from unnest(${graphs}, ${kinds}, ${keys}))
        group by graph_kind, stream_kind, stream_key`,
  );
  return new Map(
    rows.map((row) => [
      streamIdentity(row.graph_kind, row.stream_kind, row.stream_key),
      row.last_version,
    ]),
  );
}

/**
 * A list of strings as one bound `text[]` parameter.
 *
 * A drizzle `sql` fragment expands a JavaScript array into a comma-separated list of parameters,
 * so `${array}` cannot be handed to `unnest` directly; `array[...]` built from joined parameters
 * states the array on purpose.
 *
 * @param values - The strings to bind.
 * @returns A fragment evaluating to `text[]`.
 */
function textArray(values: readonly string[]): SQL {
  return sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;
}

/**
 * Refuse a batch whose versions do not continue their streams.
 *
 * The rule is one sentence: a new stream starts at `1`, and every event after it -- in the same
 * batch or already stored -- is exactly one more. Checking the batch in order is what makes
 * `[1, 2, 3]` on a fresh stream legal and `[1, 3]` illegal, without a second database round trip.
 *
 * @param events - The batch, in append order.
 * @param lastVersions - What each touched stream already holds.
 * @throws EventAppendError with reason `version-gap` at the first event that breaks the chain.
 */
function assertVersionsContinue<TPayload>(
  events: readonly GraphEventEnvelope<TPayload>[],
  lastVersions: ReadonlyMap<string, number>,
): void {
  const next = new Map(lastVersions);
  for (const event of events) {
    const identity = streamIdentity(event.graphKind, event.streamKind, event.streamKey);
    const expected = (next.get(identity) ?? 0) + 1;
    if (event.streamVersion !== expected) {
      throw new EventAppendError("version-gap", {
        streamKey: event.streamKey,
        expectedVersion: expected,
        actualVersion: event.streamVersion,
      });
    }
    next.set(identity, event.streamVersion);
  }
}

/**
 * A JSON column value as the bound text the driver will accept.
 *
 * The drizzle handle sets an identity serializer for the `json`/`jsonb` OIDs, so a JavaScript
 * object would be handed to the driver unserialized; the string plus the explicit `::jsonb` cast is
 * what actually reaches the column.
 *
 * @param value - The payload or metadata.
 * @returns Its JSON text.
 */
function jsonOf(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * Write one event and read back the values the row owns.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The bound Stack, written to `stack_id`.
 * @param event - The event to write.
 * @returns The stored event.
 * @throws ConcurrencyError when the version was already registered.
 * @typeParam TPayload - The caller's payload type.
 */
async function insertEvent<TPayload>(
  tx: DatabaseHandle,
  stackId: string,
  event: GraphEventEnvelope<TPayload>,
): Promise<StoredEvent<TPayload>> {
  let rows: readonly EventRow[];
  try {
    rows = await tx.execute<EventRow>(
      sql`insert into public.graph_events (
            stack_id, graph_kind, stream_kind, stream_key, stream_version, event_type,
            schema_version, job_id, payload, metadata, occurred_at)
          values (
            ${stackId}, ${event.graphKind}, ${event.streamKind}, ${event.streamKey},
            ${event.streamVersion}, ${event.eventType}, ${event.schemaVersion}, ${event.jobId},
            ${jsonOf(event.payload)}::jsonb, ${jsonOf(event.metadata)}::jsonb,
            ${event.occurredAt.toISOString()}::timestamptz)
          returning ${PROJECTION}`,
    );
  } catch (error) {
    throw asConcurrencyError(error, event);
  }
  const row = rows[0];
  if (row === undefined) {
    throw new Error(`the append of stream "${event.streamKey}" returned no row, which no insert can do`);
  }
  return toStoredEvent<TPayload>(row);
}

/**
 * The driver's own verdict, or the SQLSTATE it carries.
 *
 * Drizzle wraps a driver error in a `DrizzleQueryError`, so the code and the constraint name live
 * one level down and the wrapping is walked rather than assumed. The walk is bounded: an error
 * chain this store did not produce is not one it should keep unwrapping.
 *
 * @param error - Whatever the driver or drizzle threw.
 * @returns The SQLSTATE and constraint the driver reported, when it reported them.
 */
function driverVerdict(error: unknown): { code?: string; constraint?: string } {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && typeof current === "object"; depth += 1) {
    const candidate = current as { code?: unknown; constraint_name?: unknown; cause?: unknown };
    if (typeof candidate.code === "string") {
      // The constraint name is spelled by the spread, not by an explicit `undefined`: under
      // `exactOptionalPropertyTypes` an absent name must be an absent member, not a present one
      // whose value is `undefined`.
      return {
        code: candidate.code,
        ...(typeof candidate.constraint_name === "string"
          ? { constraint: candidate.constraint_name }
          : {}),
      };
    }
    current = candidate.cause;
  }
  return {};
}

/**
 * Translate the stream-version conflict into its typed refusal, and pass every other error through.
 *
 * Both halves of the check are load-bearing: a `23505` on some other unique constraint (the event's
 * own id, the tenant-scoped primary key) is not a lost race on a stream, and calling it one would
 * tell the caller to re-read a stream that never moved.
 *
 * @param error - Whatever the insert threw.
 * @param event - The event the insert was writing.
 * @returns The error to throw: a ConcurrencyError, or `error` unchanged.
 */
function asConcurrencyError(error: unknown, event: GraphEventEnvelope<unknown>): unknown {
  const verdict = driverVerdict(error);
  const isStreamConflict =
    verdict.code === UNIQUE_VIOLATION && verdict.constraint === STREAM_VERSION_CONSTRAINT;
  if (!isStreamConflict) return error;
  return new ConcurrencyError(event.streamKey, event.streamVersion, event.streamKind, error);
}

/**
 * Read one stream's history, oldest version first.
 *
 * @param db - The handle reads use.
 * @param stackId - The Stream's Stack.
 * @param streamKind - Whether the subject is a node or an edge.
 * @param streamKey - The stream's domain identity.
 * @returns The stream's events, upcast, in `streamVersion` order.
 * @typeParam TPayload - The caller's assertion about the payload.
 */
async function readStreamRows<TPayload>(
  db: DatabaseHandle,
  stackId: string,
  streamKind: StreamKind,
  streamKey: string,
): Promise<readonly StoredEvent<TPayload>[]> {
  const rows = await db.execute<EventRow>(
    sql`select ${PROJECTION} from public.graph_events
        where stack_id = ${stackId} and stream_kind = ${streamKind} and stream_key = ${streamKey}
        order by stream_version asc`,
  );
  return rows.map((row) => toStoredEvent<TPayload>(row));
}

/**
 * Read one Stack's log forward from a registration order, for one graph.
 *
 * `graph_kind` is filtered here rather than by the caller because a per-graph replay that read the
 * other graph's events would project facts it must not hold, and `graph_events_replay_idx` is
 * `(stack_id, graph_kind, seq)` -- the exact shape of this predicate.
 *
 * @param db - The handle reads use.
 * @param stackId - The Stack whose log is read.
 * @param graphKind - Which graph's events are wanted.
 * @param sinceSeq - Exclusive lower bound on `seq`, as the driver's text. `"0"` reads everything.
 * @returns The events in registration order, upcast.
 * @typeParam TPayload - The caller's assertion about the payload.
 */
async function readFromRows<TPayload>(
  db: DatabaseHandle,
  stackId: string,
  graphKind: GraphKind,
  sinceSeq: string,
): Promise<readonly StoredEvent<TPayload>[]> {
  const rows = await db.execute<EventRow>(
    sql`select ${PROJECTION} from public.graph_events
        where stack_id = ${stackId} and graph_kind = ${graphKind} and seq > ${sinceSeq}::bigint
        order by seq asc`,
  );
  return rows.map((row) => toStoredEvent<TPayload>(row));
}

/**
 * One row as the contract's stored event, with the upcast chain applied to the envelope half.
 *
 * The four values the row owns (`seq`, `stackId`, `eventId`, `recordedAt`) are not versioned and
 * are not upcastable; only the payload and `schemaVersion` can move, which is what makes this a
 * merge rather than a cast.
 *
 * @param row - The row the projection returned.
 * @returns The stored event at the version this build reads.
 * @throws UpcastError when the event's `schema_version` cannot be brought to this build's version.
 * @typeParam TPayload - The caller's assertion about the payload.
 */
function toStoredEvent<TPayload>(row: EventRow): StoredEvent<TPayload> {
  const stored: StoredEvent<TPayload> = {
    seq: row.seq,
    stackId: row.stack_id,
    eventId: row.event_id,
    recordedAt: row.recorded_at,
    graphKind: row.graph_kind,
    streamKind: row.stream_kind,
    streamKey: row.stream_key,
    streamVersion: row.stream_version,
    eventType: row.event_type,
    schemaVersion: row.schema_version,
    jobId: row.job_id,
    payload: row.payload as TPayload,
    metadata: row.metadata,
    occurredAt: new Date(row.occurred_at),
  };
  const upcast = applyUpcasters<TPayload>(stored);
  return { ...stored, payload: upcast.payload, schemaVersion: upcast.schemaVersion };
}
