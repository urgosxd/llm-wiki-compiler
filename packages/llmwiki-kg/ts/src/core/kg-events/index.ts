/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/index.ts
 * @description The one door to the KG's event vocabulary and its projection: the nine payloads, the
 * stream a body belongs to, the envelope builder, the pure fold, and the two comparison surfaces.
 *
 * ## Why a barrel, and what a consumer should and should not need
 *
 * The next slices are emitters (T5) and the shadow projection with its diff (T6). Both have to agree
 * with this module about three facts — the event names, the stream derivation and the merge rules —
 * and a consumer that named the five interior modules individually would be free to take one of them
 * from somewhere else later. So the surface is published here and the module layout behind it stays
 * an implementation detail: `vocabulary.ts` (what a fact is), `streams.ts` (whose fact it is),
 * `envelope.ts` (how it is written), `state.ts` + `folds.ts` + `merges.ts` (what a fold does with
 * it), `canonical.ts` (how it is compared).
 *
 * ## What is deliberately absent
 *
 * No `append` and no database handle: `createEventStore` owns the transaction and the tenant, and
 * this projection is a pure fold of what that store already holds. No mutation of a projection by a
 * command either — S13's "exactly one writer per projection" is enforced by the flip (T7), not by a
 * type here. And the rule helpers in `merges.ts` stay unpublished on purpose: a caller that could
 * merge a fact itself could bypass the fold, and the fold is the only place S5 allows the merge to
 * live. The rules are observable through `apply`, which is how they are tested.
 */
export { ACCEPTED_CLASS, rejectedClass } from "./vocabulary.js";
export type {
  AttachmentSubject,
  DocumentAttachedPayload,
  EdgeClaim,
  EdgeCorroboratedPayload,
  EdgeDeclaredPayload,
  EdgeRetiredPayload,
  EdgeSubject,
  JsonValue,
  KgClass,
  KgEventPayload,
  NodeCorroboratedPayload,
  NodeDeclaredPayload,
  NodeRenamedPayload,
  NodeRetiredPayload,
  NodeSubject,
  NodeTypeClassifiedPayload,
  NodeTypeRejectedPayload,
} from "./vocabulary.js";

export { edgeIdentityOf, edgeKeyOf, nodeKeyOf, streamOf, streamOfSubject } from "./streams.js";
export type { KgStream } from "./streams.js";

export { kgEnvelope } from "./envelope.js";

export { initialKgState } from "./state.js";
export type { KgEdgeState, KgGraphState, KgNodeState } from "./state.js";

export { KG_PROJECTOR_NAME, applyKgEvent, kgGraphProjector } from "./projector.js";

export { canonicalJson, keyedGraphOf, keyedGraphOfRows } from "./canonical.js";
export type { KeyedEdge, KeyedGraph, KeyedNode, ObservedEdge, ObservedNode } from "./canonical.js";
