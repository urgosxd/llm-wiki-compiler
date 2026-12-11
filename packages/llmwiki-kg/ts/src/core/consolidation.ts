import type { Database } from "../db.js";
import { declaredIdentityKey } from "./kg-events/consolidation-emissions.js";
import {
  declaredEndpointIn,
  declaredNodesByName,
  declaredRowId,
  foldedStack,
} from "./kg-events/declared-ids.js";
import type { DeclaredEndpoint } from "./kg-events/declared-ids.js";
import { createKgEmitter } from "./kg-events/emitter.js";
import type { KgEmitter } from "./kg-events/emitter.js";
import { projectStack } from "./kg-events/live-projection.js";
import type { KgGraphState, KgNodeState } from "./kg-events/state.js";
import { edgeKeyOf } from "./kg-events/streams.js";
import {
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

/**
 * Confidence bump a backfeed approval applies to an existing entity — the constant the FOLD applies.
 *
 * It is kept here as the writer's own record of what it means by "approved", and it is deliberately no
 * longer arithmetic this module performs: `merges.ts`'s `approvedNodeConfidence` computes
 * `min(1.0, stored + 0.1)` inside the fold, and a second computation here is the "rule that lives
 * twice" S5 forbids. `folds-writers.test.ts` pins the value.
 */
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
 * The Stack's existing entity with this name, case-insensitively, read from the PROJECTION.
 *
 * `lower(name) = lower(%s)` was the Python lookup, so `Billing Service` and `billing service` are the
 * same entity; the fold answers the same question from the log's declarations
 * (`declaredNodesByName` lower-cases the name the declaration fixed), so the command stops reading a
 * row back to decide what to state about it (S5).
 *
 * ## No retirement filter: a retired identity is still the identity
 *
 * The fold holds a retired record exactly as it held it before, because `NodeRetired` closes validity
 * and keeps the subject, and `NodeApproved` re-opens it (`revives` in `folds.ts`). A lookup that
 * treated a closed subject as absent would try to DECLARE it again, which the stream refuses: the
 * identity is fixed (S4) and a second declaration cannot fix a different key.
 *
 * @param state - The folded projection this proposal is deciding from.
 * @param name - The entity name as the proposal spelled it.
 * @returns The record that identity occupies, or `undefined` when the log declares none.
 */
function findExistingEntity(state: KgGraphState, name: string): KgNodeState | undefined {
  return declaredNodesByName(state).get(name.toLowerCase());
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
  state: KgGraphState,
  entity: BackfeedEntityProposalDto,
  existing: KgNodeState,
  emitter: KgEmitter,
  markers: ReviewMarkers,
): Promise<KgGraphState> {
  // The fact the statement used to apply, stated on the same transaction: the proposal CONFIRMED a
  // subject that already occupied this identity (S20a, `NodeApproved`). The `+0.1`, the cap, the
  // longer-description rule and the revival are the FOLD's now — one rule, one place — so this arm
  // states the assertion and nothing else. `ENTITY_CONFIDENCE_BUMP` documents the constant the fold
  // applies; it is no longer arithmetic performed here.
  return await emitter.emitAndApply(
    state,
    nodeApproval(existing.identityKey, entity, reviewProvenance(markers)),
  );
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
 *
 * ## The row's id is MINTED HERE too (S26)
 *
 * Same shape as the key, and for the same reason one level down: the id is bound into this INSERT and
 * named on the declaration the same transaction emits, so the row and the log state ONE value and the
 * writer never reads back what it decided. `returning id` is gone from this statement.
 */
async function insertEntity(
  state: KgGraphState,
  entity: BackfeedEntityProposalDto,
  emitter: KgEmitter,
  markers: ReviewMarkers,
): Promise<KgGraphState> {
  // The identity this declaration FIXES: supplied by the caller when it resolved one, otherwise
  // `lower(btrim(name))` byte for byte (S4, `identity-key-parity.test.ts`).
  const identityKey = declaredIdentityKey({ name: entity.name });
  // ONE derivation of the row's address (S26), stated by the declaration and written by the projection.
  const id = declaredRowId();
  // One derivation, so the log's stream and the row's key are the same string by construction rather
  // than by comparison. The INSERT bound no model, so the fact states its absence (S25).
  return await emitter.emitAndApply(
    state,
    reviewedNodeDeclaration(entity, identityKey, reviewProvenance(markers), {
      id,
      extractedByModel: null,
    }),
  );
}

/**
 * Resolves one relationship endpoint from the LOG's declarations (S26).
 *
 * It used to read the table — this proposal's own entities first, then `select id from
 * ontology_entities where lower(name) = lower(%s)` — which made the edge's foreign key depend on
 * another statement's row. The birth declarations now name both halves, so the fold answers, and a
 * name the log never declared is `undefined`: the relationship is SKIPPED, exactly as an unknown
 * endpoint always was, because inventing an entity for a name is what this writer must not do.
 *
 * @param declared - The log's nodes, keyed by lower-cased name.
 * @param name - The endpoint as the proposal spelled it.
 * @returns The endpoint's identity and id, or `undefined` when no declaration states it.
 */
function resolveEndpoint(
  declared: ReadonlyMap<string, KgNodeState>,
  name: string,
): DeclaredEndpoint | undefined {
  return declaredEndpointIn(declared, name);
}

/**
 * Upserts one relationship.
 *
 * @returns `false` when either endpoint cannot be resolved, in which case the
 *   relationship is skipped rather than inventing an entity for the name.
 */
async function absorbRelationship(
  state: KgGraphState,
  relationship: BackfeedRelationshipProposalDto,
  declared: ReadonlyMap<string, KgNodeState>,
  emitter: KgEmitter,
  markers: ReviewMarkers,
): Promise<KgGraphState | undefined> {
  const from = resolveEndpoint(declared, relationship.from_entity);
  const to = resolveEndpoint(declared, relationship.to_entity);

  if (from === undefined || to === undefined) {
    return undefined;
  }

  // The slot the approved INSERT targets binds no force column, so its identity is the null-force
  // tuple — the very tuple the `on conflict` used to name. A slot stored with a stated polarity or
  // modality is a DIFFERENT subject (S3, S14), and the fold's stream key keeps them apart by
  // construction rather than by `nulls not distinct` in a WHERE clause.
  const claim = {
    from: from.identityKey,
    to: to.identityKey,
    type: relationship.type,
    polarity: null,
    modality: null,
  };
  const slot = state.edges.get(edgeKeyOf(claim));
  // A free slot is a DECLARATION, an occupied one a CORROBORATION (R1, R2) — asked of the projection,
  // and asked BEFORE the fact, because afterwards every slot is occupied.
  // ONE derivation of the row's address (S26): minted when the slot is free, the declared one when it
  // is not, exactly as `unique_edge_per_stack` keeps the row that was already there.
  const edgeId = slot?.id ?? declaredRowId();
  return await stateReviewedEdge(
    emitter,
    state,
    relationship,
    claim,
    reviewProvenance(markers),
    slot === undefined,
    edgeId,
  );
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

  // One emitter for the proposal: the rows and the facts that state them commit or roll back
  // together, and its version map is what makes two events of one stream agree inside this
  // transaction (S8, `kg-events/emitter.ts`).
  const emitter = createKgEmitter(tx, stackId);
  const markers: ReviewMarkers = {
    sourceKind: BACKFEED_SOURCE_KIND,
    pipeline: HUMAN_REVIEW_PIPELINE,
  };

  // The projection this proposal decides from, folded ONCE through the caller's transaction and kept
  // current by every arm below (`emitAndApply`), so the second proposal of one name sees the first.
  let state = await foldedStack(tx, stackId);

  for (const entity of entities) {
    const existing = findExistingEntity(state, entity.name);
    // The id a row is created with is minted and stated inside these arms (S26); nothing else in the
    // proposal needs it now that the endpoints resolve from the LOG rather than from a name→id map.
    state =
      existing === undefined
        ? await insertEntity(state, entity, emitter, markers)
        : await updateEntity(state, entity, existing, emitter, markers);
  }

  let relationshipsAbsorbed = 0;
  if (relationships.length > 0) {
    // The log's own name→id map, read AFTER the entity loop above: the declarations this proposal
    // just made are in the state the loop handed on (S26).
    const declared = declaredNodesByName(state);
    for (const relationship of relationships) {
      const next = await absorbRelationship(state, relationship, declared, emitter, markers);
      if (next === undefined) continue;
      state = next;
      relationshipsAbsorbed += 1;
    }
  }

  // ONE projector call: the log folded and stated as the tables (S13).
  await projectStack(tx, stackId);

  return { entitiesAbsorbed: entities.length, relationshipsAbsorbed };
}