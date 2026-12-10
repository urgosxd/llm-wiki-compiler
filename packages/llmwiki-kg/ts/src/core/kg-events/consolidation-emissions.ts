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
 * ## What is deliberately absent
 *
 * No merge rule, no confidence arithmetic and no class precedence: an arm below states the fact the
 * write path produced, and the fold applies R1-R6. Nothing here reads the clock or the database
 * except {@link endpointKeys}, which reads the entity identities the events must name because a
 * database-owned uuid cannot be rebuilt from the log (B2).
 */
import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

import { deriveIdentityKey } from "../identity/key.js";
import { forceColumnsOf } from "../relationship-edge-slot.js";
import type { SupportBearingNames } from "../graph-support.js";
import type { ConsolidationEntity, ConsolidationRelationship } from "../document-consolidation.js";
import { edgeAttachment, edgeCorroboration, edgeDeclaration } from "./emissions.js";
import { nodeAttachment, nodeCorroboration, nodeDeclaration, nodeVerdict } from "./emissions.js";
import type { KgEmitter } from "./emitter.js";
import type { EdgeClaim } from "./vocabulary.js";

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
 * @param extractedByModel - The model the INSERT bound, so the declaration states the ROW's value.
 */
export async function stateEntity(
  emitter: KgEmitter,
  documentId: string,
  entity: ConsolidationEntity,
  existing: StoredIdentity | undefined,
  contributed: boolean,
  extractedByModel: string | null,
): Promise<void> {
  if (existing === undefined) {
    const identityKey = declaredIdentityKey(entity);
    await emitter.emit(nodeDeclaration(entity, identityKey, documentId, extractedByModel));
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
 * Every endpoint's DOMAIN identity, keyed by the FOLDED NAME the relationship pass looks up.
 *
 * The events name endpoints by `identity_key` and never by uuid: `id` is database-owned and cannot
 * be rebuilt from the log (B2). One read per pass rather than one per edge, and read here rather
 * than carried on the entity pass's map, so a caller holding a map of its own — a backfeed, a
 * repair, a hand-built fixture — is served the same way as the document path.
 *
 * @param tx - Transaction carrying the read.
 * @param stackId - The Stack whose entities are read.
 * @param relationships - The assertions about to be written.
 * @param nameToId - Folded entity name → entity row id.
 * @returns Folded entity name → identity_key, for the endpoints these assertions name.
 */
export async function endpointKeys(
  tx: DatabaseHandle,
  stackId: string,
  relationships: readonly ConsolidationRelationship[],
  nameToId: ReadonlyMap<string, string>,
): Promise<ReadonlyMap<string, string>> {
  const names = new Set<string>();
  for (const relationship of relationships) {
    names.add(relationship.fromEntityName.toLowerCase());
    names.add(relationship.toEntityName.toLowerCase());
  }
  const ids = new Set<string>();
  for (const name of names) {
    const id = nameToId.get(name);
    if (id !== undefined) ids.add(id);
  }
  if (ids.size === 0) return new Map();
  const list = sql.join([...ids].map((id) => sql`${id}`), sql`, `);
  const rows = await tx.execute<{ id: string; identity_key: string }>(sql`
    select id, identity_key from ontology_entities
    where stack_id = ${stackId} and id in (${list})
  `);
  const byId = new Map(rows.map((row) => [row.id, row.identity_key]));
  return new Map(
    [...names].flatMap((name) => {
      const key = byId.get(nameToId.get(name) ?? "");
      return key === undefined ? [] : [[name, key] as const];
    }),
  );
}

/**
 * One endpoint's identity key, refused rather than guessed when the row states none.
 *
 * `identity_key` is `NOT NULL` on both tables, so an absent entry means the id names no row at all
 * and no stream can be derived for the edge. Stating the edge anyway would put it on a stream no
 * rebuild could find, which is the silent divergence this feature exists to remove.
 *
 * @param endpoints - Folded entity name → identity_key for the endpoints in scope.
 * @param name - The endpoint as the document spelled it.
 * @returns Its identity key.
 * @throws {Error} When the endpoint names no entity row of this Stack.
 */
function endpointKeyOf(endpoints: ReadonlyMap<string, string>, name: string): string {
  const key = endpoints.get(name.toLowerCase());
  if (key === undefined) {
    throw new Error(`the endpoint "${name}" states no identity_key, so its edge names no stream`);
  }
  return key;
}

/**
 * The five components that identify one edge, in domain identity rather than row ids.
 *
 * The force is read with the same pure function the statement used, so the claim states exactly the
 * pair the row carries — including the two NULLs a relationship that states no force produces.
 *
 * @param relationship - The assertion, for its endpoints, label and force.
 * @param endpoints - Folded entity name → identity_key for the endpoints in scope.
 * @returns The claim every event for this edge states.
 */
function edgeClaimOf(
  relationship: ConsolidationRelationship,
  endpoints: ReadonlyMap<string, string>,
): EdgeClaim {
  const force = forceColumnsOf(relationship.polarity, relationship.modality);
  return {
    from: endpointKeyOf(endpoints, relationship.fromEntityName),
    to: endpointKeyOf(endpoints, relationship.toEntityName),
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
 * @param endpoints - Folded entity name → identity_key for the endpoints in scope.
 * @param stored - The row the slot already held, or `undefined` when the slot was free.
 * @param names - The entity pass's map, which carries the document id when there is one.
 * @param attributed - Whether the attribution insert actually inserted.
 * @param extractedByModel - The model the INSERT bound, so a DECLARATION states the ROW's value.
 */
export async function stateEdge(
  emitter: KgEmitter,
  relationship: ConsolidationRelationship,
  endpoints: ReadonlyMap<string, string>,
  stored: StoredIdentity | undefined,
  names: SupportBearingNames,
  attributed: boolean,
  extractedByModel: string | null,
): Promise<void> {
  const documentId = names.documentId;
  if (documentId === undefined) return;
  const claim = edgeClaimOf(relationship, endpoints);
  const fact =
    stored === undefined
      ? edgeDeclaration(relationship, claim, incomingIdentityKey(relationship), documentId, extractedByModel)
      : edgeCorroboration(relationship, claim, documentId);
  await emitter.emit(fact);
  if (attributed) await emitter.emit(edgeAttachment(claim, documentId));
}
