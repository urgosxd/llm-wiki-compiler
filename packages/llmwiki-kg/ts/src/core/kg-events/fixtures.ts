/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/fixtures.ts
 * @description Event fixtures for the fold's own tests: the nine payloads with the defaults a case
 * does not state, and the two assemblers that make a stored event out of one.
 *
 * ## Why this lives in `src/` and is still not production code
 *
 * The projector's suites (this directory) and T2's shared table (`case-events.ts`) both need to BUILD
 * events, and a hand-written payload literal per case would bury the rule under its plumbing. The
 * repository's tree already carries harness modules under `core/` for exactly this reason
 * (`consolidation-harness.ts`, `extraction-harness.ts`); this is the same idea for the log.
 *
 * Nothing here reads the clock: `FIXTURE_OCCURRED_AT` is a fixed instant, so two folds of one
 * fixture list are byte-identical and S7's determinism claim is about the fold rather than about the
 * fixtures. A production emitter supplies its own `occurredAt` through `kgEnvelope`; the fixed
 * instant is why these two functions are not for it.
 *
 * ## Why the version numbers are assigned per STREAM
 *
 * A stream's versions start at 1 and increase by one, and two streams may both be at version 3. The
 * assemblers therefore count per stream key rather than per list, which is what a real append does —
 * and what makes an idempotence test meaningful instead of accidentally numbering everything 1..n.
 */
import { SCHEMA_VERSION } from "@repo/foundation/graph-events";
import type { StoredEvent } from "@repo/foundation/graph-events";

import { deriveIdentityKey } from "../identity/key.js";
import { kgEnvelope } from "./envelope.js";
import { streamOf } from "./streams.js";
import { ACCEPTED_CLASS, rejectedClass } from "./vocabulary.js";
import type {
  DocumentAttachedPayload,
  EdgeClaim,
  EdgeCorroboratedPayload,
  EdgeDeclaredPayload,
  EdgeRetiredPayload,
  JsonValue,
  KgClass,
  KgEventPayload,
  NodeCorroboratedPayload,
  NodeDeclaredPayload,
  NodeRenamedPayload,
  NodeRetiredPayload,
  NodeTypeClassifiedPayload,
  NodeTypeRejectedPayload,
} from "./vocabulary.js";

/** The instant every fixture states as `occurredAt`: fixed, so two folds serialize identically. */
export const FIXTURE_OCCURRED_AT = new Date("2024-01-01T00:00:00.000Z");

/** The tenant every fixture event was "written" under. The fold ignores it; the envelope needs one. */
const FIXTURE_STACK_ID = "00000000-0000-4000-8000-000000000000";

/** `recorded_at`, as the driver hands it back: raw `timestamptz` text. */
const FIXTURE_RECORDED_AT = "2024-01-01T00:00:00.000000+00:00";

/** The document a fixture attributes an assertion to when the test does not name one. */
export const FIRST_DOCUMENT = "doc-first";

/** The node every fixture is about when the test does not name one. */
const DEFAULT_IDENTITY = "alpha";

/** The type every fixture states when the test does not name one. */
const DEFAULT_TYPE = "concept";

/** The relation type every edge fixture states when the test does not name one. */
const DEFAULT_EDGE_TYPE = "RELATES_TO";

/** What a node fixture states, with everything but nothing in particular defaulted. */
export interface NodeCard {
  readonly identityKey?: string;
  readonly name?: string;
  readonly type?: string;
  readonly description?: string | null;
  readonly confidence?: number;
  readonly properties?: Readonly<Record<string, JsonValue>>;
  readonly documentId?: string;
  readonly class?: KgClass;
}

/** What a corroboration fixture states. It has no name and no type: the declaration fixed them. */
export interface CorroborationCard {
  readonly identityKey?: string;
  readonly confidence?: number;
  readonly description?: string | null;
  readonly documentId?: string;
}

/** What an edge fixture states. `predicate` defaults to the folded type, as the write path does. */
export interface EdgeCard {
  readonly from?: string;
  readonly to?: string;
  readonly type?: string;
  readonly predicate?: string;
  readonly polarity?: string | null;
  readonly modality?: string | null;
  readonly description?: string | null;
  readonly confidence?: number;
  readonly documentId?: string;
  readonly class?: KgClass;
}

/** The five identity components one edge card states, with the defaults applied. */
function claimOf(card: EdgeCard): EdgeClaim {
  return {
    from: card.from ?? "alpha",
    to: card.to ?? "beta",
    type: card.type ?? DEFAULT_EDGE_TYPE,
    polarity: card.polarity ?? null,
    modality: card.modality ?? null,
  };
}

/** `NodeDeclared`, with the document and class a case that says nothing about them implies. */
export function declaredNode(card: NodeCard = {}): NodeDeclaredPayload {
  const identityKey = card.identityKey ?? DEFAULT_IDENTITY;
  return {
    eventType: "NodeDeclared",
    identityKey,
    name: card.name ?? identityKey,
    type: card.type ?? DEFAULT_TYPE,
    description: card.description === undefined ? "" : card.description,
    confidence: card.confidence ?? 0.7,
    properties: card.properties ?? {},
    documentId: card.documentId ?? FIRST_DOCUMENT,
    class: card.class ?? ACCEPTED_CLASS,
  };
}

/** `NodeCorroborated`, carrying the incoming confidence and the description candidate. */
export function corroboratedNode(card: CorroborationCard = {}): NodeCorroboratedPayload {
  return {
    eventType: "NodeCorroborated",
    identityKey: card.identityKey ?? DEFAULT_IDENTITY,
    confidence: card.confidence ?? 0.7,
    description: card.description === undefined ? "" : card.description,
    documentId: card.documentId ?? FIRST_DOCUMENT,
  };
}

/** `NodeRenamed`, which states the identity and the new name and nothing else. */
export function renamedNode(card: { readonly identityKey?: string; readonly name?: string }): NodeRenamedPayload {
  return {
    eventType: "NodeRenamed",
    identityKey: card.identityKey ?? DEFAULT_IDENTITY,
    name: card.name ?? "Alpha Renamed",
  };
}

/** `NodeTypeClassified`, the ontology admitting a label. */
export function classifiedNode(
  card: { readonly identityKey?: string; readonly type?: string } = {},
): NodeTypeClassifiedPayload {
  return {
    eventType: "NodeTypeClassified",
    identityKey: card.identityKey ?? DEFAULT_IDENTITY,
    type: card.type ?? DEFAULT_TYPE,
  };
}

/** `NodeTypeRejected`, the ontology refusing the asserted type with its reason. */
export function rejectedNode(
  card: { readonly identityKey?: string; readonly type?: string; readonly reason?: NodeTypeRejectedPayload["reason"] } = {},
): NodeTypeRejectedPayload {
  return {
    eventType: "NodeTypeRejected",
    identityKey: card.identityKey ?? DEFAULT_IDENTITY,
    type: card.type ?? "ALIEN",
    reason: card.reason ?? "UNKNOWN_ENTITY_TYPE",
  };
}

/** `NodeRetired`, naming the identity whose validity closed. */
export function retiredNode(identityKey: string = DEFAULT_IDENTITY): NodeRetiredPayload {
  return { eventType: "NodeRetired", identityKey };
}

/** `EdgeDeclared`, with the predicate-derived identity key the write path stores. */
export function declaredEdge(card: EdgeCard = {}): EdgeDeclaredPayload {
  const claim = claimOf(card);
  const predicate = card.predicate ?? claim.type;
  return {
    ...claim,
    eventType: "EdgeDeclared",
    predicate,
    identityKey: deriveIdentityKey({ name: predicate }),
    description: card.description === undefined ? "" : card.description,
    confidence: card.confidence ?? 0.7,
    documentId: card.documentId ?? FIRST_DOCUMENT,
    class: card.class ?? ACCEPTED_CLASS,
  };
}

/** `EdgeCorroborated`, which states no predicate and no identity key (R6). */
export function corroboratedEdge(card: EdgeCard = {}): EdgeCorroboratedPayload {
  return {
    ...claimOf(card),
    eventType: "EdgeCorroborated",
    description: card.description === undefined ? "" : card.description,
    confidence: card.confidence ?? 0.7,
    documentId: card.documentId ?? FIRST_DOCUMENT,
    class: card.class ?? ACCEPTED_CLASS,
  };
}

/** `EdgeRetired`, naming the slot whose validity closed. */
export function retiredEdge(card: EdgeCard = {}): EdgeRetiredPayload {
  return { ...claimOf(card), eventType: "EdgeRetired" };
}

/** `DocumentAttached` on a node. */
export function attachedNode(
  card: { readonly identityKey?: string; readonly documentId?: string } = {},
): DocumentAttachedPayload {
  return {
    eventType: "DocumentAttached",
    subject: { kind: "node", identityKey: card.identityKey ?? DEFAULT_IDENTITY },
    documentId: card.documentId ?? "doc-extra",
  };
}

/** `DocumentAttached` on an edge. */
export function attachedEdge(card: EdgeCard = {}): DocumentAttachedPayload {
  return {
    eventType: "DocumentAttached",
    subject: { kind: "edge", identity: { ...claimOf(card) } },
    documentId: card.documentId ?? "doc-extra",
  };
}

/**
 * One stored event, at a version the caller chose.
 *
 * `seq` is the stream version as text and `eventId` is derived from the stream and the version:
 * both are deterministic, because the fold never reads them and a test that compared them would be
 * asserting on the fixture rather than on the projection.
 *
 * @param payload - The event body.
 * @param streamVersion - The version this event takes on its stream.
 * @returns The event as a read would hand it back.
 */
export function fixtureEvent(
  payload: KgEventPayload,
  streamVersion: number,
): StoredEvent<KgEventPayload> {
  const envelope = kgEnvelope(payload, streamVersion, FIXTURE_OCCURRED_AT);
  return {
    ...envelope,
    seq: String(streamVersion),
    stackId: FIXTURE_STACK_ID,
    eventId: `${SCHEMA_VERSION}:${envelope.streamKey}#${streamVersion}`,
    recordedAt: FIXTURE_RECORDED_AT,
  };
}

/**
 * One stored event per payload, with each stream numbered from 1 in argument order.
 *
 * @param payloads - The event bodies, in the order a writer would append them.
 * @returns The events, each carrying its own stream's next version.
 */
export function sequenceEvents(
  payloads: readonly KgEventPayload[],
): readonly StoredEvent<KgEventPayload>[] {
  const versions = new Map<string, number>();
  return payloads.map((payload) => {
    const { streamKey } = streamOf(payload);
    const version = (versions.get(streamKey) ?? 0) + 1;
    versions.set(streamKey, version);
    return fixtureEvent(payload, version);
  });
}

/** Re-exported so a rule test can state a refusal without spelling the three columns. */
export { rejectedClass };
