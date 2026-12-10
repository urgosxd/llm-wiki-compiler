/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/index.ts
 * @description The one door to the KG's event vocabulary and its projection: the nine payloads, the
 * stream a body belongs to, the envelope builder, the pure fold, and the two comparison surfaces.
 *
 * ## Why a barrel, and what a consumer should and should not need
 *
 * The emitter (T5) and the shadow projection with its diff (T6) both have to agree with this module
 * about three facts — the event names, the stream derivation and the merge rules — and a consumer
 * that named the five interior modules individually would be free to take one of them from somewhere
 * else later. So the surface is published here and the module layout behind it stays an
 * implementation detail: `vocabulary.ts` (what a fact is), `streams.ts` (whose fact it is),
 * `envelope.ts` (how it is written), `emissions.ts` (which payload one write states), `emitter.ts`
 * (the version and the append), `state.ts` + `folds.ts` + `folds-writers.ts` + `merges.ts` (what a
 * fold does with it), `canonical.ts` (how it is compared), and `writer-inventory.ts` (which writer
 * states which fact, S20a).
 *
 * ## What is deliberately absent
 *
 * No projection mutation: `createKgEmitter` appends a fact and nothing else, the fold is a pure
 * `(state, event)` step, and the write path still owns its own tables until the flip (T7) — S13's
 * "exactly one writer per projection" is enforced there, not by a type here. And the rule helpers in
 * `merges.ts` stay unpublished on purpose: a caller that could merge a fact itself could bypass the
 * fold, and the fold is the only place S5 allows the merge to live. The rules are observable through
 * `apply`, which is how they are tested.
 */
export { ACCEPTED_CLASS, rejectedClass } from "./vocabulary.js";
export type {
  AttachmentSubject,
  DocumentAttachedPayload,
  DocumentDetachedPayload,
  DocumentForgottenPayload,
  EdgeClaim,
  EdgeClassificationRecordedPayload,
  EdgeCorroboratedPayload,
  EdgeDeclaredPayload,
  EdgeRetiredPayload,
  EdgeSubject,
  JsonValue,
  KgClass,
  KgClassification,
  KgClassificationReadout,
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
  NodeSubject,
  NodeTypeClassifiedPayload,
  NodeTypeRejectedPayload,
} from "./vocabulary.js";

export { edgeIdentityOf, edgeKeyOf, nodeKeyOf, streamOf, streamOfSubject } from "./streams.js";
export type { KgStream } from "./streams.js";

export { kgEnvelope } from "./envelope.js";

export { createKgEmitter } from "./emitter.js";
export type { KgEmitter, KgEmitterOptions } from "./emitter.js";

export {
  decidedClass,
  edgeAttachment,
  edgeCorroboration,
  edgeDeclaration,
  nodeAttachment,
  nodeCorroboration,
  nodeDeclaration,
  nodeVerdict,
} from "./emissions.js";
export type {
  AssertedClassFacts,
  AssertedEdgeFacts,
  AssertedNodeFacts,
} from "./emissions.js";

export {
  declaredIdentityKey,
  endpointKeys,
  incomingIdentityKey,
  stateEdge,
  stateEntity,
} from "./consolidation-emissions.js";
export type { StoredIdentity } from "./consolidation-emissions.js";

export { detachDocumentAttributions, markDocumentsForgotten } from "./attribution-detach.js";
export type { DetachOutcome, DetachTarget } from "./attribution-detach.js";

export {
  decisionClassification,
  edgeClaimOfRow,
  edgeClassification,
  edgeSlotOccupied,
  identityKeysOf,
  nodeApproval,
  nodeClassification,
  predicateIdentityKey,
  reviewProvenance,
  reviewedEdgeCorroboration,
  reviewedEdgeDeclaration,
  reviewedNodeDeclaration,
  stateReviewedEdge,
  synthesizedDescription,
} from "./writer-emissions.js";
export type {
  DecisionFacts,
  DecisionReadout,
  ReviewedEdge,
  ReviewedNode,
  ReviewMarkers,
  StoredIdentityRow,
} from "./writer-emissions.js";

export { initialKgState, openDocuments } from "./state.js";
export type { KgEdgeState, KgGraphState, KgNodeState } from "./state.js";

export { KG_PROJECTOR_NAME, applyKgEvent, kgGraphProjector } from "./projector.js";

export { canonicalJson, keyedGraphOf, keyedGraphOfRows } from "./canonical.js";
export type { KeyedEdge, KeyedGraph, KeyedNode, ObservedEdge, ObservedNode } from "./canonical.js";

export {
  INVENTORIED_KINDS,
  MINTED_KINDS,
  UNPRODUCED_KINDS,
  WRITER_INVENTORY,
} from "./writer-inventory.js";
export type { InventoryKind, KindSource, WriterInventoryRow } from "./writer-inventory.js";
