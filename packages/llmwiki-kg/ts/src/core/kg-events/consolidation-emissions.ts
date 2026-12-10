/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/consolidation-emissions.ts
 * @description What the log states about one consolidation write: the two identities the write path
 * must state verbatim, and the event sequence each arm of a write becomes.
 *
 * ## Why this is a separate module and not more code in `document-consolidation.ts`
 *
 * Two reasons, and the second is not ceremonial. The first is that it is a different reason to
 * change: `document-consolidation.ts` decides what the ROW becomes (its SQL, its confidence
 * arithmetic, its class rules), and this module decides what the LOG says about the same decision.
 * During the migration both exist and they must agree; at the flip (T7) the row half is deleted and
 * this half becomes the command's output. The second is measurable: the write path sits exactly at
 * the house `max-lines` cap, so anything added there is a line that has to come out somewhere else —
 * the honest place is a module about the log.
 *
 * ## Why the two derivations live here
 *
 * `declaredIdentityKey` and `incomingIdentityKey` are not conveniences: both are the value the log
 * must state for a stream key to agree with the row (S4). They were private to the write path while
 * the write path was the only reader; now that the events state them too, one definition serves
 * both, and a divergence between "the key bound into the SQL" and "the key the declaration states"
 * is impossible by construction rather than by care.
 *
 * ## Why the endpoints come from the LOG (S26)
 *
 * `declaredEndpoints` replaces a `select id, identity_key from ontology_entities where id in (…)`:
 * the births of both endpoints are events, so the fold of the log already knows which identity a
 * name belongs to AND which row id it was created with. Reading the table for that was the last
 * order coupling in this pass — the projection depended on another statement having landed — and an
 * endpoint the log never declared is now refused BY NAME (`declared-ids.ts`) instead of resolved.
 *
 * ## What is deliberately absent
 *
 * No merge rule, no confidence arithmetic and no class precedence: an arm below states the fact the
 * write path produced, and the fold applies R1-R6. Nothing here reads the clock, and the one read it
 * does perform is the log itself.
 */
import type { DatabaseHandle } from "@repo/foundation";
import { sql } from "drizzle-orm";

import { deriveIdentityKey } from "../identity/key.js";
import { forceColumnsOf } from "../relationship-edge-slot.js";
import type { SupportBearingNames } from "../graph-support.js";
import type { ConsolidationEntity, ConsolidationRelationship } from "../document-consolidation.js";
import {
  declaredEndpointByName,
  declaredNodesByName,
  foldedStack,
} from "./declared-ids.js";
import { GENESIS_REPAIR } from "./declared-ids.js";
import type { DeclaredEndpoint, EndpointRepair } from "./declared-ids.js";
import { edgeAttachment, edgeCorroboration, edgeDeclaration } from "./emissions.js";
import { nodeAttachment, nodeCorroboration, nodeDeclaration, nodeVerdict } from "./emissions.js";
import type { KgEmitter } from "./emitter.js";
import type { DeclarationFacts, EdgeClaim } from "./vocabulary.js";

/** The row a mention already occupies, on the one column the events need: its stored identity. */
export interface StoredIdentity {
  readonly identity_key: string;
}

/**
 * The identity key an entity row is INSERTED with (S4).
 *
 * `identity_key` is fixed at declaration, so the command layer states it instead of leaving it to a
 * default: the `fill_identity_key` trigger fires on INSERT only now, and nothing recalculates a key
 * afterwards. A supplied key is honoured VERBATIM; an absent or blank one is derived here by
 * {@link deriveIdentityKey}, which is byte-identical to the `lower(btrim(name))` the trigger writes
 * and to the backfill every existing row got its key from. Blank reads as absent because a blank key
 * names no identity — which is how the trigger always read it too.
 *
 * @param entity - One extracted entity, with the key its caller resolved if it resolved one.
 * @returns The key the row must carry, and the key its `NodeDeclared` states.
 */
export function declaredIdentityKey(entity: {
  readonly name: string;
  readonly identityKey?: string;
}): string {
  const supplied = entity.identityKey;
  return supplied === undefined || supplied.trim() === ""
    ? deriveIdentityKey({ name: entity.name })
    : supplied;
}

/**
 * The identity key an incoming relationship states.
 *
 * Mirrors `kg_relationship_identity_key`: the supplied key verbatim, otherwise
 * `lower(btrim(predicate))` with `type` standing in when no predicate was written. Two readers use
 * it and they must agree: the collision check COMPARES it against the stored key, and an
 * `EdgeDeclared` STATES it, so a divergence would put the log's stream and the row's key apart.
 *
 * @param relationship - One extracted relationship, with its optional key.
 * @returns The key the row will carry.
 */
export function incomingIdentityKey(relationship: ConsolidationRelationship): string {
  if (relationship.identityKey !== undefined) return relationship.identityKey;
  const predicate = (relationship.predicate ?? relationship.type).trim();
  return (predicate === "" ? relationship.type : predicate).toLowerCase();
}

/**
 * State what one entity write decided.
 *
 * The three arms are the three write paths, and the ORDER inside each is the order the write path
 * decided them in: a declaration before the attribution it carries, and an attribution before the
 * corroboration it gated.
 *
 * - a NEW row is a `NodeDeclared` plus the class the INSERT bound plus a `DocumentAttached`;
 * - a NEW contribution to an existing row is a `DocumentAttached`, a `NodeCorroborated` and the
 *   class the UPDATE bound;
 * - a REPLAY (no statement ran at all) states nothing, because the write path decided nothing.
 *
 * @param emitter - The transaction's emitter.
 * @param documentId - The document this pass is writing for.
 * @param entity - The entity as the document asserted it.
 * @param existing - The row the identity already occupied, or `undefined` for a new row.
 * @param contributed - Whether the contribution row was actually inserted.
 * @param facts - The row's id and the model the INSERT bound, read by the declaration arm only.
 */
export async function stateEntity(
  emitter: KgEmitter,
  documentId: string,
  entity: ConsolidationEntity,
  existing: StoredIdentity | undefined,
  contributed: boolean,
  facts: DeclarationFacts,
): Promise<void> {
  if (existing === undefined) {
    const identityKey = declaredIdentityKey(entity);
    await emitter.emit(nodeDeclaration(entity, identityKey, documentId, facts));
    await stateVerdict(emitter, entity, identityKey);
    if (contributed) await emitter.emit(nodeAttachment(identityKey, documentId));
    return;
  }
  if (!contributed) return;
  const identityKey = existing.identity_key;
  await emitter.emit(nodeAttachment(identityKey, documentId));
  await emitter.emit(nodeCorroboration(entity, identityKey, documentId));
  await stateVerdict(emitter, entity, identityKey);
}

/**
 * The class the same statement bound, as its own event when the vocabulary has one for it.
 *
 * @param emitter - The transaction's emitter.
 * @param entity - The entity, with the class its caller decided.
 * @param identityKey - The identity both events land on.
 */
async function stateVerdict(
  emitter: KgEmitter,
  entity: ConsolidationEntity,
  identityKey: string,
): Promise<void> {
  const verdict = nodeVerdict(entity, identityKey);
  if (verdict !== undefined) await emitter.emit(verdict);
}

/**
 * The repair for an endpoint row the log does not cover, naming the DOCUMENT that supports it when one does.
 *
 * The refusal is only actionable if it says what to do, and the cheapest true answer is the document the
 * operator can re-ingest: the row's own attribution names it. When no document supports the row — a
 * hand-written row, an imported one, a backfeed with no source — the honest answer is that it is outside
 * the log's coverage, and the genesis backfill is the command that covers it (S27).
 *
 * @param tx - Transaction carrying the read.
 * @param stackId - The Stack the row belongs to.
 * @param entityId - The row the extraction named.
 * @returns The repair, with the supporting documents quoted when there are any.
 */
async function repairFor(
  tx: DatabaseHandle,
  stackId: string,
  entityId: string,
): Promise<EndpointRepair> {
  const rows = await tx.execute<{ readonly name: string | null }>(sql`
    select coalesce(document.filename, document.storage_path) as name
    from entity_source_documents attribution
    join stack_documents document on document.id = attribution.document_id
    where attribution.entity_id = ${entityId} and attribution.stack_id = ${stackId}
    order by attribution.contributed_at, document.id
    limit 3
  `);
  const sources = rows.flatMap((row) => (row.name === null ? [] : [row.name]));
  if (sources.length === 0) {
    return {
      ...GENESIS_REPAIR,
      undeclared:
        "the row is outside this log's coverage and no document supports it: run the genesis " +
        "backfill for the Stack (backfillGenesis)",
    };
  }
  const quoted = sources.map((name) => `"${name}"`).join(", ");
  return {
    ...GENESIS_REPAIR,
    undeclared:
      `re-ingest the document that supports it (${quoted}), or run the genesis backfill for the ` +
      "Stack (backfillGenesis)",
  };
}

/**
 * Every endpoint this pass must name, resolved from the LOG rather than from the table (S26).
 *
 * One fold per pass rather than one per edge, and the map it returns carries BOTH halves the pass
 * needs: the identity the edge claim states and the row id its foreign key holds. A name the pass
 * holds in `known` but the log never declared is REFUSED by that name, with the repair an operator can
 * perform (S27) — the row exists and no event describes it, so a rebuild could not reproduce the edge
 * that names it.
 *
 * An endpoint the extraction never emitted is not in `known` and is therefore absent from the map;
 * the caller SKIPS such an edge, which is the behaviour `consolidate_relationships` has always had
 * (an edge naming an entity the extractor never produced is dropped, never invented).
 *
 * @param tx - Transaction carrying the log read.
 * @param stackId - The Stack whose log is folded.
 * @param relationships - The assertions about to be written.
 * @param known - Folded entity name → row id, as this pass's entity half built it.
 * @returns Lower-cased endpoint name → its identity and id, for the endpoints in scope.
 * @throws {Error} Naming an endpoint the log declares no id for, and the repair.
 */
export async function declaredEndpoints(
  tx: DatabaseHandle,
  stackId: string,
  relationships: readonly ConsolidationRelationship[],
  known: ReadonlyMap<string, string>,
): Promise<ReadonlyMap<string, DeclaredEndpoint>> {
  // Lower-cased key → the way the DOCUMENT spelled it, kept so a refusal quotes an actionable name
  // rather than the folded key it was looked up by.
  const spelled = new Map<string, string>();
  for (const relationship of relationships) {
    for (const name of [relationship.fromEntityName, relationship.toEntityName]) {
      const key = name.toLowerCase();
      if (!spelled.has(key)) spelled.set(key, name);
    }
  }
  const inScope = [...spelled].filter(([key]) => known.has(key));
  if (inScope.length === 0) return new Map();
  const declared = declaredNodesByName(await foldedStack(tx, stackId));
  const resolved = new Map<string, DeclaredEndpoint>();
  for (const [key, name] of inScope) {
    const entityId = known.get(key) ?? "";
    const repair = await repairFor(tx, stackId, entityId);
    resolved.set(key, declaredEndpointByName(declared, name, repair));
  }
  return resolved;
}

/**
 * The five components that identify one edge, in domain identity rather than row ids.
 *
 * The force is read with the same pure function the statement used, so the claim states exactly the
 * pair the row carries — including the two NULLs a relationship that states no force produces.
 *
 * @param relationship - The assertion, for its label and force.
 * @param from - The subject endpoint, as the log declares it.
 * @param to - The object endpoint, as the log declares it.
 * @returns The claim every event for this edge states.
 */
export function edgeClaimOf(
  relationship: ConsolidationRelationship,
  from: DeclaredEndpoint,
  to: DeclaredEndpoint,
): EdgeClaim {
  const force = forceColumnsOf(relationship.polarity, relationship.modality);
  return {
    from: from.identityKey,
    to: to.identityKey,
    type: relationship.type,
    polarity: force.polarity,
    modality: force.modality,
  };
}

/**
 * State what one relationship write decided.
 *
 * A FREE slot is an `EdgeDeclared`; an occupied one is an `EdgeCorroborated`, because the upsert ran
 * either way and a re-statement of one edge is a corroboration even from the same document (R1 and
 * R2 apply to it). The attribution follows the fact, and only when the support row is NEW: a replay
 * of one document corroborates the edge and attributes nothing.
 *
 * Nothing is stated when the caller holds NO document: every edge event names the document that
 * stated the assertion and the vocabulary has no form for an unknown one, so a document-less caller
 * writes its rows and states nothing — a caller outside B1's compared population.
 *
 * @param emitter - The transaction's emitter.
 * @param relationship - The assertion the upsert wrote.
 * @param claim - The five identity components the events state, resolved from the log.
 * @param stored - The row the slot already held, or `undefined` when the slot was free.
 * @param names - The entity pass's map, which carries the document id when there is one.
 * @param attributed - Whether the attribution insert actually inserted.
 * @param facts - The edge row's id and the model the INSERT bound, read by the declaration arm only.
 */
export async function stateEdge(
  emitter: KgEmitter,
  relationship: ConsolidationRelationship,
  claim: EdgeClaim,
  stored: StoredIdentity | undefined,
  names: SupportBearingNames,
  attributed: boolean,
  facts: DeclarationFacts,
): Promise<void> {
  const documentId = names.documentId;
  if (documentId === undefined) return;
  const fact =
    stored === undefined
      ? edgeDeclaration(relationship, claim, incomingIdentityKey(relationship), documentId, facts)
      : edgeCorroboration(relationship, claim, documentId);
  await emitter.emit(fact);
  if (attributed) await emitter.emit(edgeAttachment(claim, documentId));
}
