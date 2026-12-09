/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/vocabulary.ts
 * @description The KG's event vocabulary: the nine event types S3 names, the payload each one
 * carries, and the ontology class a row holds.
 *
 * ## Why the payload carries the FACTS and never the merged result
 *
 * `graph_events` IS TO BECOME the source of truth for the KG's graph — today the tables are, and
 * this feature's shadow phase is the step before the flip — so the log has to be readable on its
 * own: an event states what one document asserted, and the read model is a FOLD of those
 * assertions. `NodeCorroborated` therefore carries the confidence the source stated and the
 * description candidate it proposed — not the bumped confidence and not the winning description.
 * The moment an event carried a merged value, the merge rule would live in the emitter, two
 * emitters would be free to implement it differently, and a rebuild could not tell a decision from a
 * fact. S5 says the merge is a pure function of `(state, event)`; this module is what keeps it
 * possible.
 *
 * Two consequences are worth stating before they look like defects:
 *
 * - **`NodeCorroborated.confidence` is carried and NOT used by the node rule.** R3 is
 *   `min(1.0, stored + 0.05)` — the assertion's own number never becomes the row's, which is what
 *   stops a weak corroboration from being a downgrade. The field is the fact the source stated, and
 *   it is in the log so a later rule can use it without a new event type.
 * - **`NodeRenamed` moves one field.** It exists so a rename has a fact to be; the extraction path
 *   does not produce it yet, and `identity_key` is not among its fields at all (S4: nothing
 *   recalculates identity).
 *
 * ## The two places this vocabulary goes beyond S3's list, and why
 *
 * They are payload fields on the nine types, not new event types, and each one is forced by a rule
 * the Spec already pins:
 *
 * 1. **The DECLARATION carries the declaring document's ontology class.** `NodeDeclared` /
 *    `EdgeDeclared` are the INSERT: the row's class, type, reason and offending column are written
 *    in that one statement, and R5 must not then apply `ACCEPTED_WINS_SET` to the declaration
 *    itself. Without it, a first document that REFUSED an identity would read as accepted (the
 *    column default), a later admission would keep the refused type instead of replacing it, and
 *    the pinned case "a stored node refusal is upgraded when a later ingest admits the identity"
 *    could not end as `COMPANY`.
 * 2. **The EDGE events carry the class of the assertion they state.** S3 gives verdict events for
 *    NODES only (`NodeTypeClassified` / `NodeTypeRejected`), while R5's precedence applies to both
 *    tables and B2's compared surface includes the edges' `ontology_verdict`,
 *    `ontology_rejection_reason` and `ontology_offending_type`. With no edge verdict event, the
 *    incoming class has to ride on the edge event that states the assertion, or an edge refusal is
 *    a fact the log cannot carry at all. Making the vocabulary symmetric is a Spec change
 *    (`EdgeTypeClassified` / `EdgeTypeRejected`) and is NOT this task's to make; T4's report names
 *    it.
 *
 * ## What breaks silently without this module
 *
 * The envelope's `eventType` is derived from the payload it wraps (`envelope.ts`), so a body and its
 * type cannot disagree. Without that, a `NodeRenamed` body typed `NodeCorroborated` would fold as a
 * confidence contribution, and nothing in the log would record the disagreement: a JSON column
 * accepts any shape, and the read model would simply be wrong.
 */
import type { EdgeIdentity } from "@repo/foundation/graph-events";

import type { OntologyVerdict } from "../../schema.js";
import type { RejectionReason } from "../ontology.js";

/**
 * A value a `jsonb` column can hold.
 *
 * Recursive and closed, because the projection has to serialize deterministically: a `Map`, a
 * `Date` or a class instance in a property would have no canonical form, and two replays would
 * disagree on bytes while agreeing on data.
 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/**
 * A row's ontology class as ONE value.
 *
 * Three columns that move together or not at all: `ontology_rejection_reason_requires_rejected`
 * refuses a rejected row with no reason AND an accepted row with one, so a fold that computed them
 * separately could turn a re-ingest into a failed transaction.
 */
export interface KgClass {
  readonly verdict: OntologyVerdict;
  readonly reason: RejectionReason | null;
  readonly offending: string | null;
}

/** The class a row holds when nothing refused it: the column default, and the common case. */
export const ACCEPTED_CLASS: KgClass = { verdict: "accepted", reason: null, offending: null };

/**
 * The class a refusal writes.
 *
 * @param reason - Why the ontology turned the assertion away.
 * @param offending - The type it refused, kept verbatim so the reason survives onto the row.
 * @returns The class, with all three columns stated.
 */
export function rejectedClass(reason: RejectionReason, offending: string): KgClass {
  return { verdict: "rejected", reason, offending };
}

/**
 * `NodeDeclared` — the fact that fixes a node's identity (S3, S4).
 *
 * The INSERT, as an event. `identityKey` is stated here and never recalculated afterwards: not by a
 * rename, not by a corroboration, not by a re-derivation from `name`.
 */
export interface NodeDeclaredPayload {
  readonly eventType: "NodeDeclared";
  /** The node's domain identity, fixed by this event. */
  readonly identityKey: string;
  readonly name: string;
  readonly type: string;
  /** `null` is the NULL column; `""` is a document that stated no description. */
  readonly description: string | null;
  /** The confidence this source stated. */
  readonly confidence: number;
  readonly properties: Readonly<Record<string, JsonValue>>;
  /** The document that stated the declaration, so attribution is rebuildable. */
  readonly documentId: string;
  readonly class: KgClass;
}

/**
 * `NodeCorroborated` — another document confirms the identity (S3).
 *
 * Carries the INCOMING confidence and the description CANDIDATE. Both are merged by the fold:
 * `greatest` is not applied here, `+0.05` is not applied here, and the longer-wins rule is not
 * applied here.
 */
export interface NodeCorroboratedPayload {
  readonly eventType: "NodeCorroborated";
  readonly identityKey: string;
  /** The confidence the corroborating source stated. Recorded, not assigned. */
  readonly confidence: number;
  /** The description the corroborating source proposed, or `null` when it proposed none. */
  readonly description: string | null;
  readonly documentId: string;
}

/** `NodeRenamed` — the name moved; the identity did not (S3, S4). */
export interface NodeRenamedPayload {
  readonly eventType: "NodeRenamed";
  readonly identityKey: string;
  readonly name: string;
}

/** `NodeTypeClassified` — the ontology admitted a type for this node. */
export interface NodeTypeClassifiedPayload {
  readonly eventType: "NodeTypeClassified";
  readonly identityKey: string;
  /** The admitted label. It replaces a previously REFUSED type and nothing else. */
  readonly type: string;
}

/** `NodeTypeRejected` — the ontology refused the type this document asserted. */
export interface NodeTypeRejectedPayload {
  readonly eventType: "NodeTypeRejected";
  readonly identityKey: string;
  /** The type that was refused; also what a rejected row stores as its `type`. */
  readonly type: string;
  readonly reason: RejectionReason;
}

/** `NodeRetired` — the node's validity closed. The projection keeps the node, and marks it. */
export interface NodeRetiredPayload {
  readonly eventType: "NodeRetired";
  readonly identityKey: string;
}

/**
 * The five components that identify an edge, stated by every edge event.
 *
 * `from` and `to` are entity IDENTITY KEYS, never uuids: a database-owned id cannot be rebuilt from
 * the log, so an edge that named one would make the projection unreproducible (B2).
 */
export interface EdgeClaim {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
}

/** `EdgeDeclared` — the INSERT of one edge slot, with the full identity S3 requires. */
export interface EdgeDeclaredPayload extends EdgeClaim {
  readonly eventType: "EdgeDeclared";
  /** The verb as the document wrote it. Written once, never rewritten (R6). */
  readonly predicate: string;
  /** The predicate-derived key the row stores. Never recalculated after the declaration. */
  readonly identityKey: string;
  readonly description: string | null;
  readonly confidence: number;
  readonly documentId: string;
  readonly class: KgClass;
}

/**
 * `EdgeCorroborated` — another assertion landed on an already-declared slot.
 *
 * It carries no predicate and no identity key on purpose: R6 is that the FIRST predicate survives a
 * collision, so a corroboration has no field in which it could rewrite one.
 */
export interface EdgeCorroboratedPayload extends EdgeClaim {
  readonly eventType: "EdgeCorroborated";
  readonly confidence: number;
  readonly description: string | null;
  readonly documentId: string;
  /** The class this assertion carries; see the header for why the edge side has no verdict event. */
  readonly class: KgClass;
}

/** `EdgeRetired` — the edge's validity closed, its row kept. */
export interface EdgeRetiredPayload extends EdgeClaim {
  readonly eventType: "EdgeRetired";
}

/** A node a document was attached to. */
export interface NodeSubject {
  readonly kind: "node";
  readonly identityKey: string;
}

/** An edge a document was attached to. */
export interface EdgeSubject {
  readonly kind: "edge";
  readonly identity: EdgeIdentity;
}

/** What a document can be attached to. */
export type AttachmentSubject = NodeSubject | EdgeSubject;

/**
 * `DocumentAttached` — this document is a source of this subject (S3).
 *
 * The event attribution is rebuilt from. It states the subject's identity and the document, and
 * nothing else: it is a fact about provenance, not about the subject's content, so it never moves a
 * confidence.
 */
export interface DocumentAttachedPayload {
  readonly eventType: "DocumentAttached";
  readonly subject: AttachmentSubject;
  readonly documentId: string;
}

/** Every event body this graph writes. Closed: an unknown type is upcast, never folded. */
export type KgEventPayload =
  | NodeDeclaredPayload
  | NodeCorroboratedPayload
  | NodeRenamedPayload
  | NodeTypeClassifiedPayload
  | NodeTypeRejectedPayload
  | NodeRetiredPayload
  | EdgeDeclaredPayload
  | EdgeCorroboratedPayload
  | EdgeRetiredPayload
  | DocumentAttachedPayload;
