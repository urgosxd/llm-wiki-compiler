/**
 * @file packages/llmwiki-kg/ts/src/core/relationship-edge-slot.ts
 * @description The one read that answers "does this Stack already hold an edge in this slot?", and
 * the one rule that turns a relationship's stated force into the columns an edge row carries.
 *
 * ## Why this is its own module
 *
 * It was two functions inside `document-consolidation.ts` until the force joined the edge's identity
 * and pushed that file past the house line cap. The split is along a real seam rather than an
 * arbitrary one: the consolidator WRITES edges, and this module only asks about the slot a write is
 * about to occupy — the read that has to agree with the `on conflict` target exactly, because a
 * disagreement is a collision reported against the wrong row or a slot reported free while it is
 * occupied.
 *
 * ## Why the slot includes the force (O1 = A)
 *
 * `ontology_relationships` admits one row per `(stack, from, to, type, polarity, modality)`, so a
 * denial and its affirmation about the same object are two slots, not one. This read has to carry
 * the same six columns for that reason, and the two nullable force columns make the comparison
 * delicate: `polarity = NULL` matches NOTHING in SQL, so a row that states no force would read as a
 * free slot on every re-ingest. `is not distinct from` is the comparison that treats NULL as equal
 * to NULL, matching the constraint's `nulls not distinct`.
 *
 * ## Why the force is REFUSED here and not defaulted
 *
 * {@link forceColumnsOf} is the write side's only reading of a stated force. An unadmitted value, or
 * half a pair, throws — the write is refused (S8) — because the alternative is storing `positive`
 * for a document that said something else, which is the fabrication the whole feature removes. A
 * relationship that states NOTHING is a different answer and passes through as two NULLs (S10).
 */
import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";
import { claimForceOf } from "./claim-force.js";
import type { OntologyVerdict } from "../schema.js";

/** The stored row a write's slot already holds, before this run's verdict is applied. */
export type EdgeLookupRow = {
  readonly id: string;
  readonly identity_key: string;
  readonly predicate: string | null;
  /** The class the row holds NOW, which the collision clause may refuse to change. */
  readonly ontology_verdict: OntologyVerdict;
};

/** The slot a write is about to occupy: the endpoints, the folded label, and the stated force. */
export interface EdgeSlot {
  readonly fromId: string;
  readonly toId: string;
  readonly type: string;
  /** The stated polarity, or `null` when the relationship states no force. */
  readonly polarity: string | null;
  /** The stated modality, or `null` when the relationship states no force. */
  readonly modality: string | null;
}

/**
 * The two nullable force columns one relationship becomes, refusing a force it cannot read.
 *
 * Takes the two values rather than a relationship on purpose: a type import back from
 * `document-consolidation.ts` would put this module on both sides of a dependency, and the split
 * exists to keep the write and the slot read apart.
 *
 * @param polarity - The stated polarity, or absent.
 * @param modality - The stated modality, or absent.
 * @returns Both columns, `null` when the relationship states no force.
 * @throws {UnadmittedForceError} When a value is outside the vocabulary, or only half a pair is
 *   stated. The consolidator calls this BEFORE its first statement, so a refused document writes
 *   nothing at all.
 */
export function forceColumnsOf(
  polarity: string | undefined,
  modality: string | undefined,
): {
  readonly polarity: string | null;
  readonly modality: string | null;
} {
  claimForceOf(polarity, modality);
  return { polarity: polarity ?? null, modality: modality ?? null };
}

/**
 * The stored row already occupying this edge's slot.
 *
 * `ontology_verdict` is read here because the class rule is applied against it: whether this run's
 * verdict DISAGREES with the stored one is answerable only from both sides, and this is the one read
 * that holds the stored side before the upsert overwrites nothing.
 *
 * ## No `retirementClause()`, and this read is why
 *
 * This is a LOOKUP that FEEDS A WRITE DECISION: its answer chooses the fact the emitter states — a
 * free slot is an `EdgeDeclared`, an occupied one an `EdgeCorroborated` — so filtering the closed
 * rows would answer "free" for a slot the upsert is about to MERGE into, and the log would state a
 * declaration for a slot that exists. The damage is not the event name: a declaration re-opens a
 * closed subject and rewrites nothing (S14, R6), so the second source's confidence would never reach
 * the projection while the table held `greatest(stored, incoming)` — a column S7 compares. Measured
 * before the clause was removed: table `0.8999999761581421`, fold `0.7`. A retired row is still the
 * row the constraint sees, so the lookup must see it too; the upsert then revives it.
 *
 * The retirement filter belongs on READS that serve a graph, not on this one.
 *
 * @param tx - Transaction carrying the read.
 * @param stackId - The Stack whose rows are read.
 * @param slot - The endpoints, the folded label and the force the write states.
 * @returns The stored row, or `undefined` when the slot is genuinely free.
 */
export async function existingEdge(
  tx: DatabaseHandle,
  stackId: string,
  slot: EdgeSlot,
): Promise<EdgeLookupRow | undefined> {
  const rows = await tx.execute<EdgeLookupRow>(sql`
    select id, identity_key, predicate, ontology_verdict from ontology_relationships
    where stack_id = ${stackId}
      and from_entity_id = ${slot.fromId}
      and to_entity_id = ${slot.toId}
      and type = ${slot.type}
      and polarity is not distinct from ${slot.polarity}
      and modality is not distinct from ${slot.modality}
  `);
  return rows[0];
}
