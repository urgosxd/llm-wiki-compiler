/**
 * @file packages/llmwiki-kg/ts/src/core/claim-force.ts
 * @description The closed vocabularies a claim's FORCE is drawn from, and the one rule that reads
 * them: `polarity` and `modality`, together or not at all (S4, S8, S10).
 *
 * ## What "force" is, and why it is not wording
 *
 * An assertion says two things: what it relates, and HOW it says it holds. `polarity` is the
 * direction of the saying (`positive` / `negative`) and `modality` is the kind of saying
 * (`asserted`, `possible`, `required`, `prohibited`). Everything upstream of this module — an
 * entity name, a predicate, a model's prose — is wording; force is the part a reader cannot
 * recover from wording without guessing, which is why the semantic guards key their opposition
 * table on `modality:polarity` and nothing else (`core/semantic/guards.ts`).
 *
 * ## `positive` / `asserted` is a MEANING, never a default
 *
 * {@link STATED_FORCE} is what a row asserts when it states no force: before these columns
 * existed, that is what every stored edge said, so reading an absent force as this pair is the
 * only reading that keeps existing Stacks' verdicts unchanged (S10).
 *
 * That is a fact about READING a stored row, and it must never leak into WRITING one. A writer
 * that cannot understand the force it was handed refuses the write; it does not store a positive
 * assertion instead. The distinction is the whole point: a default at the write side is a
 * fabricated claim, and a fabricated claim is what produced nine live runs that reported
 * `findings: 0` over a denial that was in the document all along.
 *
 * ## Both, or neither
 *
 * A force is one value in two parts: `modality:polarity` is the key the tables are written in, so
 * a caller that states `modality` and not `polarity` states no force this module can read. Half a
 * pair is REFUSED rather than completed, for the same reason an unadmitted value is: completing it
 * means choosing the half nobody said.
 */

/**
 * The admitted polarities (S4). A tuple and not an array, so the type above the value derives from
 * it and a value added here without being added there does not compile.
 */
export const POLARITIES = ["positive", "negative"] as const;

/** The admitted modalities (S4, and O3 = A: all four, because `possible` carries S5's entry). */
export const MODALITIES = ["asserted", "possible", "required", "prohibited"] as const;

/** One admitted polarity. */
export type Polarity = (typeof POLARITIES)[number];

/** One admitted modality. */
export type Modality = (typeof MODALITIES)[number];

/** A claim's force: the two values, both present by construction. */
export interface ClaimForce {
  readonly polarity: Polarity;
  readonly modality: Modality;
}

/**
 * What a claim asserts when it states no force (S10).
 *
 * The pair reads as a plain positive assertion, which is exactly what every row written before the
 * columns existed said. Frozen because it is shared by every projection and no caller may re-mean
 * it: the normalizer's fallback and the node projection's constant are THIS value, not two
 * look-alike literals.
 */
export const STATED_FORCE: ClaimForce = Object.freeze({ polarity: "positive", modality: "asserted" });

/**
 * A force a caller supplied that this module will not read (S8).
 *
 * Named rather than a bare `Error` so a caller can tell a refused force from a refused write, and
 * so the message can be the finding a reader acts on: which value, which column, which vocabulary.
 */
export class UnadmittedForceError extends Error {
  /**
   * @param message - Why the force was refused.
   */
  constructor(message: string) {
    super(message);
    this.name = "UnadmittedForceError";
  }
}

/**
 * Whether a value is an admitted polarity.
 *
 * @param value - Anything a payload, a row or a caller supplied.
 * @returns `true` only for `positive` or `negative`.
 */
export function isPolarity(value: unknown): value is Polarity {
  return typeof value === "string" && (POLARITIES as readonly string[]).includes(value);
}

/**
 * Whether a value is an admitted modality.
 *
 * @param value - Anything a payload, a row or a caller supplied.
 * @returns `true` only for one of the four admitted modalities.
 */
export function isModality(value: unknown): value is Modality {
  return typeof value === "string" && (MODALITIES as readonly string[]).includes(value);
}

/**
 * The force a caller stated, refusing anything this module cannot read (S8).
 *
 * `undefined` means the caller stated NOTHING — both absent — which is a legitimate answer: a row
 * that states no force is a row that asserts what it asserted before the columns existed (S10).
 *
 * @param polarity - The stated polarity, or `undefined`/`null` for none.
 * @param modality - The stated modality, or `undefined`/`null` for none.
 * @returns The force, or `undefined` when neither was stated.
 * @throws {UnadmittedForceError} When exactly one half was stated, or either value is unadmitted.
 */
export function claimForceOf(
  polarity: string | null | undefined,
  modality: string | null | undefined,
): ClaimForce | undefined {
  const statedPolarity = polarity ?? undefined;
  const statedModality = modality ?? undefined;
  if (statedPolarity === undefined && statedModality === undefined) return undefined;
  if (statedPolarity === undefined || statedModality === undefined) {
    throw new UnadmittedForceError(
      `a claim force needs both halves: polarity was ${JSON.stringify(polarity ?? null)} and ` +
        `modality was ${JSON.stringify(modality ?? null)}, and completing the missing one would ` +
        "state a force nobody asserted",
    );
  }
  if (!isPolarity(statedPolarity)) {
    throw new UnadmittedForceError(
      `"${statedPolarity}" is not an admitted polarity: expected one of ${POLARITIES.join(", ")}`,
    );
  }
  if (!isModality(statedModality)) {
    throw new UnadmittedForceError(
      `"${statedModality}" is not an admitted modality: expected one of ${MODALITIES.join(", ")}`,
    );
  }
  return { polarity: statedPolarity, modality: statedModality };
}

/**
 * The force a STORED row carries, with absence reading as {@link STATED_FORCE} (S10).
 *
 * The read-side twin of {@link claimForceOf}, and deliberately NOT the same function: absence is
 * meaningful here (it means "this row predates the column, or its source stated no force") and is
 * answered, while at the write side absence is passed through untouched.
 *
 * @param polarity - The stored polarity column, nullable.
 * @param modality - The stored modality column, nullable.
 * @returns The force the row states.
 * @throws {UnadmittedForceError} When the row carries a value outside the vocabulary, which the
 *   two CHECKs make impossible — a throw here is a corrupt database, not a caller mistake.
 */
export function storedForceOf(
  polarity: string | null | undefined,
  modality: string | null | undefined,
): ClaimForce {
  const stated = claimForceOf(polarity, modality);
  if (stated === undefined) return STATED_FORCE;
  return stated;
}
