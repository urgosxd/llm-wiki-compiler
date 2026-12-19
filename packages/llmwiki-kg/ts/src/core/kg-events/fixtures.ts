/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/fixtures.ts
 * @description Event fixtures for the fold's own tests: the vocabulary's payloads with the defaults
 * a case does not state, the two assemblers that make a stored event out of one, and the sample that
 * covers every declared kind.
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
import { createHash } from "node:crypto";

import { SCHEMA_VERSION } from "@repo/foundation/graph-events";
import type { StoredEvent } from "@repo/foundation/graph-events";

import { deriveIdentityKey } from "../identity/key.js";
import { resolutionRecorded } from "./emissions.js";
import { kgEnvelope } from "./envelope.js";
import { streamOf } from "./streams.js";
import { ACCEPTED_CLASS, rejectedClass } from "./vocabulary.js";
import type {
  DocumentAttachedPayload,
  DocumentDetachedPayload,
  DocumentForgottenPayload,
  DocumentSupersededPayload,
  EdgeClaim,
  EdgeClassificationRecordedPayload,
  EdgeCorroboratedPayload,
  EdgeDeclaredPayload,
  EdgeRetiredPayload,
  EdgeSupersededPayload,
  JsonValue,
  KgClass,
  KgClassification,
  KgEdgeClassification,
  KgEventPayload,
  KgEventType,
  KgProvenance,
  NodeApprovedPayload,
  NodeClassificationRecordedPayload,
  NodeCorroboratedPayload,
  NodeDeclaredPayload,
  NodeDescriptionSynthesizedPayload,
  NodeRenamedPayload,
  NodeRetiredPayload,
  NodeTypeClassifiedPayload,
  NodeTypeRejectedPayload,
} from "./vocabulary.js";

/** The instant every fixture states as `occurredAt`: fixed, so two folds serialize identically. */
const FIXTURE_OCCURRED_AT = new Date("2024-01-01T00:00:00.000Z");

/** The tenant every fixture event was "written" under. The fold ignores it; the envelope needs one. */
const FIXTURE_STACK_ID = "00000000-0000-4000-8000-000000000000";

/** `recorded_at`, as the driver hands it back: raw `timestamptz` text. */
const FIXTURE_RECORDED_AT = "2024-01-01T00:00:00.000000+00:00";

/** The document a fixture attributes an assertion to when the test does not name one. */
const FIRST_DOCUMENT = "doc-first";

/**
 * The review markers a backfeed approval writes: `verified = true`, `source_kind = 'backfeed'`,
 * `pipeline = 'human-review'` — measured from `core/consolidation.ts`'s three statements.
 */
export const BACKFEED_PROVENANCE: KgProvenance = {
  verified: true,
  sourceKind: "backfeed",
  pipeline: "human-review",
};

/** The node every fixture is about when the test does not name one. */
const DEFAULT_IDENTITY = "alpha";

/** The type every fixture states when the test does not name one. */
const DEFAULT_TYPE = "concept";

/** The relation type every edge fixture states when the test does not name one. */
const DEFAULT_EDGE_TYPE = "RELATES_TO";

/** What a node fixture states, with everything but nothing in particular defaulted. */
export interface NodeCard {
  readonly identityKey?: string;
  /** The row id the declaration names (S26). Omitted means {@link fixtureRowId}. */
  readonly id?: string;
  readonly name?: string;
  readonly type?: string;
  readonly description?: string | null;
  readonly confidence?: number;
  readonly properties?: Readonly<Record<string, JsonValue>>;
  /** `null` is an approved proposal's declaration: no document stated it. */
  readonly documentId?: string | null;
  readonly class?: KgClass;
  readonly provenance?: KgProvenance;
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
  /** The row id `EdgeDeclared` names (S26). Omitted means {@link fixtureRowId}. */
  readonly id?: string;
  readonly from?: string;
  readonly to?: string;
  readonly type?: string;
  readonly predicate?: string;
  readonly polarity?: string | null;
  readonly modality?: string | null;
  readonly description?: string | null;
  readonly confidence?: number;
  /** `null` is an approved proposal's assertion: no document stated it. */
  readonly documentId?: string | null;
  readonly class?: KgClass;
  readonly provenance?: KgProvenance;
}

/** What an approval fixture states. It has no name and no type: the declaration fixed them. */
export interface ApprovalCard {
  readonly identityKey?: string;
  readonly confidence?: number;
  readonly description?: string | null;
}

/** The document a card states, defaulting to the fixture's first document. */
function documentOf(card: { readonly documentId?: string | null }): string | null {
  return card.documentId === undefined ? FIRST_DOCUMENT : card.documentId;
}

/**
 * A DETERMINISTIC uuid-shaped row id for a fixture subject (S26).
 *
 * The write path MINTS its ids, and a fixture that minted one too would make two folds of the same
 * fixture list serialize differently — the determinism this directory's headers promise is about the
 * fold, and it needs its inputs stable. `sha256` of the subject gives the same id twice, and the
 * uuid's own version/variant nibbles are set so nothing has to treat these as "not really uuids".
 *
 * @param subject - What the id belongs to, e.g. `node:alpha`.
 * @returns A deterministic uuid-shaped id.
 */
function fixtureRowId(subject: string): string {
  const hex = createHash("sha256").update(subject).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

/** The review markers as an optional payload field, absent when the card states none. */
function provenanceField(card: { readonly provenance?: KgProvenance }): {
  readonly provenance?: KgProvenance;
} {
  return card.provenance === undefined ? {} : { provenance: card.provenance };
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
    id: card.id ?? fixtureRowId(`node:${identityKey}`),
    name: card.name ?? identityKey,
    type: card.type ?? DEFAULT_TYPE,
    description: card.description === undefined ? "" : card.description,
    confidence: card.confidence ?? 0.7,
    properties: card.properties ?? {},
    documentId: documentOf(card),
    class: card.class ?? ACCEPTED_CLASS,
    ...provenanceField(card),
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
  const tuple = JSON.stringify([claim.from, claim.to, claim.type, claim.polarity, claim.modality]);
  return {
    ...claim,
    eventType: "EdgeDeclared",
    id: card.id ?? fixtureRowId(`edge:${tuple}`),
    predicate,
    identityKey: deriveIdentityKey({ name: predicate }),
    description: card.description === undefined ? "" : card.description,
    confidence: card.confidence ?? 0.7,
    documentId: documentOf(card),
    class: card.class ?? ACCEPTED_CLASS,
    ...provenanceField(card),
  };
}

/** `EdgeCorroborated`, which states no predicate and no identity key (R6). */
export function corroboratedEdge(card: EdgeCard = {}): EdgeCorroboratedPayload {
  return {
    ...claimOf(card),
    eventType: "EdgeCorroborated",
    description: card.description === undefined ? "" : card.description,
    confidence: card.confidence ?? 0.7,
    documentId: documentOf(card),
    class: card.class ?? ACCEPTED_CLASS,
    ...provenanceField(card),
  };
}

/** `EdgeRetired`, naming the slot whose validity closed and the ground a new event states. */
export function retiredEdge(card: EdgeCard = {}): EdgeRetiredPayload {
  return {
    ...claimOf(card),
    eventType: "EdgeRetired",
    reason: "the source alone supported this edge",
    actor: "reviewer@example.test",
  };
}

/** `EdgeSuperseded`, naming the slot and the opaque reference that supersedes it. */
function supersededEdge(card: EdgeCard = {}): EdgeSupersededPayload {
  return {
    ...claimOf(card),
    eventType: "EdgeSuperseded",
    supersededBy: "relationship:replacement",
    reason: "the newer source says otherwise",
    actor: "reviewer@example.test",
  };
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

/** `DocumentDetached` on a node: the document stopped being a source of it (S21). */
function detachedNode(
  card: { readonly identityKey?: string; readonly documentId?: string } = {},
): DocumentDetachedPayload {
  return {
    eventType: "DocumentDetached",
    subject: { kind: "node", identityKey: card.identityKey ?? DEFAULT_IDENTITY },
    documentId: card.documentId ?? FIRST_DOCUMENT,
  };
}

/** `DocumentForgotten`, the document's own validity closing: it left the Stack (S23). */
export function forgottenDocument(
  card: { readonly documentId?: string } = {},
): DocumentForgottenPayload {
  return {
    eventType: "DocumentForgotten",
    documentId: card.documentId ?? FIRST_DOCUMENT,
  };
}

/** `DocumentSuperseded`, naming the document row and the opaque reference that supersedes it (S12). */
function supersededDocument(
  card: { readonly documentId?: string } = {},
): DocumentSupersededPayload {
  return {
    eventType: "DocumentSuperseded",
    documentId: card.documentId ?? FIRST_DOCUMENT,
    supersededBy: "source:replacement-version",
    reason: "the corrected source restates the paragraph",
    actor: "reviewer@example.test",
  };
}

/** `NodeApproved`, carrying the proposal's confidence, its candidate and the review markers. */
export function approvedNode(card: ApprovalCard = {}): NodeApprovedPayload {
  return {
    eventType: "NodeApproved",
    identityKey: card.identityKey ?? DEFAULT_IDENTITY,
    confidence: card.confidence ?? 0.7,
    description: card.description === undefined ? "" : card.description,
    provenance: BACKFEED_PROVENANCE,
  };
}

/** `NodeDescriptionSynthesized`, the compiled text that replaces whatever the row holds. */
export function synthesizedDescription(
  card: { readonly identityKey?: string; readonly description?: string } = {},
): NodeDescriptionSynthesizedPayload {
  return {
    eventType: "NodeDescriptionSynthesized",
    identityKey: card.identityKey ?? DEFAULT_IDENTITY,
    description: card.description ?? "compiled description",
  };
}

/** The catalog decision a fixture states when the case does not name one. */
const DEFAULT_CLASSIFICATION: KgClassification = {
  state: "classified",
  canonicalType: "Concept",
  supportState: "supported",
  readout: { choice: "Concept", confidence: 0.9, topProbability: 0.9, model: "jev-model" },
  catalogVersion: "catalog-1",
  classifierVersion: "classifier-1",
};

/**
 * A decision with the defaults a case does not state.
 *
 * `stated.canonicalType` is checked with `=== undefined` rather than `??`, because an explicit `null`
 * is a decision the case meant ("classified, no catalog type") and coalescing it would erase it.
 *
 * @param stated - The fields the case names.
 * @returns The whole decision.
 */
function classificationFrom(stated: Partial<KgClassification> = {}): KgClassification {
  const base = DEFAULT_CLASSIFICATION;
  return {
    state: stated.state ?? base.state,
    canonicalType: stated.canonicalType === undefined ? base.canonicalType : stated.canonicalType,
    supportState: stated.supportState === undefined ? base.supportState : stated.supportState,
    readout: stated.readout ?? base.readout,
    catalogVersion: stated.catalogVersion === undefined ? base.catalogVersion : stated.catalogVersion,
    classifierVersion:
      stated.classifierVersion === undefined ? base.classifierVersion : stated.classifierVersion,
  };
}

/** `NodeClassificationRecorded`, the catalog's decision about a node. */
export function classifiedNodeRecord(
  card: { readonly identityKey?: string; readonly classification?: Partial<KgClassification> } = {},
): NodeClassificationRecordedPayload {
  return {
    eventType: "NodeClassificationRecorded",
    identityKey: card.identityKey ?? DEFAULT_IDENTITY,
    classification: classificationFrom(card.classification),
  };
}

/** `EdgeClassificationRecorded`, the same decision plus the edge's compatibility verdict. */
export function classifiedEdgeRecord(
  card: EdgeCard & { readonly classification?: Partial<KgEdgeClassification> } = {},
): EdgeClassificationRecordedPayload {
  const stated = card.classification;
  return {
    ...claimOf(card),
    eventType: "EdgeClassificationRecorded",
    classification: {
      ...classificationFrom(stated),
      compatibility: stated?.compatibility === undefined ? "compatible" : stated.compatibility,
    },
  };
}

/**
 * One payload of EVERY kind the vocabulary declares, keyed by the discriminant.
 *
 * The mapped type is the point: a kind added to `KgEventPayload` without a sample here does not
 * compile, and a sample whose body says another `eventType` does not compile either. So the inventory's
 * completeness check reads a list the compiler keeps honest, instead of a hand-written array that
 * could quietly stop covering the union.
 */
export const KG_EVENT_SAMPLES: {
  readonly [K in KgEventType]: Extract<KgEventPayload, { readonly eventType: K }>;
} = {
  NodeDeclared: declaredNode({}),
  NodeCorroborated: corroboratedNode({}),
  NodeApproved: approvedNode({}),
  NodeRenamed: renamedNode({}),
  NodeTypeClassified: classifiedNode({}),
  NodeTypeRejected: rejectedNode({}),
  NodeRetired: retiredNode(),
  NodeDescriptionSynthesized: synthesizedDescription({}),
  NodeClassificationRecorded: classifiedNodeRecord({}),
  EdgeDeclared: declaredEdge({}),
  EdgeCorroborated: corroboratedEdge({}),
  EdgeRetired: retiredEdge({}),
  EdgeSuperseded: supersededEdge({}),
  EdgeClassificationRecorded: classifiedEdgeRecord({}),
  DocumentAttached: attachedNode({}),
  DocumentDetached: detachedNode({}),
  DocumentForgotten: forgottenDocument({}),
  DocumentSuperseded: supersededDocument({}),
  ResolutionRecorded: resolutionRecorded({
    findingId: "finding-1",
    sides: [
      { rowKind: "entity", rowId: "entity-1" },
      { rowKind: "relationship", rowId: "relationship-1" },
    ],
    decision: "justified",
    reason: "the newer source says otherwise",
    actor: "reviewer@example.test",
  }),
};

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
