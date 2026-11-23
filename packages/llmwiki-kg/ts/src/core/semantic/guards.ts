/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/guards.ts
 * @description The deterministic guards over the structured claim fields (S4–S7):
 * the relations that are structural facts rather than opinions.
 *
 * ## Why guards exist beside the JEV answer
 *
 * S8 says the final decision must not depend on a single JEV output. Most of what
 * the classifier must get right is not a judgement call at all: two claims with
 * opposite polarity over the same subject, object, context and opposed modality
 * contradict each other by construction, and two claims about different
 * environments cannot refute each other whatever a model answers. Those facts have
 * to hold every time, in the same way, with no vendor in the path — so they are
 * evaluated here as a pure function of the fields, before and independently of any
 * answer. A JEV answer can still be consulted for what the fields do not decide,
 * but it cannot override what they do.
 *
 * ## The precedence, and why it is fixed
 *
 * The guards are evaluated in this order, and the first rule that fires decides the
 * verdict:
 *
 * 1. `context_divergence` — a differing `domainId`, `environment` or `version` is
 *    `context_mismatch`. Context first because S6 is explicit that a differing
 *    context is never a contradiction: opposite polarity across two environments is
 *    two claims about two things, and deciding `direct_contradiction` there would
 *    report a disagreement nobody has.
 * 2. `temporal_divergence` — with the context otherwise shared, a differing
 *    `validFrom`/`validTo` is `temporal_change`. Second for the same reason: S6
 *    names a temporal window as a non-contradiction, and one claim replacing another
 *    over time is the expected shape of knowledge, not a conflict.
 * 3. `distinct_object` — same subject and predicate, both objects present and
 *    different, and nothing asserts the predicate exclusive: `compatible`. S7's
 *    example, `uses PostgreSQL` / `uses Redis`.
 * 4. `exclusive_predicate` — the same pair, but a retrieved source asserts the
 *    predicate exclusive: the pair is OPEN with `compatible` and `equivalent`
 *    excluded. The guards never invent exclusivity; when a source asserts it, the
 *    structural answer is not available and the relation needs a judgement.
 * 5. `opposed_polarity` — same subject, predicate, object and context, opposite
 *    polarity, and opposed modality: `direct_contradiction`. Last among the
 *    decided rules because it is the only verdict that accuses the claims of
 *    disagreeing, so every structural reason they might not be comparable is
 *    checked above it.
 * 6. Anything else is OPEN with nothing excluded: the fields do not settle the
 *    relation, and an unsettled relation is left to the judgement, not guessed.
 *
 * The order is not a preference. Each earlier rule is a reason the later ones do not
 * apply, so reordering them silently reverses a spec.
 *
 * ## Absence means "no contradiction asserted"
 *
 * The modality opposition table is data, and it is deliberately short. A pair that
 * is absent from it is not opposed — never opposed-by-default. `possible` appears in
 * no pair at all: S5 requires `possible` plus "AuthService may use Redis" against
 * "AuthService does not require Redis" to be NOT a contradiction, and an entry
 * involving `possible` would decide that pair the other way. A genuinely tense
 * permission pair therefore falls through to an open verdict for the judgement to
 * answer, which is the safe direction: an open verdict asks for review, a wrong
 * decided verdict reports a disagreement that does not exist.
 *
 * ## Basis on a decided verdict only
 *
 * A decided verdict always says why, through {@link SemanticClassificationBasis}, so
 * a later policy can tell a structural fact from a guess. `exclusive_predicate` is
 * declared for that review trail even though an open verdict carries no basis by the
 * contract's own shape: the exclusivity rule's reason is documented here rather than
 * minted into the union at open time.
 */

import { orderClaimPair } from "./pair.js";
import type { SemanticClaim, SemanticClassification } from "./types.js";

/**
 * Why a guard decided a classification, so a consumer can weigh the reason.
 *
 * - `context_divergence` — differing `domainId`, `environment` or `version`.
 * - `temporal_divergence` — differing `validFrom`/`validTo` with context otherwise shared.
 * - `distinct_object` — same subject and predicate over two different objects (S7).
 * - `exclusive_predicate` — the reason the distinct-object pair stayed open instead.
 * - `opposed_polarity` — opposite polarity with opposed modality (S4).
 */
export type SemanticClassificationBasis =
  | "context_divergence"
  | "temporal_divergence"
  | "distinct_object"
  | "exclusive_predicate"
  | "opposed_polarity";

/**
 * What the guards conclude about a pair, or which readings they rule out.
 *
 * `decided` is a structural fact and outranks any judgement. `open` means the fields
 * did not settle the relation: `excluded` lists the classifications a structural fact
 * has ruled out, and an empty list excludes nothing.
 */
export type GuardVerdict =
  | {
      readonly kind: "decided";
      readonly classification: SemanticClassification;
      readonly basis: SemanticClassificationBasis;
    }
  | { readonly kind: "open"; readonly excluded: readonly SemanticClassification[] };

/** What the guards need from their caller: the pair, and any asserted exclusivity. */
export interface GuardInput {
  /** One claim of the pair. Which one is irrelevant: every rule is symmetric. */
  readonly claimA: SemanticClaim;
  /** The other claim of the pair. */
  readonly claimB: SemanticClaim;
  /**
   * Predicates a retrieved source asserts to be exclusive. Iteration 1 has no
   * registry, so the caller supplies this and the guards never invent exclusivity.
   */
  readonly exclusivePredicates?: readonly string[];
}

/** A `modality:polarity` key, the unit the opposition table is written in. */
export type ModalityPolarityKey = `${SemanticClaim["modality"]}:${SemanticClaim["polarity"]}`;

/**
 * The oppositions between modality and polarity, as unordered pairs (S5).
 *
 * Read this as the whole definition of "opposed": a pair listed here, in either
 * order, is opposed, and every pair not listed is not. It is data rather than
 * branching so the reviewer of a future change reads the semantics in one place
 * instead of reconstructing them from a chain of `if`s.
 *
 * The rules it encodes:
 * - `asserted:positive` / `asserted:negative` — a plain affirmation and its denial.
 * - `required:positive` / `required:negative` — "requires R" and "does not require R".
 * - `required:positive` / `prohibited:positive` — mandatory and forbidden.
 * - `asserted:positive` / `prohibited:positive` — held to be true and forbidden.
 * - `asserted:negative` / `required:positive` — "is not so" and "is required to be so".
 *
 * `possible` is absent on purpose and must stay absent (S5): optional use is
 * compatible with not requiring, and absence from this table means "no contradiction
 * asserted", never "contradiction".
 */
export const OPPOSED_MODALITY_POLARITY_PAIRS: readonly (readonly [ModalityPolarityKey, ModalityPolarityKey])[] =
  Object.freeze([
    ["asserted:positive", "asserted:negative"],
    ["required:positive", "required:negative"],
    ["prohibited:positive", "required:positive"],
    ["asserted:positive", "prohibited:positive"],
    ["asserted:negative", "required:positive"],
  ]);

/**
 * Separates the two halves of a canonical lookup key.
 *
 * A NUL byte cannot occur in a `modality:polarity` key, so no conjunction of keys can
 * be mistaken for a different conjunction. This is a lookup key inside one Set, not a
 * digest — this module mints no hash (S11, L5).
 */
const OPPOSITION_KEY_SEPARATOR = "\u0000";

/**
 * The canonical lookup key for two `modality:polarity` keys.
 *
 * Both halves go through the repository's one canonical ordering (S11), so a pair
 * written either way in the table, and a pair looked up either way by the caller,
 * reach the same key. Reusing {@link orderClaimPair} rather than comparing here keeps
 * a second comparator from existing.
 *
 * @param left - One `modality:polarity` key.
 * @param right - The other.
 * @returns Both keys in canonical order, joined.
 */
function oppositionKey(left: string, right: string): string {
  const [first, second] = orderClaimPair(left, right);
  return `${first}${OPPOSITION_KEY_SEPARATOR}${second}`;
}

/**
 * The opposition table as canonical lookup keys, derived once from
 * {@link OPPOSED_MODALITY_POLARITY_PAIRS} so the table stays the single source of the
 * semantics and the lookup cannot drift from it.
 */
const OPPOSED_KEYS: ReadonlySet<string> = new Set(
  OPPOSED_MODALITY_POLARITY_PAIRS.map(([left, right]) => oppositionKey(left, right)),
);

/**
 * Whether the two claims' modality and polarity are opposed (S5).
 *
 * @param claimA - One claim.
 * @param claimB - The other.
 * @returns `true` only when the pair is listed in the opposition table.
 */
function isOpposed(claimA: SemanticClaim, claimB: SemanticClaim): boolean {
  const left: ModalityPolarityKey = `${claimA.modality}:${claimA.polarity}`;
  const right: ModalityPolarityKey = `${claimB.modality}:${claimB.polarity}`;
  return OPPOSED_KEYS.has(oppositionKey(left, right));
}

/**
 * Whether the two claims share the context that makes them comparable (S6).
 *
 * Absent optional fields compare as absent: a claim that never named an environment
 * and a claim that names one are two contexts, not one.
 *
 * @param claimA - One claim.
 * @param claimB - The other.
 * @returns `true` when `domainId`, `environment` and `version` all agree.
 */
function sharesContext(claimA: SemanticClaim, claimB: SemanticClaim): boolean {
  return (
    claimA.context.domainId === claimB.context.domainId &&
    claimA.context.environment === claimB.context.environment &&
    claimA.context.version === claimB.context.version
  );
}

/**
 * Whether the two claims share a validity window (S6).
 *
 * The window bounds are compared as the strings the caller supplied, which is what
 * makes this guard deterministic and free of a clock: no parsing, no timezone, no
 * "now". Two spellings of the same instant are therefore two windows, and the pair is
 * a temporal change rather than a contradiction — the safe direction, since it asks
 * for review instead of accusing the claims of disagreeing.
 *
 * @param claimA - One claim.
 * @param claimB - The other.
 * @returns `true` when `validFrom` and `validTo` both agree.
 */
function sharesValidityWindow(claimA: SemanticClaim, claimB: SemanticClaim): boolean {
  return claimA.context.validFrom === claimB.context.validFrom && claimA.context.validTo === claimB.context.validTo;
}

/**
 * Whether a caller-supplied source asserted the predicate exclusive.
 *
 * @param predicate - The predicate to look up.
 * @param exclusivePredicates - The predicates the caller's sources assert exclusive.
 * @returns `true` only when the caller named this predicate.
 */
function isExclusivePredicate(predicate: string, exclusivePredicates: readonly string[] | undefined): boolean {
  return exclusivePredicates?.includes(predicate) ?? false;
}

/**
 * A decided verdict.
 *
 * @param classification - The classification the guard decided.
 * @param basis - Why it decided so.
 * @returns The verdict.
 */
function decided(classification: SemanticClassification, basis: SemanticClassificationBasis): GuardVerdict {
  return { kind: "decided", classification, basis };
}

/**
 * The classifications an asserted exclusivity rules out for a distinct-object pair.
 *
 * Both readings claim the pair can sit together, which an exclusive predicate
 * contradicts by definition — the objects cannot both hold.
 */
const EXCLUSIVE_PREDICATE_EXCLUSIONS: readonly SemanticClassification[] = Object.freeze([
  "compatible",
  "equivalent",
]);

/**
 * Evaluates the deterministic guards over two claims, in the fixed precedence
 * documented at the top of this file (S4–S7).
 *
 * Pure by construction: no clock, no randomness, no I/O, and every rule is symmetric
 * in the two claims, so naming the pair in the other order returns the same verdict.
 *
 * @param input - The claim pair and any exclusivity the caller's sources assert.
 * @returns A decided verdict, or an open one listing what is excluded.
 */
export function evaluateSemanticGuards(input: GuardInput): GuardVerdict {
  const { claimA, claimB } = input;

  // 1. Context divergence outranks everything: claims about different contexts are
  //    not claims about the same thing, so nothing below can apply to them (S6).
  if (!sharesContext(claimA, claimB)) {
    return decided("context_mismatch", "context_divergence");
  }

  // 2. A differing validity window is one claim replacing another over time, which
  //    S6 names as a non-contradiction (S6).
  if (!sharesValidityWindow(claimA, claimB)) {
    return decided("temporal_change", "temporal_divergence");
  }

  const sameSubjectAndPredicate =
    claimA.subjectId === claimB.subjectId && claimA.predicate === claimB.predicate;
  const bothObjectsNamed = claimA.objectId !== undefined && claimB.objectId !== undefined;
  const distinctObjects = bothObjectsNamed && claimA.objectId !== claimB.objectId;

  // 3 and 4. Two different objects under one subject and predicate are compatible
  //    (S7) — unless a retrieved source asserts the predicate exclusive, in which
  //    case the structure cannot answer and the pair opens (S7).
  if (sameSubjectAndPredicate && distinctObjects) {
    return isExclusivePredicate(claimA.predicate, input.exclusivePredicates)
      ? { kind: "open", excluded: EXCLUSIVE_PREDICATE_EXCLUSIONS }
      : decided("compatible", "distinct_object");
  }

  // 5. Same subject, predicate, object and context with opposite polarity is a direct
  //    contradiction only when the modality is genuinely opposed (S4, S5). `possible`
  //    is never opposed, so the S5 pair falls through instead of being decided here.
  if (
    sameSubjectAndPredicate &&
    claimA.objectId === claimB.objectId &&
    claimA.polarity !== claimB.polarity &&
    isOpposed(claimA, claimB)
  ) {
    return decided("direct_contradiction", "opposed_polarity");
  }

  // 6. The fields do not settle the relation, and an unsettled relation is left to
  //    the judgement rather than guessed. Nothing is excluded.
  return { kind: "open", excluded: [] };
}
