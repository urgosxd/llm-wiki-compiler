/**
 * @file packages/llmwiki-kg/ts/src/core/catalog/canonical-entity.ts
 * @description The entity-name canonicalization applied to incoming names at extraction admission.
 *
 * ## Why this is admission-time and not part of the catalog
 *
 * `CANONICAL_ENTITY_NAMES` lives beside `ENTITY_ALIASES` in `default_catalog.ts`, but it is not a
 * `TypeCatalog` field and carries no catalog version: it rewrites the INPUT name before an identity
 * key is derived, leaving type classification, stored rows and published catalog versions untouched.
 * A mapped target is always a name the graph already stores canonically (`activo`), so a
 * canonicalizing admission joins that identity rather than inventing a new one.
 *
 * ## What is folded, and what is not
 *
 * Normalization runs in a fixed order: trim and lowercase, strip Unicode combining marks after NFD
 * decomposition, strip ONE leading `estado ` or `status ` prefix only when a remainder stays, then an
 * exact lookup in the small map. Everything else is passed through in that normalized form, so a bare
 * `status` or `estado` never vanishes and `activación` folds to `activacion`, not to `activo`.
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

/** Strip at most one leading status prefix, and only when the remainder is non-empty. */
function stripStatusPrefix(value: string): string {
  for (const prefix of STATUS_PREFIXES) {
    if (!value.startsWith(prefix)) continue;
    const remainder = value.slice(prefix.length).trim();
    if (remainder !== "") return remainder;
  }
  return value;
}

/**
 * Canonicalize one incoming entity-name surface at extraction admission.
 *
 * @param surface - The name as an extractor spelled it.
 * @returns The mapped canonical target, or the normalized surface when the map has no entry.
 */
export function canonicalEntityName(surface: string): string {
  const normalized = stripStatusPrefix(stripAccents(surface.trim().toLowerCase()));
  if (!Object.hasOwn(CANONICAL_ENTITY_NAMES, normalized)) return normalized;
  return CANONICAL_ENTITY_NAMES[normalized] ?? normalized;
}

/**
 * The display spelling an entity row stores for one incoming name.
 *
 * Admission keeps the incoming spelling (trimmed) when canonicalization changed nothing beyond
 * case, and stores the canonical form when accents, a status prefix or the map changed the name.
 * The invariant is `canonicalEntityName(display) === canonicalEntityName(surface)` for every
 * input, and `display.toLowerCase() === canonical` so the log's lowered node name and its
 * canonicalized endpoint references always agree.
 *
 * @param surface - The name as an extractor spelled it.
 * @returns The stored display name.
 */
export function canonicalEntityDisplayName(surface: string): string {
  const trimmed = surface.trim();
  const canonical = canonicalEntityName(surface);
  return canonical === trimmed.toLowerCase() ? trimmed : canonical;
}
