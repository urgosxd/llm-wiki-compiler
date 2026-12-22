/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/vocabulary.ts
 * @description The KG's event vocabulary: the event types S3 names, the four the writer inventory
 * minted (S20d), the payload each one carries, and the ontology class a row holds.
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
 * ## The four kinds S20d minted, S21's fifth, and the three facts S20d did NOT mint
 *
 * S20a makes every writer of `ontology_entities` / `ontology_relationships` state its fact; S20d
 * forbids minting a kind for a fact an existing one already states. Applied literally, that mints
 * four kinds and refuses three, and the refusals are the interesting half:
 *
 * - **Minted: `NodeApproved`.** The backfeed approval bumps a node by `0.1`, not by R3's `0.05`, and
 *   is NOT gated on a new contributor. A different constant with a different gate is a different
 *   rule, and carrying both in `NodeCorroborated` would be the second rule inside one kind that S5
 *   forbids.
 * - **Minted: `NodeDescriptionSynthesized`.** `routes/synthesize/description.ts` REPLACES the
 *   description whatever its length and holds no confidence, so it must not compete by length as
 *   R4's candidate does.
 * - **Minted: `NodeClassificationRecorded` / `EdgeClassificationRecorded`.** The catalog decision is
 *   its own axis (its columns are disjoint from the verdict's), and the edge's column set is the
 *   node's PLUS `compatibility`, which is why they are two kinds rather than one carrying a subject
 *   kind: `DocumentAttached` can be shared because it is one fact about either subject, and a
 *   classification payload is a column set.
 * - **REFUSED: `EdgeApproved`.** The backfeed edge arm's merge is `greatest(confidence)` plus
 *   "the description follows a strictly higher confidence" — R1 and R2, character for character. So
 *   `EdgeCorroborated` states it, with `documentId: null` and the review markers, and a synonym is
 *   not minted. The asymmetry with `NodeApproved` is the rule working, not an oversight.
 * - **REFUSED: `NodeForgotten` / `EdgeForgotten`.** `core/source-forget.ts` closes a subject's
 *   VALIDITY, which is exactly what `NodeRetired` / `EdgeRetired` state, and
 *   `db/migration_kg_retirement.sql` says there is no `retired_reason` column because the cause is
 *   the retraction's own record. A separate kind would restate the same fact.
 * - **REFUSED: `EdgeTypeClassified` / `EdgeTypeRejected`.** No writer in this package states an edge
 *   verdict outside `core/document-consolidation.ts`, and that one carries the edge's class on
 *   `EdgeDeclared` / `EdgeCorroborated` (the header's point 2 below). Minting a verdict kind with no
 *   producer would be the synonym S20d forbids.
 *
 * `DocumentDetached` is a fifth minted kind, and S21 is its reason rather than S20d's inventory: a
 * document leaving a Stack is a FACT ("deleting a document is a FACT, never an erasure"), so the
 * log has to state it. S20d's reuse test was applied to it and fails the other way round —
 * `DocumentAttached` states that a document IS a source, which is the opposite fact, and
 * `NodeRetired` / `EdgeRetired` close the SUBJECT's validity, not one attribution's. No existing
 * kind can state "this document, and not this node, stopped being a source".
 *
 * `extractedByModel` is the seventh addition and the first that is not a kind: S25 added a FIELD to
 * the two declaration payloads rather than minting an event, because the fact it carries is the birth
 * of a row the declaration already states — the precedent is `identity_key`, which is a chosen column
 * AND the identity its `NodeDeclared` states.
 *
 * `id` is the eighth, and it is the SAME shape a third time (S26): the command layer MINTS the row's
 * id, binds it into the row and names it on the birth event, so one derivation feeds both sides. It
 * is the reversal of this file's oldest exclusion, and the reason is worth stating where the field
 * lives: B2 kept the id out of the log because the fold had nothing that could state it, and a
 * projection that does not reproduce the id changes every foreign key and every external consumer's
 * uuid on each rebuild. An id the log never names is an id no rebuild reproduces, so the boundary
 * that forbade it was protecting the diff at the expense of the store (see B2's revision, S26).
 *
 * The field is OPTIONAL, and absence stays ABSENT, for `extractedByModel`'s reason (S25c): events
 * written before S26 carry no id and their value is not recoverable. Unlike the model, absence here
 * is not merely reported — a rebuild REFUSES an edge whose endpoint declaration states none
 * (`declared-ids.ts`), because a NULL foreign key is a row nobody can join, not a hole in a report.
 *
 * `ResolutionRecorded` is the seventeenth kind and the resolution half's own mint (T2, S2): S20d's
 * reuse test fails because `EdgeRetired` states that a claim was FALSE, while a resolution states a
 * DECISION about a pair with its reason, its time and its actor. Its reason and caller-supplied actor
 * live in the log only — no live column stores a free-text note (`column-policy.ts`).
 *
 * `EdgeSuperseded` is the eighteenth kind (T8, S11): Q5 keeps the two acts apart, so `EdgeRetired`
 * states that a claim was FALSE while `EdgeSuperseded` states that it was TRUE and is REPLACED by an
 * opaque reference. The reference reaches the projected mark (`superseded_by`), while the reason and
 * the caller-supplied actor stay in the log only — the why is never a live column.
 *
 * `DocumentSuperseded` is the nineteenth kind (T10, S12): the same act one grain up. The owner's
 * scenario is a document — re-ingesting a corrected version leaves the original live — and S12
 * names the row, while S11's kind names an edge, so S20d's reuse test fails and the kind is minted.
 * The mark it states is `stack_documents.superseded_at`/`superseded_by`, written by the command that
 * appends this event in the same transaction, and its reason and caller-supplied actor stay in the
 * log only, exactly as the edge kind's do.
 *
 * `DocumentForgotten` is the sixth, and S23 is its reason: the vocabulary was extended a SECOND
 * time because a compared column had no event that rebuilds it. `stack_documents.forgotten_at` is
 * that column, and S20d's reuse test fails in both directions again, measured rather than argued:
 * `DocumentDetached` states that ONE attribution closed while the document may still be in the
 * Stack (and it fires without a document mark at all in the reachable half-call), while
 * `DocumentAttached` is the opposite fact. A forget that supported NOTHING is the case that settles
 * it: it closes no attribution, so a per-attribution kind has nothing to state at the moment the
 * document's own fact becomes true.
 *
 * ## Why a declaration can name NO document
 *
 * An approved proposal declares a node or an edge and writes `verified = true` with no source
 * document: the reviewer is the provenance, not a file. `documentId: null` states that, and it is
 * why the field is nullable rather than why a second declaration kind exists. Attribution is
 * therefore the one thing a `null` document changes — the fold adds no member to `documents` — and
 * the review markers travel in `provenance`, which the document path leaves absent because it names
 * none of those columns and its rows take the column defaults.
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
import type {
  ClassificationState,
  CompatibilityState,
  SupportState,
} from "../../schema-open-classification.js";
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

/**
 * The provenance columns a writer stated EXPLICITLY, for the paths whose row is not a document's.
 *
 * Three columns no extraction statement names (`verified`, `source_kind`, `pipeline`), which is why
 * a document's row carries their defaults. An absent `provenance` on a payload means "this writer
 * stated none", not "these are the values": a rebuild writes the column defaults for an absent
 * fact and these three values for a stated one.
 */
export interface KgProvenance {
  readonly verified: boolean;
  readonly sourceKind: string;
  readonly pipeline: string;
}

/**
 * The two facts a BIRTH event states and no later event moves: the row's id (S26) and its model (S25).
 *
 * One value rather than two parameters because the two travel together for the same reason: both are
 * bound by the INSERT, both are stated by the declaration, and a second event that carried either one
 * would be an upsert S14 forbids. A write pass builds this ONCE per row — `id` is the value the
 * command layer minted (or the stored one when the row already existed) and `extractedByModel` is the
 * model the INSERT would bind — so the row and the log cannot disagree by construction.
 */
export interface DeclarationFacts {
  /** The id the row carries, minted by the command layer when the row is new. */
  readonly id: string;
  /** The extraction model the INSERT bound; `null` when it bound none. */
  readonly extractedByModel: string | null;
  /**
   * The `classification_state` the INSERT bound, when the declaring writer bound one.
   *
   * BIRTH-ONLY and OPTIONAL, for the two reasons `extractedByModel` is: the column is written on the
   * INSERT and no later statement moves it (a catalog decision replaces the whole family through
   * `NodeClassificationRecorded`), and a log written before the field exists states nothing. Absence
   * stays ABSENT and rebuilds as NULL — which is the other writer's value: the document path binds
   * `'pending'` for a row nobody has decided yet, an approved proposal binds nothing.
   */
  readonly classificationState?: ClassificationState;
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
  /**
   * The id of the row this declaration created, minted by the command layer (S26).
   *
   * BIRTH-ONLY, exactly as `extractedByModel` is: the INSERT binds this value and no later event
   * carries one, so a corroboration, an approval, a synthesis or a catalog decision must not move it.
   * It is stated instead of read back after the fact — the write path already decided it, and reading
   * it back is the coupling to the table's own statement that made the id unreproducible.
   */
  readonly id?: string;
  readonly name: string;
  readonly type: string;
  /** `null` is the NULL column; `""` is a document that stated no description. */
  readonly description: string | null;
  /** The confidence this source stated. */
  readonly confidence: number;
  readonly properties: Readonly<Record<string, JsonValue>>;
  /**
   * The document that stated the declaration, so attribution is rebuildable — or `null` when an
   * approved proposal declared it and no document did.
   */
  readonly documentId: string | null;
  readonly class: KgClass;
  /** The review markers, when the declaring writer named those columns instead of defaulting them. */
  readonly provenance?: KgProvenance;
  /**
   * The model the DECLARING write asked for, and only that write (S25).
   *
   * BIRTH-ONLY, because `extracted_by_model` is bound on the INSERT and never on the UPDATE
   * (`document-consolidation.ts` reproduces the Python update statement, which does not touch it), so
   * a corroboration, an approval, a synthesis or a catalog decision must not move it. The field is
   * OPTIONAL and absence means ABSENT: events written before S25 carry no model, and their value is
   * not recoverable — an upcast that filled it from the current configuration would reintroduce the
   * environment dependency the field exists to remove.
   */
  readonly extractedByModel?: string | null;
  /**
   * The `classification_state` this INSERT bound, when the declaring writer bound one (see
   * {@link DeclarationFacts.classificationState}).
   *
   * Stateable because a rebuild cannot guess it: the extraction path binds `'pending'` on every row it
   * creates, the backfeed path binds nothing, and `NULL` (never decided) is not the same fact as
   * `'pending'` (waiting for a decision) — `routes/reclassify/select.ts` and
   * `routes/synthesize/description.ts` branch on exactly that difference.
   */
  readonly classificationState?: ClassificationState;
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
  /** The document that corroborated it. A reviewed proposal states `NodeApproved`, not this. */
  readonly documentId: string;
}

/**
 * `NodeApproved` — a reviewed proposal absorbed into an existing node.
 *
 * Carries the INCOMING confidence (recorded, like `NodeCorroborated`'s) and the description CANDIDATE;
 * the fold applies the approval rule, which is `min(1.0, stored + 0.1)` on EVERY approval rather than
 * R3's gated `+0.05`.
 */
export interface NodeApprovedPayload {
  readonly eventType: "NodeApproved";
  readonly identityKey: string;
  readonly confidence: number;
  readonly description: string | null;
  /** Required here: the review markers are the fact this event exists to state. */
  readonly provenance: KgProvenance;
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

/**
 * `NodeRetired` — the node's validity closed. The projection keeps the node, and marks it.
 *
 * The ground rides the payload exactly as {@link EdgeRetiredPayload}'s does, and it is OPTIONAL for
 * the same reason: `NodeRetired` records written before the fields existed carry no ground, and
 * absence stays ABSENT — the fold never invents one. The builder `nodeRetirement` requires the
 * ground, so every new retirement states it; the projection has no reason column, so both fields
 * are log-only (`ontology_entities` carries `retired_at` and nothing else).
 */
export interface NodeRetiredPayload {
  readonly eventType: "NodeRetired";
  readonly identityKey: string;
  /** The REASON, free text, log only: the why is never a live column. */
  readonly reason?: string;
  /**
   * The ACTOR as the caller supplied it — PROVIDED, NOT VERIFIED (Q1); see
   * {@link EdgeRetiredPayload.actor}. Absent in a record written before the field existed.
   */
  readonly actor?: string;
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
  /** The declaring document, or `null` when an approved proposal declared the slot. */
  readonly documentId: string | null;
  readonly class: KgClass;
  readonly provenance?: KgProvenance;
  /** The model the DECLARING write asked for (S25); birth-only, and absent when the log predates it. */
  readonly extractedByModel?: string | null;
  /** The id of the row this declaration created (S26); birth-only, absent in a log written before it. */
  readonly id?: string;
  /** The `classification_state` this INSERT bound; birth-only, see {@link NodeDeclaredPayload}. */
  readonly classificationState?: ClassificationState;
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
  /** The asserting document, or `null` when a reviewed proposal asserted it (the approved arm). */
  readonly documentId: string | null;
  /** The class this assertion carries; see the header for why the edge side has no verdict event. */
  readonly class: KgClass;
  readonly provenance?: KgProvenance;
}

/**
 * `EdgeRetired` — the edge's validity closed, its row kept.
 *
 * The ground rides the payload exactly as `EdgeSuperseded`'s does, and it is OPTIONAL on the type
 * for the reason `extractedByModel` is: `EdgeRetired` records written before the field existed
 * carry no ground, and absence stays ABSENT — the fold never invents one. The builder
 * `edgeRetirement` requires the ground, so every new retirement states it.
 */
export interface EdgeRetiredPayload extends EdgeClaim {
  readonly eventType: "EdgeRetired";
  /** The REASON, free text, log only: the why is never a live column. */
  readonly reason?: string;
  /**
   * The ACTOR as the caller supplied it — PROVIDED, NOT VERIFIED (Q1).
   *
   * LIMIT: this is not an authenticated identity; no transport carries one (`schema.sql:1108-1110`).
   * The log records who SAID they acted; it cannot prove it. Absent in a record written before the
   * field existed.
   */
  readonly actor?: string;
}

/**
 * `EdgeSuperseded` — the edge was TRUE and is REPLACED ("this supersedes that", S11, Q5).
 *
 * The second act Q5 keeps apart from retirement: an edge that was FALSE is retired, an edge that was
 * TRUE and has a replacement is superseded, and both are marks rather than deletes. The time is the
 * envelope's `occurredAt`; the payload carries no time field of its own.
 */
export interface EdgeSupersededPayload extends EdgeClaim {
  readonly eventType: "EdgeSuperseded";
  /**
   * The opaque reference naming what supersedes this edge — deliberately NOT a foreign key
   * (`db/schema.sql:768-769`).
   */
  readonly supersededBy: string;
  /** The REASON, free text, log only: the why is never a live column. */
  readonly reason: string;
  /**
   * The ACTOR as the caller supplied it — PROVIDED, NOT VERIFIED (Q1).
   *
   * LIMIT: this is not an authenticated identity; no transport carries one (`schema.sql:1108-1110`).
   * The log records who SAID they acted; it cannot prove it.
   */
  readonly actor: string;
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

/**
 * `DocumentDetached` — this document stopped being a source of this subject (S21, S21a).
 *
 * The opposite fact to {@link DocumentAttachedPayload}, and about the same subject, which is why it
 * names one rather than being an eviction of everything a document said: a document can leave a
 * Stack, and a Stack can still hold the node it helped declare, from other sources.
 *
 * The projection CLOSES the attribution — the row in `entity_source_documents` /
 * `relationship_source_documents` keeps its `contributed_at` and gains `detached_at` — so a read
 * that serves attribution stops presenting it while the row stays replayable. Nothing here erases
 * anything, and a document that becomes a source again states `DocumentAttached` again (which is
 * what re-opens a closed attribution, exactly as a re-stated subject re-opens a retired node).
 */
export interface DocumentDetachedPayload {
  readonly eventType: "DocumentDetached";
  readonly subject: AttachmentSubject;
  readonly documentId: string;
}

/**
 * `DocumentForgotten` — this document's own validity closed: it left the Stack (S23).
 *
 * The fact `stack_documents.forgotten_at` marks, at the grain the column lives at — ONE per
 * document — and never inferred from the attributions a forget closes. It is stated by the same
 * writer, in the same transaction, that marks the row, because a mark and its fact that could move
 * apart are exactly the gap this kind closes: the boundary compared the document's mark against the
 * projection's attribution closure, and that equality held only while two different statements moved
 * the two marks together.
 *
 * A document that is a source again states `DocumentAttached` for its subjects, which re-opens this
 * mark exactly as it re-opens the attribution (S21e's revival, one grain up): the row's own
 * `forgotten_at` is cleared by the statement that re-registers the content, and the fold reads the
 * same rule.
 */
export interface DocumentForgottenPayload {
  readonly eventType: "DocumentForgotten";
  /** The `stack_documents` row that left, by id. Its content hash is the table's key, not the fact's. */
  readonly documentId: string;
}

/**
 * `DocumentSuperseded` — this document row was REPLACED (S12, T10).
 *
 * The document axis of the supersession act S11 gave a claim: the same act one grain up, minted
 * because `EdgeSuperseded` names an edge and S12 names a `stack_documents` row. The mark is a mark
 * and never a delete — the row stays, `superseded_at` is the envelope's `occurredAt` and
 * `superseded_by` is the reference this payload states, one-way (a document already marked is
 * ignored by the fold). The time is the envelope's `occurredAt`; the payload carries no time field
 * of its own.
 */
export interface DocumentSupersededPayload {
  readonly eventType: "DocumentSuperseded";
  /** The `stack_documents` row that was replaced, by id. */
  readonly documentId: string;
  /**
   * The opaque reference naming what supersedes this document — deliberately NOT a foreign key
   * (`db/schema.sql:768-769`).
   */
  readonly supersededBy: string;
  /** The REASON, free text, log only: the why is never a live column. */
  readonly reason: string;
  /**
   * The ACTOR as the caller supplied it — PROVIDED, NOT VERIFIED (Q1).
   *
   * LIMIT: this is not an authenticated identity; no transport carries one (`schema.sql:1108-1110`).
   * The log records who SAID they acted; it cannot prove it.
   */
  readonly actor: string;
}

/**
 * `NodeDescriptionSynthesized` — a compiled description REPLACED the stored one.
 *
 * Not a contribution and not a candidate: `routes/synthesize/description.ts` writes
 * `set description = $1, updated_at = now()` with no confidence, no document and no length
 * comparison, so the fold replaces the column whatever it held and however long the new text is.
 */
export interface NodeDescriptionSynthesizedPayload {
  readonly eventType: "NodeDescriptionSynthesized";
  readonly identityKey: string;
  /** The text the model compiled. `""` is the writer's own empty result, and it replaces too. */
  readonly description: string;
}

/** The classifier's readout for one row: `jev_*`, which no confidence column carries. */
export interface KgClassificationReadout {
  readonly choice: string | null;
  readonly confidence: number | null;
  readonly topProbability: number | null;
  readonly model: string | null;
}

/**
 * One catalog decision, as the two `apply*Decision` statements write it.
 *
 * Disjoint from {@link KgClass} on purpose: `classification_state` is NOT `ontology_verdict`, and
 * the two axes are allowed to disagree (a rejected type can still be a classified row).
 */
export interface KgClassification {
  readonly state: ClassificationState;
  /** Set only while the state is `classified`, which is the table's own CHECK. */
  readonly canonicalType: string | null;
  readonly supportState: SupportState | null;
  readonly readout: KgClassificationReadout;
  readonly catalogVersion: string | null;
  readonly classifierVersion: string | null;
}

/** An EDGE's catalog decision: the node's columns plus the endpoint-compatibility verdict. */
export interface KgEdgeClassification extends KgClassification {
  readonly compatibility: CompatibilityState | null;
}

/** `NodeClassificationRecorded` — the catalog decided about a node, after the fact. */
export interface NodeClassificationRecordedPayload {
  readonly eventType: "NodeClassificationRecorded";
  readonly identityKey: string;
  readonly classification: KgClassification;
}

/** `EdgeClassificationRecorded` — the same decision about one edge slot. */
export interface EdgeClassificationRecordedPayload extends EdgeClaim {
  readonly eventType: "EdgeClassificationRecorded";
  readonly classification: KgEdgeClassification;
}

/**
 * The closed block-answer vocabulary the resolution decision uses, value for value.
 *
 * The authority is `BLOCK_RESOLUTIONS` (`core/lint/contradiction-quarantine-store.ts`): Q4 makes the
 * resolution event the block answer itself — one act, one record — so no second decision vocabulary
 * is minted. `resolution-event.test.ts` pins the two to the same values.
 */
export type ResolutionDecision = "justified" | "rejected";

/** One side of the resolved pair: a stored row of either graph table, as the finding listed it. */
export interface ResolutionSide {
  /** The table the row lives in (`kg_contradiction_affected_rows.row_kind`). */
  readonly rowKind: "entity" | "relationship";
  /** The stored row id (`kg_contradiction_affected_rows.row_id`). */
  readonly rowId: string;
}

/**
 * The PAIR: one side or two, and never three (S2, S5).
 *
 * A production HIGH finding names ONE stored row (a node's entity row) or TWO distinct relationship
 * rows (an edge pair whose two elements folded to one row when identical). An exactly-two rule
 * would leave every entity block unanswerable, which is the deadlock S5 forbids; a zero-side any
 * block would answer a pair the finding never named.
 */
export type ResolutionSides =
  | readonly [ResolutionSide]
  | readonly [ResolutionSide, ResolutionSide];

/**
 * `ResolutionRecorded` — this pair was resolved this way, for this reason, at this moment, by this
 * actor (S2, Q3).
 *
 * Minted because no existing kind states this fact (S20d): `EdgeRetired` states that a claim was
 * FALSE, while a resolution is a DECISION about a pair, with its reason, its time and its actor. The
 * decision is the block answer itself (Q4), the time is the envelope's `occurredAt` (no time field
 * here), and the actor is PROVIDED, NOT VERIFIED — a caller-supplied label, not an authenticated
 * identity (Q1; no transport carries one). The reason and the actor stay in the log only: no live
 * column stores a free-text note (`column-policy.ts`).
 */
export interface ResolutionRecordedPayload {
  readonly eventType: "ResolutionRecorded";
  /** The finding that reported the pair (`kg_contradiction_findings.finding_id`). */
  readonly findingId: string;
  /** The PAIR, one or two sides (`kg_contradiction_affected_rows.row_kind`/`row_id`). */
  readonly sides: ResolutionSides;
  /** The decision (`"justified" | "rejected"`), the existing block-answer vocabulary. */
  readonly decision: ResolutionDecision;
  /** The REASON, free text, log only. */
  readonly reason: string;
  /**
   * The ACTOR as the caller supplied it — PROVIDED, NOT VERIFIED (Q1).
   *
   * LIMIT: this is not an authenticated identity; no transport carries one (`schema.sql:1108-1110`).
   * The log records who SAID they acted; it cannot prove it.
   */
  readonly actor: string;
}

/** Every event body this graph writes. Closed: an unknown type is upcast, never folded. */
export type KgEventPayload =
  | NodeDeclaredPayload
  | NodeCorroboratedPayload
  | NodeApprovedPayload
  | NodeRenamedPayload
  | NodeTypeClassifiedPayload
  | NodeTypeRejectedPayload
  | NodeRetiredPayload
  | NodeDescriptionSynthesizedPayload
  | NodeClassificationRecordedPayload
  | EdgeDeclaredPayload
  | EdgeCorroboratedPayload
  | EdgeRetiredPayload
  | EdgeSupersededPayload
  | EdgeClassificationRecordedPayload
  | DocumentAttachedPayload
  | DocumentDetachedPayload
  | DocumentForgottenPayload
  | DocumentSupersededPayload
  | ResolutionRecordedPayload;

/**
 * One event type's name, as the payload union spells it.
 *
 * Derived, never listed: a constant list would be a second definition of the vocabulary, and the
 * inventory's completeness check would then be a check of that list instead of this union.
 */
export type KgEventType = KgEventPayload["eventType"];
