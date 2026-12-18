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
import type { StatedFact } from "./projector.js";
import { edgeKeyOf } from "./streams.js";
import { touchedIdentity, withEdge, withNode } from "./state.js";
import type { KgEdgeState, KgGraphState, KgNodeState, RecordClocks } from "./state.js";
import type { AttachmentSubject, KgEventPayload } from "./vocabulary.js";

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

/**
 * The facts that can state a (subject, document) pair, and so date `contributed_at`.
 *
 * The EDGE declarations are in this set for the same reason the node ones are, and their absence was a
 * measured hole rather than an omission nobody had time for: an edge whose attribution arrived with
 * `EdgeDeclared` / `EdgeCorroborated` carried no `contributedAt` at all, so `live-rows.ts` fell back to
 * the record's `bornAt` for every document — and the certificate's clock audit, which reads
 * `contributedAt` through the policy's `attribution` fact, resolved `null` and reported all six edge
 * attribution cells as conflicts the artifact then EXCUSED. Two consequences, both wrong: the rebuild
 * could not date `relationship_source_documents.contributed_at`, and a second document's contribution
 * to one edge was dated at the edge's declaration instead of at the event that stated it.
 */
const ATTRIBUTION_EVENTS: ReadonlySet<KgEventPayload["eventType"]> = new Set([
  "DocumentAttached",
  "NodeDeclared",
  "NodeCorroborated",
  "EdgeDeclared",
  "EdgeCorroborated",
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
    case "EdgeDeclared":
    case "EdgeCorroborated":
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
  delete held["detachedAt"];
  delete held["retiredAt"];
  delete held["supersededAt"];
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

/**
 * The closure dates after this event: `detached_at` is dated by the event that closed it (S21).
 *
 * A `DocumentDetached` names one (subject, document) pair and closes it; a `DocumentAttached` for the
 * same pair RE-OPENS it (S21e), so the member goes rather than keeping a date the row no longer holds.
 * Nothing else moves this map, which is the same discipline `contributed_at` follows one rule over.
 *
 * @param previous - The closure dates so far, only for the pairs that are closed.
 * @param payload - The event body.
 * @param occurredAt - The instant it became true.
 * @returns The closure dates after this event.
 */
function nextDetachments(
  previous: ReadonlyMap<string, string>,
  payload: KgEventPayload,
  occurredAt: string,
): ReadonlyMap<string, string> {
  if (payload.eventType === "DocumentAttached") {
    if (!previous.has(payload.documentId)) return previous;
    const reopened = new Map(previous);
    reopened.delete(payload.documentId);
    return reopened;
  }
  if (payload.eventType !== "DocumentDetached") return previous;
  const next = new Map(previous);
  next.set(payload.documentId, occurredAt);
  return next;
}

/** The events that CLOSE validity, and so date `retired_at`. */
const RETIREMENT_EVENTS: ReadonlySet<KgEventPayload["eventType"]> = new Set([
  "NodeRetired",
  "EdgeRetired",
]);

/**
 * When validity closed, as one fact dated it.
 *
 * `retired_at` is a live column the projection writes, and it is the SAME fact the `retired` boolean
 * states: a record that is open writes NULL, a record a retirement closed is dated by that event, and a
 * revival clears the value because the row it describes is open again.
 *
 * @param previous - The date the record held before this event, if any.
 * @param record - The record after the arm.
 * @param payload - The event body.
 * @param occurredAt - The instant it became true.
 * @returns The instant validity closed, or `undefined` while the record is open.
 */
function retiredInstantOf(
  previous: string | undefined,
  record: { readonly retired: boolean },
  payload: KgEventPayload,
  occurredAt: string,
): string | undefined {
  if (!record.retired) return undefined;
  if (RETIREMENT_EVENTS.has(payload.eventType)) return occurredAt;
  return previous ?? occurredAt;
}

/** One record's clocks and pair dates after this event. */
function stamped(
  previous: { readonly clocks?: RecordClocks; readonly contributedAt?: ReadonlyMap<string, string>; readonly detachedAt?: ReadonlyMap<string, string> } | undefined,
  occurredAt: string,
  payload: KgEventPayload,
  changed: boolean,
): {
  readonly clocks: RecordClocks;
  readonly contributedAt: ReadonlyMap<string, string>;
  readonly detachedAt: ReadonlyMap<string, string>;
} {
  return {
    clocks: nextClocks(previous?.clocks, occurredAt, payload, changed),
    contributedAt: nextContributions(
      previous?.contributedAt ?? new Map<string, string>(),
      payload,
      occurredAt,
    ),
    detachedAt: nextDetachments(previous?.detachedAt ?? new Map<string, string>(), payload, occurredAt),
  };
}

/** Which record one event can change, named by the projection's own key for it (S30). */
export type ChangedSubject =
  | { readonly kind: "node"; readonly key: string }
  | { readonly kind: "edge"; readonly key: string }
  /** A document-level fact: it dates no record, because no node or edge is what it is about. */
  | { readonly kind: "document" }
  /** A resolution fact: it names no graph record, and its own instant rides its fold record. */
  | { readonly kind: "resolution" };

/**
 * The record one event names, from the payload alone.
 *
 * ## Why this replaced a SCAN, and what keeps the scan's honesty
 *
 * The stamping used to find the changed record by comparing EVERY record before and after the fold arm —
 * which rendered the whole projection to strings once per event and made the fold quadratic on top of the
 * map copies (S30). The subject is derivable from the payload instead: every node event names an
 * `identityKey`, every edge event names the five components of its stream, and a document-level fact names
 * a subject or nothing.
 *
 * The risk a switch introduces is that it can disagree with the fold about which record an event belongs
 * to. That risk is PINNED rather than trusted: `clock-determinism.test.ts` folds each corpus event and
 * requires that the record this function names is the only one whose content changed — the same comparison
 * the scan made, used as an assertion over the corpus instead of as a per-event cost.
 *
 * @param payload - The event body.
 * @returns Where the record it can change lives.
 */
export function changedSubjectOf(payload: KgEventPayload): ChangedSubject {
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
      return { kind: "node", key: payload.identityKey };
    case "EdgeDeclared":
    case "EdgeCorroborated":
    case "EdgeRetired":
    case "EdgeSuperseded":
    case "EdgeClassificationRecorded":
      return { kind: "edge", key: edgeKeyOf(payload) };
    case "DocumentAttached":
    case "DocumentDetached":
      return subjectRecordOf(payload.subject);
    case "DocumentForgotten":
      return { kind: "document" };
    case "DocumentSuperseded":
      return { kind: "document" };
    case "ResolutionRecorded":
      return { kind: "resolution" };
    default:
      return assertNever(payload);
  }
}

/**
 * The record an attachment subject lives in: a node by its identity key, an edge by its stream key.
 *
 * Extracted from {@link changedSubjectOf} so that switch stays inside the complexity budget: the
 * ternary alone is one branch, and the one-comparison case is the whole of it.
 *
 * @param subject - The node or edge the document was attached to.
 * @returns Where that subject's record lives.
 */
function subjectRecordOf(subject: AttachmentSubject): ChangedSubject {
  if (subject.kind === "node") return { kind: "node", key: subject.identityKey };
  return { kind: "edge", key: edgeKeyOf(subject.identity) };
}

/**
 * The compile-time proof that {@link changedSubjectOf} covers the whole vocabulary.
 *
 * @param value - The value that reached an unreachable arm.
 * @returns Never; it throws.
 */
function assertNever(value: never): never {
  throw new Error(`unhandled KG event payload: ${JSON.stringify(value)}`);
}

/**
 * The identity one subject stands for, as the touched set spells it, or `null` for a document-level fact.
 *
 * @param subject - The record the payload names.
 * @returns `node:<identityKey>`, `edge:<streamKey>`, or `null` when the fact dates no record.
 */
function subjectIdentity(subject: ChangedSubject): string | null {
  if (subject.kind === "node" || subject.kind === "edge") {
    return touchedIdentity(subject.kind, subject.key);
  }
  return null;
}

/**
 * Assert that the arm wrote ONLY the record its payload names (S32).
 *
 * ## Why this exists, and why it is not the render it replaced
 *
 * The stamping used to find its record by comparing EVERY record before and after the arm, and that
 * comparison doubled as a cross-check: an arm that changed a second record could not have gone unnoticed.
 * The copy-free fold traded that away for speed, and the trade is not acceptable under the flip, where the
 * fold BECOMES THE WRITER: an arm that writes a neighbouring record writes a fact onto the wrong row, and
 * with in-place mutation the damage lands in the snapshot rather than in a discarded copy.
 *
 * So each record write records its IDENTITY (`withNode` / `withEdge` add it to `state.touched`), which is
 * O(1) per arm and needs no render, and this asserts the recorded set is a subset of the payload's target:
 * an arm may write its own record (once or several times) or nothing at all — a no-op arm states no fact —
 * but never a neighbour. On failure it names BOTH identities, because "the arm touched something else" is
 * not actionable and "the arm touched node:alpha where its event names node:beta" is.
 *
 * @param state - The projection after the arm, with its touched set populated.
 * @param subject - The record the payload names.
 * @throws {Error} Naming the identities the arm wrote and the identity its event names.
 */
export function assertArmTouched(state: KgGraphState, subject: ChangedSubject): void {
  const expected = subjectIdentity(subject);
  if (state.touched.size === 0) return;
  if (state.touched.size === 1 && expected !== null && state.touched.has(expected)) return;
  const touched = [...state.touched].sort();
  const names =
    expected !== null
      ? `"${expected}"`
      : subject.kind === "document"
        ? "no record (a document-level fact)"
        : "no record (the fact names no graph record)";
  throw new Error(
    `the fold arm touched ${touched.map((one) => `"${one}"`).join(", ")} where its event names ` +
      `${names}: an arm may write only the record its payload names (S32)`,
  );
}

/** The record an event can change, and its content BEFORE the arm ran — the change witness. */
export interface PreviousRecord {
  readonly record: KgNodeState | KgEdgeState | undefined;
  /** {@link withoutClocks} of the record before the arm, or `null` when the record did not exist yet. */
  readonly form: string | null;
}

/**
 * Capture the record an event can change, and its canonical form, before the arm mutates anything.
 *
 * The form is taken BEFORE the fold because the fold owns the state and mutates it in place (S30): a
 * record's sets are the same objects after the arm as before, so the only faithful witness of "did this
 * event change a projected column" is a rendering taken first. One record per event, which is what keeps
 * `updated_at`'s rule exact without keeping the quadratic scan.
 *
 * @param state - The projection before the event's arm.
 * @param subject - The record the payload names.
 * @returns The record and its form, or `{ record: undefined, form: null }` for a record not yet born.
 */
export function previousRecordOf(state: KgGraphState, subject: ChangedSubject): PreviousRecord {
  if (subject.kind === "document" || subject.kind === "resolution") {
    return { record: undefined, form: null };
  }
  const record =
    subject.kind === "node" ? state.nodes.get(subject.key) : state.edges.get(subject.key);
  return { record, form: record === undefined ? null : withoutClocks(record) };
}

/**
 * Stamp the clocks of the record one event names.
 *
 * Two changes from the scan this replaces, both required by the mutable fold: the record is FOUND by the
 * payload ({@link changedSubjectOf}) instead of by comparing everything, and "did it change" is answered
 * by comparing ONE record's pre-arm form ({@link previousRecordOf}) with its post-arm form. A record whose
 * content did not change keeps every clock it had, which is the same rule the scan applied.
 *
 * @param state - The projection after the event's arm, mutated here.
 * @param subject - The record the payload names.
 * @param previous - That record and its form, captured before the arm.
 * @param event - The event, whose `occurredAt` is the only clock any of these columns may take.
 * @returns The projection with the record's clocks stamped.
 */
export function stampClocks(
  state: KgGraphState,
  subject: ChangedSubject,
  previous: PreviousRecord,
  event: StatedFact,
): KgGraphState {
  if (subject.kind === "document" || subject.kind === "resolution") return state;
  const occurredAt = event.occurredAt.toISOString();
  if (subject.kind === "node") {
    const node = state.nodes.get(subject.key);
    if (node === undefined || unchanged(previous, node)) return state;
    withNode(state, {
      ...node,
      ...stamped(previous.record, occurredAt, event.payload, true),
      ...retiredField(previous.record?.retiredAt, node, event.payload, occurredAt),
    });
    return state;
  }
  const edge = state.edges.get(subject.key);
  if (edge === undefined || unchanged(previous, edge)) return state;
  withEdge(state, {
    ...edge,
    ...stamped(previous.record, occurredAt, event.payload, true),
    ...retiredField(previous.record?.retiredAt, edge, event.payload, occurredAt),
    ...supersededField(previousSupersededAt(previous.record), edge, event.payload, occurredAt),
  });
  return state;
}

/**
 * The `supersededAt` member as a spreadable field, mirroring {@link retiredField}.
 *
 * @param previous - The instant the record held before this event.
 * @param edge - The edge after the arm.
 * @param payload - The event body.
 * @param occurredAt - The instant it became true.
 * @returns `{ supersededAt }` or an empty object while the edge is not superseded.
 */
function supersededField(
  previous: string | undefined,
  edge: KgEdgeState,
  payload: KgEventPayload,
  occurredAt: string,
): { readonly supersededAt?: string } {
  if (!edge.superseded) return {};
  if (payload.eventType === "EdgeSuperseded") return { supersededAt: occurredAt };
  return { supersededAt: previous ?? occurredAt };
}

/**
 * The supersession instant the record held before this event, read off an edge record only.
 *
 * @param record - The record the event can change, if it existed.
 * @returns The instant, or `undefined` when the record is absent or not an edge.
 */
function previousSupersededAt(
  record: KgNodeState | KgEdgeState | undefined,
): string | undefined {
  return record !== undefined && "supersededAt" in record ? record.supersededAt : undefined;
}

/**
 * The `retiredAt` member as a spreadable field, so an open record carries the property ABSENT.
 *
 * Absence and `undefined` are the same value here, but they are not the same in the canonical form the
 * replay is compared on, so the field is written only when there is an instant to write.
 *
 * @param previous - The instant the record held before this event.
 * @param record - The record after the arm.
 * @param payload - The event body.
 * @param occurredAt - The instant it became true.
 * @returns `{ retiredAt }` or an empty object.
 */
function retiredField(
  previous: string | undefined,
  record: KgNodeState | KgEdgeState,
  payload: KgEventPayload,
  occurredAt: string,
): { readonly retiredAt?: string } {
  const retiredAt = retiredInstantOf(previous, record, payload, occurredAt);
  return retiredAt === undefined ? {} : { retiredAt };
}

/**
 * Whether the record is exactly what it was before the arm ran.
 *
 * A fact that leaves the record as it was dates nothing: `updated_at` is the last event that CHANGED a
 * projected column, so an idempotent event must not move it (the rule the scan applied, now answered from
 * one record's pre-arm form).
 *
 * @param previous - The record and its form, captured before the arm.
 * @param record - The record after the arm.
 * @returns True when no projected column moved.
 */
function unchanged(previous: PreviousRecord, record: KgNodeState | KgEdgeState): boolean {
  return previous.form !== null && previous.form === withoutClocks(record);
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
