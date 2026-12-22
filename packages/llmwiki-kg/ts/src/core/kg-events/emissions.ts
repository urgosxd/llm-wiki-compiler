/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/emissions.ts
 * @description The payloads the write path states: one pure function per fact, taking the values the
 * consolidation statement bound and nothing else.
 *
 * ## Why this module is pure, and why it lives beside the vocabulary
 *
 * An emission is a READING of what a write decided, so it must not be free to decide anything: the
 * merge rules are `merges.ts`, applied by the fold, and the class is the value the statement bound.
 * Keeping the builders free of a database handle and of the write path's types is what makes that
 * checkable — the parity suite can only observe that the payload says what the row says, never that
 * it agrees with a decision taken here.
 *
 * ## The two readings that look like detail and are not
 *
 * 1. **An ABSENT classification is `accepted`, not "unknown".** Every statement in
 *    `document-consolidation.ts` binds `ontologyVerdict ?? "accepted"`, so all three class columns
 *    move on EVERY write. A writer that classifies nothing therefore states an acceptance, and a
 *    stored refusal it touches is upgraded by `ACCEPTED_WINS_SET` exactly as a stated acceptance
 *    would upgrade it (R5). If absence meant "no class" here, the log and the table would disagree
 *    the first time a non-classifying caller followed a refusing one — with no error anywhere, only
 *    a different class.
 * 2. **A refusal with no reason states no verdict event.** `ontology_rejection_reason_requires_rejected`
 *    refuses such a row, so the INSERT or UPDATE aborts and nothing lands: emitting a verdict for it
 *    would record a fact the transaction then rolls back. The projection write is left to refuse it,
 *    which is the fail-closed behaviour S8 asks for.
 *
 * ## The consolidation path states no rename and no supersession
 *
 * No `NodeRenamed`, no `NodeRetired`, no `EdgeRetired`, no `EdgeSuperseded`, no
 * `DocumentSuperseded`: the CONSOLIDATION write path never renames, retires or supersedes. The
 * decision path now does — `edgeRetirement` builds the `EdgeRetired` payload the source-forget path
 * and the override path state, `edgeSupersession` builds the `EdgeSuperseded` payload, and
 * `documentSupersession` builds the `DocumentSuperseded` payload — because a mark nobody states is a
 * projection change no replay can see.
 */
import { claimForceOf } from "../claim-force.js";
import type { RejectionReason } from "../ontology.js";
import type { OntologyVerdict } from "../../schema.js";
import { ACCEPTED_CLASS } from "./vocabulary.js";
import type {
  DeclarationFacts,
  DocumentAttachedPayload,
  DocumentSupersededPayload,
  EdgeClaim,
  EdgeCorroboratedPayload,
  EdgeDeclaredPayload,
  EdgeRetiredPayload,
  EdgeSupersededPayload,
  JsonValue,
  KgClass,
  NodeCorroboratedPayload,
  NodeDeclaredPayload,
  NodeRetiredPayload,
  NodeTypeClassifiedPayload,
  NodeTypeRejectedPayload,
  ResolutionDecision,
  ResolutionRecordedPayload,
  ResolutionSide,
  ResolutionSides,
} from "./vocabulary.js";

/** The class columns one assertion states, as the classifying caller supplied them. */
export interface AssertedClassFacts {
  readonly ontologyVerdict?: OntologyVerdict;
  readonly ontologyRejectionReason?: RejectionReason;
  readonly ontologyOffendingType?: string;
}

/** One asserted node, on the columns the INSERT binds plus its class. */
export interface AssertedNodeFacts extends AssertedClassFacts {
  readonly name: string;
  readonly type: string;
  /** `null` is the NULL column; `""` is a document that stated no description. */
  readonly description: string | null;
  readonly confidence: number;
}

/** One asserted edge, on the columns the upsert binds plus its class. */
export interface AssertedEdgeFacts extends AssertedClassFacts {
  readonly type: string;
  /** The verb as the document wrote it; absent means the folded label is all that is known. */
  readonly predicate?: string;
  readonly description: string | null;
  readonly confidence: number;
}

/** The properties the consolidation INSERT never binds, so the row carries `{}`. */
const NO_PROPERTIES: Readonly<Record<string, JsonValue>> = {};

/**
 * The class an assertion carries, as the row stores it.
 *
 * @param asserted - The class the caller supplied, if it supplied one.
 * @returns The three columns the statement writes.
 */
export function decidedClass(asserted: AssertedClassFacts): KgClass {
  if (asserted.ontologyVerdict !== "rejected") return ACCEPTED_CLASS;
  return {
    verdict: "rejected",
    reason: asserted.ontologyRejectionReason ?? null,
    offending: asserted.ontologyOffendingType ?? null,
  };
}

/**
 * `NodeDeclared` for one INSERT.
 *
 * `facts` carries the two values the INSERT bound and no later statement moves: the row's id, which
 * the command layer minted (S26), and the extraction model (S25). Both are passed in rather than
 * derived here: the write path mints the id once and binds the same string into the row and into this
 * event, exactly as `declaredIdentityKey` is both the column and the identity the event states. Two
 * derivations would let the row and the log start disagreeing the day an injected backend changes
 * between them.
 *
 * @param asserted - The node the document asserted.
 * @param identityKey - The key the row is fixed at (S4), stated and never recalculated.
 * @param documentId - The document that stated it.
 * @param facts - The row's id and the model the INSERT bound.
 * @returns The declaration.
 */
export function nodeDeclaration(
  asserted: AssertedNodeFacts,
  identityKey: string,
  documentId: string,
  facts: DeclarationFacts,
): NodeDeclaredPayload {
  return {
    eventType: "NodeDeclared",
    identityKey,
    id: facts.id,
    name: asserted.name,
    type: asserted.type,
    description: asserted.description,
    confidence: asserted.confidence,
    properties: NO_PROPERTIES,
    documentId,
    class: decidedClass(asserted),
    extractedByModel: facts.extractedByModel,
    // ONE derivation, stated only when the declaring writer bound one (see `DeclarationFacts`).
    ...(facts.classificationState === undefined
      ? {}
      : { classificationState: facts.classificationState }),
  };
}

/**
 * `NodeCorroborated` for one NEW contribution to an existing node.
 *
 * @param asserted - The node the corroborating document asserted.
 * @param identityKey - The identity the contribution belongs to.
 * @param documentId - The document that stated it.
 * @returns The corroboration, carrying the INCOMING confidence and the description candidate.
 */
export function nodeCorroboration(
  asserted: AssertedNodeFacts,
  identityKey: string,
  documentId: string,
): NodeCorroboratedPayload {
  return {
    eventType: "NodeCorroborated",
    identityKey,
    confidence: asserted.confidence,
    description: asserted.description,
    documentId,
  };
}

/**
 * The verdict event one node write states, or `undefined` when the row can never land.
 *
 * @param asserted - The node, with the class its caller decided.
 * @param identityKey - The node's domain identity.
 * @returns The admission, the refusal, or `undefined` for a refusal that states no reason.
 */
export function nodeVerdict(
  asserted: AssertedNodeFacts,
  identityKey: string,
): NodeTypeClassifiedPayload | NodeTypeRejectedPayload | undefined {
  if (asserted.ontologyVerdict !== "rejected") {
    return { eventType: "NodeTypeClassified", identityKey, type: asserted.type };
  }
  const reason = asserted.ontologyRejectionReason;
  if (reason === undefined) return undefined;
  return { eventType: "NodeTypeRejected", identityKey, type: asserted.type, reason };
}

/**
 * `EdgeDeclared` for one edge slot that was free.
 *
 * @param asserted - The edge the document asserted.
 * @param claim - The five components that identify the edge, in DOMAIN identity keys.
 * @param identityKey - The predicate-derived key the row stores.
 * @param documentId - The document that stated it.
 * @param facts - The row's id and the model the INSERT bound, passed in for the reason
 *   `nodeDeclaration` gives.
 * @returns The declaration, with the class the INSERT bound.
 */
export function edgeDeclaration(
  asserted: AssertedEdgeFacts,
  claim: EdgeClaim,
  identityKey: string,
  /** The document that stated it, or `null` for a caller that holds none (a repair, a backfill). */
  documentId: string | null,
  facts: DeclarationFacts,
): EdgeDeclaredPayload {
  return {
    eventType: "EdgeDeclared",
    ...claim,
    id: facts.id,
    predicate: asserted.predicate ?? asserted.type,
    identityKey,
    description: asserted.description,
    confidence: asserted.confidence,
    documentId,
    class: decidedClass(asserted),
    extractedByModel: facts.extractedByModel,
    // ONE derivation, stated only when the declaring writer bound one (see `DeclarationFacts`).
    ...(facts.classificationState === undefined
      ? {}
      : { classificationState: facts.classificationState }),
  };
}

/**
 * `EdgeCorroborated` for an assertion that landed on an already-declared slot.
 *
 * No predicate and no identity key: R6 is that the FIRST predicate survives a collision, so this
 * payload has no field in which a later assertion could rewrite one.
 *
 * @param asserted - The edge the document asserted.
 * @param claim - The five components that identify the edge.
 * @param documentId - The document that stated it.
 * @returns The corroboration, with the class this assertion carries.
 */
export function edgeCorroboration(
  asserted: AssertedEdgeFacts,
  claim: EdgeClaim,
  documentId: string,
): EdgeCorroboratedPayload {
  return {
    eventType: "EdgeCorroborated",
    ...claim,
    confidence: asserted.confidence,
    description: asserted.description,
    documentId,
    class: decidedClass(asserted),
  };
}

/**
 * One required part of the edge identity, refusing a blank or absent value by name.
 *
 * @param value - The part the caller stated.
 * @param part - Its name, as the refusal spells it.
 * @param eventType - The event whose rule names the refusal.
 * @returns The non-blank value.
 * @throws {Error} Naming the missing part.
 */
function requireClaimPart(
  value: string | null | undefined,
  part: string,
  eventType: "EdgeRetired" | "EdgeSuperseded",
): string {
  if (value === null || value === undefined || isBlank(value)) {
    throw new Error(`${eventType} requires a ${part}`);
  }
  return value;
}

/** What grounds one retirement: the reason it was reached and the caller-supplied actor. */
export interface RetirementGround {
  readonly reason: string;
  readonly actor: string;
}

/**
 * The ground an EDGE retirement states — the same two fields a node retirement carries.
 *
 * Kept as its own name because it was the type `edgeRetirement` was published with; the shape is one
 * and {@link nodeRetirement} takes it too, so a caller states the ground once and either kind accepts
 * it.
 */
export type EdgeRetirementGround = RetirementGround;

/**
 * `NodeRetired` for one live node, with the ground the act states.
 *
 * The node half of {@link edgeRetirement}: the same two log-only fields, the same refusals, and no
 * clock here — the instant rides the envelope's `occurredAt`. `ontology_entities` has no reason
 * column, so `reason` and `actor` are stored VERBATIM in the log and projected nowhere.
 *
 * @param identityKey - The node's domain identity.
 * @param ground - The reason the retirement was reached and the caller-supplied actor.
 * @returns The retirement event body.
 * @throws {Error} Naming the missing part when `identityKey`, `reason` or `actor` is blank or absent.
 */
export function nodeRetirement(
  identityKey: string,
  ground: RetirementGround,
): NodeRetiredPayload {
  if (isBlank(identityKey)) throw new Error("NodeRetired requires an identityKey");
  const reason = requireGroundPart(ground.reason, "reason", "NodeRetired");
  const actor = requireGroundPart(ground.actor, "actor", "NodeRetired", "an");
  return { eventType: "NodeRetired", identityKey, reason, actor };
}

/**
 * `EdgeRetired` for one live edge slot.
 *
 * Pure: no database handle and no clock live here; the instant rides the envelope's `occurredAt`.
 * The claim is the five-part identity the live row carries, and its force is admitted through
 * `claimForceOf` so a half-stated or unadmitted force is refused while an absent force is legal.
 * `reason` and `actor` are stored VERBATIM — the why lives in the log only, and the actor is
 * caller-supplied and PROVIDED, NOT VERIFIED (Q1).
 *
 * @param claim - The five components that identify the edge.
 * @param ground - The reason the retirement was reached and the caller-supplied actor.
 * @returns The retirement event body.
 * @throws {Error} Naming the missing part when `from`, `to`, `type`, `reason` or `actor` is blank
 *   or absent.
 * @throws {UnadmittedForceError} When the force has one half stated or a value outside the vocabulary.
 */
export function edgeRetirement(
  claim: EdgeClaim,
  ground: EdgeRetirementGround,
): EdgeRetiredPayload {
  const from = requireClaimPart(claim.from, "from", "EdgeRetired");
  const to = requireClaimPart(claim.to, "to", "EdgeRetired");
  const type = requireClaimPart(claim.type, "type", "EdgeRetired");
  claimForceOf(claim.polarity, claim.modality);
  const reason = requireGroundPart(ground.reason, "reason", "EdgeRetired");
  const actor = requireGroundPart(ground.actor, "actor", "EdgeRetired", "an");
  return {
    eventType: "EdgeRetired",
    from,
    to,
    type,
    polarity: claim.polarity,
    modality: claim.modality,
    reason,
    actor,
  };
}

/** What supersedes one edge: the opaque reference, the reason and the caller-supplied actor. */
export interface EdgeSupersessionGround {
  readonly supersededBy: string;
  readonly reason: string;
  readonly actor: string;
}

/**
 * One required supersession part, refusing a blank or absent value by name.
 *
 * @param value - The part the caller stated.
 * @param part - Its name, as the refusal spells it.
 * @param eventType - The event whose rule names the refusal.
 * @param article - The indefinite article the refusal spells before the part.
 * @returns The stated value, verbatim (no trimming).
 * @throws {Error} Naming the missing part.
 */
function requireGroundPart(
  value: string | null | undefined,
  part: string,
  eventType: "EdgeRetired" | "EdgeSuperseded" | "DocumentSuperseded" | "NodeRetired",
  article: "a" | "an" = "a",
): string {
  if (value === null || value === undefined || isBlank(value)) {
    throw new Error(`${eventType} requires ${article} ${part}`);
  }
  return value;
}

/**
 * `EdgeSuperseded` for one live edge slot (S11, Q5).
 *
 * Pure: no database handle and no clock live here; the instant rides the envelope's `occurredAt`. The
 * claim is the five-part identity the live row carries and its force is admitted through
 * `claimForceOf`, exactly as `edgeRetirement` states it. `reason` and `actor` are stored VERBATIM —
 * the actor is caller-supplied and PROVIDED, NOT VERIFIED (Q1).
 *
 * @param claim - The five components that identify the edge.
 * @param ground - The opaque reference naming the replacement, the reason and the actor.
 * @returns The supersession event body.
 * @throws {Error} Naming the missing part when `from`, `to`, `type`, `supersededBy`, `reason` or
 *   `actor` is blank or absent.
 * @throws {UnadmittedForceError} When the force has one half stated or a value outside the vocabulary.
 */
export function edgeSupersession(
  claim: EdgeClaim,
  ground: EdgeSupersessionGround,
): EdgeSupersededPayload {
  const from = requireClaimPart(claim.from, "from", "EdgeSuperseded");
  const to = requireClaimPart(claim.to, "to", "EdgeSuperseded");
  const type = requireClaimPart(claim.type, "type", "EdgeSuperseded");
  claimForceOf(claim.polarity, claim.modality);
  const supersededBy = requireGroundPart(ground.supersededBy, "supersededBy", "EdgeSuperseded");
  const reason = requireGroundPart(ground.reason, "reason", "EdgeSuperseded");
  const actor = requireGroundPart(ground.actor, "actor", "EdgeSuperseded", "an");
  return {
    eventType: "EdgeSuperseded",
    from,
    to,
    type,
    polarity: claim.polarity,
    modality: claim.modality,
    supersededBy,
    reason,
    actor,
  };
}

/** The parts a document supersession states; the time rides the envelope's `occurredAt`. */
export interface DocumentSupersessionInput {
  readonly documentId: string;
  readonly supersededBy: string;
  readonly reason: string;
  readonly actor: string;
}

/**
 * `DocumentSuperseded` for one live document row (S12, T10).
 *
 * Pure: no database handle and no clock live here; the instant rides the envelope's `occurredAt`, and
 * the command that appends the fact writes the row's mark from that same instant. `reason` and
 * `actor` are stored VERBATIM — the actor is caller-supplied and PROVIDED, NOT VERIFIED (Q1), and
 * the why is never a live column.
 *
 * @param input - The document, the opaque reference naming its replacement, the reason and the actor.
 * @returns The supersession event body.
 * @throws {Error} Naming the missing part when `documentId`, `supersededBy`, `reason` or `actor` is
 *   blank or absent.
 */
export function documentSupersession(input: DocumentSupersessionInput): DocumentSupersededPayload {
  const documentId = requireGroundPart(input.documentId, "documentId", "DocumentSuperseded");
  const supersededBy = requireGroundPart(input.supersededBy, "supersededBy", "DocumentSuperseded");
  const reason = requireGroundPart(input.reason, "reason", "DocumentSuperseded");
  const actor = requireGroundPart(input.actor, "actor", "DocumentSuperseded", "an");
  return {
    eventType: "DocumentSuperseded",
    documentId,
    supersededBy,
    reason,
    actor,
  };
}

/**
 * `DocumentAttached` for a node.
 *
 * @param identityKey - The node's domain identity.
 * @param documentId - The document that is a source of it.
 * @returns The attribution.
 */
export function nodeAttachment(identityKey: string, documentId: string): DocumentAttachedPayload {
  return { eventType: "DocumentAttached", subject: { kind: "node", identityKey }, documentId };
}

/**
 * `DocumentAttached` for an edge.
 *
 * @param claim - The five components that identify the edge.
 * @param documentId - The document that is a source of it.
 * @returns The attribution.
 */
export function edgeAttachment(claim: EdgeClaim, documentId: string): DocumentAttachedPayload {
  return { eventType: "DocumentAttached", subject: { kind: "edge", identity: claim }, documentId };
}

/** The parts a resolution states; the time rides the envelope's `occurredAt`, never this input. */
interface ResolutionRecordedInput {
  readonly findingId: string;
  readonly sides: readonly ResolutionSide[];
  readonly decision: ResolutionDecision;
  readonly reason: string;
  readonly actor: string;
}

/** Whether a required text field states nothing (empty or whitespace only). */
function isBlank(value: string): boolean {
  return value.trim() === "";
}

/** What they answer when the pair is neither one side nor two. */
const SIDES_ERROR = "ResolutionRecorded requires one or two sides";

/**
 * Validate the pair and copy it into the payload's immutable tuple.
 *
 * One side answers a finding that names a single stored row (a node's entity row); two answer an
 * edge pair. Zero and three-or-more are refused rather than padded or truncated, because a pair
 * nobody named is a pair nobody decided.
 *
 * @param sides - The sides the caller stated.
 * @returns The pair as a one- or two-side tuple.
 * @throws {Error} When the count is outside one or two, or a side names no row id.
 */
function pairOfSides(sides: readonly ResolutionSide[]): ResolutionSides {
  const [first, second] = sides;
  if (sides.length < 1 || sides.length > 2 || first === undefined) throw new Error(SIDES_ERROR);
  for (const side of sides) {
    if (isBlank(side.rowId)) {
      throw new Error("ResolutionRecorded requires a rowId on every side");
    }
  }
  return second === undefined ? [first] : [first, second];
}

/**
 * `ResolutionRecorded` for one decided pair (S2, Q3).
 *
 * Pure: no database handle and no clock live here. The four parts are validated, the time is the
 * envelope's `occurredAt` (the fact's own instant), and the actor is recorded as the caller supplied
 * it — PROVIDED, NOT VERIFIED. The sides are copied into the payload's tuple so a caller cannot
 * move a recorded pair after the fact.
 *
 * @param input - The pair, decision, reason and actor.
 * @returns The resolution event body.
 * @throws {Error} Naming the missing part when findingId, reason, actor or a side rowId is blank,
 *   or when the sides are not one or two.
 */
export function resolutionRecorded(input: ResolutionRecordedInput): ResolutionRecordedPayload {
  if (isBlank(input.findingId)) throw new Error("ResolutionRecorded requires a findingId");
  if (isBlank(input.reason)) throw new Error("ResolutionRecorded requires a reason");
  if (isBlank(input.actor)) throw new Error("ResolutionRecorded requires an actor");
  return {
    eventType: "ResolutionRecorded",
    findingId: input.findingId,
    sides: pairOfSides(input.sides),
    decision: input.decision,
    reason: input.reason,
    actor: input.actor,
  };
}
