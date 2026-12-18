/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/streams.ts
 * @description Which STREAM an event belongs to: the subject's domain identity, derived by the one
 * shared derivation and never by hand.
 *
 * ## Why this is a function of the PAYLOAD and not a field an emitter fills in
 *
 * The feature rests on one derivation — `nodeStreamKey(identityKey)` and
 * `edgeStreamKey({from, to, type, polarity, modality})` in `@repo/foundation/graph-events` (S15
 * forbids touching that package, and a second encoder here would be the silent second definition it
 * exists to prevent). An emitter that supplied its own `streamKey` would be free to spell it
 * differently from the next emitter, and the failure would be invisible: two valid-looking keys open
 * two streams for one subject, each half-history looking complete, and a version conflict never
 * fires across them.
 *
 * So the key is derived from the body here, once, and `envelope.ts` is the only caller that needs
 * it: a payload cannot arrive at the log under a key that disagrees with what it says.
 *
 * ## Why an edge's key is the FULL identity and a node's is one component
 *
 * Re-typing an edge, or re-stating it with another polarity or modality, is a DIFFERENT subject with
 * its own history (S3, S14): `requires X` and `opposes X` are two claims about the same two objects,
 * and folding them into one stream would make a correction indistinguishable from a contradiction.
 * Re-typing is therefore `EdgeDeclared` on a NEW stream plus `EdgeRetired` on the old one — two
 * events, never an update. A node has one component because its identity is one key, which is
 * exactly what S4 fixes at declaration.
 */
import { edgeStreamKey, nodeStreamKey } from "@repo/foundation/graph-events";
import type { EdgeIdentity, StreamKind } from "@repo/foundation/graph-events";

import type { AttachmentSubject, EdgeClaim, KgEventPayload } from "./vocabulary.js";

/** A stream, as the envelope carries it: which kind of subject, and which identity. */
export interface KgStream {
  readonly streamKind: StreamKind;
  readonly streamKey: string;
}

/**
 * The shared contract's view of an edge claim.
 *
 * The payload states exactly the five components the derivation takes, so this is a projection of
 * the payload and not a translation with a rule of its own.
 *
 * @param claim - The edge components a payload states.
 * @returns The same five components, in the shape `edgeStreamKey` accepts.
 */
export function edgeIdentityOf(claim: EdgeClaim): EdgeIdentity {
  return {
    from: claim.from,
    to: claim.to,
    type: claim.type,
    polarity: claim.polarity,
    modality: claim.modality,
  };
}

/**
 * The stream key of one edge claim: the shared derivation's output, for this tuple.
 *
 * @param claim - The edge components.
 * @returns The composite stream key.
 * @throws InvalidStreamKeyError when a stated component normalizes to nothing.
 */
export function edgeKeyOf(claim: EdgeClaim): string {
  return edgeStreamKey(edgeIdentityOf(claim));
}

/**
 * The stream key of one node identity: the shared derivation's output, for this key.
 *
 * @param identityKey - The node's domain identity.
 * @returns The node stream key.
 * @throws InvalidStreamKeyError when the identity normalizes to nothing.
 */
function nodeKeyOf(identityKey: string): string {
  return nodeStreamKey(identityKey);
}

/**
 * The stream an attached subject lives in.
 *
 * `DocumentAttached` is one event type for both tables, so its stream is decided by the subject it
 * names: a node subject is a node stream, an edge subject a composite one. `DocumentDetached` shares
 * the shape AND the rule, because an attribution's history is the subject's history — the document
 * that stopped being a source said so in the stream of the node or edge it supported, and nowhere
 * else.
 *
 * @param subject - The node or edge the document was attached to.
 * @returns That subject's stream.
 */
function streamOfSubject(subject: AttachmentSubject): KgStream {
  return subject.kind === "node"
    ? { streamKind: "node", streamKey: nodeKeyOf(subject.identityKey) }
    : { streamKind: "edge", streamKey: edgeKeyOf(subject.identity) };
}

/**
 * The identity prefix a DOCUMENT's own stream carries, so a document id does not sit in the routine
 * space of entity names.
 *
 * The shared contract declares two stream kinds (`node` and `edge` in
 * `packages/foundation/src/graph-events/types.ts`) and S15/S20e put that package out of bounds, so a
 * document-level fact has to ride one of them. It rides the `node` axis — the single-component one —
 * under the identity `document:` plus the row's id. Stream identity is
 * `(stack, graph_kind, stream_kind, stream_key)` and two subjects sharing one stream would let the
 * replay's version watermark drop a real event (a later `seq` with a lower `stream_version` is what
 * `alreadyApplied` refuses), so the prefix is a NAMESPACE CONVENTION and not a guarantee: an entity
 * literally named `document:<row uuid>` would derive the very same key, and the only thing standing
 * between that and a collision is that a document would have to name an entity after a live row's id.
 * Stated as the convention it is; a namespace no entity name can reach needs a third `StreamKind`, and
 * that is the shared package's decision, not this module's.
 */
const DOCUMENT_STREAM_PREFIX = "document:";

/**
 * The stream a document-level fact belongs to: the document's own history, on the shared contract's
 * one-component axis. See {@link DOCUMENT_STREAM_PREFIX} for why the prefix is there.
 *
 * @param documentId - The `stack_documents` row the fact is about.
 * @returns The document's stream.
 */
function documentStreamOf(documentId: string): KgStream {
  return { streamKind: "node", streamKey: nodeKeyOf(`${DOCUMENT_STREAM_PREFIX}${documentId}`) };
}

/**
 * The identity prefix a RESOLUTION's own stream carries, so a finding id does not sit in the routine
 * space of entity names.
 *
 * Same shared-contract boundary as {@link DOCUMENT_STREAM_PREFIX}: the only two stream kinds are
 * `node` and `edge`, so a resolution fact rides the one-component `node` axis under `resolution:`
 * plus the finding id, and the prefix is a NAMESPACE CONVENTION rather than a guarantee — an entity
 * literally named `resolution:<finding id>` would derive the same key.
 */
const RESOLUTION_STREAM_PREFIX = "resolution:";

/**
 * The stream a resolution fact belongs to: one stream per finding, on the node axis. See
 * {@link RESOLUTION_STREAM_PREFIX} for why the prefix is there.
 *
 * @param findingId - The finding that reported the pair.
 * @returns The resolution's stream.
 */
function resolutionStreamOf(findingId: string): KgStream {
  return { streamKind: "node", streamKey: nodeKeyOf(`${RESOLUTION_STREAM_PREFIX}${findingId}`) };
}

/**
 * The stream one event body belongs to.
 *
 * Exhaustive over the vocabulary on purpose: a new event type must DECIDE which subject it is about,
 * and the `never` arm is what makes forgetting it a compile error instead of an event that silently
 * lands in a node stream nobody reads.
 *
 * @param payload - The event body.
 * @returns The stream its envelope must name.
 */
export function streamOf(payload: KgEventPayload): KgStream {
  switch (payload.eventType) {
    case "NodeDeclared":
    case "NodeCorroborated":
    case "NodeApproved":
    case "NodeRenamed":
    case "NodeTypeClassified":
    case "NodeTypeRejected":
    case "NodeRetired":
    case "NodeDescriptionSynthesized":
    case "NodeClassificationRecorded":
      return { streamKind: "node", streamKey: nodeKeyOf(payload.identityKey) };
    case "EdgeDeclared":
    case "EdgeCorroborated":
    case "EdgeRetired":
    case "EdgeSuperseded":
    case "EdgeClassificationRecorded":
      return { streamKind: "edge", streamKey: edgeKeyOf(payload) };
    case "DocumentAttached":
    case "DocumentDetached":
      return streamOfSubject(payload.subject);
    case "DocumentForgotten":
      return documentStreamOf(payload.documentId);
    case "DocumentSuperseded":
      return documentStreamOf(payload.documentId);
    case "ResolutionRecorded":
      return resolutionStreamOf(payload.findingId);
    default:
      return assertNever(payload);
  }
}

/**
 * The compile-time proof that a switch covered the whole vocabulary.
 *
 * @param value - The value that reached an unreachable arm.
 * @returns Never; it throws.
 */
function assertNever(value: never): never {
  throw new Error(`unhandled KG event payload: ${JSON.stringify(value)}`);
}
