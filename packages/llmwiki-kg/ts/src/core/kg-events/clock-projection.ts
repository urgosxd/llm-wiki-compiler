/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/clock-projection.ts
 * @description The clocks as FACTS: every timestamp column of the two graph tables, dated by the
 * `occurredAt` of the event that dates it — never by `now()`.
 *
 * ## The rule, in one sentence
 *
 * A column declared `default now()` is a value the database INVENTS at write time; projected, it would
 * become the time of the last REBUILD. That does not change who writes it, it changes what it means. So
 * each clock is stamped from the event that made it true (`column-policy.ts` names that event per column),
 * and the only remaining question about a clock is whether TWO REPLAYS agree — which is S7's criterion,
 * not the `EXCEPT` (`clock-determinism.test.ts`).
 *
 * ## Why the stamping lives here and not in each fold arm
 *
 * The fold arms answer "what does this event do to the record". A clock answers a different question —
 * "which event dated this field" — and three of the five rules need the record BEFORE and AFTER the arm:
 * `updated_at` is the last event that CHANGED a projected column, and "changed" is a comparison of the
 * two records, not a column list that could drift from the policy. Keeping it in one place, with the event
 * in hand, also means no arm can forget a clock and no new event type can be added without this module
 * deciding whether it dates anything.
 *
 * ## Why `contributed_at` is per (subject, document) pair
 *
 * The attribution row is born when a document first states a subject, and its clock is that fact's
 * `occurredAt`. The projection holds the pair in `documents`; the FIRST fact that stated it holds the
 * date, and a later fact for the same pair must not move it — exactly what `contributed_at` means in the
 * table, where the row keeps its value forever.
 */
import type { StoredEvent } from "@repo/foundation/graph-events";

import { edgeKeyOf } from "./streams.js";
import { withEdge, withNode } from "./state.js";
import type { KgEdgeState, KgGraphState, KgNodeState, RecordClocks } from "./state.js";
import type { KgEventPayload } from "./vocabulary.js";

/** One live clock column and the value the projection holds for one row. */
export interface ClockValue {
  readonly table: "ontology_entities" | "ontology_relationships";
  readonly key: string;
  readonly column: string;
  readonly value: string | null;
}

/** The facts that are a mention of, or a contribution to, a record (see `column-policy.ts`). */
const MENTION_EVENTS: ReadonlySet<KgEventPayload["eventType"]> = new Set([
  "NodeDeclared",
  "NodeCorroborated",
  "NodeApproved",
  "DocumentAttached",
]);

/** The facts that can state a (subject, document) pair, and so date `contributed_at`. */
const ATTRIBUTION_EVENTS: ReadonlySet<KgEventPayload["eventType"]> = new Set([
  "DocumentAttached",
  "NodeDeclared",
  "NodeCorroborated",
]);

/**
 * The document one event names, when it names one.
 *
 * @param payload - The event body.
 * @returns The document id, or `null` for an assertion that named none.
 */
function documentOf(payload: KgEventPayload): string | null {
  switch (payload.eventType) {
    case "NodeDeclared":
    case "NodeCorroborated":
    case "DocumentAttached":
      return payload.documentId;
    default:
      // An approval carries no document: a reviewer is the provenance, not a file.
      return null;
  }
}

/**
 * A value as ONE deterministic string, so "did this record change" is a comparison and not a list.
 *
 * Sets and Maps are ordered by their own members and objects by their keys, which is what makes two
 * folds of one log comparable at all. Nothing here is a canonical form the log depends on — it is a
 * local equality witness.
 *
 * @param value - Any value a record holds.
 * @returns Its stable rendering.
 */
function stable(value: unknown): string {
  if (value instanceof Set) return `[${[...value].sort().map(stable).join(",")}]`;
  if (value instanceof Map) {
    const entries = [...value.entries()].sort(([left], [right]) => String(left).localeCompare(String(right)));
    return `{${entries.map(([key, held]) => `${String(key)}:${stable(held)}`).join(",")}}`;
  }
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const held = value as Record<string, unknown>;
    return `{${Object.keys(held).sort().map((key) => `${key}:${stable(held[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The record as the clocks compare it: every field EXCEPT the clocks themselves. */
function withoutClocks(record: KgNodeState | KgEdgeState): string {
  const held: Record<string, unknown> = { ...record };
  delete held["clocks"];
  delete held["contributedAt"];
  return stable(held);
}

/** The clocks a record holds after this event, given the clocks it held before. */
function nextClocks(
  previous: RecordClocks | undefined,
  occurredAt: string,
  payload: KgEventPayload,
  changed: boolean,
): RecordClocks {
  if (previous === undefined) {
    return { bornAt: occurredAt, changedAt: occurredAt, mentionedAt: occurredAt };
  }
  const classifiedAt = payload.eventType.endsWith("ClassificationRecorded")
    ? occurredAt
    : previous.classifiedAt;
  return {
    bornAt: previous.bornAt,
    // `updated_at` is the last event that changed a projected column, so an unchanged record keeps it.
    changedAt: changed ? occurredAt : previous.changedAt,
    // `last_seen_at` is the latest mention or contribution fact, which is a different set of events.
    mentionedAt: MENTION_EVENTS.has(payload.eventType) ? occurredAt : previous.mentionedAt,
    ...(classifiedAt === undefined ? {} : { classifiedAt }),
  };
}

/** The pair dates after this event: an existing pair never moves, a new one takes this date. */
function nextContributions(
  previous: ReadonlyMap<string, string>,
  payload: KgEventPayload,
  occurredAt: string,
): ReadonlyMap<string, string> {
  if (!ATTRIBUTION_EVENTS.has(payload.eventType)) return previous;
  const documentId = documentOf(payload);
  if (documentId === null || previous.has(documentId)) return previous;
  const next = new Map(previous);
  next.set(documentId, occurredAt);
  return next;
}

/** One record's clocks and pair dates after this event. */
function stamped(
  previous: { readonly clocks?: RecordClocks; readonly contributedAt?: ReadonlyMap<string, string> } | undefined,
  occurredAt: string,
  payload: KgEventPayload,
  changed: boolean,
): { readonly clocks: RecordClocks; readonly contributedAt: ReadonlyMap<string, string> } {
  return {
    clocks: nextClocks(previous?.clocks, occurredAt, payload, changed),
    contributedAt: nextContributions(
      previous?.contributedAt ?? new Map<string, string>(),
      payload,
      occurredAt,
    ),
  };
}

/**
 * Stamp the clocks of whatever record one event changed.
 *
 * The record is found by COMPARISON — the one node or edge whose content differs between the state before
 * the arm and the state after it — so no vocabulary switch here can disagree with the fold about which
 * subject an event belongs to.
 *
 * @param before - The projection before the event's fold arm ran.
 * @param after - The projection after it.
 * @param event - The event, whose `occurredAt` is the only clock any of these columns may take.
 * @returns The projection with the changed record's clocks stamped.
 */
export function stampClocks(
  before: KgGraphState,
  after: KgGraphState,
  event: StoredEvent<KgEventPayload>,
): KgGraphState {
  const occurredAt = event.occurredAt.toISOString();
  const node = [...after.nodes.values()].find((candidate) => {
    const held = before.nodes.get(candidate.identityKey);
    return held === undefined || withoutClocks(held) !== withoutClocks(candidate);
  });
  if (node !== undefined) {
    return {
      ...after,
      nodes: withNode(after.nodes, {
        ...node,
        ...stamped(before.nodes.get(node.identityKey), occurredAt, event.payload, true),
      }),
    };
  }
  const edge = [...after.edges.values()].find((candidate) => {
    const held = before.edges.get(candidate.streamKey);
    return held === undefined || withoutClocks(held) !== withoutClocks(candidate);
  });
  if (edge === undefined) return after;
  return {
    ...after,
    edges: withEdge(after.edges, {
      ...edge,
      ...stamped(before.edges.get(edge.streamKey), occurredAt, event.payload, true),
    }),
  };
}

/** The node clocks, named the way the policy names them. */
function nodeClockValues(key: string, clocks: RecordClocks): readonly ClockValue[] {
  const classified = clocks.classifiedAt ?? null;
  return [
    { table: "ontology_entities", key, column: "created_at", value: clocks.bornAt },
    { table: "ontology_entities", key, column: "extracted_at", value: clocks.bornAt },
    { table: "ontology_entities", key, column: "updated_at", value: clocks.changedAt },
    { table: "ontology_entities", key, column: "last_seen_at", value: clocks.mentionedAt },
    { table: "ontology_entities", key, column: "jev_classified_at", value: classified },
    { table: "ontology_entities", key, column: "classification_updated_at", value: classified },
  ];
}

/** The edge clocks: the birth pair plus the classification pair (an edge has no `last_seen_at`). */
function edgeClockValues(key: string, clocks: RecordClocks): readonly ClockValue[] {
  const classified = clocks.classifiedAt ?? null;
  return [
    { table: "ontology_relationships", key, column: "created_at", value: clocks.bornAt },
    { table: "ontology_relationships", key, column: "extracted_at", value: clocks.bornAt },
    { table: "ontology_relationships", key, column: "jev_classified_at", value: classified },
    { table: "ontology_relationships", key, column: "classification_updated_at", value: classified },
  ];
}

/**
 * The clock values the projection holds, one row per (table, key, column), in a stable order.
 *
 * This is what the determinism instrument compares between two replays: the SAME log, folded twice, must
 * yield the SAME clock values. Agreement with the live path is deliberately not asked for — those values
 * are `now()` at write time and could only agree by accident.
 *
 * @param state - A folded projection.
 * @returns Every clock value, ordered by table then key then column.
 */
export function clockValues(state: KgGraphState): readonly ClockValue[] {
  const nodes = [...state.nodes.values()]
    .sort((left, right) => left.identityKey.localeCompare(right.identityKey))
    .flatMap((node) =>
      node.clocks === undefined ? [] : nodeClockValues(node.identityKey, node.clocks),
    );
  const edges = [...state.edges.values()]
    .sort((left, right) => edgeKeyOf(left).localeCompare(edgeKeyOf(right)))
    .flatMap((edge) => (edge.clocks === undefined ? [] : edgeClockValues(edgeKeyOf(edge), edge.clocks)));
  return [...nodes, ...edges];
}
