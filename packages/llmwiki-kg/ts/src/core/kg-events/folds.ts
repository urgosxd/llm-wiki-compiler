/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/folds.ts
 * @description What each of the nine event types does to the projection: one function per fact,
 * each a pure `(state, payload) → state`.
 *
 * ## Why each event gets its own function
 *
 * The three questions a reader has about an event — what it may change, what it may never change,
 * and what it does when the subject is missing — are answered in one place per event, and the
 * answers are not interchangeable. `NodeRenamed` moves `name` and nothing else. `EdgeCorroborated`
 * cannot move a predicate, because its payload has no such field (R6). `NodeDeclared` and
 * `EdgeDeclared` are the INSERT and are therefore the only events that state an identity.
 *
 * ## Why a duplicate declaration is REFUSED rather than merged
 *
 * One stream's version 1 is its declaration; a second `EdgeDeclared` on the same stream is the
 * upsert S14 forbids ("dos eventos, nunca un update"). Merging it would rewrite the predicate a
 * different document established — the exact silent corruption R6 pins — so a declaration that lands
 * on an existing subject leaves the projection alone. Re-typing an edge is a NEW stream plus an
 * `EdgeRetired` on the old one, and that pair needs no merge at all.
 *
 * ## Why a corroboration of an undeclared subject is IGNORED
 *
 * A corroboration names a subject; if no declaration opened it, the log states no name, no type and
 * no provenance for it, and `NodeCorroborated` carries none of them. Inventing a record from a
 * payload that cannot fill it would put a node in the projection that no document ever declared —
 * worse than the missing row, because it looks like data, and the diff would report a node the live
 * table never had.
 */
import {
  bumpedNodeConfidence,
  edgeConfidence,
  edgeDescription,
  mergedClass,
  mergedNodeType,
  nodeDescription,
  restatedValidity,
} from "./merges.js";
import { withEdge, withMember, withNode, withoutMember } from "./state.js";
import type { KgEdgeState, KgGraphState, KgNodeState } from "./state.js";
import { edgeKeyOf } from "./streams.js";
import { ACCEPTED_CLASS } from "./vocabulary.js";
import type { ClassificationState } from "../../schema-open-classification.js";
import type {
  DocumentAttachedPayload,
  DocumentDetachedPayload,
  DocumentForgottenPayload,
  DocumentSupersededPayload,
  EdgeCorroboratedPayload,
  EdgeDeclaredPayload,
  EdgeRetiredPayload,
  EdgeSupersededPayload,
  KgClass,
  KgClassification,
  KgEdgeClassification,
  NodeCorroboratedPayload,
  NodeDeclaredPayload,
  NodeRenamedPayload,
  NodeRetiredPayload,
  NodeTypeClassifiedPayload,
  NodeTypeRejectedPayload,
  ResolutionRecordedPayload,
  ResolutionSides,
} from "./vocabulary.js";

/** The three class columns of a record, spread into whichever record is being built. */
interface ClassFields {
  readonly verdict: KgEdgeState["verdict"];
  readonly reason: KgEdgeState["reason"];
  readonly offending: KgEdgeState["offending"];
}

/**
 * The class columns, as an object spread into a record.
 *
 * @param klass - The class the record holds.
 * @returns Its three columns.
 */
function classFields(klass: KgClass): ClassFields {
  return { verdict: klass.verdict, reason: klass.reason, offending: klass.offending };
}

/**
 * The catalog family a BIRTH declaration states, or `null` when it states none.
 *
 * A declaration may name the `classification_state` its INSERT bound (`'pending'`, for the document
 * path's undecided rows) and nothing else: the other eight family columns are a catalog DECISION, they
 * are written by `*ClassificationRecorded`, and the table's own CHECK allows a state without them. So
 * the state is stated here and the rest of the family stays NULL — which is exactly the row the INSERT
 * used to produce, and the difference `routes/reclassify/select.ts` branches on.
 *
 * @param state - The state the declaration carries, if any.
 * @returns The one-field classification, or `null` (absent stays absent, per `DeclarationFacts`).
 */
function statedClassification(state: ClassificationState | undefined): KgClassification | null {
  if (state === undefined) return null;
  return {
    state,
    canonicalType: null,
    supportState: null,
    readout: { choice: null, confidence: null, topProbability: null, model: null },
    catalogVersion: null,
    classifierVersion: null,
  };
}

/**
 * The same one-field family for an EDGE, whose record also carries the endpoint verdict.
 *
 * @param state - The state the declaration carries, if any.
 * @returns The one-field classification, or `null` when the declaration states none.
 */
function statedEdgeClassification(
  state: ClassificationState | undefined,
): KgEdgeClassification | null {
  const stated = statedClassification(state);
  return stated === null ? null : { ...stated, compatibility: null };
}

/** The class a record holds, read back out of it. */
function classOf(record: KgNodeState | KgEdgeState): KgClass {
  return { verdict: record.verdict, reason: record.reason, offending: record.offending };
}

/**
 * The attribution a declaration states: one member for a document, none for an approved proposal.
 *
 * @param documentId - The declaring document, or `null` when a reviewed proposal declared it.
 * @returns The initial `documents` and `contributors` set.
 */
function declaredAttribution(documentId: string | null): Set<string> {
  return documentId === null ? new Set<string>() : new Set([documentId]);
}

/**
 * The attribution one more assertion adds: a member for a document, nothing for an approval.
 *
 * @param documents - The attribution the record holds.
 * @param documentId - The asserting document, or `null` when a reviewed proposal asserted it.
 * @returns The set unchanged when the assertion named no document.
 */
function assertedAttribution(documents: Set<string>, documentId: string | null): Set<string> {
  return documentId === null ? documents : withMember(documents, documentId);
}

/**
 * `NodeDeclared` — the INSERT: the identity, its name, type, properties, provenance and class.
 *
 * A declaration that lands on a subject the log already holds changes ONE thing and only when it is
 * needed: a CLOSED subject is re-opened. The record's identity, type, predicate, confidence and
 * attribution stay as the first declaration fixed them — a second declaration is not an upsert
 * (S14), and merging it would rewrite what the first source established.
 *
 * @param state - The projection so far.
 * @param payload - The declaration.
 * @returns The projection holding the new node, the revived node, or the state unchanged.
 */
export function declareNode(state: KgGraphState, payload: NodeDeclaredPayload): KgGraphState {
  const declared = state.nodes.get(payload.identityKey);
  if (declared !== undefined) return revivedNode(state, declared);
  const node: KgNodeState = {
    identityKey: payload.identityKey,
    // S26: the id the command layer minted and this declaration named; absent stays absent.
    id: payload.id ?? null,
    name: payload.name,
    type: payload.type,
    description: payload.description,
    confidence: payload.confidence,
    properties: payload.properties,
    ...classFields(payload.class),
    documents: declaredAttribution(payload.documentId),
    contributors: declaredAttribution(payload.documentId),
    detached: new Set<string>(),
    provenance: payload.provenance ?? null,
    classification: statedClassification(payload.classificationState),
    // S25: the birth-only model, absent when the declaration states none or the event predates it.
    extractedByModel: payload.extractedByModel ?? null,
    // Birth-only, like the model: the DECLARED type is the extractor's proposal, and a later class
    // event may move `type` without moving it.
    proposedType: payload.type,
    retired: false,
  };
  return withNode(state, node);
}

/**
 * The projection with one CLOSED node re-opened, or the state unchanged when it was already live.
 *
 * The ONE effect a fact about an existing subject may have on its validity, shared by every node
 * event that states one: validity is closed by `NodeRetired` and re-opened by the assertion that
 * establishes the subject again, so a replay revives what an ingest revived. The rule itself is
 * `merges.ts`'s R7 — one definition, applied here rather than restated.
 *
 * @param state - The projection so far.
 * @param node - The node the event names.
 * @returns The projection with the node open.
 */
function revivedNode(state: KgGraphState, node: KgNodeState): KgGraphState {
  const retired = restatedValidity(node.retired);
  if (retired === node.retired) return state;
  return withNode(state, { ...node, retired });
}

/**
 * The projection with one CLOSED edge re-opened, or the state unchanged when it was already live.
 *
 * @param state - The projection so far.
 * @param edge - The edge the event names.
 * @returns The projection with the edge open.
 */
function revivedEdge(state: KgGraphState, edge: KgEdgeState): KgGraphState {
  const retired = restatedValidity(edge.retired);
  if (retired === edge.retired) return state;
  return withEdge(state, { ...edge, retired });
}

/**
 * `NodeCorroborated` — one more document agrees, which is a contribution only the FIRST time.
 *
 * R3 and R4 live here and nowhere else: the bump is gated on the document not having contributed
 * before, the description is replaced only when strictly longer, and the incoming confidence is
 * never assigned. A re-delivery of the same document's contribution leaves the record untouched —
 * which is what stops a retried outbox write from inflating a node to 1.0 while nothing was learned.
 *
 * @param state - The projection so far.
 * @param payload - The corroboration.
 * @returns The projection with the contribution applied, or the state unchanged.
 */
export function corroborateNode(
  state: KgGraphState,
  payload: NodeCorroboratedPayload,
): KgGraphState {
  const node = state.nodes.get(payload.identityKey);
  if (node === undefined) return state;
  // A re-delivery contributes nothing — but a CLOSED subject it names is open again, because the
  // ingest that stated it is what re-established it. The confidence still does not move: revival is
  // not a corroboration of the number, which is what stops a replay from inflating one to 1.0.
  if (node.contributors.has(payload.documentId)) return revivedNode(state, node);
  const next: KgNodeState = {
    ...node,
    confidence: bumpedNodeConfidence(node.confidence),
    description: nodeDescription(node.description, payload.description),
    documents: withMember(node.documents, payload.documentId),
    contributors: withMember(node.contributors, payload.documentId),
    retired: restatedValidity(node.retired),
  };
  return withNode(state, next);
}

/**
 * `NodeRenamed` — the name moved; the identity, the type, the confidence and the attribution did not.
 *
 * @param state - The projection so far.
 * @param payload - The new name.
 * @returns The projection with the name replaced.
 */
export function renameNode(state: KgGraphState, payload: NodeRenamedPayload): KgGraphState {
  const node = state.nodes.get(payload.identityKey);
  if (node === undefined) return state;
  return withNode(state, { ...node, name: payload.name });
}

/**
 * The verdict arm both node verdict events share, so the precedence cannot differ between them.
 *
 * @param state - The projection so far.
 * @param identityKey - The node the verdict is about.
 * @param incoming - The class this assertion carries.
 * @param incomingType - The type this assertion stated, which replaces a REFUSED one.
 * @returns The projection with the merged class and type.
 */
function applyNodeClass(
  state: KgGraphState,
  identityKey: string,
  incoming: KgClass,
  incomingType: string,
): KgGraphState {
  const node = state.nodes.get(identityKey);
  if (node === undefined) return state;
  const stored = classOf(node);
  const next: KgNodeState = {
    ...node,
    ...classFields(mergedClass(stored, incoming)),
    type: mergedNodeType(stored.verdict, incoming.verdict, node.type, incomingType),
  };
  return withNode(state, next);
}

/**
 * `NodeTypeClassified` — the ontology admitted a type.
 *
 * @param state - The projection so far.
 * @param payload - The admitted label.
 * @returns The projection with the class merged.
 */
export function classifyNode(
  state: KgGraphState,
  payload: NodeTypeClassifiedPayload,
): KgGraphState {
  return applyNodeClass(state, payload.identityKey, ACCEPTED_CLASS, payload.type);
}

/**
 * `NodeTypeRejected` — the ontology refused the type this document asserted.
 *
 * @param state - The projection so far.
 * @param payload - The refused type and why.
 * @returns The projection with the class merged.
 */
export function rejectNode(state: KgGraphState, payload: NodeTypeRejectedPayload): KgGraphState {
  return applyNodeClass(
    state,
    payload.identityKey,
    { verdict: "rejected", reason: payload.reason, offending: payload.type },
    payload.type,
  );
}

/**
 * `NodeRetired` — validity closed. The node stays in the projection and is marked.
 *
 * @param state - The projection so far.
 * @param payload - The node retired.
 * @returns The projection with the node marked retired.
 */
export function retireNode(state: KgGraphState, payload: NodeRetiredPayload): KgGraphState {
  const node = state.nodes.get(payload.identityKey);
  if (node === undefined) return state;
  return withNode(state, { ...node, retired: true });
}

/**
 * `EdgeDeclared` — the INSERT of one edge slot, with its predicate and its provenance.
 *
 * A declaration on a slot the log already holds re-opens it when it is CLOSED and changes nothing
 * else, the same rule `declareNode` states: the predicate and the identity stay as the first
 * declaration left them (R6, S14).
 *
 * @param state - The projection so far.
 * @param payload - The declaration.
 * @returns The projection holding the new edge, the revived edge, or the state unchanged.
 */
export function declareEdge(state: KgGraphState, payload: EdgeDeclaredPayload): KgGraphState {
  const streamKey = edgeKeyOf(payload);
  const declared = state.edges.get(streamKey);
  if (declared !== undefined) return revivedEdge(state, declared);
  const edge: KgEdgeState = {
    streamKey,
    // S26: birth-only, exactly as the node declaration states it.
    id: payload.id ?? null,
    from: payload.from,
    to: payload.to,
    type: payload.type,
    polarity: payload.polarity,
    modality: payload.modality,
    identityKey: payload.identityKey,
    predicate: payload.predicate,
    description: payload.description,
    confidence: payload.confidence,
    ...classFields(payload.class),
    documents: declaredAttribution(payload.documentId),
    detached: new Set<string>(),
    provenance: payload.provenance ?? null,
    classification: statedEdgeClassification(payload.classificationState),
    // S25: birth-only, exactly as the node declaration states it.
    extractedByModel: payload.extractedByModel ?? null,
    retired: false,
    superseded: false,
    supersededBy: null,
  };
  return withEdge(state, edge);
}

/**
 * `EdgeCorroborated` — one more assertion on an already-declared slot.
 *
 * R1 and R2 live here; R6 is the absence of a predicate field in the payload. Unlike a node, an
 * edge's merge is NOT gated on the document being new: the write path's upsert runs on every
 * assertion, so the pinned cases re-state one edge from one document and expect `greatest` to apply.
 *
 * @param state - The projection so far.
 * @param payload - The assertion.
 * @returns The projection with the merge applied, or the state unchanged when the slot is undeclared.
 */
export function corroborateEdge(
  state: KgGraphState,
  payload: EdgeCorroboratedPayload,
): KgGraphState {
  const edge = state.edges.get(edgeKeyOf(payload));
  if (edge === undefined) return state;
  const next: KgEdgeState = {
    ...edge,
    ...classFields(mergedClass(classOf(edge), payload.class)),
    confidence: edgeConfidence(edge.confidence, payload.confidence),
    description: edgeDescription(
      edge.description,
      payload.description,
      edge.confidence,
      payload.confidence,
    ),
    documents: assertedAttribution(edge.documents, payload.documentId),
    provenance: payload.provenance ?? edge.provenance,
    retired: restatedValidity(edge.retired),
  };
  return withEdge(state, next);
}

/**
 * `EdgeRetired` — validity closed. The edge stays in the projection and is marked.
 *
 * @param state - The projection so far.
 * @param payload - The edge retired.
 * @returns The projection with the edge marked retired.
 */
export function retireEdge(state: KgGraphState, payload: EdgeRetiredPayload): KgGraphState {
  const edge = state.edges.get(edgeKeyOf(payload));
  if (edge === undefined) return state;
  return withEdge(state, { ...edge, retired: true });
}

/**
 * `EdgeSuperseded` — the edge was TRUE and is REPLACED (S11, Q5).
 *
 * ONE-WAY, mirroring `recordResolution`: a supersession of an edge the state already marked is
 * IGNORED rather than overwritten, and a supersession of an edge the state does not hold changes
 * nothing. The mark is `superseded` plus the opaque reference; the instant is `supersededAt`, which
 * `clock-projection.ts` dates from this event's `occurredAt` exactly as it dates `retired_at`.
 *
 * @param state - The projection so far.
 * @param payload - The edge superseded and the reference naming its replacement.
 * @returns The projection with the edge marked superseded, or the state unchanged.
 */
export function supersedeEdge(
  state: KgGraphState,
  payload: EdgeSupersededPayload,
): KgGraphState {
  const edge = state.edges.get(edgeKeyOf(payload));
  if (edge === undefined || edge.superseded) return state;
  return withEdge(state, { ...edge, superseded: true, supersededBy: payload.supersededBy });
}

/**
 * `DocumentAttached` — one more source for the subject, and nothing else.
 *
 * Attribution only: it does not touch a confidence, a description or a class, which is what makes it
 * safe for an emitter to order it before or after the contribution the same document states.
 *
 * @param state - The projection so far.
 * @param payload - The subject and the document.
 * @returns The projection with the document attributed, or the state unchanged.
 */
export function attachDocument(
  state: KgGraphState,
  payload: DocumentAttachedPayload,
): KgGraphState {
  const subject = payload.subject;
  const revived: KgGraphState = {
    ...state,
    forgottenDocuments: withoutMember(state.forgottenDocuments, payload.documentId),
  };
  if (subject.kind === "node") {
    const node = state.nodes.get(subject.identityKey);
    if (node === undefined) return revived;
    return withNode(revived, {
      ...node,
      documents: withMember(node.documents, payload.documentId),
      // A document that was detached and is a source again RE-OPENS its attribution, exactly as a
      // re-stated subject re-opens a retired row (L20's revival rule, one level down).
      detached: withoutMember(node.detached, payload.documentId),
    });
  }
  const streamKey = edgeKeyOf(subject.identity);
  const edge = state.edges.get(streamKey);
  if (edge === undefined) return revived;
  return withEdge(revived, {
    ...edge,
    documents: withMember(edge.documents, payload.documentId),
    detached: withoutMember(edge.detached, payload.documentId),
  });
}

/**
 * `DocumentDetached` — this document stopped being a source of the subject (S21, S21a).
 *
 * The attribution is CLOSED and the row PRESERVED, which is the whole difference between this and
 * the cascade it replaces: the member stays in `documents` and joins `detached`, so the projection
 * can say both "this document stated it" and "it is no longer a source". A read presents the
 * difference ({@link openDocuments}); a replay reproduces it, because both sets are in the canonical
 * form.
 *
 * Nothing else moves. A detachment is not a retirement (the subject may be supported by other
 * sources and stays served), not a contribution (no confidence), and not a deletion (no member
 * leaves the state).
 *
 * A subject the log never declared is IGNORED, for the reason every other fold states: the payload
 * names a subject it cannot describe, and inventing a record would put a node in the projection that
 * no document declared.
 *
 * @param state - The projection so far.
 * @param payload - The detachment.
 * @returns The projection with the attribution closed, or the state unchanged.
 */
export function detachDocument(
  state: KgGraphState,
  payload: DocumentDetachedPayload,
): KgGraphState {
  const subject = payload.subject;
  if (subject.kind === "node") {
    const node = state.nodes.get(subject.identityKey);
    // An attribution the log never stated cannot be closed: the document was not a source, so a
    // reader would otherwise see a closed attribution to a document `documents` does not hold.
    if (node === undefined || !node.documents.has(payload.documentId)) return state;
    return withNode(state, {
      ...node,
      detached: withMember(node.detached, payload.documentId),
    });
  }
  const streamKey = edgeKeyOf(subject.identity);
  const edge = state.edges.get(streamKey);
  if (edge === undefined || !edge.documents.has(payload.documentId)) return state;
  return withEdge(state, {
    ...edge,
    detached: withMember(edge.detached, payload.documentId),
  });
}

/**
 * `DocumentForgotten` — the document's OWN validity closed: it left the Stack (S23).
 *
 * One member of one set, and nothing else. It is deliberately NOT a shortcut for closing
 * attributions: a forget states both facts (`DocumentDetached` per closed attribution and this one
 * per document), and folding this event into the attribution set would make the two marks
 * indistinguishable again — the gap the kind exists to close. A document that supported nothing
 * therefore still has a projection, and the boundary can compare its mark where it could not before.
 *
 * Identity when the document is already forgotten, so a re-delivered event leaves the state it was
 * handed — the same idempotence every other fold states.
 *
 * @param state - The projection so far.
 * @param payload - The document that left.
 * @returns The projection holding the document as forgotten, or the state unchanged.
 */
export function forgetDocument(
  state: KgGraphState,
  payload: DocumentForgottenPayload,
): KgGraphState {
  if (state.forgottenDocuments.has(payload.documentId)) return state;
  return {
    ...state,
    forgottenDocuments: withMember(state.forgottenDocuments, payload.documentId),
  };
}

/**
 * `DocumentSuperseded` — the document row was REPLACED (S12, T10).
 *
 * ONE-WAY, mirroring `supersedeEdge` and `recordResolution`: a supersession of a document the state
 * already marked is IGNORED rather than overwritten. The derived record is the reference and the
 * instant, dated by this event's `occurredAt` exactly as `recordResolution` dates its own — a
 * document has no clock record and `clock-projection.ts` short-circuits for one, so the dating
 * happens here. The reason and the actor are deliberately NOT kept: the why and the who live in the
 * log.
 *
 * It writes nothing into `state.touched` on purpose: no node or edge record is written, so the S32
 * cross-check reads "no record" and stays satisfied.
 *
 * @param state - The projection so far.
 * @param payload - The document superseded and the reference naming its replacement.
 * @param occurredAt - The instant the fact became true, from the event envelope.
 * @returns The projection holding the decided record, or the state unchanged when one was recorded.
 */
export function supersedeDocument(
  state: KgGraphState,
  payload: DocumentSupersededPayload,
  occurredAt: Date,
): KgGraphState {
  if (state.supersededDocuments.has(payload.documentId)) return state;
  state.supersededDocuments.set(payload.documentId, {
    supersededBy: payload.supersededBy,
    supersededAt: occurredAt.toISOString(),
  });
  return { ...state };
}

/**
 * `ResolutionRecorded` — this pair was decided (S2, Q3).
 *
 * Writes ONE collection field, `resolutions`, keyed by the finding that reported the pair, and dates
 * it with the fact's own `occurredAt` — no clock is read here. A second resolution for a pair that
 * already has one is IGNORED, not overwritten: the block rule refuses a second answer with
 * `already_resolved`, and an answer is a decision nobody can reconstruct.
 *
 * It writes nothing into `state.touched` on purpose: no node or edge record is written, so the S32
 * cross-check reads "no record" and stays satisfied (`clock-projection.ts`).
 *
 * @param state - The projection so far.
 * @param payload - The decided pair, its decision, reason and actor.
 * @param occurredAt - The instant the fact became true, from the event envelope.
 * @returns The projection holding the resolution, or the state unchanged when one was recorded.
 */
export function recordResolution(
  state: KgGraphState,
  payload: ResolutionRecordedPayload,
  occurredAt: Date,
): KgGraphState {
  if (state.resolutions.has(payload.findingId)) return state;
  state.resolutions.set(payload.findingId, {
    sides: copiedSides(payload.sides),
    decision: payload.decision,
    reason: payload.reason,
    actor: payload.actor,
    occurredAt: occurredAt.toISOString(),
  });
  return { ...state };
}

/**
 * Copy a recorded pair into a tuple of its own, so a later move of the payload cannot move it.
 *
 * @param sides - The pair the event carried: one side or two.
 * @returns The same sides in a new tuple.
 */
function copiedSides(sides: ResolutionSides): ResolutionSides {
  return sides.length === 1 ? [sides[0]] : [sides[0], sides[1]];
}
