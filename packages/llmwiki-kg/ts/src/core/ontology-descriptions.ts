/**
 * @file packages/llmwiki-kg/ts/src/core/ontology-descriptions.ts
 * @description The optional `entityTypeDescriptions` and `relationshipTypeDescriptions` keys of a
 * Stack's ontology declaration: a short "when to use" sentence per declared type.
 *
 * ## Why a description carrier exists
 *
 * The type allowlists answer "may the model emit this label at all". They cannot answer "which of
 * two legal labels fits this sentence", so a model given `CONTAINS`, `PART_OF` and `HAS` picks one
 * by intuition. Guidance travels in the declaration rather than in the prompt source because it is
 * vocabulary policy: a Stack that authors a vocabulary should say when each of its labels applies.
 *
 * ## Why the keys are optional and absent means empty
 *
 * Every declaration written before these keys existed must keep loading unchanged, and an absent
 * key is the empty map, never an error. A key that IS present but malformed is refused rather than
 * ignored, because `"entityTypeDescriptions": []` would otherwise read as "nothing declared" while
 * the author plainly declared something.
 *
 * ## Why describing an undeclared type is refused
 *
 * The same argument `acyclicRelationshipTypes` makes: a description for a type the declaration does
 * not declare documents nothing while looking like guidance, because no row of that type is ever
 * admitted. The message names the offending field and type so a hand-edited file can be fixed
 * without reading this source.
 */

import {
  OntologyError,
  asRecord,
  normalizeRelationType,
  normalizeType,
} from "./ontology-declaration.js";

/** A validated description map, keyed by normalised type name. */
export type TypeDescriptions = ReadonlyMap<string, string>;

/** The two fields this module reads, named once so errors point at the right key. */
interface DescriptionField {
  readonly field: string;
  readonly declaredField: string;
}

/** Reads the optional `entityTypeDescriptions` map. */
export function readEntityTypeDescriptions(
  source: Record<string, unknown>,
  entityTypes: readonly string[],
): TypeDescriptions {
  return readDescriptions(
    source,
    { field: "entityTypeDescriptions", declaredField: "entityTypes" },
    entityTypes,
    normalizeType,
  );
}

/** Reads the optional `relationshipTypeDescriptions` map. */
export function readRelationshipTypeDescriptions(
  source: Record<string, unknown>,
  relationshipTypes: readonly string[],
): TypeDescriptions {
  return readDescriptions(
    source,
    { field: "relationshipTypeDescriptions", declaredField: "relationshipTypes" },
    relationshipTypes,
    normalizeRelationType,
  );
}

/**
 * Reads one optional description map and refuses every way it can be malformed.
 *
 * @param source - The parsed declaration, of unknown shape.
 * @param names - Which key this is, for the messages.
 * @param declared - The declared allowlist the keys must belong to.
 * @returns Descriptions keyed by normalised type name, trimmed, in declaration order.
 * @throws {OntologyError} When the key is not an object, a key normalises to nothing or repeats, a
 *   value is not a non-empty string, or a described type is not declared.
 */
function readDescriptions(
  source: Record<string, unknown>,
  names: DescriptionField,
  declared: readonly string[],
  normalize: (raw: string) => string,
): TypeDescriptions {
  const entries = readDescriptionEntries(source, names);
  if (entries === undefined) return new Map();
  const descriptions = new Map<string, string>();
  for (const [rawType, rawDescription] of entries) {
    const entry = readDescriptionEntry(rawType, rawDescription, names, normalize);
    if (descriptions.has(entry.type)) {
      throw new OntologyError(`ontology "${names.field}" describes "${entry.type}" more than once`);
    }
    descriptions.set(entry.type, entry.description);
  }
  assertDescriptionsDeclared(descriptions, names, declared);
  return descriptions;
}

/**
 * Reads the raw key as entries, or `undefined` when the key is absent.
 *
 * Accepts an already-validated `ReadonlyMap` as well as a plain JSON object: `validateOntology`
 * projects the declaration onto an `Ontology` carrying Maps, and re-validating one (`withDefaultVocabulary`
 * spreads it, `toStoredOntology` calls `validateOntology`) must not silently drop its descriptions.
 */
function readDescriptionEntries(
  source: Record<string, unknown>,
  names: DescriptionField,
): readonly (readonly [unknown, unknown])[] | undefined {
  const raw = source[names.field];
  if (raw === undefined) return undefined;
  if (isReadonlyMap(raw)) return [...raw.entries()];
  const record = asRecord(raw);
  if (record === undefined) {
    throw new OntologyError(
      `ontology field "${names.field}" must be an object mapping type names to descriptions`,
    );
  }
  return Object.entries(record);
}

/** Structural check for any `ReadonlyMap`, so a derived Map survives re-validation. */
function isReadonlyMap(value: unknown): value is ReadonlyMap<unknown, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { get?: unknown; has?: unknown; entries?: unknown };
  return (
    typeof candidate.get === "function" &&
    typeof candidate.has === "function" &&
    typeof candidate.entries === "function"
  );
}

/** Reads one `type: description` entry, normalising the key and trimming the sentence. */
function readDescriptionEntry(
  rawType: unknown,
  rawDescription: unknown,
  names: DescriptionField,
  normalize: (raw: string) => string,
): { readonly type: string; readonly description: string } {
  const type = typeof rawType === "string" ? normalize(rawType) : "";
  if (type === "") {
    throw new OntologyError(`each entry of "${names.field}" must name a type`);
  }
  if (typeof rawDescription !== "string" || rawDescription.trim() === "") {
    throw new OntologyError(
      `each entry of "${names.field}" must have a non-empty string description`,
    );
  }
  return { type, description: rawDescription.trim() };
}

/** Refuses a description whose type the declaration never declared. */
function assertDescriptionsDeclared(
  descriptions: TypeDescriptions,
  names: DescriptionField,
  declared: readonly string[],
): void {
  for (const type of descriptions.keys()) {
    if (!declared.includes(type)) {
      throw new OntologyError(
        `ontology "${names.field}" describes "${type}", which is not declared in "${names.declaredField}"`,
      );
    }
  }
}
