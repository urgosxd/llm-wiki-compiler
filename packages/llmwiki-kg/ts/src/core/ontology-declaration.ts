/**
 * @file packages/llmwiki-kg/ts/src/core/ontology-declaration.ts
 * @description The rules one ontology declaration is READ through, shared by the module that owns
 * the model (`ontology.ts`) and the module that reads one optional key of it
 * (`ontology-requirements.ts`).
 *
 * ## Why these four live below both readers instead of inside `ontology.ts`
 *
 * A declaration has grown more than one optional key, and each key is read by its own module so a
 * reader can be understood without reading the whole model. That splits the reading of a
 * declaration in two directions, and the two must not import each other: `ontology.ts` assembles
 * the model, so it has to call the reader, and the reader has to raise the same error type and
 * normalise a type label the same way. Keeping those two primitives in `ontology.ts` would make the
 * dependency mutual, and a cycle between the model and one of its own readers is the kind of
 * structure that only shows up as an undefined import at the moment a module is loaded in a
 * different order.
 *
 * So the shared reading rules sit here, below both, and `ontology.ts` re-exports
 * {@link OntologyError} and {@link normalizeType} because their import path is part of what the
 * rest of the package already uses. A re-export is compatibility, not a second definition.
 *
 * ## Why one label rule and one error type, stated once
 *
 * Two implementations of "the one label rule" is how a declaration and a model emission stop
 * matching, which is what {@link normalizeType} already documents. The same argument holds for the
 * error: every way a declaration can be wrong is reported as an {@link OntologyError}, so a caller
 * can catch one class instead of matching message strings.
 */

/**
 * Normalises a type label exactly as `graph-parse.ts` normalises model output.
 *
 * Surrounding whitespace is dropped first, so a declaration written `" company "` and a model
 * emission of `" company"` both resolve to `COMPANY`. Without the trim, each caller had to remember
 * to trim first: the allowlists did, and `readSubtypes` did not, so a `subtypes` entry written
 * `" company"` normalised to `_COMPANY` and the declaration was refused for referencing a type it
 * plainly names.
 *
 * Internal spaces are not collapsed: one space is one underscore, so `"organic  organization"` keeps
 * two of them. That spelling rule is shared with the model-facing normaliser and is not changed
 * here.
 *
 * Exported because `open-admission.ts` reads the SAME model output and must fold a label
 * identically: two implementations of "the one label rule" is how a declaration and an emission
 * stop matching. The enforcement is unchanged.
 *
 * @param raw - A type label as it appears in a declaration or a model payload.
 * @returns The label as it is stored and compared.
 */
export function normalizeType(raw: string): string {
  return raw.trim().replaceAll(" ", "_").toUpperCase();
}

/**
 * Relation labels that name the SAME verb under two spellings, folded once here.
 *
 * Single-entry on purpose: `IS_PART_OF` is what a model produces when it reads "A is
 * part of B", and a declaration listing `PART_OF` refused it as an undeclared type.
 * The fold is RELATION-ONLY because an entity type may legitimately be spelled
 * `IS_PART_OF`; folding inside {@link normalizeType} would rename it too.
 */
const RELATION_TYPE_ALIASES: ReadonlyMap<string, string> = new Map([["IS_PART_OF", "PART_OF"]]);

/**
 * Normalises a RELATION label: the shared label rule plus the alias fold.
 *
 * This is the ONE place the fold lives, shared by `graph-parse.ts` and the
 * declaration readers in `ontology.ts`, so a model emission and a declaration
 * written either way compare equal. The raw predicate is not this function's
 * business: {@link normalizeType} is still what entity labels use, and the parser
 * stores the original verb separately.
 *
 * @param raw - A relation label as emitted by the model or written in a declaration.
 * @returns The folded label used for identity.
 */
export function normalizeRelationType(raw: string): string {
  const folded = normalizeType(raw);
  return RELATION_TYPE_ALIASES.get(folded) ?? folded;
}

/** Raised for every way an ontology declaration can be wrong. */
export class OntologyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OntologyError";
  }
}

/**
 * Reads one declared name: a non-empty string, normalised, or the caller's error.
 *
 * Every list in the declaration refuses a bad entry the same way, so the rule lives here once
 * rather than in each reader. The message is a parameter because it is the part that names the
 * offending field, and that is what a hand-edited file needs to be told.
 *
 * @param entry - One entry of a declaration list, untrusted.
 * @param message - What to report when the entry is not a name.
 * @returns The name, normalised.
 * @throws {OntologyError} When the entry is not a non-empty string.
 */
export function requireName(entry: unknown, message: string): string {
  return readName(entry, message, normalizeType);
}

/**
 * Reads one declared RELATION name: the same guard as {@link requireName}, with the
 * alias fold applied, so every relationship list and constraint agrees on identity.
 *
 * @param entry - One entry of a relationship declaration list, untrusted.
 * @param message - What to report when the entry is not a name.
 * @returns The relation name, folded.
 * @throws {OntologyError} When the entry is not a non-empty string.
 */
export function requireRelationName(entry: unknown, message: string): string {
  return readName(entry, message, normalizeRelationType);
}

/** Shared guard behind the two name readers: one rule, two normalisers. */
function readName(
  entry: unknown,
  message: string,
  normalize: (raw: string) => string,
): string {
  if (typeof entry !== "string" || entry.trim() === "") {
    throw new OntologyError(message);
  }
  return normalize(entry.trim());
}

/**
 * Reads one declaration entry as an object, refusing anything else.
 *
 * A JSON declaration is untrusted by construction, and every list of entries needs the same guard:
 * an array, a number, a string or `null` where an object was declared is a mistake in the file, not
 * an entry this module can interpret.
 *
 * @param value - The entry as it arrived.
 * @returns The entry as a record, or `undefined` when it is not a non-array object.
 */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}
