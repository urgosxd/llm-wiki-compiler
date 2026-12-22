/**
 * @file packages/llmwiki-kg/ts/src/core/document-reconciliation.ts
 * @description The shared per-document reconciliation (S4): close the attributions THIS document no
 * longer holds, and retire a node or an edge only when no other document holds it either.
 *
 * ## Why one routine serves both caminos
 *
 * Replacing a source in place (CAMINO 1) and superseding a document (CAMINO 2) are the same fact one
 * grain apart: a document stopped stating some of what it stated. The only difference is WHAT it
 * still supports — the new content's subjects, or nothing at all — so the difference is one argument
 * and the rule below is written once. A second copy of the rule would be a second definition of
 * "no other document supports this", which is the exact predicate a wrong answer retires somebody
 * else's edge with.
 *
 * ## The rule, exactly
 *
 * For every OPEN attribution of this document (a `detached_at is null` row in
 * `entity_source_documents` / `relationship_source_documents`) whose subject the document no longer
 * supports:
 *
 * 1. emit `DocumentDetached` for that subject on its own stream, so the document stops attributing
 *    it. The attribution row is CLOSED, never erased.
 * 2. if NO other document holds an open attribution to the same subject AND the subject's validity is
 *    still open, emit `EdgeRetired` / `NodeRetired` with this act's `reason` and `actor`. If at least
 *    one other document still holds it, nothing is retired: the subject keeps living on that other
 *    attribution.
 *
 * A subject already closed (`retired_at is not null`) is detached and NOT re-retired, so a second
 * run — or a row retired by another path — never appends a duplicate retirement. That is what makes
 * a repeated call with the same arguments a no-op in the tables AND in the log: the first run closed
 * the attributions, so the next run finds nothing open to be stale.
 *
 * ## What it refuses to read as attribution
 *
 * Absence of an attribution is not ownership, the same rule `core/source-forget.ts` is built on. A
 * subject this document never attributed is never touched, whatever the supported set says, and a
 * subject another document states is never retired by this document's departure. Every statement
 * binds `stack_id` on the support rows AND on the joined graph row, so a sibling Stack holding the
 * same document id cannot be reached.
 *
 * ## Why the predicates are not re-spelled here
 *
 * "Open attribution" is `openSupportClause` from `core/source-forget.ts` — the same fragment the
 * forget path and its test helpers splice, so a closure and a read cannot disagree about whether a
 * closed attribution still counts as support. The retire events are built by `edgeRetirement` and
 * `nodeRetirement` in `core/kg-events/emissions.ts`, which own the refusals and the verbatim
 * `reason` / `actor`; nothing here composes a retirement payload by hand.
 *
 * ## What it writes, and where
 *
 * Only appends: the events ride the caller's transaction through the one emitter, and the projection
 * is updated by ONE `projectStack` call at the end of the command — never by a statement here. No
 * `UPDATE` and no `DELETE` is issued, `graph_events` stays append-only, and no `ontology_*` row is
 * written directly.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

import { edgeRetirement, nodeRetirement } from "./kg-events/emissions.js";
import { createKgEmitter } from "./kg-events/emitter.js";
import type { KgEmitter } from "./kg-events/emitter.js";
import { projectStack } from "./kg-events/live-projection.js";
import { edgeKeyOf } from "./kg-events/streams.js";
import type { EdgeClaim } from "./kg-events/vocabulary.js";
import { openSupportClause } from "./source-forget.js";
import { bindCallerStack } from "./stack_resolver.js";

/** The subjects the document STILL supports, keyed the ways the graph keys them. */
export interface SupportedSubjects {
  /** Node identity keys (`lower(btrim(name))`), as `ontology_entities.identity_key` stores them. */
  readonly nodes: ReadonlySet<string>;
  /** Edge stream keys, as {@link edgeSubjectKey} derives them. */
  readonly edges: ReadonlySet<string>;
}

/**
 * The whole-document mode: the document supports nothing any more.
 *
 * Shared here so both caminos build their argument the same way. Its sets are EMPTY and must stay so;
 * the type is `ReadonlySet` and no code in this module mutates them.
 */
export const NOTHING_SUPPORTED: SupportedSubjects = { nodes: new Set(), edges: new Set() };

/** The act that closes the attributions: the why and the actor, both stored verbatim in the log. */
export interface ReconciliationAct {
  readonly reason: string;
  readonly actor: string;
}

/** One relationship this act retired, in the shape the PUT response reports (S2). */
export interface RetiredEdgeRef {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
}

/** What one reconciliation did, deterministically ordered, observed rather than derived. */
export interface ReconciliationOutcome {
  /** The relationships this act retired, ordered by claim. */
  readonly retiredEdges: readonly RetiredEdgeRef[];
  /** The identity keys of the nodes this act retired, ordered by key. */
  readonly retiredNodes: readonly string[];
  /** How many edge attributions this act closed, retired or not. */
  readonly detachedEdges: number;
  /** How many node attributions this act closed, retired or not. */
  readonly detachedNodes: number;
}

/**
 * One open node attribution of the document, with the two facts the decision turns on.
 *
 * A type alias rather than an interface because the row reader binds it as `execute`'s row type,
 * which only an object type satisfies: an interface has no implicit index signature.
 */
type OpenNodeAttribution = {
  readonly identityKey: string;
  /** Whether the node's validity is already closed, so no second retirement is stated. */
  readonly retired: boolean;
  /** Whether another document still holds an open attribution to this node. */
  readonly shared: boolean;
};

/** One open edge attribution of the document, resolved to identity keys rather than to uuids. */
type OpenEdgeAttribution = {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
  /** Whether the edge's validity is already closed, so no second retirement is stated. */
  readonly retired: boolean;
  /** Whether another document still holds an open attribution to this edge. */
  readonly shared: boolean;
};

/**
 * The stream key of one edge claim, for callers building a {@link SupportedSubjects}.
 *
 * Exported so a caller never derives the key itself: the supported set and the query below must
 * agree about what names an edge, and `edgeStreamKey` is the one derivation the whole package uses.
 *
 * @param claim - The five components of the edge's identity.
 * @returns The composite stream key.
 */
export function edgeSubjectKey(claim: EdgeClaim): string {
  return edgeKeyOf(claim);
}

/**
 * Reconcile one document's attributions against what it still supports (S4).
 *
 * Runs on the CALLER'S transaction, so a refusal or a failed append rolls the whole act back; the
 * tenant is bound here because every statement below is scoped by `stack_id` under RLS.
 *
 * @param tx - Transaction carrying the closures and the appends.
 * @param stackId - Stack the document and its subjects belong to.
 * @param documentId - The document that stopped stating what it no longer supports.
 * @param supported - What the document still supports; `NOTHING_SUPPORTED` for a supersession.
 * @param act - The reason and the actor every retirement states, both stored verbatim.
 * @returns The retired relationships and node ids, plus the attributions this act closed.
 * @throws {Error} When `act.reason` or `act.actor` is blank — refused before anything is written.
 */
export async function reconcileDocumentAttributions(
  tx: DatabaseHandle,
  stackId: string,
  documentId: string,
  supported: SupportedSubjects,
  act: ReconciliationAct,
): Promise<ReconciliationOutcome> {
  validatedAct(act);
  await bindCallerStack(tx, stackId, null);
  const nodes = (await openNodeAttributions(tx, stackId, documentId)).filter(
    (row) => !supported.nodes.has(row.identityKey),
  );
  const edges = (await openEdgeAttributions(tx, stackId, documentId)).filter(
    (row) => !supported.edges.has(edgeSubjectKey(row)),
  );
  if (nodes.length === 0 && edges.length === 0) return EMPTY_OUTCOME;
  const emitter = createKgEmitter(tx, stackId);
  for (const row of nodes) await emitNodeAct(emitter, documentId, row, act);
  for (const row of edges) await emitEdgeAct(emitter, documentId, row, act);
  await projectStack(tx, stackId);
  return {
    retiredEdges: edges
      .filter((row) => retires(row))
      .map(({ from, to, type, polarity, modality }) => ({ from, to, type, polarity, modality })),
    retiredNodes: nodes.filter(retires).map((row) => row.identityKey),
    detachedEdges: edges.length,
    detachedNodes: nodes.length,
  };
}

/** What a reconciliation that found nothing to close answers. */
const EMPTY_OUTCOME: ReconciliationOutcome = {
  retiredEdges: [],
  retiredNodes: [],
  detachedEdges: 0,
  detachedNodes: 0,
};

/**
 * Whether one stale attribution's subject is retired by this act: nothing else supports it and its
 * validity is still open.
 *
 * @param row - The attribution, with its two facts.
 * @returns True when a retirement event must be stated.
 */
function retires(row: { readonly retired: boolean; readonly shared: boolean }): boolean {
  return !row.shared && !row.retired;
}

/**
 * Refuse a blank reason or actor BEFORE any statement runs.
 *
 * The builders refuse the same two fields, but they run after the detachments of the earlier rows
 * have already been appended; a caller that caught their refusal instead of rolling back would be
 * left with closed attributions and no retirement. Checking here makes the refusal cost nothing.
 *
 * @param act - The ground the caller stated.
 * @throws {Error} When either field states nothing.
 */
function validatedAct(act: ReconciliationAct): void {
  if (act.reason.trim() === "") throw new Error("document reconciliation requires a reason");
  if (act.actor.trim() === "") throw new Error("document reconciliation requires an actor");
}

/**
 * Close one node attribution and, when nothing else supports the node, retire it.
 *
 * @param emitter - The one emitter this act appends through.
 * @param documentId - The document that stopped being a source.
 * @param row - The node attribution.
 * @param act - The reason and actor the retirement states.
 */
async function emitNodeAct(
  emitter: KgEmitter,
  documentId: string,
  row: OpenNodeAttribution,
  act: ReconciliationAct,
): Promise<void> {
  await emitter.emit({
    eventType: "DocumentDetached",
    subject: { kind: "node", identityKey: row.identityKey },
    documentId,
  });
  if (retires(row)) await emitter.emit(nodeRetirement(row.identityKey, act));
}

/**
 * Close one edge attribution and, when nothing else supports the edge, retire it.
 *
 * @param emitter - The one emitter this act appends through.
 * @param documentId - The document that stopped being a source.
 * @param row - The edge attribution.
 * @param act - The reason and actor the retirement states.
 */
async function emitEdgeAct(
  emitter: KgEmitter,
  documentId: string,
  row: OpenEdgeAttribution,
  act: ReconciliationAct,
): Promise<void> {
  const claim = claimOf(row);
  await emitter.emit({
    eventType: "DocumentDetached",
    subject: { kind: "edge", identity: claim },
    documentId,
  });
  if (retires(row)) await emitter.emit(edgeRetirement(claim, act));
}

/**
 * The five-part claim of one edge attribution, without the two decision flags.
 *
 * @param row - The attribution row.
 * @returns Its identity tuple.
 */
function claimOf(row: OpenEdgeAttribution): EdgeClaim {
  return {
    from: row.from,
    to: row.to,
    type: row.type,
    polarity: row.polarity,
    modality: row.modality,
  };
}

/**
 * Every OPEN node attribution of this document, with whether the node is already retired and whether
 * another document still holds it open.
 *
 * The `shared` arm counts open attributions of OTHER documents only: this document's own row is
 * about to close, so counting it would make every subject look supported forever.
 *
 * @param tx - Transaction the read runs on.
 * @param stackId - Stack both the support rows and the graph rows belong to.
 * @param documentId - The document whose open attributions are read.
 * @returns The rows, ordered by identity key.
 */
async function openNodeAttributions(
  tx: DatabaseHandle,
  stackId: string,
  documentId: string,
): Promise<readonly OpenNodeAttribution[]> {
  return await tx.execute<OpenNodeAttribution>(sql`
    select entity.identity_key as "identityKey",
           (entity.retired_at is not null) as retired,
           ${otherOpenSupport("entity_id")} as shared
    from entity_source_documents contribution
    join ontology_entities entity on entity.id = contribution.entity_id
    where contribution.stack_id = ${stackId}
      and contribution.document_id = ${documentId}::uuid
      and ${openSupportClause("contribution")}
    order by entity.identity_key
  `);
}

/**
 * Every OPEN edge attribution of this document, joined to both endpoints for their IDENTITY KEYS,
 * with whether the edge is already retired and whether another document still holds it open.
 *
 * @param tx - Transaction the read runs on.
 * @param stackId - Stack both the support rows and the graph rows belong to.
 * @param documentId - The document whose open attributions are read.
 * @returns The rows, ordered by claim.
 */
async function openEdgeAttributions(
  tx: DatabaseHandle,
  stackId: string,
  documentId: string,
): Promise<readonly OpenEdgeAttribution[]> {
  return await tx.execute<OpenEdgeAttribution>(sql`
    select source_entity.identity_key as "from",
           target_entity.identity_key as "to",
           edge.type, edge.polarity, edge.modality,
           (edge.retired_at is not null) as retired,
           ${otherOpenSupport("relationship_id")} as shared
    from relationship_source_documents contribution
    join ontology_relationships edge on edge.id = contribution.relationship_id
    join ontology_entities source_entity on source_entity.id = edge.from_entity_id
    join ontology_entities target_entity on target_entity.id = edge.to_entity_id
    where contribution.stack_id = ${stackId}
      and contribution.document_id = ${documentId}::uuid
      and ${openSupportClause("contribution")}
    order by "from", "to", edge.type, edge.polarity nulls first, edge.modality nulls first
  `);
}

/**
 * The `exists` predicate that answers "another document still holds an OPEN attribution to this row".
 *
 * ONE fragment for both surfaces, differing only in the support column that names the row, because
 * the node and edge halves of the rule are the same question asked about two tables. It splices
 * `openSupportClause("support")`, so "open" means the one thing it means everywhere else.
 *
 * @param supportColumn - `entity_id` or `relationship_id`, the column naming the attributed row.
 * @returns The predicate, with the tenant binding already in it — the stack comes from the statement
 *   it is spliced into, so the caller binds it through that statement's own `where`.
 */
function otherOpenSupport(supportColumn: "entity_id" | "relationship_id"): SQL {
  return sql`exists (
    select 1
    from ${sql.raw(supportTableOf(supportColumn))} support
    where support.${sql.raw(supportColumn)} = ${sql.raw(outerRowOf(supportColumn))}
      and support.stack_id = contribution.stack_id
      and ${openSupportClause("support")}
      and support.document_id <> contribution.document_id
  )`;
}

/** The attribution table one support column belongs to. */
function supportTableOf(supportColumn: "entity_id" | "relationship_id"): string {
  return supportColumn === "entity_id"
    ? "entity_source_documents"
    : "relationship_source_documents";
}

/** The alias of the graph row the enclosing statement selects, per support surface. */
function outerRowOf(supportColumn: "entity_id" | "relationship_id"): string {
  return supportColumn === "entity_id" ? "entity.id" : "edge.id";
}
