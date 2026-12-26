/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/assess.ts
 * @description One assessment of one claim pair: ask Jev the three questions once,
 * reconcile the answers with the deterministic guards, and derive the action from the
 * deterministic policy (S3, S8, S9, S10, L3, L9).
 *
 * ## THE `semantic` ENGINE HAS NO PRODUCTION PRODUCER, AND THE REASON IS ONE MISSING THING
 *
 * This is the `semantic` engine: it decides one {@link SemanticConflictAssessment} over one PAIR of
 * claims, and no production code path ever reaches it. That is a DECLARED boundary, not an
 * oversight, and the cause is specific rather than vague — **there is no pair source.** Pairs come
 * from the caller (`core-index.ts` states it in words: *"pairs come from the caller"*), and no
 * caller supplies one. The same absence is why the `contradiction` channel on the wiki side has no
 * producer either; see `packages/wiki/src/linter/types.ts`.
 *
 * Three facts make the absence checkable from here, and none of them is a complaint about it:
 *
 * - `assessPairWithCache` (`../registry/assessment-cache.ts`), the one path that reaches the cache
 *   table, has exactly two callers and both are tests (`assessment-cache.test.ts`,
 *   `pair-sourcing.test.ts`). It reaches the TABLE and not this code: it invokes whichever assessor
 *   its caller injects, and both of those callers inject their own double. `assessSemanticConflict`
 *   is exercised only by `assess.test.ts`, so the wiring between the two does not exist.
 * - `semantic_assessment_cache` (`db/schema.sql`) has no production writer and no production
 *   reader: the SQL that touches it lives in that same registry module, and only those tests reach
 *   the functions holding it.
 * - `core-index.ts` publishes no producer on purpose, and says so: the absence "is the boundary, not
 *   an oversight".
 *
 * Do not read this as an invitation to build the producer here. Retrieval is its own unit, and a
 * pair source inside the engine would put candidate selection behind the door the registry closes.
 * When one arrives it arrives AT THE CALLER, and this file needs no change to accept it.
 *
 * ## The order of operations, and why it is this order
 *
 * 1. the evidence selection is validated BEFORE the vendor is asked (S9), so a
 *    selector naming an id the caller never retrieved costs no call and can reach no
 *    assessment;
 * 2. exactly ONE request goes out, carrying all three questions over one state (S3);
 * 3. the three answers are read and validated — a missing answer or an answer of the
 *    wrong type is a fault, not an assessment;
 * 4. the guards decide what structure decides, and the model's choice stands only
 *    where the structure left the pair open (S8);
 * 5. the recommendation comes from the policy, which never sees `confidence` (S10).
 *
 * ## Why a malformed response throws instead of leaking through
 *
 * {@link SemanticAssessmentError} names a vendor response this side cannot use: a
 * question the request asked and the response did not answer, an answer of the wrong
 * primitive, a label outside the vocabulary that was asked for. Those are defects in
 * the response, and there is no assessment to return for them — the same reasoning the
 * JEV adapter applies when it refuses a label outside the catalog. `confidence` is
 * carried onto the assessment verbatim and read by nothing here, so a confident answer
 * buys no authority over the guards or the policy (S10).
 *
 * ## The severity answer is observable through its effect, and through its band
 *
 * The Score answer reaches the caller through the recommendation the policy
 * derives from its band, through the band named in `explanation`, and through the
 * `severityBand` the assessment carries. That last field was added when the eslint
 * lint rule needed it: a finding's severity is now DERIVED from the band
 * (`core/lint/semantic-judgement.ts`), and prose is not a value anything downstream
 * may key on. The value is read off {@link SEVERITY_BANDS} by name and never restated
 * as a number, so the ordered scale stays the only table and nothing can drift from
 * it (L3, L9, L13).
 *
 * ## What the assessment says about the pair
 *
 * `claimAId` and `claimBId` are the caller's two claims, in the caller's order: the
 * assessment is an opinion about the pair as it was handed over, and the canonical
 * ordering that keeps keys from being minted twice lives in `orderClaimPair`, which
 * the request state and any later registry use (S11, L5).
 */

import { PARTIAL_CONFLICT_SEVERITY_BAND } from "../contradiction/severity.js";
import { evaluateSemanticGuards } from "./guards.js";
import type { GuardVerdict } from "./guards.js";
import { selectAssessmentEvidence } from "./evidence.js";
import { recommendSemanticAction } from "./policy.js";
import { SEMANTIC_CONFLICT_QUESTION_IDS, SEVERITY_BANDS, buildSemanticConflictRequest } from "./questions.js";
import type { SemanticSeverityBand } from "./questions.js";
import type { SemanticClaim, SemanticClassification, SemanticConflictAssessment } from "./types.js";
import type {
  JevAnswer,
  JevChoiceAnswer,
  JevDecisionClient,
  JevDecisionRequest,
  JevDecisionResponse,
  JevNoulAnswer,
} from "../jev/types.js";

/** What one assessment needs from its caller. */
export interface SemanticConflictAssessmentInput {
  /** One claim of the pair. */
  readonly claimA: SemanticClaim;
  /** The other claim of the pair. */
  readonly claimB: SemanticClaim;
  /** Evidence already retrieved and validated by the caller. This is the only id set an assessment may name (S9). */
  readonly evidenceIds: readonly string[];
  /** Predicates a retrieved source asserts exclusive, passed through to the guards. */
  readonly exclusivePredicates?: readonly string[];
  /**
   * Predicates the caller declares multi-valued, passed through to the guards (S15).
   *
   * The third state of the functional-collision branch: absent or empty means the
   * cardinality is UNKNOWN, which leaves the pair for the model to judge instead of
   * deciding it. Nothing here seeds either declaration.
   */
  readonly multiValuedPredicates?: readonly string[];
  /**
   * Relationship types the Stack declares antisymmetric, passed through to the guards (S2).
   *
   * Threaded exactly like the two cardinality declarations above, and for the same reason:
   * the guards never invent an axiom, so a reversal of an undeclared type stays open for the
   * judgement while a reversal of a declared type is decided `inverted_ordering` before any
   * answer is read. The request state carries no key for it — the classification options
   * describe the rule, and the structural guard decides it, so the rendered payload is
   * unchanged.
   */
  readonly antisymmetricPredicates?: readonly string[];
}

/** Everything the assessment needs besides its input, injected so tests need no vendor (S12). */
export interface SemanticAssessmentDeps {
  /** The decision client: the HTTP adapter in production, the scripted double in tests. */
  readonly client: JevDecisionClient;
  /** The model id every Jev request carries. */
  readonly model: string;
  /** Optional subset selection over the provided evidence. Defaults to the whole validated set. */
  readonly selectEvidence?: (providedEvidenceIds: readonly string[]) => readonly string[];
}

/**
 * Raised when a vendor response cannot be turned into an assessment (S8, S3).
 *
 * A malformed response is a fault, not an assessment: there is no classification to
 * reconcile, so nothing is returned and no recommendation is invented.
 */
export class SemanticAssessmentError extends Error {
  /**
   * @param message - Which part of the response could not be used.
   */
  constructor(message: string) {
    super(message);
    this.name = "SemanticAssessmentError";
  }
}

/**
 * The eight classifications, as a lookup the compiler keeps complete.
 *
 * Written as a `Record<SemanticClassification, true>` rather than a list so adding an
 * arm to the vocabulary stops this file compiling until it is declared here too. The
 * option labels of the classification question ARE these identifiers, which is what
 * makes a membership test meaningful.
 */
const CLASSIFICATION_ARMS: Readonly<Record<SemanticClassification, true>> = Object.freeze({
  compatible: true,
  equivalent: true,
  direct_contradiction: true,
  temporal_change: true,
  context_mismatch: true,
  partial_conflict: true,
  inverted_ordering: true,
  insufficient_information: true,
});

/**
 * Narrows a label to a declared classification.
 *
 * @param label - The choice label an answer carried.
 * @returns `true` when the label is one of the eight arms.
 */
function isSemanticClassification(label: string): label is SemanticClassification {
  return Object.hasOwn(CLASSIFICATION_ARMS, label);
}

/**
 * Narrows a label to a band of the ordered severity scale.
 *
 * @param label - The choice label an answer carried.
 * @returns `true` when the label is a declared band.
 */
function isSeverityBand(label: string): label is SemanticSeverityBand {
  return (SEVERITY_BANDS as readonly string[]).includes(label);
}

/**
 * Reads one answer out of the response, refusing a question that went unanswered.
 *
 * @param answers - Question id to answer, as the response delivered it.
 * @param questionId - The question the assessment needs.
 * @returns The answer.
 * @throws {SemanticAssessmentError} when the response carries no answer for it.
 */
function answerFor(answers: Readonly<Record<string, JevAnswer>>, questionId: string): JevAnswer {
  const answer = answers[questionId];
  if (answer === undefined) {
    throw new SemanticAssessmentError(`the vendor response carried no answer to the ${questionId} question`);
  }
  return answer;
}

/**
 * Reads one `choice` answer, refusing a different primitive in its place.
 *
 * @param answers - Question id to answer.
 * @param questionId - The `choice` question the assessment needs.
 * @returns The choice answer.
 * @throws {SemanticAssessmentError} when the answer is missing or is not a choice.
 */
function choiceAnswerFor(answers: Readonly<Record<string, JevAnswer>>, questionId: string): JevChoiceAnswer {
  const answer = answerFor(answers, questionId);
  if (answer.type !== "choice") {
    throw new SemanticAssessmentError(`the ${questionId} answer was a ${answer.type} answer, not a choice`);
  }
  return answer;
}

/**
 * Reads one `noul` answer, refusing a different primitive in its place.
 *
 * @param answers - Question id to answer.
 * @param questionId - The `noul` question the assessment needs.
 * @returns The noul answer.
 * @throws {SemanticAssessmentError} when the answer is missing or is not a noul.
 */
function noulAnswerFor(answers: Readonly<Record<string, JevAnswer>>, questionId: string): JevNoulAnswer {
  const answer = answerFor(answers, questionId);
  if (answer.type !== "noul") {
    throw new SemanticAssessmentError(`the ${questionId} answer was a ${answer.type} answer, not a noul answer`);
  }
  return answer;
}

/**
 * Reads the Score answer's band, refusing a question that went unanswered or a label
 * outside the declared scale (L3, L9, L13).
 *
 * The band is what the policy compares against its escalation band, so it is read
 * once, validated once, and carried no further than the call that needs it. A
 * numeric restatement of the band would be a second scale with no consumer.
 *
 * @param answers - Question id to answer, as the response delivered it.
 * @returns The declared severity band.
 * @throws {SemanticAssessmentError} when the answer is missing, is not a choice, or
 * names a label that is not a declared band.
 */
function severityBandFrom(answers: Readonly<Record<string, JevAnswer>>): SemanticSeverityBand {
  const answer = choiceAnswerFor(answers, SEMANTIC_CONFLICT_QUESTION_IDS.severity);
  if (!isSeverityBand(answer.choice)) {
    throw new SemanticAssessmentError(`the severity answer ${answer.choice} is not a band of the declared scale`);
  }
  return answer.choice;
}

/**
 * Evaluates the deterministic guards for the pair, with or without asserted cardinality.
 *
 * Both declaration lists are forwarded only when the caller supplied one: the guard
 * input declares them optional, and an empty array and an absent field reach the same
 * three-state branch (S15), so the absent form is the honest one.
 *
 * @param input - The assessment input.
 * @returns The guard verdict.
 */
function guardVerdictOf(input: SemanticConflictAssessmentInput): GuardVerdict {
  return evaluateSemanticGuards({
    claimA: input.claimA,
    claimB: input.claimB,
    ...(input.exclusivePredicates === undefined ? {} : { exclusivePredicates: input.exclusivePredicates }),
    ...(input.multiValuedPredicates === undefined ? {} : { multiValuedPredicates: input.multiValuedPredicates }),
    ...(input.antisymmetricPredicates === undefined
      ? {}
      : { antisymmetricPredicates: input.antisymmetricPredicates }),
  });
}

/**
 * Builds the one request for the pair, forwarding the caller's cardinality declarations.
 *
 * @param input - The assessment input.
 * @param evidenceIds - The validated evidence selection.
 * @param model - The model id every Jev request carries.
 * @returns The decision request.
 */
function requestFor(
  input: SemanticConflictAssessmentInput,
  evidenceIds: readonly string[],
  model: string,
): JevDecisionRequest {
  return buildSemanticConflictRequest({
    claimA: input.claimA,
    claimB: input.claimB,
    evidenceIds,
    model,
    ...(input.exclusivePredicates === undefined ? {} : { exclusivePredicates: input.exclusivePredicates }),
    ...(input.multiValuedPredicates === undefined
      ? {}
      : { multiValuedPredicates: input.multiValuedPredicates }),
  });
}

/**
 * Caps a `partial_conflict`'s severity band at {@link PARTIAL_CONFLICT_SEVERITY_BAND} (S1).
 *
 * Applied where the assessment is composed, so the band, the explanation and the policy
 * all read one value: a partial_conflict never reaches `severe`, which would let the
 * policy escalate it to human_review and the threat composition read `error`. A
 * direct_contradiction and an inverted_ordering keep the model's band unchanged: both are
 * structural either/ors, and a band clamp belongs to an overlap, not to a contradiction.
 *
 * @param classification - The reconciled classification.
 * @param band - The band the Score question answered.
 * @returns The band the assessment carries.
 */
function clampBandFor(
  classification: SemanticClassification,
  band: SemanticSeverityBand,
): SemanticSeverityBand {
  if (classification !== "partial_conflict") return band;
  return SEVERITY_BANDS.indexOf(band) > SEVERITY_BANDS.indexOf(PARTIAL_CONFLICT_SEVERITY_BAND)
    ? PARTIAL_CONFLICT_SEVERITY_BAND
    : band;
}

/**
 * Reconciles the guards with the judgement, so the decision never rests on one JEV
 * output (S8).
 *
 * - a structural fact wins over the model's choice;
 * - an open verdict that excluded the model's choice leaves the pair undecidable from
 *   this evidence, which is `insufficient_information` and a human's call;
 * - otherwise the model's choice stands, already validated as one of the eight arms.
 *
 * @param guards - The deterministic verdict for the pair.
 * @param modelChoice - The classification the answer named, validated.
 * @returns The classification the assessment reports.
 */
function reconcile(guards: GuardVerdict, modelChoice: SemanticClassification): SemanticClassification {
  if (guards.kind === "decided") return guards.classification;
  return guards.excluded.includes(modelChoice) ? "insufficient_information" : modelChoice;
}

/**
 * Reads the classification answer's label, refusing one outside the vocabulary.
 *
 * The label is validated even when the guards decide the pair: a label nobody offered
 * is a defect in the response, and accepting it silently would let the response drift
 * from the question while the assessment still looked well formed.
 *
 * @param label - The choice label the answer carried.
 * @returns The classification.
 * @throws {SemanticAssessmentError} when the label is not one of the eight arms.
 */
function modelClassification(label: string): SemanticClassification {
  if (!isSemanticClassification(label)) {
    throw new SemanticAssessmentError(`the classification answer ${label} is not one of the declared classifications`);
  }
  return label;
}

/**
 * Builds the explanation from structural facts only, never from model prose (L9).
 *
 * @param classification - The winning classification.
 * @param guards - The verdict it was reconciled against, which supplies the basis.
 * @param band - The severity band the Score question answered.
 * @returns One deterministic sentence.
 */
function buildExplanation(
  classification: SemanticClassification,
  guards: GuardVerdict,
  band: SemanticSeverityBand,
): string {
  const basis =
    guards.kind === "decided"
      ? `decided by the structural rule ${guards.basis}`
      : `left open by the guards (${guards.basis})`;
  return `${classification}: ${basis}; severity band ${band}`;
}

/**
 * Selects the evidence the assessment stands on, validated against the caller's set (S9).
 *
 * @param input - The assessment input, whose `evidenceIds` are the only allowed set.
 * @param deps - The dependencies, whose optional selector picks a subset.
 * @returns The validated selection.
 * @throws {InventedEvidenceIdError} when the selector names an id outside the set.
 */
function selectedEvidence(input: SemanticConflictAssessmentInput, deps: SemanticAssessmentDeps): readonly string[] {
  const candidateIds =
    deps.selectEvidence === undefined ? input.evidenceIds : deps.selectEvidence(input.evidenceIds);
  return selectAssessmentEvidence(candidateIds, input.evidenceIds);
}

/**
 * Assesses how two claims relate, what that would cost, and what to do about it.
 *
 * One JEV request goes out, carrying the classification, severity and sufficiency
 * questions over one state; the guards and the policy then decide, so no single vendor
 * answer carries the decision alone (S3, S8). Nothing is written, staged or mutated:
 * the claims and the evidence are read, and an assessment is returned (S1, S8).
 *
 * @param input - The claim pair, the caller's validated evidence, and any declaration
 *   of predicate cardinality.
 * @param deps - The decision client, the model id, and an optional evidence selector.
 * @returns The assessment, naming the caller's pair in the caller's order.
 * @throws {InventedEvidenceIdError} when the evidence selection names an unknown id.
 * @throws {SemanticAssessmentError} when a vendor answer is missing or unusable.
 */
export async function assessSemanticConflict(
  input: SemanticConflictAssessmentInput,
  deps: SemanticAssessmentDeps,
): Promise<SemanticConflictAssessment> {
  const evidenceIds = selectedEvidence(input, deps);
  const response: JevDecisionResponse = await deps.client.decide(requestFor(input, evidenceIds, deps.model));
  const classificationAnswer = choiceAnswerFor(response.answers, SEMANTIC_CONFLICT_QUESTION_IDS.classification);
  const sufficiency = noulAnswerFor(response.answers, SEMANTIC_CONFLICT_QUESTION_IDS.sufficiency).noul;
  const answeredBand = severityBandFrom(response.answers);
  const guards = guardVerdictOf(input);
  const classification = reconcile(guards, modelClassification(classificationAnswer.choice));
  const severityBand = clampBandFor(classification, answeredBand);
  return {
    claimAId: input.claimA.id,
    claimBId: input.claimB.id,
    classification,
    confidence: classificationAnswer.confidence,
    // The vendor's own sufficiency answer, carried beside the confidence for the reason the band
    // below is carried: it was paid for, it decides the recommendation, and a stored verdict that
    // dropped it could not tell a weak judgement from an under-specified pair.
    sufficiency,
    // The band the Score question answered, carried as a value rather than only inside the
    // explanation below: a finding's severity is derived from it (`core/lint/semantic-judgement.ts`).
    severityBand,
    evidenceIds: [...evidenceIds],
    explanation: buildExplanation(classification, guards, severityBand),
    recommendation: recommendSemanticAction({
      classification,
      severityBand,
      sufficiency,
      claimA: input.claimA,
      claimB: input.claimB,
    }),
  };
}
