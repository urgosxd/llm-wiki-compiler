/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/declared-ids.ts
 * @description The row id as a STATED FACT (S26): the mint the command layer performs, the map the
 * fold derives from the log's declarations, and the REFUSAL a rebuild makes when an edge's endpoint
 * was never declared.
 *
 * ## Why the id moved from "the database's business" to a fact
 *
 * B2 excluded it, and the reason was true for as long as it held: `gen_random_uuid()` made the id a
 * value only the inserting statement knew, so the fold had nothing that could state it and a rebuild
 * could not reproduce it. That is harmless while the graph is the tables. Under the flip it is not:
 * the id is the one column every other row's foreign key and every external consumer points at —
 * relationships, both attribution tables, `entity_pages`, and any client holding a uuid — so a
 * projection that does not reproduce it changes all of them on every rebuild, and a subset replay that
 * cannot resolve one produces a graph whose edges point at rows that are not there.
 *
 * So the command layer MINTS the id, binds it into the row and names it on the birth event, exactly
 * as `declaredIdentityKey` is both the column and the identity its `NodeDeclared` states. One
 * derivation feeds both sides; the writer stops reading back what it already decided.
 *
 * ## Why a refusal, and not a carry-along id map
 *
 * A per-pass map of the ids a writer assigned would make within-pass resolution order-free and leave
 * exactly one case needing the table: an endpoint this pass did not write. That case is not a
 * performance detail, it is an order coupling — the projection would depend on a row somebody else
 * wrote — and it survives every optimization. So there is no map to carry: the ids come from the fold
 * of the log, and an endpoint the log never declared is REFUSED BY NAME. An edge over a subject no
 * event describes is not rebuildable from the log, and saying so at the moment it is attempted is the
 * honest form of the requirement; guessing it from the table is how the coupling comes back.
 */
import { randomUUID } from "node:crypto";

import type { DatabaseHandle } from "@repo/foundation";
import { REPLAY_START, createEventStore } from "@repo/foundation/graph-events";
import type { StoredEvent } from "@repo/foundation/graph-events";

import { kgGraphProjector } from "./projector.js";
import { initialKgState } from "./state.js";
import type { KgGraphState, KgNodeState } from "./state.js";
import type { KgEventPayload } from "./vocabulary.js";

/** One endpoint, as the log states it: the identity its declaration fixed and the id it minted. */
export interface DeclaredEndpoint {
  readonly identityKey: string;
  /** The id the birth event named. Never `null`: a declaration that states none is refused. */
  readonly id: string;
}

/**
 * The id one new row is created with, minted by the command layer (S26).
 *
 * A function and not a column default, because the value has to exist BEFORE the statement that
 * creates the row: the same string is bound into the row and named on the birth event, and a value
 * the database invented could only be learned by reading the row back — which is the coupling the
 * mint removes. Nothing here reads a clock or the environment, so two runs produce the same SHAPE of
 * log and the difference between their ids is exactly the randomness a uuid is.
 *
 * @returns A fresh row id.
 */
export function declaredRowId(): string {
  return randomUUID();
}

/**
 * The Stack's committed log, read through the CALLER'S transaction.
 *
 * The transaction is the caller's on purpose: the events a pass has just appended are visible to it
 * (they are uncommitted rows of the same transaction), so an endpoint this pass declared resolves
 * without waiting for a commit and without a second read path. One definition serves both readers —
 * the write path's endpoint resolution and a replay — so neither can fold a different log.
 *
 * @param tx - The caller's transaction, already bound to its Stack.
 * @param stackId - The Stack whose log is read.
 * @returns The Stack's events, in the log's own order.
 */
export async function readStackLog(
  tx: DatabaseHandle,
  stackId: string,
): Promise<readonly StoredEvent<KgEventPayload>[]> {
  return await createEventStore(tx).readFrom<KgEventPayload>(stackId, "kg", REPLAY_START);
}

/**
 * The Stack's committed log, folded through the caller's transaction.
 *
 * @param tx - The caller's transaction, already bound to its Stack.
 * @param stackId - The Stack whose log is folded.
 * @returns The projection the log states, before any event of a later pass.
 */
export async function foldedStack(tx: DatabaseHandle, stackId: string): Promise<KgGraphState> {
  const events = await readStackLog(tx, stackId);
  return events.reduce((state, event) => kgGraphProjector.apply(state, event), initialKgState());
}

/**
 * Every node the log declares, keyed the way a relationship pass names its endpoints.
 *
 * The NAME is the bridge and not a second identity: a relationship arrives naming its endpoints as
 * the extraction spelled them, and the declaration is what fixes the identity those names belong to.
 * Exactly one bridge existed before this module — a `select id, identity_key from ontology_entities`
 * — and this is the same bridge read from the log instead of from the table.
 *
 * @param state - The folded projection.
 * @returns Lower-cased node name → the node's record.
 */
export function declaredNodesByName(state: KgGraphState): ReadonlyMap<string, KgNodeState> {
  return new Map([...state.nodes.values()].map((node) => [node.name.toLowerCase(), node]));
}

/**
 * What an operator can do about an endpoint the log cannot state (S27).
 *
 * A refusal an operator cannot act on is a second defect wearing the first one's clothes, so the repair
 * is part of the message and each site states its own: the write path can name the document that
 * supports the row, a replay can name the cursor, and both name the genesis backfill, which is the
 * repair that exists for an estate the log never covered.
 */
export interface EndpointRepair {
  /** What to do when the log declares no such subject at all. */
  readonly undeclared: string;
  /** What to do when it declares the subject without an address (a pre-S26 declaration). */
  readonly unaddressed: string;
}

/** The repair for a row that exists in the tables and not in the log: the genesis backfill (S27). */
export const GENESIS_REPAIR: EndpointRepair = {
  undeclared:
    "the row is outside this log's coverage: run the genesis backfill for the Stack " +
    "(backfillGenesis), or re-ingest the document that states it",
  unaddressed:
    "its declaration predates the row-id mint (S26), and genesis cannot rewrite an existing " +
    "declaration: re-declare the subject on a stream that states ids",
};

/** The repair for a SUBSET replay: the declaration exists, the subset this replay folded does not hold it. */
const REPLAY_REPAIR: EndpointRepair = {
  undeclared:
    "the subset this replay folded does not cover it: replay from the start of the Stack's log, or " +
    "from a checkpoint before its declaration",
  unaddressed: "its declaration predates the row-id mint (S26), so no replay reproduces the row's address",
};

/**
 * One endpoint as a fact, or a REFUSAL that names it AND the repair.
 *
 * The two refusals are separate messages because they are separate deficiencies: a log that never
 * declared the subject at all, and a declaration that predates the field. Both name the endpoint and
 * both name what an operator can do, and neither substitutes a value — a NULL foreign key is a row
 * nobody can join, and a guessed id is corruption that reads as data.
 *
 * @param declared - The node the log declares for this endpoint, or `undefined` when it declares none.
 * @param endpoint - The endpoint as the thing being resolved named it (a document's spelling, or an
 *   edge claim's identity key), quoted back verbatim so the refusal is actionable.
 * @param repair - What to do about each deficiency, stated by the caller that knows it.
 * @returns The endpoint's identity and id.
 * @throws {Error} When the log declares no such subject, or declares it without an id.
 */
function declaredEndpointOf(
  declared: KgNodeState | undefined,
  endpoint: string,
  repair: EndpointRepair,
): DeclaredEndpoint {
  if (declared === undefined) {
    throw new Error(
      `the edge endpoint "${endpoint}" is not declared by this log, so its row id cannot be resolved: ` +
        repair.undeclared,
    );
  }
  if (declared.id === null) {
    throw new Error(
      `the edge endpoint "${endpoint}" was declared without a row id, so no rebuild reproduces it: ` +
        repair.unaddressed,
    );
  }
  return { identityKey: declared.identityKey, id: declared.id };
}

/**
 * One endpoint NAMED BY THE DOCUMENT — the write path's shape — resolved from the log.
 *
 * @param declared - The log's nodes, keyed by lower-cased name ({@link declaredNodesByName}).
 * @param name - The endpoint as the document spelled it.
 * @param repair - What to do about each deficiency, computed by the caller that can name it.
 * @returns The endpoint's identity and id.
 * @throws {Error} When the log cannot state either, naming the endpoint and the repair.
 */
export function declaredEndpointByName(
  declared: ReadonlyMap<string, KgNodeState>,
  name: string,
  repair: EndpointRepair = GENESIS_REPAIR,
): DeclaredEndpoint {
  return declaredEndpointOf(declared.get(name.toLowerCase()), name, repair);
}

/**
 * One endpoint resolved by candidate keys in order, then by its D3-winning row id.
 *
 * The canonical key is tried first and the pre-change raw name key second (D4); the row id is the
 * last resort so an endpoint an entity admission resolved under D3 never refuses merely because the
 * log declares it under a legacy spelling. A missing match still refuses by the document's spelling.
 *
 * @param declared - The log's nodes, keyed by lower-cased display name.
 * @param keys - Candidate keys in priority order.
 * @param entityId - The row id the entity pass resolved for this endpoint.
 * @param endpoint - The endpoint as the document spelled it, quoted on refusal.
 * @param repair - What to do about each deficiency.
 * @returns The endpoint's identity and id.
 */
export function declaredEndpointByKeys(
  declared: ReadonlyMap<string, KgNodeState>,
  keys: readonly string[],
  entityId: string,
  endpoint: string,
  repair: EndpointRepair = GENESIS_REPAIR,
): DeclaredEndpoint {
  const matched = keys.map((key) => declared.get(key)).find((node) => node !== undefined);
  const node = matched ?? [...declared.values()].find((candidate) => candidate.id === entityId);
  return declaredEndpointOf(node, endpoint, repair);
}

/**
 * One endpoint the BACKFEED's shape resolves: the log declares it, or the caller gets `undefined`.
 *
 * The difference from {@link declaredEndpointByName} is the caller's knowledge, not the log's: the
 * backfeed may be handed a name no row and no event describes — a proposal that relates something the
 * Stack never learned — and its documented behaviour is to SKIP that relationship rather than invent
 * an entity for it. So absence stays `undefined` here. A declaration that states no id is still
 * REFUSED, because that is not "unknown": it is a row whose address no rebuild reproduces.
 *
 * @param declared - The log's nodes, keyed by lower-cased name.
 * @param name - The endpoint as the proposal spelled it.
 * @param repair - What to do when it states no address.
 * @returns The endpoint, or `undefined` when the log declares no such subject.
 * @throws {Error} When the log declares it and its declaration states no id.
 */
export function declaredEndpointIn(
  declared: ReadonlyMap<string, KgNodeState>,
  name: string,
  repair: EndpointRepair = GENESIS_REPAIR,
): DeclaredEndpoint | undefined {
  const node = declared.get(name.toLowerCase());
  return node === undefined ? undefined : declaredEndpointOf(node, name, repair);
}

/**
 * Refuse a projection whose edges name endpoints the log never declared (S26b).
 *
 * This is what makes a SUBSET replay honest instead of silent: a log that begins after a node's
 * declaration still folds the edge that names it, and the edge's `from_entity_id` / `to_entity_id`
 * have nothing to resolve to. The refusal names the endpoint rather than materializing a NULL, so a
 * deficient subset fails at the point of its deficiency instead of producing a graph whose edges point
 * at rows that are not there.
 *
 * @param state - The folded projection, complete or not.
 * @throws {Error} Naming the first endpoint the log cannot state, and the repair (replay from the start).
 */
export function assertEndpointsDeclared(state: KgGraphState): void {
  for (const edge of state.edges.values()) {
    for (const endpoint of [edge.from, edge.to]) {
      declaredEndpointOf(state.nodes.get(endpoint), endpoint, REPLAY_REPAIR);
    }
  }
}
