/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/changeset.ts
 * @description The compile change set, derived from the one seam that can report
 * it: what the compile touched, deduplicated and put in a stable order (S1, S5).
 *
 * ## Why this module exists at all
 *
 * S1 makes the contradiction engine a CASCADE trigger: it evaluates the graph diff
 * after a compile, not the whole knowledge graph. So the engine's first job is to
 * turn "what did this compile do" into a value, and the repository has no such
 * value — no change-set, delta, touched or batch concept exists anywhere for a
 * compile (`S5`). This module is that missing piece, and it is deliberately the
 * smallest one that can be honest about it.
 *
 * ## Where the diff comes from, and why the shape is mirrored instead of imported
 *
 * The diff IS obtainable, at exactly one seam: `compileChunks`
 * (`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:294`) returns
 * `CompiledChunks` whose `prepared: PreparedIngest` (`:195`) carries
 * `entityIds: ReadonlyMap<string, string>` (`:202`) — folded entity name to entity
 * row id, for every entity the compile touched or created — and
 * `writtenRelationships: number` (`:204`).
 *
 * {@link CompileChangeInput} mirrors those two fields STRUCTURALLY rather than
 * importing `PreparedIngest`. That is not duplication for its own sake: `PreparedIngest`
 * lives in the route layer and pulls `IngestParams`, `ProcessedIngest`,
 * `CandidateSpan` and `TypeCatalog` behind it, so a core module importing it would
 * make the pure retrieval phase depend on HTTP ingest plumbing. A structural mirror
 * is satisfied by the real seam without the dependency — `prepared` can be passed
 * where {@link CompileChangeInput} is expected, checked by the compiler — and it
 * keeps this module testable with a two-line literal.
 *
 * The CLI-facing `compile()` (`packages/wiki/src/compiler/index.ts:298`) is NOT the
 * source: it returns `Promise<void>`, and `CompileResult`
 * (`packages/wiki/src/utils/types.ts:193`) carries counts and names with no row
 * ids, so it cannot name a single entity. Taking the change set at the kg seam is
 * the only option that exists.
 *
 * ## The honest limit: deletions
 *
 * S5 records that deletions are not obtainable — `PreparedIngest` has no deleted
 * ids, `CompileResult.deleted` is a count, and the relationship write is an upsert
 * that does not distinguish inserted from updated
 * (`core/document-consolidation.ts:758`). So no `deleted` field is declared here.
 * A field no producer can fill would be an invitation to fill it with a guess.
 *
 * ## Why the order is sorted and the ids are deduplicated
 *
 * The map is keyed by NAME, so two folded aliases ("Ada Lovelace" and "Ada") are
 * two entries pointing at one row; emitting both would retrieve the same
 * neighbourhood twice. Inheriting the map's insertion order would make the change
 * set a record of consolidation's visit order instead of a record of the compile's
 * effect, so two runs over the same graph would produce two different values and
 * any snapshot of one would be unreviewable. Sorting by code unit — never
 * `localeCompare`, which follows the host's collation — makes the value a property
 * of the graph.
 *
 * Nothing here bills, queries or persists: this is a pure projection of an
 * argument (S9).
 */

import type { GraphChange } from "./types.js";

/**
 * The compile seam's report, mirrored structurally from `PreparedIngest`
 * (`routes/ingest/compile-chunks.ts:195`).
 */
export interface CompileChangeInput {
  readonly entityIds: ReadonlyMap<string, string>;
  readonly writtenRelationships: number;
}

/**
 * Compare two ids by code unit, as `core/semantic/pair.ts` does for claim ids.
 *
 * `localeCompare` is deliberately not used: it depends on the host's collation, so
 * the same compile could produce two different touched lists on two machines.
 *
 * @param left - One id.
 * @param right - The other.
 * @returns A negative number, zero, or a positive number, as `sort` expects.
 */
function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/**
 * The change set one compile of one stack produced (S1, S5).
 *
 * `prepared.entityIds` is a map of NAME to ROW ID, and the row ids are what every
 * later lookup needs, so the VALUES are read and the keys are dropped.
 *
 * @param compile - The compile seam's report.
 * @param stackId - The stack the compile wrote into.
 * @returns The deduplicated, sorted touched ids and the written relationship count.
 */
export function graphChangeFromCompile(compile: CompileChangeInput, stackId: string): GraphChange {
  const entityRowIds = new Set(compile.entityIds.values());
  return {
    stackId,
    touchedEntityIds: [...entityRowIds].sort(compareCodeUnits),
    writtenRelationships: compile.writtenRelationships,
  };
}
