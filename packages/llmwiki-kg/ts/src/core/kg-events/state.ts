/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/state.ts
 * @description The projection state the fold produces: one record per node identity, one per edge
 * stream, the stream versions already consumed, and nothing that came from a row.
 *
 * ## Why the state holds the row id and no clock and no Stack
 *
 * `id` IS here, and that is S26's whole point: it used to be database-owned, so the state kept it out
 * and the boundary compared identities instead. The command layer mints it now and the BIRTH event
 * names it, so it is a fact like any other — and a projection that does not hold it cannot write the
 * column, which would change the row's address on every rebuild along with every foreign key and every
 * external consumer holding a uuid. Keeping it OUT would be the coupling, not the safety. `created_at`,
 * `updated_at`, `last_seen_at` and `extracted_at` are still excluded, for their own reason: a projector
 * that read them would make the SECOND replay differ from the first, which is exactly S7's second
 * criterion failing. The tenant is the caller's binding, not a fact of the graph.
 *
 * `id` is `null` for a declaration written before S26, and absence stays ABSENT (S25c's rule): the
 * fold does not invent an id, and `declared-ids.ts` is what refuses to build a projection on a hole.
 *
 * ## Why attribution is TWO sets, and why that is the whole of R3's subtlety
 *
 * `documents` is attribution: which documents stated this subject, the fact S2 puts in scope and
 * `DocumentAttached` exists to record. `contributors` is which documents have already CONTRIBUTED to
 * it, and R3's bump is gated on that.
 *
 * They could be one set, and in today's write path they look like one: `recordContribution` inserts
 * the attribution row and reports whether it inserted, and the confidence bump runs only when it
 * did. They are kept apart because the events arrive in a different order than the statements do.
 * The write path attaches FIRST and bumps SECOND; an emitter that mirrors that order emits
 * `DocumentAttached` before `NodeCorroborated`. With one shared set, that corroboration would read
 * as a replay and the node would never gain its 0.05 — a divergence from the live table with no
 * error anywhere, only a different number. Two sets make the bump depend on contributions alone, so
 * the order in which attribution and corroboration arrive cannot change the confidence.
 *
 * ## What breaks silently without the version map
 *
 * A rebuild can resume from an older `last_seq` and re-deliver events a previous pass already folded
 * (the store's own contract says the log holds no duplicate `(stream, version)`, so this map is not
 * duplicate protection — it is REBUILD protection). Without it a second pass would bump every node
 * again and re-append every attribution, which reads as data rather than as an error and no later
 * rebuild repairs.
 *
 * ## Why the state carries two columns B2 does not compare
 *
 * `provenance` and `classification` are the facts the backfeed and classification writers state
 * (S20a). B2's compared surface excludes those columns (`verified`, `source_kind`, `pipeline`,
 * `classification_state`, …), and they are here anyway for the reason the flip exists: once the
 * projector is the only writer, a column the state does not hold is a column a rebuild cannot write,
 * whatever the diff does or does not compare. `canonical.ts` includes both, so replay determinism is
 * stated over them too; the diff's silence about them is a limit of B2, not of this state.
 *
 * ## Why the documents that left are a set of their own (S23)
 *
 * `forgottenDocuments` is the `stack_documents` validity mark as the log rebuilds it, one grain up
 * from `detached`: a document can close an attribution and stay, and it can leave with no attribution
 * to close. It is here rather than in `canonical.ts` alone because the shadow diff materializes it as
 * a compared COLUMN, which is the whole reason the kind exists.
 */
import type { OntologyVerdict } from "../../schema.js";
import type { RejectionReason } from "../ontology.js";
import type { JsonValue, KgClassification, KgEdgeClassification, KgProvenance } from "./vocabulary.js";

/**
 * The clocks one record carries, every one an `occurredAt` of the event that dates it.
 *
 * `bornAt` is the first declaration's instant, which is what `created_at` and `extracted_at` mean; it is
 * also the only clock the database may never invent, because there is a fact that states it.
 */
export interface RecordClocks {
  readonly bornAt: string;
  readonly changedAt: string;
  readonly mentionedAt: string;
  readonly classifiedAt?: string;
}

/** One node, as the fold has it. Keyed by `identityKey`, which nothing after the declaration moves. */
export interface KgNodeState {
  readonly identityKey: string;
  /**
   * The row id the declaration minted and named (S26), or `null` when the log predates the field.
   *
   * Birth-only, like {@link extractedByModel}: no later event carries one, so nothing here can move it.
   */
  readonly id: string | null;
  readonly name: string;
  readonly type: string;
  readonly description: string | null;
  readonly confidence: number;
  readonly properties: Readonly<Record<string, JsonValue>>;
  readonly verdict: OntologyVerdict;
  readonly reason: RejectionReason | null;
  readonly offending: string | null;
  /** Documents that stated this node, by id. Attribution, not a contribution count. */
  readonly documents: ReadonlySet<string>;
  /**
   * Documents that STOPPED being sources of this node (S21, S21a), by id.
   *
   * A third set rather than a removal from {@link documents}: the attribution row is CLOSED, never
   * erased, so the projection has to keep both facts — who stated the subject, and until when. A
   * state that dropped the member would make a closed attribution indistinguishable from one a
   * document never stated, and the replay (S21c) could not reproduce the closed state at all.
   * `DocumentAttached` removes a member from here, which is how a returning source re-opens it.
   */
  readonly detached: ReadonlySet<string>;
  /** Documents that have already contributed, which is what R3 gates the bump on. */
  readonly contributors: ReadonlySet<string>;
  /** The review markers a writer stated, or `null` when its row took the column defaults. */
  readonly provenance: KgProvenance | null;
  /** The catalog decision, or `null` while none was recorded. Its own axis, not the verdict's. */
  readonly classification: KgClassification | null;
  /**
   * The model the DECLARING write asked for, or `null` when the log carries none (S25).
   *
   * Birth-only: `extracted_by_model` is bound on the INSERT and never on the UPDATE, so this field is
   * set by `declareNode` and by nothing else. A `null` means ABSENT — either the declaration stated
   * no model, or the event predates the field — and it is materialized as such, never filled from the
   * environment.
   */
  readonly extractedByModel: string | null;
  readonly retired: boolean;
  /** The clocks `clock-projection.ts` stamps from `occurredAt`; absent until an event dates it. */
  readonly clocks?: RecordClocks;
  /** Document id → the instant its attribution was first stated (`contributed_at`). */
  readonly contributedAt?: ReadonlyMap<string, string>;
}

/** One edge, as the fold has it. Keyed by the composite stream key: the full identity tuple. */
export interface KgEdgeState {
  readonly streamKey: string;
  /** The row id `EdgeDeclared` minted and named (S26); `null` when the event predates the field. */
  readonly id: string | null;
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
  /** The predicate the declaration fixed. R6: never rewritten, so it is not read from later events. */
  readonly identityKey: string;
  readonly predicate: string;
  readonly description: string | null;
  readonly confidence: number;
  readonly verdict: OntologyVerdict;
  readonly reason: RejectionReason | null;
  readonly offending: string | null;
  readonly documents: ReadonlySet<string>;
  /** Documents that stopped being sources of this edge (S21, S21a); see {@link KgNodeState}. */
  readonly detached: ReadonlySet<string>;
  readonly provenance: KgProvenance | null;
  readonly classification: KgEdgeClassification | null;
  /** The model the DECLARING write asked for (S25); birth-only, see {@link KgNodeState}. */
  readonly extractedByModel: string | null;
  readonly retired: boolean;
  /** The clocks `clock-projection.ts` stamps; see {@link KgNodeState}. */
  readonly clocks?: RecordClocks;
  /** Document id → the instant its attribution was first stated (`contributed_at`). */
  readonly contributedAt?: ReadonlyMap<string, string>;
}

/** The whole projection: the graph, plus the per-stream watermark a resumed rebuild needs. */
export interface KgGraphState {
  readonly nodes: ReadonlyMap<string, KgNodeState>;
  readonly edges: ReadonlyMap<string, KgEdgeState>;
  /**
   * The documents that LEFT the Stack, by row id (S23).
   *
   * A set of its own and not a derivation from the attribution closure: `stack_documents.forgotten_at`
   * is a column with its own fact (`DocumentForgotten`), and a document that supported nothing still
   * leaves. A state that inferred this from `detached` could not answer for that document at all,
   * which is the gap the boundary measured (L29).
   */
  readonly forgottenDocuments: ReadonlySet<string>;
  /** Stream key → the highest `streamVersion` this projection has consumed from it. */
  readonly appliedVersions: ReadonlyMap<string, number>;
}

/** A step applied to a folded projection, so a measurement can prove itself able to fail. */
export type ProjectionStep = (state: KgGraphState) => KgGraphState;

/**
 * The state before any event has been applied.
 *
 * A factory and not a shared constant: a rebuild must start from a state no previous run could have
 * mutated, so two folds can never share a `Map` — which is what makes "replay twice, compare bytes"
 * a statement about the fold rather than about aliasing.
 *
 * @returns A fresh, empty projection.
 */
export function initialKgState(): KgGraphState {
  return {
    nodes: new Map(),
    edges: new Map(),
    forgottenDocuments: new Set<string>(),
    appliedVersions: new Map(),
  };
}

/**
 * The same map with one entry REPLACED, leaving the input untouched.
 *
 * @param nodes - The map to copy.
 * @param node - The record to store under its own identity.
 * @returns A new map.
 */
export function withNode(
  nodes: ReadonlyMap<string, KgNodeState>,
  node: KgNodeState,
): ReadonlyMap<string, KgNodeState> {
  const next = new Map(nodes);
  next.set(node.identityKey, node);
  return next;
}

/**
 * The same edge map with one entry replaced.
 *
 * @param edges - The map to copy.
 * @param edge - The record to store under its own stream key.
 * @returns A new map.
 */
export function withEdge(
  edges: ReadonlyMap<string, KgEdgeState>,
  edge: KgEdgeState,
): ReadonlyMap<string, KgEdgeState> {
  const next = new Map(edges);
  next.set(edge.streamKey, edge);
  return next;
}

/**
 * The same set with one member added, and the SAME set when it already has it.
 *
 * Identity when nothing changed, so an idempotent event produces an unchanged record and the fold
 * can return the state it was handed.
 *
 * @param members - The set to extend.
 * @param member - The member to add.
 * @returns A new set, or the input set.
 */
export function withMember(
  members: ReadonlySet<string>,
  member: string,
): ReadonlySet<string> {
  if (members.has(member)) return members;
  const next = new Set(members);
  next.add(member);
  return next;
}

/**
 * The same set with one member REMOVED, and the SAME set when it does not have it.
 *
 * The counterpart of {@link withMember}, and it exists for one rule: a document that becomes a
 * source again states `DocumentAttached`, which re-opens a closed attribution. Identity when
 * nothing changed, so a re-delivered attachment leaves the record untouched.
 *
 * @param members - The set to narrow.
 * @param member - The member to remove.
 * @returns A new set, or the input set.
 */
export function withoutMember(
  members: ReadonlySet<string>,
  member: string,
): ReadonlySet<string> {
  if (!members.has(member)) return members;
  const next = new Set(members);
  next.delete(member);
  return next;
}

/**
 * The attributions a READ may present: the documents that stated the subject and have not left.
 *
 * The projection holds both sets because a closure is a fact about validity and not an erasure
 * (S21a); what a served attribution shows is their difference. Exported so the shadow diff measures
 * exactly what a reader is served — a diff that compared `documents` alone would report a closed
 * attribution as present while every read hides it.
 *
 * @param attribution - The subject's record, node or edge.
 * @returns The open document ids, in no particular order.
 */
export function openDocuments(attribution: {
  readonly documents: ReadonlySet<string>;
  readonly detached: ReadonlySet<string>;
}): readonly string[] {
  return [...attribution.documents].filter((document) => !attribution.detached.has(document));
}

/**
 * The attributions a READ hides: the documents that stated the subject and have left since.
 *
 * The complement of {@link openDocuments} over the same set, and exported for the same reason: the
 * shadow diff compares the closure as a COLUMN (S22), so it needs both halves from one definition. A
 * diff that counted them itself could disagree with the reads about what "closed" means, which is
 * exactly the kind of second implementation the materialized `EXCEPT` exists to avoid.
 *
 * @param attribution - The subject's record, node or edge.
 * @returns The closed document ids, in no particular order.
 */
export function closedDocuments(attribution: {
  readonly documents: ReadonlySet<string>;
  readonly detached: ReadonlySet<string>;
}): readonly string[] {
  return [...attribution.documents].filter((document) => attribution.detached.has(document));
}
