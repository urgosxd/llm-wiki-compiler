/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/normalize.ts
 * @description One stored relationship, projected into the classifier's claim
 * vocabulary: identity, endpoints, predicate and a statement (S2, S7).
 *
 * ## Polarity and modality are READ FROM THE ROW, and absence keeps today's meaning
 *
 * `SemanticClaim` requires `polarity: "positive" | "negative"` and `modality:
 * "asserted" | "possible" | "required" | "prohibited"`. This projection used to supply both as
 * STRUCTURAL CONSTANTS, because `ontology_relationships` had no column that could carry them: a
 * compiled edge was a positive assertion by construction, and the normalizer refused to guess
 * negation or modal force from wording. That refusal was right and its consequence was measured —
 * "requires redis" and "does not require redis" reached the engine as two identical affirmations,
 * so the deterministic `opposed_polarity` guard could not fire and a real denial was reported as
 * nothing at all.
 *
 * The column exists now (`db/migration_relationship_polarity.sql`), so the row supplies the force
 * and this module stops inventing one. It still invents nothing: a row that states no force reads
 * as {@link storedForceOf}'s answer for a row that states nothing — `positive` / `asserted`, which is
 * exactly what every row meant
 * before the column existed, and a value outside the vocabulary is REFUSED rather than read as a
 * default (`core/claim-force.ts`). Reading absence is not guessing; completing it would be.
 *
 * ## Context is the stack, and provenance is the edge
 *
 * `context` is exactly `{ domainId: stackId }`: the stack is the scope a compile
 * writes into, so it is the one domain a stored edge is known to hold in. No
 * `environment`, `version`, `validFrom` or `validTo` is invented, because the row
 * carries none of them and a guessed validity window would make two edges look like
 * a temporal change instead of the collision they are. `provenance` is exactly
 * `{ sourceId: edge.id }`: the relationship row IS the evidence this claim stands
 * on, and no `evidenceSpan` is coined for it — evidence attachment is phase 4, which
 * S13 places outside MVP 1.
 *
 * ## Claims are not persisted (S7)
 *
 * Nothing here writes: there is no table and no column in `db/schema.sql` holding a
 * claim's statement text, so claims exist in memory for the length of one
 * evaluation. This module is a pure projection of an argument — no database, no
 * vendor, no I/O, and therefore no billing.
 */

import type { SemanticClaim } from "../semantic/types.js";
import { storedForceOf } from "../claim-force.js";
import type { RelationshipEdge } from "./types.js";

/**
 * The endpoint name to render for a human, falling back to the row id.
 *
 * A blank name is treated as absent: the projection from `NULL` already yields
 * `undefined`, and an empty string would otherwise produce a double space that reads
 * as a missing word rather than as a missing label.
 *
 * @param name - The endpoint name the source supplied, if any.
 * @param entityId - The endpoint's entity row id.
 * @returns The name when present, otherwise the id.
 */
function endpointLabel(name: string | undefined, entityId: string): string {
  return name === undefined || name === "" ? entityId : name;
}

/**
 * The claim as stated, in the form a reader of the assessment sees.
 *
 * @param edge - The stored relationship.
 * @returns `"<subject> <predicate> <object>"`, with ids where a name is absent.
 */
function statementOf(edge: RelationshipEdge): string {
  const subject = endpointLabel(edge.fromName, edge.fromEntityId);
  const object = endpointLabel(edge.toName, edge.toEntityId);
  return `${subject} ${edge.type} ${object}`;
}

/**
 * Projects one stored relationship into a claim the classifier can read (S2, S7).
 *
 * @param edge - The relationship row, projected for retrieval.
 * @param stackId - The stack the compile wrote into; the claim's only known context.
 * @returns The claim, with the force the row states.
 * @throws {UnadmittedForceError} When the row carries a value outside the vocabulary.
 */
export function normalizeEdge(edge: RelationshipEdge, stackId: string): SemanticClaim {
  const force = storedForceOf(edge.polarity, edge.modality);
  return {
    id: edge.id,
    subjectId: edge.fromEntityId,
    predicate: edge.type,
    objectId: edge.toEntityId,
    statement: statementOf(edge),
    polarity: force.polarity,
    modality: force.modality,
    context: { domainId: stackId },
    provenance: { sourceId: edge.id },
  };
}
