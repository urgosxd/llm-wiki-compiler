/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/pass-outcome.ts
 * @description The two numbers a consolidation pass reports — `rejectedRows` and `disagreements` —
 * as a FUNCTION OF THE LOG instead of a reading of the statement that wrote the row.
 *
 * ## Why this exists, in the Manager's words
 *
 * `rejectedRows` and `disagreements` are read today from the write path's own `returning
 * ontology_verdict` (and, for a disagreement, from the row it read before writing). That is a value the
 * COMMAND knows and the LOG does not state as such: the log states the class each assertion carried,
 * and the counts are a fold of those classes over the subjects a pass touched. If the flip is to keep
 * reporting the same numbers, the derivation has to exist and be pinned against the counters the SQL
 * answers — which is what this module and `pass-outcome.test.ts` are.
 *
 * ## What each number means, taken from the code and not from taste
 *
 * - `rejectedRows` counts DISTINCT subjects the pass touched whose class ended the pass `rejected`
 *   (`rejectedRowCount` keyed by row id, and every event of a pass lands on one subject per identity).
 * - `disagreements` counts distinct subjects this pass REFUSED while the graph stored them `accepted`
 *   (`noteRefusal`, the one direction `ACCEPTED_WINS_SET` keeps silently: the stored acceptance
 *   survives, its reason is cleared, and the row cannot carry the news).
 *
 * R5's precedence is `merges.ts`'s `mergedClass`, applied here in event order rather than restated: a
 * second implementation of the verdict rule would be free to disagree with the fold about what the
 * pass ended with.
 *
 * ## Why `disagreements` is recomputed from the RUN'S INPUT and not from the log
 *
 * A disagreement is the run's relationship to the stored state, not a fact about the graph: the
 * AUTHORITATIVE record of it is run telemetry — `verdict_disagreements` in the ingest audit, written in
 * the same transaction as the rows and REMOVED on the next run, because a record that survived a run
 * which agreed everywhere would be a false claim about a graph that no longer exists. A refusal that
 * changes nothing is therefore reported as run telemetry and deliberately not minted, because its
 * consumer deletes it next run. What the flip needs is not a new event but proof that the number is
 * DERIVABLE at the command layer, where the run's input is in hand and the stored class is in the
 * projection: {@link recomputedDisagreements} is that derivation, and `pass-outcome.test.ts` measures it
 * against the value the run recorded.
 */
import { nodeStreamKey } from "@repo/foundation/graph-events";
import type { StoredEvent } from "@repo/foundation/graph-events";

import type { OntologyVerdict } from "../../schema.js";
import { mergedClass } from "./merges.js";
import type { KgGraphState } from "./state.js";
import { edgeKeyOf, streamOf } from "./streams.js";
import type { EdgeClaim, KgClass, KgEventPayload, KgEventType } from "./vocabulary.js";

/**
 * One assertion this run handed the write path: its subject and the class the extraction stated.
 *
 * The two arms mirror the two tables. A node is named by the identity the resolver fixed (S4); an edge
 * by the five components that are its stream (S3, S14). Nothing here is read out of the log — the point
 * of {@link recomputedDisagreements} is that the INPUT is the command's own data.
 */
export type InputVerdict =
  | { readonly kind: "node"; readonly identityKey: string; readonly verdict: OntologyVerdict }
  | { readonly kind: "edge"; readonly claim: EdgeClaim; readonly verdict: OntologyVerdict };

/** The two numbers one pass reports, derived from the facts it stated. */
export interface PassOutcome {
  /** Distinct subjects this pass left `rejected`. */
  readonly rejectedRows: number;
  /** Distinct subjects this pass refused while the graph stored them `accepted`. */
  readonly disagreements: number;
}

/** Which subject one event belongs to: the table it lives in and its fold key. */
interface NamedSubject {
  readonly kind: "node" | "edge";
  readonly key: string;
}

/** Which axis a kind names, or `none` when it names no subject of the two tables. */
type Axis = "node" | "edge" | "none";

/**
 * The axis every kind names, as data.
 *
 * A `Record<KgEventType, …>` and not a switch, for a mechanical reason worth stating: a closed switch
 * over sixteen kinds is cyclomatic complexity 17 in one function, and the repository's complexity gate
 * is right to refuse it. The table carries the same information, the compiler still refuses a missing
 * kind (the `Record` is keyed by the union), and the KEY is derived by {@link streamOf} — the one
 * derivation the log already uses to decide a subject's stream, so a subject's identity here can never
 * disagree with the stream its events were filed under.
 *
 * The three document-level kinds are `none` on purpose: they name no subject's CLASS, and the counters
 * are about classes. A `DocumentAttached` always accompanies the corroboration that states the class, so
 * excluding it changes nothing about which subjects a pass touched. `ResolutionRecorded` is `none`
 * for the same reason: a resolution decision is not a row's ontology class.
 */
const AXIS_OF: Readonly<Record<KgEventType, Axis>> = {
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
  DocumentAttached: "none",
  DocumentDetached: "none",
  DocumentForgotten: "none",
  DocumentSuperseded: "none",
  ResolutionRecorded: "none",
};

/**
 * The subject one event names, or `undefined` when it names no subject's class.
 *
 * @param payload - The event body.
 * @returns The subject, keyed by the stream key the log files it under.
 */
function subjectOf(payload: KgEventPayload): NamedSubject | undefined {
  if (AXIS_OF[payload.eventType] === "none") return undefined;
  const stream = streamOf(payload);
  return { kind: stream.streamKind, key: stream.streamKey };
}

/**
 * The class one event STATES, or `undefined` when it states none.
 *
 * The declarations carry the class the INSERT bound, the edge corroboration carries the class its
 * upsert bound, and the two verdict kinds are the class itself. Everything else — a corroboration of a
 * node, an approval, a rename, a retirement, a compiled description, a catalog decision — moves
 * something that is not the class.
 *
 * @param payload - The event body.
 * @returns The stated class, or `undefined`.
 */
function statedClass(payload: KgEventPayload): KgClass | undefined {
  switch (payload.eventType) {
    case "NodeDeclared":
    case "EdgeDeclared":
    case "EdgeCorroborated":
      return payload.class;
    case "NodeTypeClassified":
      return { verdict: "accepted", reason: null, offending: null };
    case "NodeTypeRejected":
      return { verdict: "rejected", reason: payload.reason, offending: payload.type };
    default:
      return undefined;
  }
}

/** What one pass did to one subject: the classes it stated, in the order it stated them. */
interface StatedClasses {
  readonly stated: readonly KgClass[];
}

/**
 * The class a record holds BEFORE the pass, or `undefined` when the log never declared it.
 *
 * @param before - The projection as it stood when the pass began.
 * @param subject - The subject the pass names.
 * @returns Its class, or `undefined`.
 */
function classBefore(before: KgGraphState, subject: NamedSubject): KgClass | undefined {
  const record = recordBefore(before, subject);
  return record === undefined
    ? undefined
    : { verdict: record.verdict, reason: record.reason, offending: record.offending };
}

/**
 * The record the subject occupies before the pass, found by the SAME key the log files it under.
 *
 * A node's state is keyed by its identity and the log files its stream under `nodeStreamKey(identity)`,
 * so the lookup projects the one onto the other with the shared encoder rather than re-spelling it;
 * an edge's state already carries its stream key.
 *
 * @param before - The projection as it stood when the pass began.
 * @param subject - The subject.
 * @returns The record, or `undefined` when the log never declared it.
 */
function recordBefore(
  before: KgGraphState,
  subject: NamedSubject,
): { readonly verdict: KgClass["verdict"]; readonly reason: KgClass["reason"]; readonly offending: KgClass["offending"] } | undefined {
  if (subject.kind === "edge") return before.edges.get(subject.key);
  return [...before.nodes.values()].find((node) => nodeStreamKey(node.identityKey) === subject.key);
}

/** The class R5 leaves for one subject after every class its pass stated, in order. */
function classAfter(stored: KgClass | undefined, stated: readonly KgClass[]): KgClass | undefined {
  return stated.reduce<KgClass | undefined>(
    (current, incoming) => (current === undefined ? incoming : mergedClass(current, incoming)),
    stored,
  );
}

/**
 * The two counters of one pass, from the state before it and the events it appended.
 *
 * @param before - The projection folded up to (and not including) the pass.
 * @param events - The events the pass appended, in log order.
 * @returns `rejectedRows` and `disagreements`, keyed by SUBJECT rather than by row id.
 */
export function passOutcome(
  before: KgGraphState,
  events: readonly StoredEvent<KgEventPayload>[],
): PassOutcome {
  const subjects = new Map<string, StatedClasses>();
  const named = new Map<string, NamedSubject>();
  for (const event of events) {
    const subject = subjectOf(event.payload);
    const stated = statedClass(event.payload);
    if (subject === undefined) continue;
    const id = `${subject.kind}:${subject.key}`;
    named.set(id, subject);
    const collected = subjects.get(id) ?? { stated: [] };
    subjects.set(id, { stated: stated === undefined ? collected.stated : [...collected.stated, stated] });
  }

  let rejectedRows = 0;
  let disagreements = 0;
  for (const [id, subject] of named) {
    const stored = classBefore(before, subject);
    const merged = classAfter(stored, subjects.get(id)?.stated ?? []);
    if (merged?.verdict === "rejected") rejectedRows += 1;
    // A disagreement needs a STORED acceptance to refuse: `noteRefusal` reads the row it found, so a
    // brand-new identity refused on its first assertion is a refusal and not a disagreement. The
    // column's `accepted` default fills an INSERT; it is not something the graph had vouched for.
    const refusedAnAcceptance =
      stored?.verdict === "accepted" &&
      (subjects.get(id)?.stated ?? []).some((klass) => klass.verdict === "rejected");
    if (refusedAnAcceptance) disagreements += 1;
  }
  return { rejectedRows, disagreements };
}

/** The fold key of one input assertion's subject, in the same space the projection is keyed on. */
function inputSubjectOf(input: InputVerdict): NamedSubject {
  return input.kind === "node"
    ? { kind: "node", key: nodeStreamKey(input.identityKey) }
    : { kind: "edge", key: edgeKeyOf(input.claim) };
}

/**
 * `disagreements` recomputed from THIS RUN'S INPUT ✕ the PROJECTION — no event, no `returning`.
 *
 * The two terms are the ones a flipped command has in hand: the verdicts the extraction stated (its own
 * input) and the class each subject already holds in the projection (which the log states, because every
 * declaration and every verdict event carries it). `noteRefusal`'s rule is applied verbatim and keyed by
 * SUBJECT, so two assertions folding onto one identity count once — the same "identities, not
 * assertions" rule the write path's `disagreedIds` states.
 *
 * Why this is not circular with {@link passOutcome}'s `disagreements`: that arm reads the events a pass
 * APPENDED, so a pass that wrote nothing answers zero. This one reads what the run was TOLD and what the
 * graph already held, which is what the audit record has always described — the run's relationship to
 * stored state. The test asserts the two agree with the value the run recorded, and the replayed pass is
 * the case where only this derivation can answer.
 *
 * @param inputs - The verdicts the run handed the write path, one per assertion.
 * @param projection - The rows the log rebuilds: the stored class of every subject.
 * @returns How many distinct subjects this run refused while the projection held them `accepted`.
 */
export function recomputedDisagreements(
  inputs: readonly InputVerdict[],
  projection: KgGraphState,
): number {
  const refused = new Set<string>();
  for (const input of inputs) {
    if (input.verdict !== "rejected") continue;
    const subject = inputSubjectOf(input);
    if (classBefore(projection, subject)?.verdict !== "accepted") continue;
    refused.add(`${subject.kind}:${subject.key}`);
  }
  return refused.size;
}
