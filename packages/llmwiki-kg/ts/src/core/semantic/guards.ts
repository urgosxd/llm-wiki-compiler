/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/guards.ts
 * @description The deterministic guards over the structured claim fields (S4–S7):
 * the relations that are structural facts rather than opinions.
 *
 * ## Why guards exist beside the JEV answer
 *
 * S8 says the final decision must not depend on a single JEV output. Most of what
 * the classifier must get right is not a judgement call at all: two claims whose
 * `modality:polarity` pair the opposition table lists, over the same subject,
 * predicate, object and context, contradict each other by construction, and two claims about different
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
 * 5. `opposed_polarity` — same subject, predicate, object and context whose
 *    `modality:polarity` pair the opposition table lists: `direct_contradiction`.
 *    Table membership ALONE decides it. The table is keyed on `modality:polarity`, so
 *    its keys already carry polarity and there is no second polarity test: a separate
 *    one would make the same-polarity entries — `required:positive` against
 *    `prohibited:positive`, "must use" against "must not use", and
 *    `asserted:positive` against `prohibited:positive` — unreachable, and the
 *    contradiction they describe would never be reported. This is the only verdict
 *    that accuses the claims of disagreeing, so every structural reason they might not
 *    be comparable is checked above it.
 * 6. `compatible_modality` — the same subject, BOTH objects named and equal, and
 *    context, with a pair listed in {@link COMPATIBLE_MODALITY_POLARITY_PAIRS}:
 *    `compatible`. Table membership ALONE decides it, exactly as in rule 5: the
 *    table's keys carry polarity, so a second polarity test is dead weight that
 *    would silently kill any future same-polarity entry. An object must be NAMED and
 *    SHARED, never merely absent on both sides: `objectId` is optional (S2), and two
 *    claims that name no object are not known to be about the same thing, so a pair
 *    that omits it falls through to the judgement — the conservative direction, since
 *    `open` asks for review while a wrong `compatible` suppresses a real conflict.
 *    A shared PREDICATE is deliberately NOT required. S5's own
 *    sentences are "AuthService may use Redis" and "AuthService does not require
 *    Redis", which use two predicates; their compatibility is a property of the
 *    modality pair, not of the predicate, and requiring a shared predicate would make
 *    S5's guarantee depend on how the caller happened to model the claim. S5 is
 *    decided from one table entry rather than from the absence of opposition.
 *    Not-opposed means "no contradiction asserted"; it does NOT mean "compatible", and
 *    reading it that way would bless a permission against a prohibition.
 * 7. Anything else is OPEN with nothing excluded: the fields do not settle the
 *    relation, and an unsettled relation is left to the judgement, not guessed.
 *
 * Rule 6 sits after rule 5 because opposition is the stronger statement: a pair is
 * accused before it is blessed, and an asserted contradiction may never be outranked
 * by a granted compatibility. The two tables are also disjoint, so no pair can reach
 * both and the order records the precedence rather than breaking a tie.
 *
 * The order is not a preference. Each earlier rule is a reason the later ones do not
 * apply, so reordering them silently reverses a spec.
 *
 * ## Two tables, and absence in either means "nothing asserted"
 *
 * Both tables are data, and both are deliberately short:
 *
 * - {@link OPPOSED_MODALITY_POLARITY_PAIRS} lists the modality/polarity pairs that
 *   contradict each other. Absence from it is "no contradiction asserted", never
 *   "contradiction". `possible` appears in none: S5 requires `possible` plus
 *   "AuthService may use Redis" against "AuthService does not require Redis" to be
 *   NOT a contradiction, and an entry involving `possible` there would decide that
 *   pair the other way.
 * - {@link COMPATIBLE_MODALITY_POLARITY_PAIRS} lists the modality/polarity pairs the
 *   design declares compatible. Absence from it is "no compatibility asserted",
 *   never "compatible". It holds exactly one entry — S5's sentence — so a permission
 *   against a prohibition (`possible:positive` / `prohibited:positive`) is NOT
 *   decided compatible: that is a genuine tension, and it stays open for the
 *   judgement to answer rather than being blessed or accused here.
 *
 * The two tables are disjoint, which is why the compatibility rule needs no
 * "not opposed" test: a pair listed compatible cannot be listed opposed.
 *
 * ## Every verdict says why
 *
 * Both verdict kinds carry a basis. A decided verdict names the structural fact that
 * settled it, and an open verdict names why it stayed open: `exclusive_predicate`
 * when a source asserted the predicate exclusive, `unsettled` when the fields simply
 * do not settle the relation. `unsettled` lives on the open variant only — it is not
 * a reason for deciding anything — so a later policy can tell a structural fact, a
 * ruled-out reading and a genuinely open question apart from one field.
 */

import { orderClaimPair } from "./pair.js";
import type { SemanticClaim, SemanticClassification } from "./types.js";

/**
 * Why a guard reached its verdict, so a consumer can weigh the reason.
 *
 * - `context_divergence` — differing `domainId`, `environment` or `version`.
 * - `temporal_divergence` — differing `validFrom`/`validTo` with context otherwise shared.
 * - `distinct_object` — same subject and predicate over two different objects (S7).
 * - `exclusive_predicate` — the reason the distinct-object pair stayed open instead.
 * - `opposed_polarity` — opposite polarity with opposed modality (S4).
 * - `compatible_modality` — opposite polarity with a modality pair the design
 *   declares compatible (S5).
 *
 * Every member is a reason a verdict can carry, decided or open. `unsettled`, which
 * says the fields settled nothing, is not a member here: it is a reason for NOT
 * deciding, so it lives only on the open variant of {@link GuardVerdict}.
 */
export type SemanticClassificationBasis =
  | "context_divergence"
  | "temporal_divergence"
  | "distinct_object"
  | "exclusive_predicate"
  | "opposed_polarity"
  | "compatible_modality";

/**
 * What the guards conclude about a pair, or which readings they rule out.
 *
 * `decided` is a structural fact and outranks any judgement. `open` means the fields
 * did not settle the relation: `excluded` lists the classifications a structural fact
 * has ruled out, an empty list excludes nothing, and `basis` says why the pair is
 * open — `exclusive_predicate` when a source asserted the predicate exclusive,
 * `unsettled` when the fields simply do not settle it.
 */
export type GuardVerdict =
  | {
      readonly kind: "decided";
      readonly classification: SemanticClassification;
      readonly basis: SemanticClassificationBasis;
    }
  | {
      readonly kind: "open";
      readonly excluded: readonly SemanticClassification[];
      readonly basis: SemanticClassificationBasis | "unsettled";
    };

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
 * written either way in a table, and a pair looked up either way by the caller, reach
 * the same key. Reusing {@link orderClaimPair} rather than comparing here keeps a
 * second comparator from existing, and one helper serves BOTH tables so the two can
 * never disagree about what constitutes the same unordered pair.
 *
 * @param left - One `modality:polarity` key.
 * @param right - The other.
 * @returns Both keys in canonical order, joined.
 */
function unorderedPairKey(left: string, right: string): string {
  const [first, second] = orderClaimPair(left, right);
  return `${first}${OPPOSITION_KEY_SEPARATOR}${second}`;
}

/**
 * The opposition table as canonical lookup keys, derived once from
 * {@link OPPOSED_MODALITY_POLARITY_PAIRS} so the table stays the single source of the
 * semantics and the lookup cannot drift from it.
 */
const OPPOSED_KEYS: ReadonlySet<string> = new Set(
  OPPOSED_MODALITY_POLARITY_PAIRS.map(([left, right]) => unorderedPairKey(left, right)),
);

/**
 * The modality/polarity pairs the design declares COMPATIBLE (S5).
 *
 * Exactly one entry, and it is S5's own sentence: "optional use is compatible with
 * not requiring", read structurally as `possible` + positive against `required` +
 * negative over one subject, one NAMED object and one context. The predicate is NOT
 * part of the entry, because S5's two sentences use two different predicates (`use`
 * and `require`) and their compatibility follows from the modality pair.
 *
 * Absence from this table means "no compatibility asserted", never "compatible".
 * That distinction is the whole point of keeping the list instead of inferring
 * compatibility from the absence of opposition: `possible:positive` against
 * `prohibited:positive` is a permission against a prohibition, and calling that
 * compatible would be plainly wrong. It stays open for the judgement instead.
 */
export const COMPATIBLE_MODALITY_POLARITY_PAIRS: readonly (readonly [ModalityPolarityKey, ModalityPolarityKey])[] =
  Object.freeze([["possible:positive", "required:negative"]]);

/**
 * The compatibility table as canonical lookup keys, derived from
 * {@link COMPATIBLE_MODALITY_POLARITY_PAIRS} so the table stays the single source of
 * the semantics and the lookup cannot drift from it.
 */
const COMPATIBLE_KEYS: ReadonlySet<string> = new Set(
  COMPATIBLE_MODALITY_POLARITY_PAIRS.map(([left, right]) => unorderedPairKey(left, right)),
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
  return OPPOSED_KEYS.has(unorderedPairKey(left, right));
}

/**
 * Whether the design declares the two claims' modality and polarity compatible (S5).
 *
 * @param claimA - One claim.
 * @param claimB - The other.
 * @returns `true` only when the pair is listed in the compatibility table.
 */
function isDeclaredCompatible(claimA: SemanticClaim, claimB: SemanticClaim): boolean {
  const left: ModalityPolarityKey = `${claimA.modality}:${claimA.polarity}`;
  const right: ModalityPolarityKey = `${claimB.modality}:${claimB.polarity}`;
  return COMPATIBLE_KEYS.has(unorderedPairKey(left, right));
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

  const sameSubject = claimA.subjectId === claimB.subjectId;
  const sameSubjectAndPredicate = sameSubject && claimA.predicate === claimB.predicate;
  const bothObjectsNamed = claimA.objectId !== undefined && claimB.objectId !== undefined;
  const distinctObjects = bothObjectsNamed && claimA.objectId !== claimB.objectId;

  // 3 and 4. Two different objects under one subject and predicate are compatible
  //    (S7) — unless a retrieved source asserts the predicate exclusive, in which
  //    case the structure cannot answer and the pair opens (S7).
  if (sameSubjectAndPredicate && distinctObjects) {
    return isExclusivePredicate(claimA.predicate, input.exclusivePredicates)
      ? { kind: "open", excluded: EXCLUSIVE_PREDICATE_EXCLUSIONS, basis: "exclusive_predicate" }
      : decided("compatible", "distinct_object");
  }

  const sameObject = claimA.objectId === claimB.objectId;

  // 5. Same subject, predicate, object and context whose `modality:polarity` pair the
  //    opposition table lists is a direct contradiction (S4). Membership alone
  //    decides it: the table's keys already carry polarity, so a separate polarity
  //    test would make its same-polarity entries unreachable (S4's "must use" against
  //    "must not use" among them).
  if (sameSubjectAndPredicate && sameObject && isOpposed(claimA, claimB)) {
    return decided("direct_contradiction", "opposed_polarity");
  }

  // 6. S5's "optional use is compatible with not requiring" — decided from one entry
  //    of the compatibility table, never from the mere absence of opposition (S5).
  //    Table membership alone decides it, symmetric with rule 5: the table's keys
  //    carry polarity, so a separate polarity test would make any future
  //    same-polarity entry unreachable. The object must be NAMED on both sides and
  //    equal: `bothObjectsNamed` keeps two absences from counting as a shared object,
  //    because `objectId` is optional (S2) and a pair that names no object is not
  //    known to be about the same thing. A shared predicate is NOT required: S5's two
  //    sentences use `use` and `require`, and the compatibility is a property of the
  //    modality pair. Shared context and validity window are already established by
  //    rules 1 and 2, so this rule tests only what remains: subject, named shared
  //    object and table membership. No `!isOpposed` test is needed — the two tables
  //    are disjoint.
  if (sameSubject && bothObjectsNamed && sameObject && isDeclaredCompatible(claimA, claimB)) {
    return decided("compatible", "compatible_modality");
  }

  // 7. The fields do not settle the relation, and an unsettled relation is left to
  //    the judgement rather than guessed. Nothing is excluded.
  return { kind: "open", excluded: [], basis: "unsettled" };
}
