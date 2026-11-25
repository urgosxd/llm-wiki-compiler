/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-evidence.ts
 * @description The evidence a persisted contradiction finding was judged against, as one
 * `ev1:` fingerprint over the committed change set.
 *
 * ## Why the finding id is not enough
 *
 * A stored contradiction finding carries the `kgf:` id `core/lint/finding-id.ts` derives, and that
 * id hashes the finding's OWN fields — `[stackId, rule, class, subject, message, occurrence]`. It
 * therefore says nothing about the graph state that produced the judgement. Stored alone, the row
 * would be an unfalsifiable claim: the contradiction could be resolved, the rows could change, and
 * the finding would still read as a fact about a graph nobody recorded. So the row also carries a
 * fingerprint of the evidence population it was judged against, the graph can be re-projected later,
 * and a stored judgement whose evidence no longer exists is detectable rather than trusted.
 *
 * ## Why the derivation is reused and not written a second time
 *
 * `packages/foundation/src/contradiction-key.ts:109` already owns the `ev1:` derivation
 * (`evidenceFingerprintOfIdentities`): it hashes a SORTED, DEDUPLICATED union of string identities.
 * A change set is exactly that population — a set of identities plus the count of the edges written
 * over them — so this module adapts the change set onto that derivation instead of minting a second
 * `ev1:` hash. The project has already refused a second implementation of one hash
 * (`contradiction-key.ts:11`): two derivations that differ by one byte do not fail loudly, they
 * silently stop matching.
 *
 * ## Exactly what is hashed
 *
 * Three kinds of fact, each tagged with its kind before it is hashed, so no component can stand in
 * for another:
 *
 *   `["stack", stackId]`                  which Stack's graph was judged
 *   `["entity", entityRowId]`             every entity row the compile touched or created
 *   `["relationships", count]`            how many relationships the compile wrote
 *
 * The tag is not decoration. Without it a change set that moved an id from the stack slot to the
 * entity slot would hash identically to the one it moved away from, and the fingerprint would report
 * "same evidence" for a different graph. Each component is a canonical JSON array, so the identity
 * is injective within a kind and across kinds.
 *
 * ## Why the order is irrelevant, and why the sort is by code unit
 *
 * `changeset.ts` already sorts the touched ids, but this derivation does not rely on a caller having
 * done it: the foundation derivation puts the identities in a Set and sorts them. Sorting by CODE
 * UNIT — never `localeCompare`, which follows the host's collation — is what makes the fingerprint a
 * property of the graph instead of a property of the machine that compiled it, exactly as
 * `changeset.ts` and `contradiction-key.ts` state for their own values.
 *
 * ## The honest limit
 *
 * The compile seam reports a relationship COUNT, not relationship ids
 * (`routes/ingest/compile-chunks.ts:204`), so a change set that wrote one relationship cannot be
 * told apart from another that also wrote one. This module hashes what exists; it does not invent a
 * richer input the producer cannot fill. Deletions are not obtainable at that seam either and are
 * therefore absent, as `changeset.ts` records.
 *
 * Pure and deterministic: `@repo/foundation` and nothing else. No database, no client, no writes.
 */
import { evidenceFingerprintOfIdentities } from "@repo/foundation";

import type { GraphChange } from "../contradiction/types.js";

/** The tag that keeps a Stack id from hashing as an entity id. */
const STACK_KIND = "stack";

/** The tag every touched entity row id carries. */
const ENTITY_KIND = "entity";

/** The tag the written-relationship count carries. */
const RELATIONSHIPS_KIND = "relationships";

/**
 * One tagged component of the change set, as the canonical string the derivation hashes.
 *
 * @param kind - Which fact this is, so kinds cannot collide with each other.
 * @param value - The component's value.
 * @returns A canonical JSON array, whose serialisation is injective for one kind.
 */
function tagged(kind: string, value: string | number): string {
  return JSON.stringify([kind, value]);
}

/**
 * The `ev1:` fingerprint of the change set a contradiction finding was judged against.
 *
 * @param change - The committed change set: the Stack, the touched entity row ids and the number of
 *   relationships the compile wrote.
 * @returns `ev1:` and the first sixteen hex characters of the sha256 over the sorted, deduplicated
 *   union of the tagged components.
 */
export function contradictionEvidenceFingerprint(change: GraphChange): string {
  return evidenceFingerprintOfIdentities([
    tagged(STACK_KIND, change.stackId),
    tagged(RELATIONSHIPS_KIND, change.writtenRelationships),
    ...change.touchedEntityIds.map((entityId) => tagged(ENTITY_KIND, entityId)),
  ]);
}
