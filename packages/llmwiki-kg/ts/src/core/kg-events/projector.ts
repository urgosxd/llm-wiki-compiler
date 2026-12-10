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
import type { StoredEvent } from "@repo/foundation/graph-events";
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
  rejectNode,
  renameNode,
  retireEdge,
  retireNode,
} from "./folds.js";
import {
  approveNode,
  recordEdgeClassification,
  recordNodeClassification,
  synthesizeDescription,
} from "./folds-writers.js";
import { initialKgState } from "./state.js";
import type { KgGraphState } from "./state.js";
import type { KgEventPayload } from "./vocabulary.js";

/**
 * The `projection_name` this projection is checkpointed under.
 *
 * A constant because it must not drift: renaming it orphans the checkpoint it is stored against and
 * silently restarts the next rebuild from zero.
 */
export const KG_PROJECTOR_NAME = "kg-graph";

/**
 * Fold one event into the projection.
 *
 * @param state - The state every earlier event produced.
 * @param event - One event, at the schema version this build reads.
 * @returns The next state, or the SAME state when the event was already applied.
 */
export function applyKgEvent(
  state: KgGraphState,
  event: StoredEvent<KgEventPayload>,
): KgGraphState {
  if (alreadyApplied(state, event)) return state;
  const folded = foldPayload(state, event.payload);
  return {
    ...folded,
    appliedVersions: withVersion(folded.appliedVersions, event.streamKey, event.streamVersion),
  };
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
  apply: applyKgEvent,
};

/**
 * One event body, folded by the event it says it is.
 *
 * @param state - The projection so far.
 * @param payload - The event body.
 * @returns The next projection.
 */
function foldPayload(state: KgGraphState, payload: KgEventPayload): KgGraphState {
  switch (payload.eventType) {
    case "NodeDeclared":
      return declareNode(state, payload);
    case "NodeCorroborated":
      return corroborateNode(state, payload);
    case "NodeApproved":
      return approveNode(state, payload);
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
    case "EdgeDeclared":
      return declareEdge(state, payload);
    case "EdgeCorroborated":
      return corroborateEdge(state, payload);
    case "EdgeRetired":
      return retireEdge(state, payload);
    case "EdgeClassificationRecorded":
      return recordEdgeClassification(state, payload);
    case "DocumentAttached":
      return attachDocument(state, payload);
    case "DocumentDetached":
      return detachDocument(state, payload);
    case "DocumentForgotten":
      return forgetDocument(state, payload);
    default:
      return assertNever(payload);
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
function alreadyApplied(state: KgGraphState, event: StoredEvent<KgEventPayload>): boolean {
  const applied = state.appliedVersions.get(event.streamKey);
  return applied !== undefined && event.streamVersion <= applied;
}

/**
 * The same version map with one stream's watermark raised.
 *
 * @param versions - The watermarks so far.
 * @param streamKey - The stream the event belonged to.
 * @param streamVersion - The version this event took.
 * @returns A new map.
 */
function withVersion(
  versions: ReadonlyMap<string, number>,
  streamKey: string,
  streamVersion: number,
): ReadonlyMap<string, number> {
  const next = new Map(versions);
  next.set(streamKey, streamVersion);
  return next;
}

/**
 * The compile-time proof that the dispatch covered the whole vocabulary.
 *
 * @param value - The value that reached an unreachable arm.
 * @returns Never; it throws.
 */
function assertNever(value: never): never {
  throw new Error(`unhandled KG event payload: ${JSON.stringify(value)}`);
}
