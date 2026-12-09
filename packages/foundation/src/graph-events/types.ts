/**
 * @file packages/foundation/src/graph-events/types.ts
 * @description The event vocabulary both dimensions share: two graph kinds, two stream kinds, one
 * envelope, and the row shape a read hands back.
 *
 * ## Why this vocabulary lives at the bottom layer
 *
 * `public.graph_events` is ONE append-only log for both graphs this repository compiles (KG:
 * `public.ontology_entities` / `public.ontology_relationships`; wiki: `wiki.pages` /
 * `wiki.curated_links`), discriminated by `graph_kind`. Both dimensions write it and both read it,
 * and the topology forbids `wiki <-> kg` in both directions, so the vocabulary can only be declared
 * in the one package that imports neither of them. A copy on either side would be a second
 * spelling of `graph_kind`, `stream_kind` and the metadata keys, and the first edit to one copy
 * would make two dimensions disagree about the shape of rows they both already store -- silently,
 * because a JSON column accepts anything.
 *
 * Nothing here names a dimension's payload type: `TPayload` is the caller's assertion about its own
 * event body, exactly as `DatabaseHandle.execute<TRow>` is the caller's assertion about a row.
 *
 * ## Why the envelope is flat, and why `jobId` appears twice
 *
 * The envelope mirrors the columns, because a payload field is a convenience while a column is a
 * query: `graph_kind`, `stream_kind`, `stream_key` and `stream_version` are what the unique
 * constraint and the replay index read, and `schema_version` travels with the event so a replay
 * upcasts by what the event WAS WRITTEN AS rather than by what the current read model believes
 * (spec S7).
 *
 * `jobId` is therefore both a column and a `metadata` key, and the duplication is deliberate rather
 * than accidental: the column is indexable, so "every event this compile produced" is one
 * predicate, while `metadata` carries the whole provenance set spec S6 names -- `job_id`,
 * `document_id`, `model`, `source_hash` -- which is what a read model is rebuilt from. The
 * envelope's `jobId` is the authoritative one: it is what `append` writes to the column.
 *
 * ## Why the two time axes are typed differently
 *
 * `occurredAt` is a `Date` because the APPENDER supplies it: it is when the fact became true in the
 * domain, and it is the caller's value from the first moment it exists. `recordedAt` is a `string`
 * because only the database ever produces it (`now()`), and this repository deliberately keeps
 * `timestamptz` as the driver's raw text so the microseconds survive end to end -- see
 * `packages/llmwiki-kg/ts/src/db-timestamp.ts`, whose parser is installed by `createClient` and
 * re-installed by `createDatabase`. A `Date` round-trip here would silently reintroduce the
 * precision loss that file exists to prevent.
 *
 * ## Why `seq` is a `string`
 *
 * `seq` is `bigint generated always as identity`, and the driver this repository uses hands an
 * `int8` back as TEXT rather than as a number: the tree states it where it casts around the
 * problem (`packages/llmwiki-kg/ts/src/routes/classification-log/prune.ts:191-194`, which writes
 * `count(*)::int` precisely to avoid "the string the driver would hand back"). A `number` here
 * would be a claim the driver never made, and a lossy one past 2^53. So the contract carries the
 * driver's own type, and any consumer that needs arithmetic converts deliberately.
 *
 * A gap in `seq` is normal and not a defect: the counter is global, consumed by INSERT, and not
 * transactional, so a rolled-back transaction's values are returned to nobody. `seq` is an ORDER,
 * never a count (spec S4).
 */

/** Which of the two compiled graphs an event belongs to. Mirrors the `graph_kind` column. */
export type GraphKind = "wiki" | "kg";

/**
 * What kind of subject a stream belongs to. Mirrors the `stream_kind` column.
 *
 * A `node` stream's key is one identity; an `edge` stream's key is the full composite identity the
 * stream-key module derives. The distinction exists because the two are versioned the same way and
 * identified completely differently.
 */
export type StreamKind = "node" | "edge";

/**
 * The provenance every event carries beside its payload (spec S6).
 *
 * Every member is optional because an event's provenance is whatever the producer actually knew: a
 * migration-written event has no job, a hand-written correction has no model. What is NOT optional
 * is that a producer fills what it has -- source attribution in the read model must stay
 * rebuildable from the log alone, and a missing key there is an unattributable fact later.
 */
export interface EventMetadata {
  /** The compile/ingest job that produced the event, as it appears in `job_id`. */
  readonly jobId?: string;
  /** The source document the fact came from. */
  readonly documentId?: string;
  /** The extraction model that stated the fact. */
  readonly model?: string;
  /** A content hash of the source, so an unchanged source is recognisable across runs. */
  readonly sourceHash?: string;
}

/** One event, as an appender states it: everything a row needs except what the database owns. */
export interface GraphEventEnvelope<TPayload> {
  /** Which graph this event belongs to. */
  readonly graphKind: GraphKind;
  /** Which kind of subject the stream is. */
  readonly streamKind: StreamKind;
  /** The domain identity of the stream, from the stream-key module. Never a mutable field. */
  readonly streamKey: string;
  /** The per-stream sequence number. `>= 1`; the unique constraint is what enforces it (S5). */
  readonly streamVersion: number;
  /** What happened, as a name the upcast registry keys on. */
  readonly eventType: string;
  /** The version this payload was written as, so a replay upcasts instead of guessing (S7). */
  readonly schemaVersion: number;
  /** The producing job, or `null` when no job produced it. Written to the `job_id` column. */
  readonly jobId: string | null;
  /** The event body. A dimension's own shape, opaque here. */
  readonly payload: TPayload;
  /** The provenance set spec S6 requires. */
  readonly metadata: EventMetadata;
  /** When the fact became true in the domain -- not when it was written (S4). */
  readonly occurredAt: Date;
}

/**
 * One event as the log hands it back: the envelope plus the four values the row owns.
 *
 * `seq`, `stackId`, `eventId` and `recordedAt` are never supplied by an appender -- the identity
 * column, the tenant binding, the row's own uuid and `now()` produce them -- which is why they are
 * here and not on the envelope.
 */
export interface StoredEvent<TPayload> extends GraphEventEnvelope<TPayload> {
  /** Registration order across every stream and tenant. Text, because the driver returns `int8` as text. */
  readonly seq: EventSeq;
  /** The tenant the row was written under. Every read binds it first. */
  readonly stackId: string;
  /** The event's own stable id, independent of `seq`. */
  readonly eventId: string;
  /** When the row was written, as the driver returned it: raw `timestamptz` text. */
  readonly recordedAt: string;
}

/**
 * A `seq` value as the driver returns it.
 *
 * Its own name because it is a value people pass around (a checkpoint's `last_seq`, a resume
 * cursor) and because the type is a decision, not an accident: `int8` arrives as text.
 */
export type EventSeq = string;
