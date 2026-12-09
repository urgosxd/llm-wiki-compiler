/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/envelope.ts
 * @description One event, wrapped in the shared envelope: the graph kind, the stream, the version
 * and the provenance the store writes.
 *
 * ## Why the envelope is built from the payload and cannot be built any other way
 *
 * Three of its fields are DERIVED here rather than accepted from a caller:
 *
 * - `eventType` is the payload's own discriminant, so a body and the name it is appended under
 *   cannot disagree. The alternative — a caller-supplied type — is a class of bug the log itself
 *   cannot detect, because the payload is a JSON column and both halves are valid on their own.
 * - `streamKind` and `streamKey` come from `streams.ts`, which calls the one shared derivation, so
 *   no emitter can spell a stream identity for itself.
 * - `jobId` is `metadata.jobId`. The store's envelope documents that the envelope's copy is what the
 *   column gets, and two copies would be two facts the moment they disagreed.
 *
 * `occurredAt` is the caller's on purpose (it is when the fact became true, not when it was written),
 * and `schemaVersion` is this build's, so a later replay upcasts by what an event was WRITTEN AS.
 *
 * ## What this module is not
 *
 * It does not append. `createEventStore(...).append` owns the transaction, the tenant and the
 * version conflict; this is the value that call receives. Nothing here reads a clock, so a fixture
 * can state a fixed moment and a test can compare bytes.
 */
import { SCHEMA_VERSION } from "@repo/foundation/graph-events";
import type { EventMetadata, GraphEventEnvelope } from "@repo/foundation/graph-events";

import { streamOf } from "./streams.js";
import type { KgEventPayload } from "./vocabulary.js";

/**
 * Wrap one KG event body in the shared envelope it is appended under.
 *
 * @param payload - The event body, whose discriminant names the event type.
 * @param streamVersion - The per-stream sequence number this event takes (`>= 1`).
 * @param occurredAt - When the fact became true in the domain.
 * @param metadata - The provenance set; `jobId` is mirrored onto the envelope's own field.
 * @returns The envelope the store appends.
 * @throws InvalidStreamKeyError when the payload's identity normalizes to nothing.
 */
export function kgEnvelope(
  payload: KgEventPayload,
  streamVersion: number,
  occurredAt: Date,
  metadata: EventMetadata = {},
): GraphEventEnvelope<KgEventPayload> {
  const stream = streamOf(payload);
  return {
    graphKind: "kg",
    streamKind: stream.streamKind,
    streamKey: stream.streamKey,
    streamVersion,
    eventType: payload.eventType,
    schemaVersion: SCHEMA_VERSION,
    jobId: metadata.jobId ?? null,
    payload,
    metadata,
    occurredAt,
  };
}
