/**
 * @file packages/llmwiki-kg/ts/src/core/catalog/canonical-entity.ts
 * @description The entity-name canonicalization applied to incoming names at extraction admission.
 *
 * ## Why this is admission-time and not part of the catalog
 *
 * `CANONICAL_ENTITY_NAMES` lives beside `ENTITY_ALIASES` in `default_catalog.ts`, but it is not a
 * `TypeCatalog` field and carries no catalog version: it rewrites the INPUT name before an identity
 * key is derived, leaving type classification, stored rows and published catalog versions untouched.
 * A mapped target is always a stable canonical name — `activo`, the name the graph already stores,
 * or `firma`, the canonical es side of the bilingual pair — so a canonicalizing admission joins an
 * existing identity rather than inventing a new one.
 *
 * ## What is folded, and what is not
 *
 * Normalization runs in a fixed order: trim and lowercase, strip Unicode combining marks after NFD
 * decomposition, strip leading `estado ` or `status ` prefixes repeatedly while a remainder stays,
 * then an exact lookup in the small map. Everything else is passed through in that normalized form,
 * so a bare `status` or `estado` never vanishes and an unmapped accented surface such as `José`
 * keeps its display `José` with key `jose`, while a mapped surface folds to its canonical target
 * (`activación` to `activo`, `signature` to `firma`).
 * The stored display keeps accents unless a prefix strip or map hit rewrote the name (D5).
 */

import { CANONICAL_ENTITY_NAMES } from "./default_catalog.js";

/** Combining diacritical marks U+0300..U+036F left over after NFD decomposition. */
const COMBINING_MARKS = /[\u0300-\u036f]/gu;

/** The two status prefixes admission strips, each requiring a trailing space and a remainder. */
const STATUS_PREFIXES = ["estado ", "status "] as const;

/** Remove every combining mark after Unicode NFD decomposition. */
function stripAccents(value: string): string {
  return value.normalize("NFD").replace(COMBINING_MARKS, "");
}

/** Strip every leading status prefix while the remainder stays non-empty. */
function stripStatusPrefixes(value: string): string {
  let current = value;
  for (;;) {
    const prefix = STATUS_PREFIXES.find((candidate) => current.startsWith(candidate));
    if (prefix === undefined) return current;
    const remainder = current.slice(prefix.length).trim();
    if (remainder === "") return current;
    current = remainder;
  }
}

/**
 * Canonicalize one incoming entity-name surface at extraction admission.
 *
 * @param surface - The name as an extractor spelled it.
 * @returns The mapped canonical target, or the normalized surface when the map has no entry.
 */
export function canonicalEntityName(surface: string): string {
  const normalized = stripStatusPrefixes(stripAccents(surface.trim().toLowerCase()));
  if (!Object.hasOwn(CANONICAL_ENTITY_NAMES, normalized)) return normalized;
  return CANONICAL_ENTITY_NAMES[normalized] ?? normalized;
}

/**
 * The display spelling an entity row stores for one incoming name under D5.
 *
 * Accents and case fold in the identity key but never rewrite the stored display spelling: only a
 * semantic rewrite (a leading prefix strip or a map hit) stores the canonical target. The invariant
 * is `canonicalEntityName(display) === canonicalEntityName(surface)` for every input.
 *
 * @param surface - The name as an extractor spelled it.
 * @returns The stored display name: `surface` when only accents/case fold, else the canonical form.
 */
export function canonicalEntityDisplayName(surface: string): string {
  const accented = stripAccents(surface.trim().toLowerCase());
  const canonical = canonicalEntityName(surface);
  return canonical === accented ? surface : canonical;
}
