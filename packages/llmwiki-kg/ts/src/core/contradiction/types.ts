/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/types.ts
 * @description The vocabulary of the contradiction engine's first phase: what a
 * compile changed, what an edge looks like, and what a candidate pair is.
 *
 * ## Three declarations, and nothing else
 *
 * This file declares the three values the retrieval phase trades in and stops —
 * no helpers, no builders, no validation. Behaviour belongs to `changeset.ts` and
 * `candidates.ts`, exactly as `core/semantic/types.ts` states it for the
 * classifier's vocabulary: a field added here is a field every loader, every
 * grouping rule and every later phase has to carry, so the shape is a contract
 * and not a first draft.
 *
 * ## Why the change set is its own type (S1)
 *
 * S1 fixes the input contract: the linter reads the GRAPH DIFF after compilation,
 * never the whole knowledge graph. {@link GraphChange} is that diff and nothing
 * else, which is why it carries entity row ids rather than entities, and why it
 * carries a relationship COUNT rather than relationship rows — the compile seam
 * reports a count (`routes/ingest/compile-chunks.ts:204`), so a richer field here
 * would be a field no producer could fill.
 *
 * ## Why the edges are dumb, and the candidate names both sides (S9)
 *
 * {@link RelationshipEdge} is a plain projection of one `ontology_relationships`
 * row plus the endpoint names the source may already hold. It is deliberately not
 * a `SemanticClaim`: normalization is a later phase, and it carries the row's raw
 * `polarity`/`modality` COLUMNS, never a finished `ClaimForce` — absence has to
 * survive as absence so the normalizer's fallback is the one place that decides
 * what a row stating nothing means (S10).
 * {@link ContradictionCandidate} names BOTH edges rather than a pair of ids,
 * because a caller holding half a pair cannot ask a classifier anything, and
 * because the pair — not either edge — is what the assessment will be keyed on.
 *
 * ## What this file never does
 *
 * Nothing here bills, queries or persists (S9). These are structural types: no
 * database access, no vendor client, no storage of claims or candidates. The one
 * billable call in the engine lives in `assessSemanticConflict`
 * (`core/semantic/assess.ts:334`) and is reached only by a caller that injects a
 * client, long after these values are built.
 */

import type { Modality, Polarity } from "../claim-force.js";

/** What one compile run changed, as the compile seam can report it (S1, S5). */
export interface GraphChange {
  readonly stackId: string;
  /** Sorted, de-duplicated entity row ids the compile touched or created. */
  readonly touchedEntityIds: readonly string[];
  /** Relationships the compile wrote, as reported by the compile seam. */
  readonly writtenRelationships: number;
}

/** One stored relationship, projected for retrieval (S9). */
export interface RelationshipEdge {
  readonly id: string;
  readonly stackId: string;
  readonly fromEntityId: string;
  readonly toEntityId: string;
  readonly type: string;
  /**
   * The force the ROW states, as stored: `positive`/`negative`.
   *
   * Absent when the row states none, which is not the same as `positive` — a row written before
   * the column existed, or by a source that stated no force, says what it always said and the
   * normalizer answers that absence (S10). Carried raw rather than resolved so the two readings
   * stay one decision, made once, in `normalize.ts`.
   */
  readonly polarity?: Polarity;
  /** The modality half of the same pair; present exactly when {@link polarity} is. */
  readonly modality?: Modality;
  /** Human-readable endpoint names, when the source can supply them. */
  readonly fromName?: string;
  readonly toName?: string;
}

/** Two edges that make the same assertion about different objects (S1). */
export interface ContradictionCandidate {
  /** Edge the retrieval started from; always incident to a touched entity. */
  readonly touchedEdge: RelationshipEdge;
  /** The other edge making the same assertion about a different object. */
  readonly peerEdge: RelationshipEdge;
  /** Stable identity of the pair, order-independent. */
  readonly key: string;
}
