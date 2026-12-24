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

import { canonicalEntityName } from "../catalog/canonical-entity.js";
import { deriveIdentityKey } from "../identity/key.js";
import { forceColumnsOf } from "../relationship-edge-slot.js";
import type { SupportBearingNames } from "../graph-support.js";
import type { ConsolidationEntity, ConsolidationRelationship } from "../document-consolidation.js";
import {
  declaredEndpointByKeys,
  declaredNodesByName,
  foldedStack,
} from "./declared-ids.js";
import { GENESIS_REPAIR } from "./declared-ids.js";
import type { DeclaredEndpoint, EndpointRepair } from "./declared-ids.js";
import { edgeAttachment, edgeCorroboration, edgeDeclaration } from "./emissions.js";
import { nodeAttachment, nodeCorroboration, nodeDeclaration, nodeVerdict } from "./emissions.js";
import type { KgEmitter } from "./emitter.js";
import type { KgEdgeState, KgGraphState, KgNodeState } from "./state.js";
import type { DeclarationFacts, EdgeClaim } from "./vocabulary.js";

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
 * @param existingKeys - Keys the Stack already holds; a raw-key match takes precedence under D3.
 * @returns The key the row must carry, and the key its `NodeDeclared` states.
 */
export function declaredIdentityKey(
  entity: {
    readonly name: string;
    readonly identityKey?: string;
  },
  existingKeys?: { readonly has: (key: string) => boolean },
): string {
  const supplied = entity.identityKey;
  if (supplied !== undefined && supplied.trim() !== "") return supplied;
  const rawKey = deriveIdentityKey({ name: entity.name });
  if (existingKeys?.has(rawKey) === true) return rawKey;
  return deriveIdentityKey({ name: canonicalEntityName(entity.name) });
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
 * State what one entity write decided, folding each fact into the caller's projection as it goes.
 *
 * The three arms are the three write paths, and the ORDER inside each is the order the write path
 * decided them in: a declaration before the attribution it carries, and an attribution before the
 * corroboration it gated. Every emission goes through `emitAndApply`, so the pass's decision view is
 * current for the next mention of the same identity — which is what makes two mentions in one
 * extraction ONE row, exactly as they were when a statement decided it.
 *
 * - a NEW row is a `NodeDeclared` plus the class the assertion carried plus a `DocumentAttached`;
 * - a NEW contribution to an existing row is a `DocumentAttached`, a `NodeCorroborated` and the class
 *   the assertion carried;
 * - a REPLAY (no fact at all) states nothing, because nothing was decided.
 *
 * @param emitter - The transaction's emitter.
 * @param state - The projection this pass is deciding from, mutated in place (S30).
 * @param documentId - The document this pass is writing for.
 * @param entity - The entity as the document asserted it.
 * @param existing - The record the identity already occupies, or `undefined` for a new row.
 * @param contributed - Whether this mention is a new (or re-opened) contribution.
 * @param facts - The row's id and the model the declaration states, read by the declaration arm only.
 * @returns The projection, with every fact stated and folded.
 */
export async function stateEntity(
  emitter: KgEmitter,
  state: KgGraphState,
  documentId: string,
  entity: ConsolidationEntity,
  existing: KgNodeState | undefined,
  contributed: boolean,
  facts: DeclarationFacts,
): Promise<KgGraphState> {
  if (existing === undefined) {
    const identityKey = declaredIdentityKey(entity);
    const declared = await emitter.emitAndApply(
      state,
      nodeDeclaration(entity, identityKey, documentId, facts),
    );
    const classified = await stateVerdict(emitter, declared, entity, identityKey);
    return contributed
      ? await emitter.emitAndApply(classified, nodeAttachment(identityKey, documentId))
      : classified;
  }
  if (!contributed) return state;
  const identityKey = existing.identityKey;
  const attached = await emitter.emitAndApply(state, nodeAttachment(identityKey, documentId));
  const corroborated = await emitter.emitAndApply(
    attached,
    nodeCorroboration(entity, identityKey, documentId),
  );
  return await stateVerdict(emitter, corroborated, entity, identityKey);
}

/**
 * The class the same assertion carries, as its own event when the vocabulary has one for it.
 *
 * @param emitter - The transaction's emitter.
 * @param state - The projection so far.
 * @param entity - The entity, with the class its caller decided.
 * @param identityKey - The identity both events land on.
 * @returns The projection after the verdict, when one is stated at all.
 */
async function stateVerdict(
  emitter: KgEmitter,
  state: KgGraphState,
  entity: ConsolidationEntity,
  identityKey: string,
): Promise<KgGraphState> {
  const verdict = nodeVerdict(entity, identityKey);
  return verdict === undefined ? state : await emitter.emitAndApply(state, verdict);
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
  // Canonical endpoint key → the way the DOCUMENT spelled it, kept so a refusal quotes an actionable
  // name rather than the canonical key it was looked up by.
  const spelled = new Map<string, string>();
  for (const relationship of relationships) {
    for (const name of [relationship.fromEntityName, relationship.toEntityName]) {
      const key = canonicalEntityName(name);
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
    const keys = endpointLookupKeys(declared, key, name, entityId);
    resolved.set(key, declaredEndpointByKeys(declared, keys, entityId, name, repair));
  }
  return resolved;
}

/**
 * Candidate log keys for one endpoint: canonical first, raw pre-change name key second (D4).
 *
 * When both keys name a declared node, the node whose id is the D3-winning entity is tried first.
 *
 * @param declared - The log's nodes, keyed by lower-cased display name.
 * @param canonicalKey - Canonical endpoint key.
 * @param name - The endpoint as the document spelled it.
 * @param entityId - The row id the entity pass resolved for this endpoint.
 * @returns Candidate keys in lookup order.
 */
function endpointLookupKeys(
  declared: ReadonlyMap<string, KgNodeState>,
  canonicalKey: string,
  name: string,
  entityId: string,
): readonly string[] {
  const rawKey = deriveIdentityKey({ name });
  if (rawKey === canonicalKey) return [canonicalKey];
  const canonicalNode = declared.get(canonicalKey);
  const rawNode = declared.get(rawKey);
  return rawNode?.id === entityId && canonicalNode?.id !== entityId
    ? [rawKey, canonicalKey]
    : [canonicalKey, rawKey];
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
 * @param state - The projection this pass is deciding from, mutated in place (S30).
 * @param relationship - The assertion the write states.
 * @param claim - The five identity components the events state, resolved from the log.
 * @param stored - The record the slot already held, or `undefined` when the slot was free.
 * @param names - The entity pass's map, which carries the document id when there is one.
 * @param attributed - Whether this mention is a new (or re-opened) attribution.
 * @param facts - The edge row's id and the model the declaration states, read by the declaration arm only.
 * @returns The projection, with the fact stated and folded.
 */
export async function stateEdge(
  emitter: KgEmitter,
  state: KgGraphState,
  relationship: ConsolidationRelationship,
  claim: EdgeClaim,
  stored: KgEdgeState | undefined,
  names: SupportBearingNames,
  attributed: boolean,
  facts: DeclarationFacts,
): Promise<KgGraphState> {
  const documentId = names.documentId;
  // A caller that holds NO document (a repair, a consolidation, a backfill) can still DECLARE a slot:
  // the declaration's `documentId` is nullable for exactly this writer, and the row it states is the
  // row the projection writes. What it cannot state is a CORROBORATION — the vocabulary's form for
  // "another source agrees" names the source — so a document-less re-statement of an occupied slot
  // states nothing and the row keeps the declaration's values. That is the one gap this unit leaves,
  // and it is named in the record rather than papered over with a document id nobody can produce.
  if (documentId === undefined) {
    if (stored !== undefined) return state;
    return await emitter.emitAndApply(
      state,
      edgeDeclaration(relationship, claim, incomingIdentityKey(relationship), null, facts),
    );
  }
  const fact =
    stored === undefined
      ? edgeDeclaration(relationship, claim, incomingIdentityKey(relationship), documentId, facts)
      : edgeCorroboration(relationship, claim, documentId);
  const stated = await emitter.emitAndApply(state, fact);
  return attributed ? await emitter.emitAndApply(stated, edgeAttachment(claim, documentId)) : stated;
}
