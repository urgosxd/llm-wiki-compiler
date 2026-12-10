/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/folds-writers.ts
 * @description The folds for the facts S20a added: an approved proposal on an existing node, a
 * synthesized description, and the two catalog decisions.
 *
 * ## Why these are not in `folds.ts`
 *
 * `folds.ts` holds the folds of S3's event types, and its header argues them case by case — what a
 * rename may move, why a duplicate declaration is refused, why a corroboration of an undeclared
 * subject is ignored. These four are a different family: each is the fact a WRITER that is not the
 * document-extraction path establishes, each was minted by S20d's inventory (or, for the edge
 * approval, refused and pointed at `EdgeCorroborated`), and each answers to a rule of its own —
 * `0.1` rather than R3's `0.05`, a description that replaces rather than competes, a catalog axis
 * disjoint from the verdict's. Keeping them apart is what lets a reader check one family without
 * re-reading the other, and it keeps both files under the house line cap.
 *
 * ## The rule each one does NOT get
 *
 * - An approval does NOT get R3's gate. `core/consolidation.ts` bumps on every absorption, so two
 *   approvals of one node bump twice; a fold that gated the bump on `contributors` would reproduce
 *   the document path and diverge from the rows the writer produced.
 * - A synthesized description does NOT get R4's length comparison and no confidence at all. It is
 *   the compiled account of the entity, written by `set description = $1`; a fold that let a longer
 *   extraction candidate beat it would keep a description the row no longer holds.
 * - A catalog decision does NOT touch a graph column. `classification_state` is not
 *   `ontology_verdict`; the two axes are allowed to disagree, and a fold that copied one into the
 *   other would turn a classification into a verdict with no event to say so.
 *
 * ## Why an absent subject is IGNORED here as well
 *
 * Same reason as `folds.ts`: none of these payloads can supply a name, a type or a predicate, so a
 * record invented from one would be a node or an edge no writer ever declared — worse than the
 * missing row, because it looks like data and the diff reports it as one.
 */
import { approvedNodeConfidence, nodeDescription, restatedValidity } from "./merges.js";
import { withEdge, withNode } from "./state.js";
import type { KgGraphState, KgNodeState } from "./state.js";
import { edgeKeyOf } from "./streams.js";
import type {
  EdgeClassificationRecordedPayload,
  NodeApprovedPayload,
  NodeClassificationRecordedPayload,
  NodeDescriptionSynthesizedPayload,
} from "./vocabulary.js";

/**
 * `NodeApproved` — a reviewed proposal was absorbed into an existing node.
 *
 * The approval rule, and the only place it lives: `min(1.0, stored + 0.1)` on EVERY approval, the
 * description candidate merged by R4's longer-wins rule (the writer applies the same comparison), and
 * the review markers recorded. The incoming confidence is carried by the event and never assigned —
 * a proposal's number is not a measurement of the row.
 *
 * **The revival is R7's, and it used to be missing here (L28 item 1).** `core/consolidation.ts`'s
 * `updateEntity` clears `retired_at` in the same statement that bumps the confidence, so an approval
 * of a retired node re-opened the row while this fold kept `retired: true` — a divergence that
 * survived because `retired_at` was not a compared column until S22 made it one. It is applied here
 * through the ONE definition ({@link restatedValidity}), so the log and the row cannot answer
 * `retired` differently, and nothing else about a revival moves: an approval of a closed node is not
 * a fresh contribution and carries no document.
 *
 * @param state - The projection so far.
 * @param payload - The approval.
 * @returns The projection with the approval applied, or the state unchanged when the node is
 *   undeclared.
 */
export function approveNode(state: KgGraphState, payload: NodeApprovedPayload): KgGraphState {
  const node = state.nodes.get(payload.identityKey);
  if (node === undefined) return state;
  const next: KgNodeState = {
    ...node,
    confidence: approvedNodeConfidence(node.confidence),
    description: nodeDescription(node.description, payload.description),
    provenance: payload.provenance,
    retired: restatedValidity(node.retired),
  };
  return { ...state, nodes: withNode(state.nodes, next) };
}

/**
 * `NodeDescriptionSynthesized` — the compiled description REPLACED the stored one.
 *
 * Unconditional on purpose: no length comparison, no confidence, no document. The statement is
 * `set description = $1, updated_at = now()`, so the fold writes exactly that field, including an
 * empty string the model returned.
 *
 * @param state - The projection so far.
 * @param payload - The compiled text.
 * @returns The projection with the description replaced, or the state unchanged when the node is
 *   undeclared.
 */
export function synthesizeDescription(
  state: KgGraphState,
  payload: NodeDescriptionSynthesizedPayload,
): KgGraphState {
  const node = state.nodes.get(payload.identityKey);
  if (node === undefined) return state;
  return {
    ...state,
    nodes: withNode(state.nodes, { ...node, description: payload.description }),
  };
}

/**
 * `NodeClassificationRecorded` — the catalog decided about a node.
 *
 * Replaces the stored decision, because the writer's statement is an `update`: a reclassification
 * rewrites the same columns and the log must fold to what the row holds, not to the first answer.
 *
 * @param state - The projection so far.
 * @param payload - The decision.
 * @returns The projection with the decision recorded, or the state unchanged when the node is
 *   undeclared.
 */
export function recordNodeClassification(
  state: KgGraphState,
  payload: NodeClassificationRecordedPayload,
): KgGraphState {
  const node = state.nodes.get(payload.identityKey);
  if (node === undefined) return state;
  return {
    ...state,
    nodes: withNode(state.nodes, { ...node, classification: payload.classification }),
  };
}

/**
 * `EdgeClassificationRecorded` — the same decision about one edge slot.
 *
 * @param state - The projection so far.
 * @param payload - The decision, with the endpoint-compatibility verdict the edge table adds.
 * @returns The projection with the decision recorded, or the state unchanged when the slot is
 *   undeclared.
 */
export function recordEdgeClassification(
  state: KgGraphState,
  payload: EdgeClassificationRecordedPayload,
): KgGraphState {
  const edge = state.edges.get(edgeKeyOf(payload));
  if (edge === undefined) return state;
  return {
    ...state,
    edges: withEdge(state.edges, { ...edge, classification: payload.classification }),
  };
}
