/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/types.ts
 * @description The vocabulary of the semantic claim classifier: how two claims
 * can relate, what a claim is, and what the classifier says about a pair.
 *
 * ## Three declarations, and nothing else
 *
 * S2 fixes these three declarations by name and by field. The names and the
 * fields below are the contract, not a first draft: a field added here is a field
 * every consumer, every scripted double and every later iteration has to carry,
 * and the design settled what a claim knows about itself before the classifier
 * existed. So this file declares the vocabulary and stops — no helpers, no
 * builders, no validation. Behaviour belongs to the modules that consume it.
 *
 * ## Why every union is closed
 *
 * {@link SemanticClassification}, `polarity`, `modality` and `recommendation` are
 * string unions rather than free strings or booleans. A closed union makes the
 * exhaustive `switch` the compiler's problem instead of the reviewer's: adding a
 * classification without deciding what it recommends stops compiling, which is
 * the only reliable way to keep a policy table complete. It also keeps the wire
 * vocabulary — JEV `choice` option names — from drifting into prose, because the
 * option name and the classification literal are the same identifier.
 *
 * ## Why the assessment is separate from the claim
 *
 * A claim is a statement somebody made. An assessment is this classifier's
 * opinion about a PAIR of them, and it is deliberately not a field on the claim:
 * one claim takes part in many pairs, the same pair can be assessed again after
 * more evidence arrives, and an opinion that lived on the row it judges would be
 * overwritten by the next judgement. The two ids on the assessment are also the
 * reason the pair is its own type of value — an assessment always names both
 * sides, so a caller cannot hold an opinion about "half" a pair. `claimAId` and
 * `claimBId` follow the CALLER's order, because the assessment answers a question
 * about the caller's A and B; canonicalisation (`orderClaimPair`) governs the
 * request `state`, so (A,B) and (B,A) send identical bytes, and it will govern the
 * `cck:` key iteration 2 mints — never these two id fields. See L10.
 */
import type { SemanticSeverityBand } from "./questions.js";

/**
 * How two claims relate, as one closed vocabulary (S2).
 *
 * - `compatible` — both can be true at once.
 * - `equivalent` — they state the same thing.
 * - `direct_contradiction` — same subject, same context, opposite polarity.
 * - `temporal_change` — one supersedes the other over time.
 * - `context_mismatch` — they speak about different contexts, so neither refutes
 *   the other.
 * - `partial_conflict` — they overlap without being exact opposites.
 * - `inverted_ordering` — the same predicate, declared antisymmetric, asserted in
 *   opposite directions over the same unordered endpoint pair.
 * - `insufficient_information` — the material to decide is not there.
 */
export type SemanticClassification =
  | "compatible"
  | "equivalent"
  | "direct_contradiction"
  | "temporal_change"
  | "context_mismatch"
  | "partial_conflict"
  | "inverted_ordering"
  | "insufficient_information";

/**
 * One claim, with the context it was made in (S2).
 *
 * `polarity` and `modality` are separate fields on purpose: "does not require"
 * and "may use" are semantically close strings that are NOT opposites, and a
 * classifier reading one merged field cannot tell them apart.
 */
export interface SemanticClaim {
  /** Stable identity of this claim, unique among the claims under comparison. */
  id: string;
  /** What the claim is about. */
  subjectId: string;
  /** The relation being asserted. */
  predicate: string;
  /** What the subject is related to, when the predicate names an object. */
  objectId?: string;
  /** The claim as stated, kept verbatim for the explanation a human reads. */
  statement: string;
  /** Whether the claim affirms or denies the relation. */
  polarity: "positive" | "negative";
  /** How strongly the claim asserts it: asserted, possible, required, prohibited. */
  modality: "asserted" | "possible" | "required" | "prohibited";
  /** Where and when the claim holds; a differing context is a mismatch, not a contradiction. */
  context: {
    domainId: string;
    environment?: string;
    version?: string;
    validFrom?: string;
    validTo?: string;
  };
  /** Where the claim came from, so the classifier never has to guess. */
  provenance: { sourceId: string; evidenceSpan?: string };
}

/**
 * What the classifier concludes about one pair of claims (S2).
 *
 * `evidenceIds` is the material the conclusion stands on, and the classifier may
 * only select from evidence the caller already retrieved and validated — it does
 * not invent ids. `confidence` is carried for the reader and is not correctness:
 * no policy may treat it as a guarantee that the classification is right.
 *
 * ## The `semantic` engine's assessment type, and no production producer
 *
 * This is the type the `semantic` engine produces: one opinion about one PAIR of
 * claims. No production code path ever holds one, and the cause is specific rather
 * than vague — **there is no pair source.**
 *
 * - `assessPairWithCache` (`core/registry/assessment-cache.ts:496`), the one path
 *   that reaches this type, has exactly two callers and both are tests
 *   (`assessment-cache.test.ts`, `pair-sourcing.test.ts`). It reaches this
 *   TYPE only, never a producer of the value: the assessor it invokes is one
 *   its caller injects, and both callers inject their own double.
 * - `semantic_assessment_cache` (`db/schema.sql:860`) has no production writer and
 *   no production reader: the SQL that touches it lives in that same registry
 *   module, and only those tests reach the functions holding it.
 * - The boundary is deliberate, and `core-index.ts:269-273` states it in words:
 *   *"pairs come from the caller"*, an absence that "is the boundary, not an
 *   oversight".
 *
 * Building the pair source is a separate feature, not an omission here. When one
 * arrives it arrives AT THE CALLER, and this declaration needs no change to accept
 * it. `core/semantic/assess.ts` carries the same statement at the engine itself.
 */
export interface SemanticConflictAssessment {
  /** One claim of the pair. */
  claimAId: string;
  /** The other claim of the pair. */
  claimBId: string;
  /** How the two relate. */
  classification: SemanticClassification;
  /** How confident the classifier is in that classification; not correctness. */
  confidence: number;
  /**
   * The sufficiency answer, P(the state carries enough context to decide), verbatim.
   *
   * Optional for the same reason {@link SemanticConflictAssessment.severityBand} is: the registry's
   * assessment cache replays verdicts stored before this answer travelled. A producer that asked
   * the question sets it, and it is what a stored verdict records beside the confidence so a later
   * reader can tell a weak judgement from an under-specified pair.
   */
  sufficiency?: number;
  /**
   * The severity band the Score question answered, on the ordered scale of
   * `SEVERITY_BANDS` (`questions.ts`).
   *
   * Optional because not every producer asks the severity question: the registry's
   * assessment cache replays verdicts stored before this answer travelled. A producer
   * that asked it MUST set it, which is what makes the band reachable at all — before
   * this field existed the band survived only inside `explanation`, as prose, so nothing
   * downstream could map it onto a finding's severity without parsing a sentence.
   */
  severityBand?: SemanticSeverityBand;
  /** The evidence the conclusion rests on, selected from the caller's set. */
  evidenceIds: string[];
  /** Why the classification was chosen, when there is something to say. */
  explanation?: string;
  /** What to do about it: a contradiction opens a case, it never mutates a row. */
  recommendation: "no_action" | "preserve_both" | "investigate" | "propose_supersession" | "human_review";
}
