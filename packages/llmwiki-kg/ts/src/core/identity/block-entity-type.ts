/**
 * @file packages/llmwiki-kg/ts/src/core/identity/block-entity-type.ts
 * @description The entity type a fenced block's kind becomes — folded, because the ontology
 * membership test never folds.
 *
 * ## Why a second function exists for one word
 *
 * `wiki.fenced_blocks.kind` is lower case and closed to two values — `kind text not null default
 * 'code'` with `check (kind in ('code', 'diagram'))` (`packages/wiki/src/dimensions/wiki/schema.sql:404`,
 * `:421`) — while the entity allowlist is upper case, because everything that reaches it has already
 * been folded: a declaration by `normalizeType` (`ontology-declaration.ts:50-52`) and a model
 * emission by `normalizeEntityType` (`graph-parse.ts:44-46`, the identical body). Phase 3's writer is
 * the one caller that reaches `consolidateEntityRows` WITHOUT passing the parser, so the fold it owes
 * the row has no path that performs it.
 *
 * And the fold cannot be skipped: `isEntityTypeAllowed` compares literally —
 * `required.includes(type)` at `ontology.ts:556` — so declaring `CODE` and binding `code` satisfies
 * the declaration while every literal comparison still answers `UNKNOWN_ENTITY_TYPE`
 * (`ontology.ts:599-601`). That is the silent failure this module exists to remove, and it is silent
 * twice over: `ontology_offending_type` is unconstrained free text, and the type-composition linter
 * groups stored types verbatim (`lint/type-composition-axis.ts:124-129`), so `code` and `CODE` would
 * be counted as two types while the read path filters literally (`graph_read.ts:333-338`).
 *
 * ## Why it calls `normalizeType` instead of spelling the rule again
 *
 * Two implementations of "the one label rule" is how a declaration and a stored type stop matching,
 * which is the argument `ontology-declaration.ts` already makes for its own export. The fold here is
 * therefore the SAME function, read from `ontology.ts` — the path L2 item 5 names — and not a second
 * `trim().replaceAll(" ", "_").toUpperCase()` that could drift.
 *
 * ## Purity
 *
 * The kind in, the type out: no database, no ontology resolution, no Stack, no I/O. Which ontology
 * admits the answer is the caller's question, and T3's writer is the caller.
 */

import { normalizeType } from "../ontology.js";

/**
 * The entity type a captured block's fence kind is bound as.
 *
 * @param kind - The fence's kind as stored: `wiki.fenced_blocks.kind`, lower case.
 * @returns The type to bind onto the entity row: `CODE` or `DIAGRAM`, folded the declaration way.
 */
export function blockEntityType(kind: string): string {
  return normalizeType(kind);
}
