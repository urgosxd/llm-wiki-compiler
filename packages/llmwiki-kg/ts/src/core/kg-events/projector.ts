/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/projector.ts
 * @description The KG graph projection as a value the replay harness can fold: the name a checkpoint
 * is keyed on, the empty state, and one pure step per event.
 *
 * ## Why `apply` takes `(state, event)` and nothing else
 *
 * S7's second acceptance criterion is that a replay performed twice gives the same result. That is
 * only true if the projection is a function of the LOG: a step that read a table, the clock or an
 * environment variable would build a different read model on the second pass, and the difference
 * would be a projection that cannot be rebuilt rather than an error anybody sees. So there is no
 * database handle here, no `now()`, and no configuration — the only input is the state the previous
 * step produced, which is what makes this a fold.
 *
 * ## Why `apply` MUTATES the state it is handed (S30)
 *
 * It used to return a new projection per event, copying the node/edge maps and the stream-watermark map —
 * which is O(N²) for a log of N events, measured at 4,535 ms for 1,006 events. The fold now owns the state
 * it is given and writes in place (`state.ts`'s ownership rule); determinism and order-freedom are
 * unchanged, because both are properties of the event SEQUENCE, and a caller that must keep an earlier
 * state takes `cloneKgState` once instead of paying a copy per event.
 *
 * ## Why the version watermark is checked first
 *
 * The log itself holds no duplicate `(stream, version)`, so the check is not duplicate protection:
 * it is REBUILD protection. A checkpoint can lag, and an operator can re-run a rebuild from an older
 * `last_seq`, so the same events arrive again. A fold that re-applied them would bump every node's
 * confidence again and re-append every attribution — corruption that reads as data and that no later
 * rebuild repairs. An event at or BELOW a stream's watermark is therefore ignored, which also makes
 * an out-of-order re-delivery harmless.
 *
 * ## Why the dispatch has no "unknown event" arm
 *
 * The payload is a closed union: S3's ten event types plus the five the writer inventory and S21
 * minted.
 * An event written by a schema version ahead of this build is upcast into this vocabulary before a
 * replay reaches it — the shared package's upcast chain owns that refusal — so that a payload this
 * module cannot name never arrives here with a stream key already derived from it.
 */
import type { Projector } from "@repo/foundation/graph-events";

import {
  attachDocument,
  classifyNode,
  corroborateEdge,
  corroborateNode,
  declareEdge,
  declareNode,
  detachDocument,
  forgetDocument,
  recordResolution,
  rejectNode,
  renameNode,
  retireEdge,
  retireNode,
  supersedeDocument,
  supersedeEdge,
} from "./folds.js";
import {
  approveNode,
  recordEdgeClassification,
  recordNodeClassification,
  synthesizeDescription,
} from "./folds-writers.js";
import {
  assertArmTouched,
  changedSubjectOf,
  previousRecordOf,
  stampClocks,
} from "./clock-projection.js";
import { initialKgState } from "./state.js";
import type { KgGraphState } from "./state.js";
import type { KgEventPayload } from "./vocabulary.js";

/**
 * The `projection_name` this projection is checkpointed under.
 *
 * A constant because it must not drift: renaming it orphans the checkpoint it is stored against and
 * silently restarts the next rebuild from zero.
 */
const KG_PROJECTOR_NAME = "kg-graph";

/**
 * The four fields the fold reads from an event.
 *
 * A `StoredEvent` satisfies it, and so does the value the emitter builds for a fact it has JUST appended
 * **to the caller's own transaction**: the fold needs the stream, the version, the body and the instant,
 * and those are exactly the values the append used. Nothing else about a stored row (its `seq`, its
 * `eventId`, the moment it was recorded) is a fact of the projection, so requiring a stored row would
 * force a caller to invent the three it does not have.
 */
export interface StatedFact {
  readonly streamKey: string;
  readonly streamVersion: number;
  readonly payload: KgEventPayload;
  readonly occurredAt: Date;
}

/**
 * Fold one event into the projection.
 *
 * @param state - The state every earlier event produced.
 * @param event - One event, at the schema version this build reads.
 * @returns The next state, or the SAME state when the event was already applied.
 */
function foldOne(state: KgGraphState, event: StatedFact): KgGraphState {
  if (alreadyApplied(state, event)) return state;
  // The record this event can change, and its content BEFORE the arm: the fold mutates in place (S30), so
  // "did it change" has to be witnessed first — one record, never the whole projection.
  const subject = changedSubjectOf(event.payload);
  const previous = previousRecordOf(state, subject);
  // The witness is per event: cleared here so a throw cannot leak one arm's writes into the next check.
  state.touched.clear();
  const folded = foldPayload(state, event.payload, event.occurredAt);
  // S32: the arm wrote identities into the witness; all of them must be the record the payload names. This
  // is the cross-check the whole-projection render used to give, at O(1) per write instead of O(n) per arm.
  assertArmTouched(folded, subject);
  // The clocks are dated by the SAME event's `occurredAt` and never by a clock reading: the arm decided
  // WHAT the record is, this decides WHEN each dated column became true (see `clock-projection.ts`).
  const stamped = stampClocks(folded, subject, previous, event);
  stamped.touched.clear();
  return {
    ...stamped,
    appliedVersions: withVersion(stamped.appliedVersions, event.streamKey, event.streamVersion),
  };
}

/**
 * Fold one fact the caller's transaction has just stated.
 *
 * The flip's command sites decide the NEXT fact from the projection (`S5`: the command reads the
 * projection to decide what to emit), and within one transaction the events a pass just appended are
 * invisible to a fold that read the log once. This is how the pass keeps its decision view current
 * without a second read of the log and without a second fold implementation: the same arms, over the
 * same `StatedFact` shape the replay consumes.
 *
 * @param state - The projection the pass is deciding from, mutated in place (S30's ownership rule).
 * @param fact - The event the transaction just appended.
 * @returns The same state, with the fact applied.
 */
export function applyStatedFact(state: KgGraphState, fact: StatedFact): KgGraphState {
  return foldOne(state, fact);
}

/**
 * The KG graph projection, as the replay harness consumes it.
 *
 * `initialState` is the `initialKgState` factory, not a shared instance: a rebuild must start from a
 * state no previous run could have mutated.
 */
export const kgGraphProjector: Projector<KgGraphState, KgEventPayload> = {
  name: KG_PROJECTOR_NAME,
  initialState: initialKgState,
  apply: foldOne,
};

/** The node events, as one union, so each family's switch can narrow. */
type NodePayload = Extract<
  KgEventPayload,
  {
    eventType:
      | "NodeDeclared"
      | "NodeCorroborated"
      | "NodeApproved"
      | "NodeRenamed"
      | "NodeTypeClassified"
      | "NodeTypeRejected"
      | "NodeRetired"
      | "NodeDescriptionSynthesized"
      | "NodeClassificationRecorded";
  }
>;

/** The edge events, as one union. */
type EdgePayload = Extract<
  KgEventPayload,
  {
    eventType:
      | "EdgeDeclared"
      | "EdgeCorroborated"
      | "EdgeRetired"
      | "EdgeSuperseded"
      | "EdgeClassificationRecorded";
  }
>;

/** The document-level events, as one union. */
type DocumentPayload = Extract<
  KgEventPayload,
  {
    eventType:
      | "DocumentAttached"
      | "DocumentDetached"
      | "DocumentForgotten"
      | "DocumentSuperseded";
  }
>;

/** The resolution event, as one union. */
type ResolutionPayload = Extract<KgEventPayload, { eventType: "ResolutionRecorded" }>;

/**
 * Which family one event body belongs to, as DATA.
 *
 * A `Record` keyed by the union and not a switch, for a mechanical reason: a sixteen-arm switch is
 * cyclomatic complexity 17 in one function, and the complexity gate is right to refuse it — the SAME
 * reason `pass-outcome.ts` carries `AXIS_OF`. The compiler still refuses a missing kind, and each family
 * folds in a switch over its OWN union, where the arms narrow.
 */
const FAMILY_OF: Readonly<
  Record<KgEventPayload["eventType"], "node" | "edge" | "document" | "resolution">
> = {
  NodeDeclared: "node",
  NodeCorroborated: "node",
  NodeApproved: "node",
  NodeRenamed: "node",
  NodeTypeClassified: "node",
  NodeTypeRejected: "node",
  NodeRetired: "node",
  NodeDescriptionSynthesized: "node",
  NodeClassificationRecorded: "node",
  EdgeDeclared: "edge",
  EdgeCorroborated: "edge",
  EdgeRetired: "edge",
  EdgeSuperseded: "edge",
  EdgeClassificationRecorded: "edge",
  DocumentAttached: "document",
  DocumentDetached: "document",
  DocumentForgotten: "document",
  DocumentSuperseded: "document",
  ResolutionRecorded: "resolution",
};

/**
 * One event body, folded by the family it belongs to and then by the event it says it is.
 *
 * @param state - The projection so far.
 * @param payload - The event body.
 * @param occurredAt - The fact's own instant, used by the two arms that date their own record.
 * @returns The next projection.
 */
function foldPayload(
  state: KgGraphState,
  payload: KgEventPayload,
  occurredAt: Date,
): KgGraphState {
  switch (FAMILY_OF[payload.eventType]) {
    case "node":
      return foldNode(state, payload as NodePayload);
    case "edge":
      return foldEdge(state, payload as EdgePayload);
    case "document":
      return foldDocument(state, payload as DocumentPayload, occurredAt);
    case "resolution":
      return recordResolution(state, payload as ResolutionPayload, occurredAt);
  }
}

/** The three node arms that state a FACT about the subject: its birth, a contribution, an approval. */
type NodeFactPayload = Extract<
  NodePayload,
  { eventType: "NodeDeclared" | "NodeCorroborated" | "NodeApproved" }
>;

/** The six node arms that state METADATA about a subject already declared. */
type NodeMetaPayload = Extract<
  NodePayload,
  {
    eventType:
      | "NodeRenamed"
      | "NodeTypeClassified"
      | "NodeTypeRejected"
      | "NodeRetired"
      | "NodeDescriptionSynthesized"
      | "NodeClassificationRecorded";
  }
>;

/** Which node arms state a fact, as data, so neither switch needs a cast or a `default`. */
const NODE_FACT_ARMS: ReadonlySet<NodePayload["eventType"]> = new Set([
  "NodeDeclared",
  "NodeCorroborated",
  "NodeApproved",
]);

/** Which node arms state metadata, spelled as its own set so the narrowing is two-sided. */
const NODE_META_ARMS: ReadonlySet<NodePayload["eventType"]> = new Set([
  "NodeRenamed",
  "NodeTypeClassified",
  "NodeTypeRejected",
  "NodeRetired",
  "NodeDescriptionSynthesized",
  "NodeClassificationRecorded",
]);

/**
 * Whether one node event states a fact rather than metadata.
 *
 * A type predicate and not a cast: `projector.ts` narrows, it never asserts.
 *
 * @param payload - A node event.
 * @returns True for the three fact arms.
 */
function isNodeFact(payload: NodePayload): payload is NodeFactPayload {
  return NODE_FACT_ARMS.has(payload.eventType);
}

/**
 * Whether one node event states metadata.
 *
 * @param payload - A node event.
 * @returns True for the six metadata arms.
 */
function isNodeMeta(payload: NodePayload): payload is NodeMetaPayload {
  return NODE_META_ARMS.has(payload.eventType);
}

/**
 * The node arms, split in two so no single switch carries nine of them (cyclomatic 10 is over the
 * complexity gate's budget at partial coverage, and the gate is right).
 *
 * @param state - The projection so far.
 * @param payload - A node event.
 * @returns The next projection.
 */
function foldNode(state: KgGraphState, payload: NodePayload): KgGraphState {
  if (isNodeFact(payload)) return foldNodeFact(state, payload);
  if (isNodeMeta(payload)) return foldNodeMeta(state, payload);
  return state;
}

/**
 * The node arms that state a fact.
 *
 * @param state - The projection so far.
 * @param payload - A fact event.
 * @returns The next projection.
 */
function foldNodeFact(state: KgGraphState, payload: NodeFactPayload): KgGraphState {
  switch (payload.eventType) {
    case "NodeDeclared":
      return declareNode(state, payload);
    case "NodeCorroborated":
      return corroborateNode(state, payload);
    case "NodeApproved":
      return approveNode(state, payload);
  }
}

/**
 * The node arms that state metadata about a subject already declared.
 *
 * @param state - The projection so far.
 * @param payload - A metadata event.
 * @returns The next projection.
 */
function foldNodeMeta(state: KgGraphState, payload: NodeMetaPayload): KgGraphState {
  switch (payload.eventType) {
    case "NodeRenamed":
      return renameNode(state, payload);
    case "NodeTypeClassified":
      return classifyNode(state, payload);
    case "NodeTypeRejected":
      return rejectNode(state, payload);
    case "NodeRetired":
      return retireNode(state, payload);
    case "NodeDescriptionSynthesized":
      return synthesizeDescription(state, payload);
    case "NodeClassificationRecorded":
      return recordNodeClassification(state, payload);
  }
}

/**
 * The edge arms.
 *
 * @param state - The projection so far.
 * @param payload - An edge event.
 * @returns The next projection.
 */
function foldEdge(state: KgGraphState, payload: EdgePayload): KgGraphState {
  switch (payload.eventType) {
    case "EdgeDeclared":
      return declareEdge(state, payload);
    case "EdgeCorroborated":
      return corroborateEdge(state, payload);
    case "EdgeRetired":
      return retireEdge(state, payload);
    case "EdgeSuperseded":
      return supersedeEdge(state, payload);
    case "EdgeClassificationRecorded":
      return recordEdgeClassification(state, payload);
  }
}

/**
 * The document-level arms.
 *
 * @param state - The projection so far.
 * @param payload - A document event.
 * @param occurredAt - The fact's own instant: the supersession arm dates its record with it.
 * @returns The next projection.
 */
function foldDocument(
  state: KgGraphState,
  payload: DocumentPayload,
  occurredAt: Date,
): KgGraphState {
  switch (payload.eventType) {
    case "DocumentAttached":
      return attachDocument(state, payload);
    case "DocumentDetached":
      return detachDocument(state, payload);
    case "DocumentForgotten":
      return forgetDocument(state, payload);
    case "DocumentSuperseded":
      return supersedeDocument(state, payload, occurredAt);
  }
}

/**
 * Whether this stream has already consumed this event, or a later one.
 *
 * `<=` and not `===`: a resumed rebuild can deliver events out of order from a stale cursor, and an
 * event BELOW the watermark is as replayed as an equal one.
 *
 * @param state - The projection so far.
 * @param event - The event about to be folded.
 * @returns True when the event must not be applied again.
 */
function alreadyApplied(state: KgGraphState, event: StatedFact): boolean {
  const applied = state.appliedVersions.get(event.streamKey);
  return applied !== undefined && event.streamVersion <= applied;
}

/**
 * The version map with one stream's watermark raised, IN PLACE (S30).
 *
 * Copying this map per event was the second quadratic term: its size is the number of streams, so N events
 * on N streams copied O(N²) entries. The map belongs to the projection, which the fold owns; a caller that
 * needs an earlier watermark takes {@link cloneKgState}.
 *
 * @param versions - The watermarks so far, mutated.
 * @param streamKey - The stream the event belonged to.
 * @param streamVersion - The version this event took.
 * @returns The same map.
 */
function withVersion(
  versions: Map<string, number>,
  streamKey: string,
  streamVersion: number,
): Map<string, number> {
  versions.set(streamKey, streamVersion);
  return versions;
}
