/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/writer-emissions.ts
 * @description The payloads the four writers S20a added state: an approved proposal, a compiled
 * description, and the two catalog decisions — plus the two reads those payloads need because a
 * database-owned uuid cannot be rebuilt from the log (B2).
 *
 * ## Why this is a separate module from `emissions.ts`
 *
 * Same split, same reason as `folds-writers.ts` against `folds.ts`: `emissions.ts` is the document
 * path — one document asserts a node, an edge and their class — and these are the facts of the
 * writers that are NOT a document. Keeping them apart is what lets a reader check one family
 * without re-reading the other, and it keeps `core/consolidation.ts` (which sits near the house line
 * cap) to one call per arm instead of a payload literal per arm.
 *
 * ## Why the payloads are built from the values the STATEMENT bound
 *
 * An event states the fact the write decided, never a second decision. Every builder below takes the
 * values the SQL just wrote — the confidence the approval computed, the text the model compiled, the
 * columns the catalog decision set — and adds nothing: no merge (that is `merges.ts`, applied by the
 * fold), no default the statement did not apply, no clock.
 *
 * The one place this needs care is `provenance`. The document path leaves `verified`, `source_kind`
 * and `pipeline` at their column defaults, so its payloads omit `provenance`; the backfeed writer
 * sets all three, so {@link reviewProvenance} states them. A rebuild writes an absent `provenance`
 * as the column defaults and a stated one as the stated values, which is why the field is optional
 * rather than why a second declaration kind exists.
 *
 * ## Why two functions here read the database, and what they read
 *
 * `identityKeysOf` and `edgeClaimOfRow` read the identities the events must NAME. An edge event
 * states `(from identity_key, to identity_key, type, polarity, modality)` and a uuid is not part of
 * that tuple; the backfeed arm holds two row ids and the classification arm holds one, so each gets
 * one read here, in a module about the log, instead of a second SQL literal in a writer that is
 * already the size it is. Nothing here reads a clock, and nothing here decides what a fact is.
 */
import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

import type {
  ClassificationState,
  CompatibilityState,
  SupportState,
} from "../../schema-open-classification.js";
import type { KgEmitter } from "./emitter.js";
import { ACCEPTED_CLASS } from "./vocabulary.js";
import type {
  EdgeClaim,
  EdgeClassificationRecordedPayload,
  EdgeCorroboratedPayload,
  EdgeDeclaredPayload,
  JsonValue,
  KgClassification,
  KgEdgeClassification,
  KgProvenance,
  NodeApprovedPayload,
  NodeClassificationRecordedPayload,
  NodeDeclaredPayload,
  NodeDescriptionSynthesizedPayload,
} from "./vocabulary.js";

/** The three review markers an approved proposal writes, as one value. */
export interface ReviewMarkers {
  /** `source_kind` the approval writes. */
  readonly sourceKind: string;
  /** `pipeline` the approval writes. */
  readonly pipeline: string;
}

/** One node as the backfeed INSERT binds it, on the columns a declaration states. */
export interface ReviewedNode {
  readonly name: string;
  readonly type: string;
  readonly description: string | null;
  readonly confidence: number;
}

/** One edge as the backfeed upsert binds it, on the columns an edge event states. */
export interface ReviewedEdge {
  readonly type: string;
  readonly description: string | null;
  readonly confidence: number;
}

/** The properties the backfeed INSERT never binds, so the row keeps the column default `{}`. */
const NO_PROPERTIES: Readonly<Record<string, JsonValue>> = {};

/**
 * The review markers, as the payload states them.
 *
 * `verified` is not a parameter: both statements in `core/consolidation.ts` bind a literal `true`,
 * and a marker the reviewer's approval did not set is not a fact this module should be able to
 * invent.
 *
 * @param markers - The `source_kind` and `pipeline` the writer bound.
 * @returns The provenance triple.
 */
export function reviewProvenance(markers: ReviewMarkers): KgProvenance {
  return { verified: true, sourceKind: markers.sourceKind, pipeline: markers.pipeline };
}

/**
 * `NodeDeclared` for an approved proposal that inserted a NEW row.
 *
 * `documentId: null` is the fact, not an omission: a backfeed item is a reviewer's statement, and
 * no source document supports it. The class is the column default, because the INSERT does not bind
 * a verdict column at all.
 *
 * @param node - The entity the proposal declared.
 * @param identityKey - The key the row is fixed at: the same one its INSERT leaves to the trigger.
 * @param provenance - The review markers the INSERT bound.
 * @returns The declaration.
 */
export function reviewedNodeDeclaration(
  node: ReviewedNode,
  identityKey: string,
  provenance: KgProvenance,
): NodeDeclaredPayload {
  return {
    eventType: "NodeDeclared",
    identityKey,
    name: node.name,
    type: node.type,
    description: node.description,
    confidence: node.confidence,
    properties: NO_PROPERTIES,
    documentId: null,
    class: ACCEPTED_CLASS,
    provenance,
    // The backfeed INSERT binds no `extracted_by_model` (measured on the oracle: an absorbed row
    // reads NULL), so the declaration states the ABSENCE, never the current configuration (S25).
    extractedByModel: null,
  };
}

/**
 * `NodeApproved` for an approved proposal that absorbed into an existing row.
 *
 * Both fields are the INCOMING facts: the proposal's confidence (which the fold records, not
 * assigns) and its description candidate. The `+0.1` and the longer-wins comparison are the fold's,
 * exactly as they are the statement's.
 *
 * @param identityKey - The identity the row already occupied.
 * @param node - The entity the proposal stated.
 * @param provenance - The review markers the UPDATE bound.
 * @returns The approval.
 */
export function nodeApproval(
  identityKey: string,
  node: ReviewedNode,
  provenance: KgProvenance,
): NodeApprovedPayload {
  return {
    eventType: "NodeApproved",
    identityKey,
    confidence: node.confidence,
    description: node.description,
    provenance,
  };
}

/**
 * The identity key the edge INSERT's trigger derives, derived the same way here.
 *
 * `kg_relationship_identity_key` writes `lower(btrim(predicate))` and the backfeed INSERT lists no
 * `predicate`, so the trigger fills it from `type` — which makes the stored key the folded type. S4's
 * one derivation is reused rather than restated, and the Unicode-casing limit `identity/key.ts`
 * records applies to it here too.
 *
 * @param predicate - The verb the row will carry as its predicate.
 * @returns The key the row stores.
 */
function predicateIdentityKey(predicate: string): string {
  return predicate.trim().toLowerCase();
}

/**
 * `EdgeDeclared` for an approved proposal that opened a new edge slot.
 *
 * @param claim - The five components that identify the edge, in domain identity keys.
 * @param relationship - The edge the proposal asserted.
 * @param provenance - The review markers the INSERT bound.
 * @returns The declaration.
 */
function reviewedEdgeDeclaration(
  claim: EdgeClaim,
  relationship: ReviewedEdge,
  provenance: KgProvenance,
): EdgeDeclaredPayload {
  return {
    eventType: "EdgeDeclared",
    ...claim,
    predicate: relationship.type,
    identityKey: predicateIdentityKey(relationship.type),
    description: relationship.description,
    confidence: relationship.confidence,
    documentId: null,
    class: ACCEPTED_CLASS,
    provenance,
    // The backfeed INSERT binds no `extracted_by_model` at all (measured on the oracle: an absorbed
    // row reads NULL), so the declaration states the ABSENCE and not the current configuration.
    extractedByModel: null,
  };
}

/**
 * `EdgeCorroborated` for an approved proposal that landed on a declared slot.
 *
 * No predicate and no identity key: R6 is that the first predicate survives a collision, so this
 * payload carries no field in which a later approval could rewrite one.
 *
 * @param claim - The five components that identify the edge.
 * @param relationship - The edge the proposal asserted.
 * @param provenance - The review markers the UPDATE bound.
 * @returns The corroboration.
 */
function reviewedEdgeCorroboration(
  claim: EdgeClaim,
  relationship: ReviewedEdge,
  provenance: KgProvenance,
): EdgeCorroboratedPayload {
  return {
    eventType: "EdgeCorroborated",
    ...claim,
    confidence: relationship.confidence,
    description: relationship.description,
    documentId: null,
    class: ACCEPTED_CLASS,
    provenance,
  };
}

/**
 * `NodeDescriptionSynthesized` for one compiled description.
 *
 * @param identityKey - The node the description belongs to.
 * @param description - The text the statement wrote, verbatim: an empty result replaces too.
 * @returns The fact.
 */
export function synthesizedDescription(
  identityKey: string,
  description: string,
): NodeDescriptionSynthesizedPayload {
  return { eventType: "NodeDescriptionSynthesized", identityKey, description };
}

/** The classifier's readout, as the two `jev_*` writers bind it. */
export interface DecisionReadout {
  readonly choice: string;
  readonly confidence: number;
  readonly topProbability: number;
  readonly model: string;
}

/** One catalog decision, on the columns the two `apply*Decision` statements write. */
export interface DecisionFacts {
  readonly classificationState: ClassificationState;
  readonly canonicalType: string | null;
  readonly supportState: SupportState | null;
  readonly readout: DecisionReadout | null;
  readonly catalogVersion: string;
}

/**
 * One decision as the payload carries it.
 *
 * `jevModel` is the fallback the statement applies (`readout?.model ?? context.jevModel`), so the
 * payload states the value the column received rather than the value the vendor echoed — a
 * divergence here would be a log that rebuilds a different `jev_model` than the row holds.
 *
 * @param decision - The validated decision.
 * @param classifierVersion - Our label for the stage, as the statement wrote it.
 * @param jevModel - The run's model, for a decision whose readout names none.
 * @returns The classification value both kinds carry.
 */
export function decisionClassification(
  decision: DecisionFacts,
  classifierVersion: string,
  jevModel: string,
): KgClassification {
  const readout = decision.readout;
  return {
    state: decision.classificationState,
    canonicalType: decision.canonicalType,
    supportState: decision.supportState,
    readout: {
      choice: readout?.choice ?? null,
      confidence: readout?.confidence ?? null,
      topProbability: readout?.topProbability ?? null,
      model: readout?.model ?? jevModel,
    },
    catalogVersion: decision.catalogVersion,
    classifierVersion,
  };
}

/**
 * `NodeClassificationRecorded` for one node decision.
 *
 * @param identityKey - The node the catalog decided about.
 * @param classification - The decision, as {@link decisionClassification} read it.
 * @returns The fact.
 */
export function nodeClassification(
  identityKey: string,
  classification: KgClassification,
): NodeClassificationRecordedPayload {
  return { eventType: "NodeClassificationRecorded", identityKey, classification };
}

/**
 * `EdgeClassificationRecorded` for one edge decision: the same columns plus `compatibility`.
 *
 * @param claim - The five components that identify the edge slot.
 * @param classification - The decision.
 * @param compatibility - The endpoint-compatibility verdict, which only the edge table has.
 * @returns The fact.
 */
export function edgeClassification(
  claim: EdgeClaim,
  classification: KgClassification,
  compatibility: CompatibilityState | null,
): EdgeClassificationRecordedPayload {
  const withCompatibility: KgEdgeClassification = { ...classification, compatibility };
  return {
    eventType: "EdgeClassificationRecorded",
    ...claim,
    classification: withCompatibility,
  };
}

/** One row id, resolved to its domain identity. A type alias because `execute` binds it as a row. */
type StoredIdentityRow = {
  readonly id: string;
  readonly identityKey: string;
};

/**
 * Every identity key among `ids`, read once.
 *
 * @param tx - Transaction carrying the read.
 * @param stackId - The Stack every row must belong to.
 * @param ids - The row ids a fact names.
 * @returns Row id → `identity_key`, for the ids that name a row of this Stack.
 */
async function identityKeysOf(
  tx: DatabaseHandle,
  stackId: string,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const rows = await tx.execute<StoredIdentityRow>(sql`
    select id, identity_key as "identityKey" from ontology_entities
    where stack_id = ${stackId} and id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
  `);
  return new Map(rows.map((row) => [row.id, row.identityKey]));
}

/**
 * Whether the edge slot an approved proposal will land on is already occupied.
 *
 * Asked BEFORE the upsert, because afterwards every slot is occupied. The backfeed INSERT binds no
 * force column, so the slot it targets is the null-force one — the very tuple its `on conflict`
 * names — and a slot stored with a stated polarity or modality is a DIFFERENT subject (S3, S14),
 * which is why `nulls not distinct` is what makes this read agree with the statement.
 *
 * @param tx - Transaction carrying the read.
 * @param stackId - The Stack both endpoints belong to.
 * @param endpoints - The two endpoint row ids.
 * @param type - The edge's label.
 * @returns `true` when the row already exists, i.e. the upsert's conflict arm will run.
 */
export async function edgeSlotOccupied(
  tx: DatabaseHandle,
  stackId: string,
  endpoints: { readonly fromId: string; readonly toId: string },
  type: string,
): Promise<boolean> {
  const rows = await tx.execute<{ readonly id: string }>(sql`
    select id from ontology_relationships
    where stack_id = ${stackId}
      and from_entity_id = ${endpoints.fromId}
      and to_entity_id = ${endpoints.toId}
      and type = ${type}
      and polarity is null
      and modality is null
  `);
  return rows.length > 0;
}

/**
 * One stored edge's identity tuple. A type alias, not an interface: `execute` binds its row type to
 * `Record<string, unknown>`, which an interface has no implicit index signature for.
 */
type StoredEdgeClaimRow = {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
};

/**
 * The five components one stored edge names, in domain identity rather than row ids.
 *
 * @param tx - Transaction carrying the read.
 * @param stackId - The Stack the edge must belong to.
 * @param edgeId - The edge row's id.
 * @returns The claim, or `undefined` when the row is not this Stack's.
 */
export async function edgeClaimOfRow(
  tx: DatabaseHandle,
  stackId: string,
  edgeId: string,
): Promise<EdgeClaim | undefined> {
  const rows = await tx.execute<StoredEdgeClaimRow>(sql`
    select source_entity.identity_key as "from",
           target_entity.identity_key as "to",
           edge.type, edge.polarity, edge.modality
    from ontology_relationships edge
    join ontology_entities source_entity on source_entity.id = edge.from_entity_id
    join ontology_entities target_entity on target_entity.id = edge.to_entity_id
    where edge.stack_id = ${stackId} and edge.id = ${edgeId}
  `);
  return rows[0];
}

/**
 * State one approved proposal's edge arm, whichever arm the upsert took.
 *
 * @param tx - Transaction carrying the read of the endpoints' identities.
 * @param emitter - The transaction's emitter.
 * @param stackId - The Stack both endpoints belong to.
 * @param endpoints - The two endpoint row ids.
 * @param relationship - The edge the proposal asserted.
 * @param provenance - The review markers the statement bound.
 * @param declared - `true` for the INSERT arm, `false` for the conflict arm.
 * @throws {Error} When an endpoint states no identity, so the edge would name no stream.
 */
export async function stateReviewedEdge(
  tx: DatabaseHandle,
  emitter: KgEmitter,
  stackId: string,
  endpoints: { readonly fromId: string; readonly toId: string },
  relationship: ReviewedEdge,
  provenance: KgProvenance,
  declared: boolean,
): Promise<void> {
  const keys = await identityKeysOf(tx, stackId, [endpoints.fromId, endpoints.toId]);
  const from = keys.get(endpoints.fromId);
  const to = keys.get(endpoints.toId);
  if (from === undefined || to === undefined) {
    throw new Error("an endpoint of the approved relationship states no identity_key");
  }
  const claim: EdgeClaim = {
    from,
    to,
    type: relationship.type,
    polarity: null,
    modality: null,
  };
  await emitter.emit(
    declared
      ? reviewedEdgeDeclaration(claim, relationship, provenance)
      : reviewedEdgeCorroboration(claim, relationship, provenance),
  );
}
