import { sql } from "drizzle-orm";

import type { Database } from "../db.js";
import { declaredIdentityKey } from "./kg-events/consolidation-emissions.js";
import { createKgEmitter } from "./kg-events/emitter.js";
import type { KgEmitter } from "./kg-events/emitter.js";
import {
  edgeSlotOccupied,
  nodeApproval,
  reviewProvenance,
  reviewedNodeDeclaration,
  stateReviewedEdge,
} from "./kg-events/writer-emissions.js";
import type { ReviewMarkers } from "./kg-events/writer-emissions.js";
import { bindCallerStack } from "./stack_resolver.js";
import type {
  BackfeedEntityProposalDto,
  BackfeedRelationshipProposalDto,
} from "../dto.js";

/**
 * Consolidation — the TypeScript port of the backfeed half of
 * `app/core/consolidation.py`.
 *
 * ## This module makes no LLM calls
 *
 * Verified by reading the Python source: `consolidate_backfeed_proposal` is pure
 * graph/database logic. Reasoning happened before the item reached the queue;
 * consolidation only absorbs the reviewed result into the ontology. That is what
 * makes this vertical fully verifiable against the oracle without API keys.
 *
 * ## What "absorb" means, measured against the oracle
 *
 * Every entity and relationship written here carries three markers that
 * distinguish backfeed from document extraction:
 *
 * - `verified = true` — a human reviewed it (this is what makes it eligible for
 *   scope graduation in the AKS spec);
 * - `source_kind = 'backfeed'` instead of `'document'`;
 * - `pipeline = 'human-review'` instead of `'llamaindex-schema-extraction'`.
 *
 * `extracted_by_model` is deliberately left NULL, unlike document extraction.
 * Measured on the oracle: `select extracted_by_model from ontology_entities`
 * after an approval returns NULL.
 *
 * ## Returned counts are writes attempted, not rows changed
 *
 * `entities_absorbed` counts every proposal entity the loop handled — an update
 * of an existing entity counts exactly like a fresh insert. `relationships_absorbed`
 * counts every relationship that resolved both endpoints and reached the upsert;
 * a relationship whose endpoints cannot be resolved is skipped and not counted.
 *
 * ## Confidence arithmetic stays in doubles until Postgres rounds it
 *
 * `confidence` is a `real` column. Python computes `min(1.0, existing + 0.1)` in
 * double precision and hands the result to psycopg2, which sends text; Postgres
 * rounds to the nearest `real`. Reproducing the same double arithmetic
 * (`Math.min`, `Number`) and the same text serialization keeps the stored values
 * bit-identical: an existing `0.7` becomes `0.7999999999999999` in the double,
 * which `real` stores as `0.8`, exactly what the oracle shows.
 */

/** Confidence bump applied when backfeed corroborates an existing entity. */
const ENTITY_CONFIDENCE_BUMP = 0.1;

/** `source_kind` written for every row absorbed from an approved proposal. */
const BACKFEED_SOURCE_KIND = "backfeed";

/** `pipeline` written for every row absorbed from an approved proposal. */
const HUMAN_REVIEW_PIPELINE = "human-review";

/** Outcome of one proposal absorption. */
export interface BackfeedConsolidationResult {
  /** Entities inserted or updated. Mirrors `entities_absorbed`. */
  readonly entitiesAbsorbed: number;
  /** Relationships upserted. Mirrors `relationships_absorbed`. */
  readonly relationshipsAbsorbed: number;
}

/**
 * `select id, confidence, description` row from `ontology_entities`.
 *
 * Deliberately not `readonly`: drizzle's `execute<T>` constrains `T` to
 * `Record<string, unknown>`, which a fully-readonly interface does not satisfy.
 */
type EntityLookupRow = {
  id: string;
  identity_key: string;
  confidence: number;
  description: string | null;
};

/**
 * Resolves an entity name to its id within a Stack, case-insensitively.
 *
 * Used only for relationship endpoints that the proposal itself did not carry —
 * Python looks those up against the existing ontology and skips the relationship
 * when the name is unknown rather than inventing an entity.
 *
 * ## No `retirementClause()`, because this read decides WHETHER A WRITE HAPPENS
 *
 * A retired row is kept and is still the identity, so filtering it here answered "unknown" and
 * `absorbRelationship` skipped the relationship — a fact the user approved, gone with no error and
 * no row. Measured: a backfeed naming two entities a forget had closed absorbed 0 of 1
 * relationships; with the clause gone it absorbs 1. The filter belongs on reads that SERVE a graph,
 * never on the lookup that decides what a writer produces.
 */
async function findEntityIdByName(
  tx: Database,
  stackId: string,
  name: string,
): Promise<string | undefined> {
  const rows = await tx.execute<{ readonly id: string }>(sql`
    select id
    from ontology_entities
    where stack_id = ${stackId} and lower(name) = lower(${name})
  `);
  return rows[0]?.id;
}

/**
 * The Stack's existing entity with this name, case-insensitively.
 *
 * `lower(name) = lower(%s)` is the Python lookup, so `Billing Service` and
 * `billing service` are the same entity.
 *
 * ## No `retirementClause()`: a retired identity is still the identity
 *
 * This lookup feeds a WRITE DECISION (update the row, or insert a new one), so filtering the closed
 * rows made a proposal naming a retired entity answer "absent": the INSERT it decided was then
 * refused by `unique_identity_per_stack`, which has no retirement filter — the same `23505` the
 * document path had, reached through the backfeed command. Measured at HEAD as `absorbed` and on
 * this branch as `duplicate key value violates unique constraint "unique_identity_per_stack"`. The
 * row the constraint sees is the row this lookup must see, and {@link updateEntity} re-opens it.
 */
async function findExistingEntity(
  tx: Database,
  stackId: string,
  name: string,
): Promise<EntityLookupRow | undefined> {
  const rows = await tx.execute<EntityLookupRow>(sql`
    select id, identity_key, confidence, description
    from ontology_entities
    where stack_id = ${stackId} and lower(name) = lower(${name})
  `);
  return rows[0];
}

/**
 * Rewrites the confidence, description and audit columns of an existing entity.
 *
 * Returns the id so the name map can be filled.
 *
 * `retired_at = null` is the REVIVAL, mirroring `document-consolidation.ts`'s corroboration update:
 * the row is kept by a retirement, so a backfeed proposal that names it re-opens its validity in the
 * same statement that states the new confidence. Without it the absorption would bump a row no read
 * serves.
 */
async function updateEntity(
  tx: Database,
  entity: BackfeedEntityProposalDto,
  existing: EntityLookupRow,
  emitter: KgEmitter,
  markers: ReviewMarkers,
): Promise<string> {
  const nextConfidence = Math.min(
    1.0,
    Number(existing.confidence) + ENTITY_CONFIDENCE_BUMP,
  );

  // "meaningfully longer" per the Python rule: `if ent.get("description")`
  // rejects both `None` and `""`, then the length comparison decides. A rejected
  // candidate keeps the stored description — including the empty string a NULL
  // description was just coerced into (`row["description"] or ""`).
  const existingDescription = existing.description ?? "";
  const candidate = entity.description;
  const nextDescription =
    candidate !== null && candidate !== "" && candidate.length > existingDescription.length
      ? candidate
      : existingDescription;

  await tx.execute(sql`
    update ontology_entities
    set confidence = ${nextConfidence},
        description = ${nextDescription},
        verified = true,
        retired_at = null,
        last_seen_at = now(),
        updated_at = now()
    where id = ${existing.id}
  `);

  // The fact the statement just applied, stated on the same transaction: the proposal CONFIRMED a
  // row that already occupied this identity (S20a, `NodeApproved`).
  await emitter.emit(nodeApproval(existing.identity_key, entity, reviewProvenance(markers)));
  return existing.id;
}

/**
 * Inserts a new, already-verified entity carrying the backfeed markers.
 *
 * `properties` is never written: the entity proposal carries it, but the Python
 * insert statement does not reference it, so absorbed entities keep the column
 * default `{}`. Measured on the oracle.
 *
 * ## `identity_key` is DERIVED HERE, by the command layer (S4)
 *
 * The row used to let the `fill_identity_key` trigger derive the key from the name, which made the
 * identity a function of a mutable column and put the derivation in the schema for this writer. S4
 * moves it: the command states the key it is declaring, exactly as the document path does
 * (`document-consolidation.ts`'s `insertEntity` binds `declaredIdentityKey`), and the trigger stays
 * for the callers that list their columns and do not name the key. `derived` is the same value the
 * `NodeDeclared` below states, so a stream key and a row key cannot disagree, and nothing
 * recalculates it afterwards — `identity_key_is_fixed` refuses that, and this writer never tries.
 */
async function insertEntity(
  tx: Database,
  stackId: string,
  entity: BackfeedEntityProposalDto,
  emitter: KgEmitter,
  markers: ReviewMarkers,
): Promise<string> {
  // The identity this declaration FIXES: supplied by the caller when it resolved one, otherwise
  // `lower(btrim(name))` byte for byte (S4, `identity-key-parity.test.ts`).
  const identityKey = declaredIdentityKey({ name: entity.name });
  const inserted = await tx.execute<{ readonly id: string }>(sql`
    insert into ontology_entities (
      stack_id, name, type, description, confidence,
      verified, source_kind, pipeline, identity_key
    )
    values (${stackId}, ${entity.name}, ${entity.type},
            ${entity.description}, ${entity.confidence},
            true, ${BACKFEED_SOURCE_KIND}, ${HUMAN_REVIEW_PIPELINE}, ${identityKey})
    returning id
  `);

  const created = inserted[0];
  if (created === undefined) {
    throw new Error("insert into ontology_entities returned no row");
  }
  // The identity the statement FIXED, stated on the same transaction: one derivation, so the log's
  // stream and the row's key are the same string by construction rather than by comparison.
  await emitter.emit(reviewedNodeDeclaration(entity, identityKey, reviewProvenance(markers)));
  return created.id;
}

/**
 * Resolves one relationship endpoint to an entity id.
 *
 * Prefers the ids resolved from this proposal's own entities, then falls back to
 * the existing ontology — a proposal may relate new entities to ones the Stack
 * already knows.
 */
async function resolveEndpoint(
  tx: Database,
  stackId: string,
  name: string,
  nameToId: ReadonlyMap<string, string>,
): Promise<string | undefined> {
  return nameToId.get(name.toLowerCase()) ?? (await findEntityIdByName(tx, stackId, name));
}

/**
 * The upsert one approved relationship runs: INSERT on a free slot, `greatest` on an occupied one.
 *
 * Split out of {@link absorbRelationship} so the statement (R1, R2 and the `retired_at` revival, all
 * of them in its `on conflict` clause) reads as one thing and the caller stays a sequence of steps.
 *
 * @param tx - Transaction carrying the write.
 * @param stackId - Stack the edge belongs to.
 * @param endpoints - The two resolved endpoint row ids.
 * @param relationship - The edge the proposal asserted.
 */
async function upsertApprovedEdge(
  tx: Database,
  stackId: string,
  endpoints: { readonly fromId: string; readonly toId: string },
  relationship: BackfeedRelationshipProposalDto,
): Promise<void> {
  await tx.execute(sql`
    insert into ontology_relationships (
      stack_id, from_entity_id, to_entity_id, type,
      description, confidence, verified,
      source_kind, pipeline
    )
    values (${stackId}, ${endpoints.fromId}, ${endpoints.toId}, ${relationship.type},
            ${relationship.description}, ${relationship.confidence},
            true, ${BACKFEED_SOURCE_KIND}, ${HUMAN_REVIEW_PIPELINE})
    on conflict (stack_id, from_entity_id, to_entity_id, type, polarity, modality)
    do update set
      confidence = greatest(
        ontology_relationships.confidence,
        excluded.confidence
      ),
      verified = true,
      retired_at = null,
      description = case
        when excluded.confidence > ontology_relationships.confidence
        then excluded.description
        else ontology_relationships.description
      end
  `);
}

/**
 * Upserts one relationship.
 *
 * @returns `false` when either endpoint cannot be resolved, in which case the
 *   relationship is skipped rather than inventing an entity for the name.
 */
async function absorbRelationship(
  tx: Database,
  stackId: string,
  relationship: BackfeedRelationshipProposalDto,
  nameToId: ReadonlyMap<string, string>,
  emitter: KgEmitter,
  markers: ReviewMarkers,
): Promise<boolean> {
  const fromId = await resolveEndpoint(tx, stackId, relationship.from_entity, nameToId);
  const toId = await resolveEndpoint(tx, stackId, relationship.to_entity, nameToId);

  if (fromId === undefined || toId === undefined) {
    return false;
  }

  // Asked BEFORE the upsert: a free slot is a DECLARATION, an occupied one a CORROBORATION (R1, R2).
  const occupied = await edgeSlotOccupied(tx, stackId, { fromId, toId }, relationship.type);
  await upsertApprovedEdge(tx, stackId, { fromId, toId }, relationship);
  await stateReviewedEdge(
    tx,
    emitter,
    stackId,
    { fromId, toId },
    relationship,
    reviewProvenance(markers),
    !occupied,
  );

  return true;
}

/**
 * Absorbs an approved backfeed proposal into a Stack's ontology.
 *
 * Mirrors `consolidate_backfeed_proposal(conn, stack_id, entities,
 * relationships)`:
 *
 * 1. For each proposed entity, look up an existing row by
 *    `(stack_id, lower(name))`.
 *    - Found: bump confidence by {@link ENTITY_CONFIDENCE_BUMP} (capped at 1.0),
 *      keep the new description only when it is a non-empty string strictly
 *      longer than the stored one, mark `verified`, and touch `last_seen_at` /
 *      `updated_at`.
 *    - Not found: insert with `verified = true` and the backfeed markers.
 * 2. For each proposed relationship, resolve `from_entity` / `to_entity` against
 *    the names just processed and then against the existing ontology; skip when
 *    either side is unknown; otherwise upsert on
 *    `(stack_id, from_entity_id, to_entity_id, type)`.
 *
 * ## Two pass-through quirks preserved on purpose
 *
 * - A NULL description on an *existing* entity is rewritten as the empty string,
 *   because Python's `existing_desc = row["description"] or ""` is what it writes
 *   back. Measured: re-absorbing an entity that had a NULL description leaves
 *   `description = ''`, not NULL.
 * - A NULL proposal description is inserted as SQL NULL (not `''`), because
 *   `ent.get("description", "")` only substitutes when the key is *absent* —
 *   and the flag endpoint always serializes the key, with `None` when unset.
 *
 * `properties` is never written: the entity proposal carries it, but the Python
 * insert statement does not reference it, so absorbed entities keep the column
 * default `{}`. Measured on the oracle.
 *
 * @param tx request-scoped transaction; never the process-wide handle, or reads
 *   and writes would escape the request's transaction.
 * @param stackId Stack the proposal belongs to.
 * @param entities proposed entities, already validated by the DTO.
 * @param relationships proposed relationships, already validated by the DTO.
 */
export async function consolidateBackfeedProposal(
  tx: Database,
  stackId: string,
  entities: readonly BackfeedEntityProposalDto[],
  relationships: readonly BackfeedRelationshipProposalDto[],
): Promise<BackfeedConsolidationResult> {
  // Bind the tenant this proposal targets before any write. Every statement below is
  // tenant-scoped, so under RLS an unbound insert is refused; `stackId` is already the
  // caller's own claim and the filter on every query here, so binding it grants
  // nothing extra.
  await bindCallerStack(tx, stackId, null);

  /** Lowercased name → entity id, for this proposal only. */
  const nameToId = new Map<string, string>();
  // One emitter for the proposal: the rows and the facts that state them commit or roll back
  // together, and its version map is what makes two events of one stream agree inside this
  // transaction (S8, `kg-events/emitter.ts`).
  const emitter = createKgEmitter(tx, stackId);
  const markers: ReviewMarkers = {
    sourceKind: BACKFEED_SOURCE_KIND,
    pipeline: HUMAN_REVIEW_PIPELINE,
  };

  for (const entity of entities) {
    const existing = await findExistingEntity(tx, stackId, entity.name);
    const id =
      existing === undefined
        ? await insertEntity(tx, stackId, entity, emitter, markers)
        : await updateEntity(tx, entity, existing, emitter, markers);
    nameToId.set(entity.name.toLowerCase(), id);
  }

  let relationshipsAbsorbed = 0;
  for (const relationship of relationships) {
    if (await absorbRelationship(tx, stackId, relationship, nameToId, emitter, markers)) {
      relationshipsAbsorbed += 1;
    }
  }

  return { entitiesAbsorbed: entities.length, relationshipsAbsorbed };
}