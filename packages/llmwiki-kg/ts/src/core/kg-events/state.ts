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
 * ## The ownership rule (S30), which is what makes the fold linear — and the guarantee is OWNERSHIP, not purity
 *
 * The fold MUTATES the state it is handed: the maps and sets here are mutable and `withNode` /
 * `withEdge` / `withMember` write in place. It used to copy the whole map per event, which cost O(N²)
 * for N events — 4,535 ms at 1,006 events, measured — and a checkpoint on top of that curve would have
 * moved the constant and kept the exponent. Determinism and order-freedom are untouched, because they
 * are properties of the SEQUENCE; what changes is who owns the maps, and {@link cloneKgState} is the
 * explicit way to keep an earlier state.
 *
 * **Read this before calling the fold: the guarantee is OWNERSHIP, not purity.** `apply` mutates the state
 * you hand it, so a caller that keeps one across events is writing into the projection it kept, not into a
 * copy of it. `cloneKgState` per SNAPSHOT restores "the fold left my state alone" — once, at the boundary
 * the caller chooses — and that is what makes corruption snapshot-bounded instead of caller-dependent. The
 * old purity contract is gone; nothing here should be read as promising it.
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
 *
 * ## Why a superseded document is a RECORD and not a set (S12)
 *
 * `supersededDocuments` carries the reference AND the instant the event dated, because S12's mark is
 * two columns (`superseded_at` and `superseded_by` on `stack_documents`) written by the command that
 * appends the fact rather than by the projector: the projection holds both so a replay reproduces
 * the decided record, and neither the reason nor the actor — those are log-only, as on the edge
 * axis. It is in `canonicalJson` for that replay claim and off the keyed surface for the reason
 * `resolutions` is.
 */
import type { OntologyVerdict } from "../../schema.js";
import type { RejectionReason } from "../ontology.js";
import type {
  JsonValue,
  KgClassification,
  KgEdgeClassification,
  KgProvenance,
  ResolutionDecision,
  ResolutionSides,
} from "./vocabulary.js";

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
  readonly documents: Set<string>;
  /**
   * Documents that STOPPED being sources of this node (S21, S21a), by id.
   *
   * A third set rather than a removal from {@link documents}: the attribution row is CLOSED, never
   * erased, so the projection has to keep both facts — who stated the subject, and until when. A
   * state that dropped the member would make a closed attribution indistinguishable from one a
   * document never stated, and the replay (S21c) could not reproduce the closed state at all.
   * `DocumentAttached` removes a member from here, which is how a returning source re-opens it.
   */
  readonly detached: Set<string>;
  /** Documents that have already contributed, which is what R3 gates the bump on. */
  readonly contributors: Set<string>;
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
  /**
   * The type the DECLARING event stated, kept apart from the type the row ends with.
   *
   * `proposed_type` is the extractor's proposal, and the pre-flip writer bound it on the INSERT and
   * never on the UPDATE (`document-consolidation.ts` @ `bc5920ff`: `${entity.proposedType ?? null}`,
   * whose fallback the trigger supplied as `type`). So for a row whose type later moved — the
   * `ACCEPTED_WINS_SET` case, where `ALIEN` became `COMPANY` — the column holds the BIRTH type, and a
   * fold that kept only `type` would state the accepted value as if it had been proposed. Measured on
   * the frozen estate: `proposed_type` equals the `NodeDeclared` type on all 9 rows.
   *
   * Birth-only, absence stays absent (S25c): a declaration always states a type, so this is never NULL
   * for a node a declaration created.
   */
  readonly proposedType: string | null;
  readonly retired: boolean;
  /**
   * When validity closed, as the closing event dated it, or `undefined` while the node is open.
   *
   * `retired_at` is a live column (`column-policy.ts`: `folded-state`), so the projection must hold the
   * value it writes; the boolean alone answers the boundary and cannot answer the column. A revival
   * clears it, exactly as the write path's `retired_at = null` did.
   */
  readonly retiredAt?: string;
  /** The clocks `clock-projection.ts` stamps from `occurredAt`; absent until an event dates it. */
  readonly clocks?: RecordClocks;
  /** Document id → the instant its attribution was first stated (`contributed_at`). */
  readonly contributedAt?: ReadonlyMap<string, string>;
  /** Document id → the instant its attribution was CLOSED (`detached_at`), for the closed ones only. */
  readonly detachedAt?: ReadonlyMap<string, string>;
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
  readonly documents: Set<string>;
  /** Documents that stopped being sources of this edge (S21, S21a); see {@link KgNodeState}. */
  readonly detached: Set<string>;
  readonly provenance: KgProvenance | null;
  readonly classification: KgEdgeClassification | null;
  /** The model the DECLARING write asked for (S25); birth-only, see {@link KgNodeState}. */
  readonly extractedByModel: string | null;
  readonly retired: boolean;
  /** When validity closed, as the closing event dated it; see {@link KgNodeState}. */
  readonly retiredAt?: string;
  /**
   * Whether the edge was TRUE and is REPLACED ("this supersedes that", S11, Q5).
   *
   * One-way and never cleared: a supersession for an edge already marked is IGNORED rather than
   * overwritten, and a mark is never a delete — the row stays.
   */
  readonly superseded: boolean;
  /** The opaque reference naming what supersedes this edge, or `null` while it is current. */
  readonly supersededBy: string | null;
  /** When the supersession was stated, as that event dated it; mirroring {@link KgNodeState.retiredAt}. */
  readonly supersededAt?: string;
  /** The clocks `clock-projection.ts` stamps; see {@link KgNodeState}. */
  readonly clocks?: RecordClocks;
  /** Document id → the instant its attribution was first stated (`contributed_at`). */
  readonly contributedAt?: ReadonlyMap<string, string>;
  /** Document id → the instant its attribution was CLOSED (`detached_at`); see {@link KgNodeState}. */
  readonly detachedAt?: ReadonlyMap<string, string>;
}

/** One decided resolution as the log derives it (S2). */
export interface KgResolutionState {
  /** The pair, one side or two. */
  readonly sides: ResolutionSides;
  readonly decision: ResolutionDecision;
  /** The reason, free text: log only, never a live column. */
  readonly reason: string;
  /** The actor as supplied: PROVIDED, NOT VERIFIED (Q1), and log only. */
  readonly actor: string;
  /** The dating instant of the fact: the envelope's `occurredAt`, never a clock reading. */
  readonly occurredAt: string;
}

/** One superseded DOCUMENT as the log derives it (S12): the reference and its instant, nothing else. */
export interface KgDocumentSupersessionState {
  /** The opaque reference naming what supersedes the document, as the event stated it. */
  readonly supersededBy: string;
  /** The dating instant of the fact: the envelope's `occurredAt`, never a clock reading. */
  readonly supersededAt: string;
}

/** The whole projection: the graph, plus the per-stream watermark a resumed rebuild needs. */
export interface KgGraphState {
  readonly nodes: Map<string, KgNodeState>;
  readonly edges: Map<string, KgEdgeState>;
  /**
   * The documents that LEFT the Stack, by row id (S23).
   *
   * A set of its own and not a derivation from the attribution closure: `stack_documents.forgotten_at`
   * is a column with its own fact (`DocumentForgotten`), and a document that supported nothing still
   * leaves. A state that inferred this from `detached` could not answer for that document at all,
   * which is the gap the boundary measured (L29).
   */
  readonly forgottenDocuments: Set<string>;
  /**
   * The resolved pairs, by the finding that reported them (S2, Q3).
   *
   * A collection of its own derived from `ResolutionRecorded` and projected into NO live table: the
   * reason and the actor are log-only (a free-text column is refused by `column-policy.ts`), so this
   * is in `canonicalJson` for replay determinism and has no compared surface.
   */
  readonly resolutions: Map<string, KgResolutionState>;
  /**
   * The superseded DOCUMENTS, by row id (S12).
   *
   * The decided record of the document axis, derived from `DocumentSuperseded` and projected into NO
   * live table of the four the flip owns: the mark it states is `stack_documents`, written by the
   * command that appends the fact, and the reason and actor are log-only. It is in `canonicalJson` so
   * a replay reproduces the decided record, and it has no compared surface.
   */
  readonly supersededDocuments: Map<string, KgDocumentSupersessionState>;
  /** Stream key → the highest `streamVersion` this projection has consumed from it. */
  readonly appliedVersions: Map<string, number>;
  /**
   * The identities ONE event has written so far — the cross-check's witness (S32).
   *
   * It is run telemetry, not a fact of the graph: {@link initialKgState} starts it empty, the projector
   * clears it at the start of every event, and it is deliberately absent from `canonicalJson` (which
   * enumerates the fields it serializes). Its purpose is the guarantee `stampClocks` used to get by
   * rendering the whole projection: an arm may WRITE only the record its payload names, and recording
   * each write's identity costs one `Set.add` instead of a render of the world.
   */
  readonly touched: Set<string>;
}

/** A step applied to a folded projection, so a measurement can prove itself able to fail. */
export type ProjectionStep = (state: KgGraphState) => KgGraphState;

/**
 * The state before any event has been applied.
 *
 * A factory and not a shared constant: a rebuild must start from a state no previous run could have
 * mutated, so two folds can never share a `Map` — which is what makes "replay twice, compare bytes"
 * a statement about the fold rather than about aliasing. Since the fold MUTATES the state it is handed
 * (S30, the reason folding is linear), this factory is also the boundary: one fresh state per pass, and
 * {@link cloneKgState} when a pass must keep an earlier one.
 *
 * @returns A fresh, empty projection.
 */
export function initialKgState(): KgGraphState {
  return {
    nodes: new Map(),
    edges: new Map(),
    forgottenDocuments: new Set<string>(),
    resolutions: new Map<string, KgResolutionState>(),
    supersededDocuments: new Map<string, KgDocumentSupersessionState>(),
    appliedVersions: new Map(),
    touched: new Set<string>(),
  };
}

/**
 * Store one node in the projection, in place (S30).
 *
 * ## Why this mutates, and what that costs the contract
 *
 * This used to return a COPY of the whole map, which made folding N events copy O(N²) entries — measured
 * at 4.5 s for a 1,006-event log (`fold-cost.test.ts`), and quadratic rather than linear. A checkpoint laid
 * on top of that curve would move the constant and keep the exponent, so the copy had to go. What keeps the
 * fold trustworthy is unchanged and still measured: two replays of one log agree byte for byte
 * (`clock-determinism.test.ts`, `projector-replay.test.ts`) and a reordered log folds to the same surface
 * (`order-free`), because both properties are about the SEQUENCE of events, not about who owns the maps.
 *
 * The ownership rule that replaces immutability is stated on {@link KgGraphState}: the fold OWNS the state
 * it is handed and mutates it. A caller that must keep an earlier state takes {@link cloneKgState} first,
 * which is one copy per SNAPSHOT instead of one per event.
 *
 * @param nodes - The projection's node map, mutated.
 * @param node - The record to store under its own identity.
 * @returns The same map, so an arm can state it in one expression.
 */
export function withNode(state: KgGraphState, node: KgNodeState): KgGraphState {
  state.nodes.set(node.identityKey, node);
  state.touched.add(touchedIdentity("node", node.identityKey));
  return { ...state };
}

/**
 * The identity one write recorded, as the touched set spells it.
 *
 * The kind travels WITH the key because the two stream spaces are separate: a node identity and an edge's
 * composite key are both strings, and one could spell the other.
 *
 * @param kind - Which graph record.
 * @param key - The node's identity key, or the edge's stream key.
 * @returns The identity as the cross-check compares it.
 */
export function touchedIdentity(kind: "node" | "edge", key: string): string {
  return `${kind}:${key}`;
}

/**
 * Store one edge in the projection, in place; see {@link withNode} for why this mutates.
 *
 * @param edges - The projection's edge map, mutated.
 * @param edge - The record to store under its own stream key.
 * @returns The same map.
 */
export function withEdge(state: KgGraphState, edge: KgEdgeState): KgGraphState {
  state.edges.set(edge.streamKey, edge);
  state.touched.add(touchedIdentity("edge", edge.streamKey));
  return { ...state };
}

/**
 * Add one member to a set, in place; see {@link withNode} for why this mutates.
 *
 * @param members - The set to extend, mutated.
 * @param member - The member to add.
 * @returns The same set.
 */
export function withMember(members: Set<string>, member: string): Set<string> {
  members.add(member);
  return members;
}

/**
 * Remove one member from a set, in place; see {@link withNode} for why this mutates.
 *
 * @param members - The set to narrow, mutated.
 * @param member - The member to remove.
 * @returns The same set.
 */
export function withoutMember(members: Set<string>, member: string): Set<string> {
  members.delete(member);
  return members;
}

/**
 * A DEEP copy of a projection: fresh maps, fresh sets, fresh records.
 *
 * The one thing mutability takes away is "folding never touches the state you handed me", so it is given
 * back explicitly, once per snapshot rather than once per event: a caller that must keep an earlier state
 * (a checkpoint baseline, a comparison, a test that pins the before) copies it and folds into the copy.
 *
 * @param state - The projection to copy.
 * @returns An independent projection with the same content.
 */
export function cloneKgState(state: KgGraphState): KgGraphState {
  const nodes = new Map<string, KgNodeState>();
  for (const [key, node] of state.nodes) {
    nodes.set(key, {
      ...node,
      documents: new Set(node.documents),
      detached: new Set(node.detached),
      contributors: new Set(node.contributors),
      ...(node.contributedAt === undefined ? {} : { contributedAt: new Map(node.contributedAt) }),
      ...(node.detachedAt === undefined ? {} : { detachedAt: new Map(node.detachedAt) }),
    });
  }
  const edges = new Map<string, KgEdgeState>();
  for (const [key, edge] of state.edges) {
    edges.set(key, {
      ...edge,
      documents: new Set(edge.documents),
      detached: new Set(edge.detached),
      ...(edge.contributedAt === undefined ? {} : { contributedAt: new Map(edge.contributedAt) }),
      ...(edge.detachedAt === undefined ? {} : { detachedAt: new Map(edge.detachedAt) }),
    });
  }
  return {
    nodes,
    edges,
    forgottenDocuments: new Set(state.forgottenDocuments),
    resolutions: new Map(state.resolutions),
    supersededDocuments: new Map(state.supersededDocuments),
    appliedVersions: new Map(state.appliedVersions),
    // The witness is per-event telemetry: a clone starts a fresh one.
    touched: new Set<string>(),
  };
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
