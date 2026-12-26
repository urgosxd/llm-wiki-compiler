/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/questions.ts
 * @description The one request that asks Jev about a pair of claims: three
 * independent questions over one structured state (S3).
 *
 * ## Three questions, one state, one call
 *
 * S3 fixes the shape: `choice` over the classification, a second question for how
 * severe the disagreement would be, and `noul` for whether the state carries enough
 * context to decide at all. All three travel in ONE {@link JevDecisionRequest},
 * which is what "independent" costs and buys: independent because no answer is an
 * input to another question — nothing here reads the classification before asking
 * severity — and one state because the vendor asks every question about the same
 * observed context. A chain of calls would let the first answer colour the next
 * question, and "the model decided the flow" is exactly what S3 forbids.
 *
 * ## Severity is an ordered choice, not a number (L3)
 *
 * The wire has two documented primitives, `choice` and `noul`; there is no graded
 * numeric output, and `confidence` is a dispersion measure, not a score. So severity
 * is asked as a `choice` over {@link SEVERITY_BANDS}, declared in ascending order,
 * with one description per band. The band order IS the scale: index 0 is `none` and
 * the last index is `critical`, so a consumer compares two bands by index — the
 * policy escalates at or above a named band — without a second table that could
 * disagree with the criteria.
 *
 * ## The state is structured, and it is the point of this module
 *
 * The case S5 names — "may use Redis" against "does not require Redis" — is a pair a
 * naive similarity check calls a contradiction because the two statements read
 * alike. Rendering the statement alone would invite exactly that, so the state
 * carries `polarity`, `modality` and `context` as their own fields for BOTH claims,
 * plus the sorted evidence ids. The questions' option descriptions then tell the
 * reader what each field combination means, and the answer is grounded in the
 * structure rather than in the wording.
 *
 * ## Deterministic, and no digest (S11, L5)
 *
 * Rendering must not depend on the clock, on randomness, or on which claim the
 * caller happened to name first: the pair goes through the existing
 * {@link orderClaimPair}, keys are written in a fixed order, and absent optional
 * values render as `null` instead of disappearing, so `(A,B)` and `(B,A)` produce
 * the same bytes. Nothing here hashes anything — the repository's single pair key
 * is `cck:`, derived later from the ordered pair — so no second key can be minted.
 *
 * ## The state is data, never instruction
 *
 * Claim statements are document content. They travel inside the JSON, verbatim and
 * escaped by `JSON.stringify`, so a statement cannot forge structure, and the
 * shared untrusted-data notice travels as its own field: the task lives in the
 * questions, where the vendor expects it.
 */

import { UNTRUSTED_DATA_NOTICE } from "../evidence/prompt-data.js";
import type { JevChoiceQuestion, JevDecisionRequest, JevNoulQuestion } from "../jev/types.js";
import { orderClaimPair } from "./pair.js";
import type { SemanticClaim, SemanticClassification } from "./types.js";

/**
 * The question ids, which are also the keys of the answer map.
 *
 * A question's id is how its answer comes back, so these three strings are the
 * whole coupling between the request and the interpretation of the response.
 */
export const SEMANTIC_CONFLICT_QUESTION_IDS = Object.freeze({
  classification: "classification",
  severity: "severity",
  sufficiency: "sufficiency",
});

/**
 * The severity scale, ascending: index 0 is the least severe band (L3).
 *
 * The order is the contract. A consumer derives the numeric severity from a band's
 * index here, so reordering or appending a band in the middle renumbers the scale —
 * append instead.
 */
export const SEVERITY_BANDS = ["none", "low", "moderate", "severe", "critical"] as const;

/** One band of the ordered severity scale. */
export type SemanticSeverityBand = (typeof SEVERITY_BANDS)[number];

/**
 * What each severity band means: the severity question's own `criteria`, and the
 * only place a band's meaning is written down.
 *
 * Module-private on purpose. The descriptions are the substance of the `Score`
 * question rather than a value anything else reads, so the only consumer is
 * {@link buildSemanticConflictRequest} and exporting them would advertise an API
 * with no reader (L13). The band order stays in {@link SEVERITY_BANDS}, which is
 * what a consumer compares against.
 */
const SEVERITY_BAND_DESCRIPTIONS: Readonly<Record<SemanticSeverityBand, string>> = Object.freeze({
  none: "None: both claims can be current at once, so nothing is lost — they agree, or they speak about different objects or contexts.",
  low: "Low: both can be current with a difference a reader could resolve on their own, such as wording or scope; acting on either costs little.",
  moderate:
    "Moderate: accepting both leaves a real ambiguity about the subject that someone relying on either claim would notice, without making anything else false.",
  severe:
    "Severe: accepting both asserts incompatible things about the same subject in the same context, so a consumer of the knowledge base acts on a false statement whichever claim it reads.",
  critical:
    "Critical: accepting both contradicts a safety, security or access statement, where acting on the wrong one cannot be repaired by reading more context.",
});

/**
 * The classification options: exactly the eight declared arms, each described by the
 * field combination that separates it from the others (S4–S7, S2).
 *
 * The descriptions carry the distinctions rather than the labels alone, because the
 * whole risk this question exists for is a reader deciding from how alike the two
 * statements SOUND. `Record<SemanticClassification, string>` makes the option list
 * impossible to leave incomplete: adding an arm to the vocabulary stops this file
 * compiling until the arm is described.
 */
const CLASSIFICATION_CRITERIA: Readonly<Record<SemanticClassification, string>> = Object.freeze({
  compatible:
    "Both claims can be true at the same time without adjustment. Different subjectIds or predicates are compatible, and so are two DIFFERENT objectIds under one subjectId and predicate when the state declares `predicateCardinality` `multi_valued` (`uses PostgreSQL` and `uses Redis`). A `possible` claim is compatible with a negated `required` claim: optional use does not contradict not requiring. Under `single_valued` or `unknown` cardinality, different objectIds under one subjectId and predicate are a partial_conflict, not this arm.",
  equivalent:
    "The claims state the same thing: same subjectId, same objectId, same polarity, same modality, and no divergence between their contexts.",
  direct_contradiction:
    "Same subjectId, same objectId, same context, and OPPOSITE polarity: one affirms what the other denies. A differing environment, version, validFrom or validTo means this is NOT the answer — that is context divergence or a temporal change. Differing modality in the S5 sense (`possible` against a negated `required`) is not opposition either.",
  temporal_change:
    "One claim supersedes the other over time: the validFrom/validTo windows are ordered and do not overlap, so each held while its own window was current.",
  context_mismatch:
    "The claims speak about different contexts — a differing environment, version or validity window — so neither refutes the other, even when their polarity is opposite.",
  partial_conflict:
    "The claims share subjectId and predicate but name DIFFERENT objectIds that are diverging values or definitions of that predicate — a divergence: each object is a different answer to what the predicate names, so the claims are not exact opposites and never a direct_contradiction, yet both cannot hold. Consult the `predicateCardinality` field in the state before choosing this arm: `single_valued` supports a divergence over the object's value; `multi_valued` means different objects can coexist and is NOT this arm; `unknown` cardinality does not by itself rule this arm out, so distinct objectIds naming different values or definitions of the same predicate on one subjectId are this arm.",
  inverted_ordering:
    "Same predicate on both claims, a relationship type the Stack's ontology declares ANTISYMMETRIC, asserted in OPPOSITE DIRECTIONS over the same unordered endpoint pair: one claim reads `A <predicate> B` and the other `B <predicate> A`, so each names the other's subject as its object. A declared antisymmetric type cannot hold in both directions at once, which makes the pair an ordering contradiction rather than an overlap or a compatible difference.",
  insufficient_information:
    "The state does not carry the material the distinction needs: a field it depends on is missing, or the claims are not comparable at all.",
});

const CLASSIFICATION_INSTRUCTIONS =
  "Which single classification best describes the semantic relation between the two claims in the state? Decide from the fields, not from how similar the statements read: compare subjectId, predicate, objectId, polarity, modality and context, and pick exactly one listed option.";

const SEVERITY_INSTRUCTIONS =
  "How severe would the conflict be if BOTH claims in the state were accepted as current knowledge? Judge what a consumer loses by trusting both, and pick the single band that fits; the bands run from none to critical.";

const SUFFICIENCY_CRITERIA: JevNoulQuestion["criteria"] = Object.freeze({
  true: "The state carries the context the distinction needs — polarity, modality and context for both claims — so the classification can be decided without further review.",
  false: "The state leaves a field the distinction depends on missing or unverified, so a reviewer must look before any classification is trusted.",
});

const SUFFICIENCY_INSTRUCTIONS =
  "Does the state carry enough contextual evidence to decide how the two claims relate, without further review? Answer true only when the material needed to tell a contradiction from a context divergence, a temporal change or a compatible difference is actually present.";

/**
 * The declared cardinality of a pair's shared predicate, as the state reports it (S1).
 *
 * A closed union rather than the caller's raw declaration lists: the state names what
 * the declarations MEAN for this pair, so the model reads one deterministic label and
 * no caller array reaches the wire.
 */
type PredicateCardinality = "single_valued" | "multi_valued" | "unknown";

/** What a semantic conflict request needs from its caller. */
export interface SemanticConflictRequestInput {
  /** One claim of the pair. Which one is irrelevant: the state is ordered. */
  readonly claimA: SemanticClaim;
  /** The other claim of the pair. */
  readonly claimB: SemanticClaim;
  /** The evidence already retrieved and validated, which an answer may select from. */
  readonly evidenceIds: readonly string[];
  /** The model id the caller's configuration resolved, as every Jev request carries. */
  readonly model: string;
  /** Predicates the caller's sources assert exclusive: declares the shared predicate `single_valued`. */
  readonly exclusivePredicates?: readonly string[];
  /** Predicates the caller declares multi-valued: declares the shared predicate `multi_valued`. */
  readonly multiValuedPredicates?: readonly string[];
}

/** One claim as the state renders it: every field the distinction depends on. */
interface SemanticClaimState {
  readonly id: string;
  readonly subjectId: string;
  readonly predicate: string;
  readonly objectId: string | null;
  readonly polarity: string;
  readonly modality: string;
  readonly context: {
    readonly domainId: string;
    readonly environment: string | null;
    readonly version: string | null;
    readonly validFrom: string | null;
    readonly validTo: string | null;
  };
  readonly statement: string;
}

/**
 * Renders one claim with all of its context fields present.
 *
 * Absent optional values become `null` rather than disappearing, so the reader can
 * see that a field is absent — which is what `insufficient_information` is for — and
 * two claims that differ only by an absent field still render differently.
 *
 * @param claim - The claim to render.
 * @returns The claim as a fixed-shape object.
 */
function claimState(claim: SemanticClaim): SemanticClaimState {
  return {
    id: claim.id,
    subjectId: claim.subjectId,
    predicate: claim.predicate,
    objectId: claim.objectId ?? null,
    polarity: claim.polarity,
    modality: claim.modality,
    context: {
      domainId: claim.context.domainId,
      environment: claim.context.environment ?? null,
      version: claim.context.version ?? null,
      validFrom: claim.context.validFrom ?? null,
      validTo: claim.context.validTo ?? null,
    },
    statement: claim.statement,
  };
}

/**
 * Puts the pair in canonical order, so the accident of naming cannot reach the state.
 *
 * @param claimA - One claim.
 * @param claimB - The other.
 * @returns Both claims, first the one whose id sorts lower by code unit (S11).
 */
function orderPair(claimA: SemanticClaim, claimB: SemanticClaim): readonly [SemanticClaim, SemanticClaim] {
  const [firstId] = orderClaimPair(claimA.id, claimB.id);
  return firstId === claimA.id ? [claimA, claimB] : [claimB, claimA];
}

/**
 * The declared cardinality of the pair's shared predicate (S1).
 *
 * Mirrors the guards' precedence: an exclusive declaration wins over a multi-valued
 * one, and neither declared is `unknown`. Different predicates share none, so the pair
 * has no shared declaration. The lookup is symmetric in the two claims, which is what
 * keeps (A,B) and (B,A) byte-identical.
 *
 * @param claimA - One claim of the pair.
 * @param claimB - The other claim of the pair.
 * @param exclusivePredicates - The caller's exclusive declarations.
 * @param multiValuedPredicates - The caller's multi-valued declarations.
 * @returns The declared cardinality label.
 */
function predicateCardinalityOf(
  claimA: SemanticClaim,
  claimB: SemanticClaim,
  exclusivePredicates: readonly string[] | undefined,
  multiValuedPredicates: readonly string[] | undefined,
): PredicateCardinality {
  if (claimA.predicate !== claimB.predicate) return "unknown";
  if (exclusivePredicates?.includes(claimA.predicate) === true) return "single_valued";
  if (multiValuedPredicates?.includes(claimA.predicate) === true) return "multi_valued";
  return "unknown";
}

/**
 * Renders the shared state of the three questions.
 *
 * Deterministic by construction: fixed key order, claims in canonical order, the
 * declared cardinality as one fixed label, and evidence ids sorted by code unit (the
 * default `sort`, which is not collation-aware). No clock, no randomness, no
 * dependence on iteration order of anything the caller could reorder.
 *
 * @param claimA - One claim of the pair.
 * @param claimB - The other claim of the pair.
 * @param evidenceIds - The evidence the caller already validated.
 * @param predicateCardinality - The declared cardinality of the shared predicate.
 * @returns The state as JSON text.
 */
function renderState(
  claimA: SemanticClaim,
  claimB: SemanticClaim,
  evidenceIds: readonly string[],
  predicateCardinality: PredicateCardinality,
): string {
  const [first, second] = orderPair(claimA, claimB);
  return JSON.stringify({
    untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
    predicateCardinality,
    claims: [claimState(first), claimState(second)],
    evidenceIds: [...evidenceIds].sort(),
  });
}

/**
 * Builds the request that decides how two claims relate.
 *
 * @param input - The pair, the evidence already validated, and the model id.
 * @returns One System One request with the classification, severity and
 * sufficiency questions over one shared state.
 */
export function buildSemanticConflictRequest(input: SemanticConflictRequestInput): JevDecisionRequest {
  const classification: JevChoiceQuestion = {
    type: "choice",
    instructions: CLASSIFICATION_INSTRUCTIONS,
    criteria: CLASSIFICATION_CRITERIA,
  };
  const severity: JevChoiceQuestion = {
    type: "choice",
    instructions: SEVERITY_INSTRUCTIONS,
    criteria: SEVERITY_BAND_DESCRIPTIONS,
  };
  const sufficiency: JevNoulQuestion = {
    type: "noul",
    instructions: SUFFICIENCY_INSTRUCTIONS,
    criteria: SUFFICIENCY_CRITERIA,
  };
  const cardinality = predicateCardinalityOf(
    input.claimA,
    input.claimB,
    input.exclusivePredicates,
    input.multiValuedPredicates,
  );
  return {
    model: input.model,
    state: renderState(input.claimA, input.claimB, input.evidenceIds, cardinality),
    questions: {
      [SEMANTIC_CONFLICT_QUESTION_IDS.classification]: classification,
      [SEMANTIC_CONFLICT_QUESTION_IDS.severity]: severity,
      [SEMANTIC_CONFLICT_QUESTION_IDS.sufficiency]: sufficiency,
    },
  };
}
