/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/genesis.ts
 * @description The GENESIS backfill (S27): one declaration per existing row, stated as of a T0 the
 * caller records, so an estate that predates the log becomes log-covered and rebuildable — and the
 * refusal S26b introduces stops firing on data it cannot cover.
 *
 * ## Why a genesis and not a repair message
 *
 * Every existing graph predates the log. A projection that resolves a row's address from the log
 * therefore refuses the NEXT ingest on any non-empty database, and that refusal is correct: the row has
 * no fact behind it. What is missing is the fact, not the message. The genesis states, for each row
 * that already exists, the declaration that row is — as of ONE instant, T0, because that is when the
 * estate was surveyed. It does not pretend the row was declared when it was not; it states what the
 * estate held at T0, and T0 is in the log itself (every genesis event's `occurredAt`) and in the
 * record, so nobody later reads the genesis as history.
 *
 * ## Why it lives in `core/` and not in `db/`
 *
 * A SQL backfill would have to hand-write `graph_events.payload` — the envelope's schema version, the
 * stream keys (a JSON component tuple, `graph_kind` included in the uniqueness) and the per-stream
 * version chain. That is a second definition of the shared contract's encoding, and the first thing that
 * would drift. So genesis appends through the same emitter every writer uses, and `db/` keeps only DDL.
 *
 * ## What it declares, and what it deliberately does not
 *
 * It declares the surface the acceptance criterion compares: the node and edge rows (with their
 * address, class, provenance, model, properties and validity), the retirement of the rows that are
 * closed, the attribution rows (open ones as `DocumentAttached`, closed ones as `DocumentDetached`
 * after the attach) and the document marks (`DocumentForgotten`). It does NOT declare the catalog
 * family (`classification_state`, `canonical_type`, `support_state`, `jev_*`, `compatibility`), because
 * B2 is blind to those columns (L28 item 4) and a genesis is not the place to widen B2 — the consequence
 * is stated in this feature's record rather than discovered later.
 *
 * Two smaller consequences, both stated because a reader would otherwise assume them:
 *
 * - **Clocks are dated at T0.** `contributed_at`, `created_at` and `extracted_at` of a replayed genesis
 *   read T0, not the row's original timestamps: the genesis knows when it surveyed the estate, not when
 *   each row was first seen. The boundary excludes clocks (S22b), and replay determinism holds because
 *   T0 is one value for the whole run.
 * - **`contributors` starts empty.** No kind states "this document already contributed" without also
 *   bumping the confidence, and inventing a bump would be the merge rule living in the backfill. The one
 *   divergence that leaves — a corroboration by an ALREADY-supporting document bumping where the write
 *   path would not — is unreachable through the shipped writers, because a replayed contribution emits
 *   no event at all.
 *
 * ## Idempotence, and how it is guaranteed
 *
 * A subject the fold already holds is not declared again, so a second run appends nothing: coverage is
 * read from the LOG (the same fold every other decision uses), not from a marker table, which is why
 * there is no second source of truth to drift. The cost is O(log + rows) per run, which is why the
 * caller runs it once at cutover.
 */
import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

import type { OntologyVerdict } from "../../schema.js";
import type { CompatibilityState } from "../../schema-open-classification.js";
import type { RejectionReason } from "../ontology.js";
import { bindCallerStack } from "../stack_resolver.js";
import { projectStack } from "./live-projection.js";
import { declaredNodesByName, foldedStack } from "./declared-ids.js";
import { catalogUnstated, edgeCatalog, nodeCatalog } from "./genesis-catalog.js";
import type { CatalogColumns } from "./genesis-catalog.js";
import { createKgEmitter } from "./emitter.js";
import type { KgEmitter } from "./emitter.js";
import { edgeKeyOf } from "./streams.js";
import { ACCEPTED_CLASS } from "./vocabulary.js";
import type {
  DocumentAttachedPayload,
  DocumentDetachedPayload,
  EdgeClaim,
  EdgeDeclaredPayload,
  JsonValue,
  KgClass,
  KgEventPayload,
  KgProvenance,
  NodeDeclaredPayload,
} from "./vocabulary.js";

/**
 * One entity row as genesis reads it: the columns a declaration states, on the row's own address.
 *
 * A type alias rather than an interface because `execute` binds its row type, which only an object type
 * satisfies — the convention every reader in this package follows.
 */
type EntityRow = {
  readonly id: string;
  readonly identityKey: string;
  readonly name: string;
  readonly type: string;
  readonly description: string | null;
  readonly properties: Readonly<Record<string, JsonValue>>;
  readonly confidence: number;
  readonly verified: boolean;
  readonly sourceKind: string | null;
  readonly pipeline: string | null;
  readonly extractedByModel: string | null;
  readonly retired: boolean;
  readonly verdict: OntologyVerdict;
  readonly reason: RejectionReason | null;
  readonly offending: string | null;
  readonly catalog: CatalogColumns;
};

/** One edge row, with its endpoints already resolved to their DOMAIN identities. */
type EdgeRow = {
  readonly id: string;
  readonly fromKey: string;
  readonly toKey: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
  readonly predicate: string;
  readonly identityKey: string;
  readonly description: string | null;
  readonly confidence: number;
  readonly verified: boolean;
  readonly sourceKind: string | null;
  readonly pipeline: string | null;
  readonly extractedByModel: string | null;
  readonly retired: boolean;
  readonly verdict: OntologyVerdict;
  readonly reason: RejectionReason | null;
  readonly offending: string | null;
  readonly catalog: CatalogColumns;
  /** The edge table's one extra catalog column, which the node's decision does not carry. */
  readonly compatibility: CompatibilityState | null;
};

/** One attribution row: the subject it belongs to, its document, and whether it was closed. */
type AttributionRow = {
  readonly subjectId: string;
  readonly documentId: string;
  readonly detached: boolean;
};

/** What one genesis run stated, so an operator can print it and a test can pin it. */
export interface GenesisReport {
  /** The instant every genesis event is dated at, ISO-8601. It is IN the log, not only in this value. */
  readonly t0: string;
  /** Nodes this run declared (rows the log did not cover). */
  readonly declaredNodes: number;
  /** Edges this run declared. */
  readonly declaredEdges: number;
  /** `DocumentAttached` facts stated for attribution rows. */
  readonly attachments: number;
  /** `DocumentDetached` facts stated for attribution rows that were already closed. */
  readonly detachments: number;
  /** `NodeRetired` / `EdgeRetired` facts stated for rows whose validity was already closed. */
  readonly retirements: number;
  /** `DocumentForgotten` facts stated for document rows already marked. */
  readonly forgottenDocuments: number;
  /** `NodeClassificationRecorded` / `EdgeClassificationRecorded` facts: the catalog family (S31). */
  readonly classifications: number;
  /**
   * Rows that hold catalog columns while `classification_state` is NULL — a state no shipped writer can
   * produce, counted rather than dropped if one ever appears: the payload has no way to state a decision
   * without a state, so those cells would be the one place genesis could not cover.
   */
  readonly unstatedCatalog: number;
  /** Rows the log already covered, so this run left them alone. */
  readonly coveredNodes: number;
  readonly coveredEdges: number;
  /**
   * Rows the log declares but WITHOUT an address: declarations written before S26.
   *
   * Genesis cannot repair them — a stream has one declaration and the fold takes it — so they are
   * counted and reported instead of being declared a second time with an id the fold would ignore.
   */
  readonly unaddressed: number;
}

/** The three class columns one row holds, as the payload states them. */
function classOf(row: {
  readonly verdict: OntologyVerdict;
  readonly reason: RejectionReason | null;
  readonly offending: string | null;
}): KgClass {
  return row.verdict === "accepted"
    ? ACCEPTED_CLASS
    : { verdict: row.verdict, reason: row.reason, offending: row.offending };
}

/** The review markers one row states, or `null` when the row took the column defaults. */
function provenanceOf(row: {
  readonly verified: boolean;
  readonly sourceKind: string | null;
  readonly pipeline: string | null;
}): KgProvenance | null {
  if (row.sourceKind === null && row.pipeline === null && !row.verified) return null;
  return {
    verified: row.verified,
    sourceKind: row.sourceKind ?? "",
    pipeline: row.pipeline ?? "",
  };
}

/**
 * `NodeDeclared` for one existing node row.
 *
 * `documentId: null` is the fact: a genesis declaration has no single declaring document — the documents
 * that supported the row are stated as `DocumentAttached` beside it, one per attribution row.
 *
 * @param row - The row as the estate holds it.
 * @returns The declaration, with the row's own address and every column it states.
 */
function nodeGenesis(row: EntityRow): NodeDeclaredPayload {
  const provenance = provenanceOf(row);
  return {
    eventType: "NodeDeclared",
    identityKey: row.identityKey,
    id: row.id,
    name: row.name,
    type: row.type,
    description: row.description,
    confidence: row.confidence,
    properties: row.properties,
    documentId: null,
    class: classOf(row),
    // Absence stays absent (S25c): a row with no model states none, never the current configuration.
    extractedByModel: row.extractedByModel,
    ...(provenance === null ? {} : { provenance }),
  };
}

/** The five components one edge row names, in domain identity. */
function claimOf(row: EdgeRow): EdgeClaim {
  return {
    from: row.fromKey,
    to: row.toKey,
    type: row.type,
    polarity: row.polarity,
    modality: row.modality,
  };
}

/**
 * `EdgeDeclared` for one existing edge row.
 *
 * @param row - The row as the estate holds it, endpoints resolved to their identities.
 * @returns The declaration, with the row's own address and every column it states.
 */
function edgeGenesis(row: EdgeRow): EdgeDeclaredPayload {
  const provenance = provenanceOf(row);
  return {
    eventType: "EdgeDeclared",
    ...claimOf(row),
    id: row.id,
    predicate: row.predicate,
    identityKey: row.identityKey,
    description: row.description,
    confidence: row.confidence,
    documentId: null,
    class: classOf(row),
    extractedByModel: row.extractedByModel,
    ...(provenance === null ? {} : { provenance }),
  };
}

/** The entities of one Stack, with the columns genesis states and nothing else. */
async function readEntities(tx: DatabaseHandle, stackId: string): Promise<readonly EntityRow[]> {
  return await tx.execute<EntityRow>(sql`
    select id, identity_key as "identityKey", name, type, description, properties, confidence,
           verified, source_kind as "sourceKind", pipeline,
           extracted_by_model as "extractedByModel", retired_at is not null as retired,
           ontology_verdict as verdict, ontology_rejection_reason as reason,
           ontology_offending_type as offending,
           jsonb_build_object(
             'state', classification_state, 'canonicalType', canonical_type,
             'supportState', support_state, 'choice', jev_choice, 'confidence', jev_confidence,
             'topProbability', jev_top_probability, 'model', jev_model,
             'catalogVersion', catalog_version, 'classifierVersion', classifier_version
           ) as catalog
    from ontology_entities where stack_id = ${stackId} order by id`);
}

/** The edges of one Stack, joined to their endpoints so the claim is stated in DOMAIN identity. */
async function readEdges(tx: DatabaseHandle, stackId: string): Promise<readonly EdgeRow[]> {
  return await tx.execute<EdgeRow>(sql`
    select edge.id, source.identity_key as "fromKey", target.identity_key as "toKey",
           edge.type, edge.polarity, edge.modality, edge.predicate, edge.identity_key as "identityKey",
           edge.description, edge.confidence, edge.verified,
           edge.source_kind as "sourceKind", edge.pipeline,
           edge.extracted_by_model as "extractedByModel", edge.retired_at is not null as retired,
           edge.ontology_verdict as verdict, edge.ontology_rejection_reason as reason,
           edge.ontology_offending_type as offending,
           jsonb_build_object(
             'state', edge.classification_state, 'canonicalType', edge.canonical_type,
             'supportState', edge.support_state, 'choice', edge.jev_choice,
             'confidence', edge.jev_confidence, 'topProbability', edge.jev_top_probability,
             'model', edge.jev_model, 'catalogVersion', edge.catalog_version,
             'classifierVersion', edge.classifier_version
           ) as catalog,
           edge.compatibility
    from ontology_relationships edge
    join ontology_entities source on source.id = edge.from_entity_id
    join ontology_entities target on target.id = edge.to_entity_id
    where edge.stack_id = ${stackId} order by edge.id`);
}

/**
 * Every attribution row of one Stack, at BOTH grains, flattened to the shape a fact is stated from.
 *
 * @param tx - Transaction carrying the read.
 * @param stackId - The Stack whose attribution is read.
 * @param table - Which of the two tables, and its subject column.
 * @returns The rows, in a stable order.
 */
async function readAttribution(
  tx: DatabaseHandle,
  stackId: string,
  table: { readonly name: string; readonly subject: string },
): Promise<readonly AttributionRow[]> {
  const subject = sql.raw(`"${table.subject}"`);
  const relation = sql.raw(table.name);
  return await tx.execute<AttributionRow>(sql`
    select ${subject} as "subjectId", document_id as "documentId",
           detached_at is not null as detached
    from ${relation} where stack_id = ${stackId} order by ${subject}, document_id`);
}

/** The document ids one Stack has marked as forgotten. */
async function readForgottenDocuments(
  tx: DatabaseHandle,
  stackId: string,
): Promise<readonly string[]> {
  const rows = await tx.execute<{ readonly id: string }>(sql`
    select id from stack_documents where stack_id = ${stackId} and forgotten_at is not null order by id`);
  return rows.map((row) => row.id);
}

/** One subject's attribution, stated: attach first, then close the ones that are closed. */
async function stateAttribution(
  emitter: KgEmitter,
  subject: (documentId: string) => DocumentAttachedPayload,
  detach: (documentId: string) => DocumentDetachedPayload,
  rows: readonly AttributionRow[],
): Promise<{ readonly attachments: number; readonly detachments: number }> {
  for (const row of rows) {
    await emitter.emit(subject(row.documentId));
    if (row.detached) await emitter.emit(detach(row.documentId));
  }
  return {
    attachments: rows.length,
    detachments: rows.filter((row) => row.detached).length,
  };
}

/** Everything one subject's declaration states, so the two loops differ only in how they build it. */
interface SubjectDeclaration {
  readonly birth: KgEventPayload;
  /** The catalog decision, when the row states one: its own kind, after the birth and before the rest. */
  readonly catalog: KgEventPayload | null;
  readonly retirement: KgEventPayload;
  readonly retired: boolean;
  readonly attributed: readonly AttributionRow[];
  readonly attach: (documentId: string) => DocumentAttachedPayload;
  readonly detach: (documentId: string) => DocumentDetachedPayload;
}

/**
 * The declaration block of one node row: its birth, its retirement when it is closed, and its attribution.
 *
 * @param row - The node as the estate holds it.
 * @param attribution - Every entity attribution row of the Stack, filtered here to this node's.
 * @returns What to state, in the order the fold needs it (birth, attribution, then validity).
 */
function nodeSubject(row: EntityRow, attribution: readonly AttributionRow[]): SubjectDeclaration {
  const subject = (documentId: string): DocumentAttachedPayload => ({
    eventType: "DocumentAttached",
    subject: { kind: "node", identityKey: row.identityKey },
    documentId,
  });
  return {
    birth: nodeGenesis(row),
    catalog: nodeCatalog(row.identityKey, row.catalog),
    retirement: { eventType: "NodeRetired", identityKey: row.identityKey },
    retired: row.retired,
    attributed: attribution.filter((one) => one.subjectId === row.id),
    attach: subject,
    detach: (documentId) => ({ ...subject(documentId), eventType: "DocumentDetached" }),
  };
}

/**
 * The declaration block of one edge row, on the same shape as {@link nodeSubject}.
 *
 * @param row - The edge as the estate holds it, endpoints resolved to their identities.
 * @param attribution - Every edge attribution row of the Stack, filtered here to this edge's.
 * @returns What to state.
 */
function edgeSubject(row: EdgeRow, attribution: readonly AttributionRow[]): SubjectDeclaration {
  const claim = claimOf(row);
  const subject = (documentId: string): DocumentAttachedPayload => ({
    eventType: "DocumentAttached",
    subject: { kind: "edge", identity: claim },
    documentId,
  });
  return {
    birth: edgeGenesis(row),
    catalog: edgeCatalog(claim, row.catalog, row.compatibility),
    // No ground: an estate row carries only its `retired_at` mark, so no reason and no actor exist
    // here and none is invented — the payload's optional fields stay ABSENT, as they do in every
    // `EdgeRetired` record written before the field existed.
    retirement: { eventType: "EdgeRetired", ...claim },
    retired: row.retired,
    attributed: attribution.filter((one) => one.subjectId === row.id),
    attach: subject,
    detach: (documentId) => ({ ...subject(documentId), eventType: "DocumentDetached" }),
  };
}

/**
 * State one subject's whole declaration block, in the order the fold needs it.
 *
 * The ORDER is not cosmetic: `DocumentDetached` is ignored for an attribution the log never attached, so
 * the attach must precede the close; and a retirement stated before its attachments would be re-opened by
 * nothing (attaching does not revive) but would read as history in the log.
 *
 * @param emitter - The run's emitter, dating every event at T0.
 * @param declaration - What to state.
 * @param tally - The run's counts, incremented in place.
 */
async function declareSubject(
  emitter: KgEmitter,
  declaration: SubjectDeclaration,
  tally: Tally,
): Promise<void> {
  await emitter.emit(declaration.birth);
  if (declaration.catalog !== null) {
    await emitter.emit(declaration.catalog);
    tally.classifications += 1;
  }
  const stated = await stateAttribution(
    emitter,
    declaration.attach,
    declaration.detach,
    declaration.attributed,
  );
  if (declaration.retired) {
    await emitter.emit(declaration.retirement);
    tally.retirements += 1;
  }
  tally.attachments += stated.attachments;
  tally.detachments += stated.detachments;
}

/** One outcome of a genesis run, accumulated as it goes. */
interface Tally {
  declaredNodes: number;
  declaredEdges: number;
  attachments: number;
  detachments: number;
  retirements: number;
  forgottenDocuments: number;
  classifications: number;
  unstatedCatalog: number;
  coveredNodes: number;
  coveredEdges: number;
  unaddressed: number;
}

/**
 * Declare every node of the Stack the log does not cover, with its attribution and its validity.
 *
 * @param tx - Transaction carrying the writes.
 * @param stackId - The Stack being surveyed.
 * @param emitter - The run's emitter, dating every event at T0.
 * @param tally - The run's counts, incremented in place.
 */
async function declareNodes(
  tx: DatabaseHandle,
  stackId: string,
  emitter: KgEmitter,
  tally: Tally,
): Promise<void> {
  const covered = await foldedStack(tx, stackId);
  const attribution = await readAttribution(tx, stackId, {
    name: "entity_source_documents",
    subject: "entity_id",
  });
  for (const row of await readEntities(tx, stackId)) {
    const declared = covered.nodes.get(row.identityKey);
    if (declared !== undefined) {
      if (declared.id === null) tally.unaddressed += 1;
      else tally.coveredNodes += 1;
      continue;
    }
    if (catalogUnstated(row.catalog)) tally.unstatedCatalog += 1;
    await declareSubject(emitter, nodeSubject(row, attribution), tally);
    tally.declaredNodes += 1;
  }
}

/**
 * Declare every edge of the Stack the log does not cover, with its attribution and its validity.
 *
 * @param tx - Transaction carrying the writes.
 * @param stackId - The Stack being surveyed.
 * @param emitter - The run's emitter, dating every event at T0.
 * @param tally - The run's counts, incremented in place.
 */
async function declareEdges(
  tx: DatabaseHandle,
  stackId: string,
  emitter: KgEmitter,
  tally: Tally,
): Promise<void> {
  const covered = await foldedStack(tx, stackId);
  const attribution = await readAttribution(tx, stackId, {
    name: "relationship_source_documents",
    subject: "relationship_id",
  });
  const keys = declaredNodesByName(covered);
  for (const row of await readEdges(tx, stackId)) {
    const declared = covered.edges.get(edgeKeyOf(claimOf(row)));
    if (declared !== undefined) {
      if (declared.id === null) tally.unaddressed += 1;
      else tally.coveredEdges += 1;
      continue;
    }
    if (!keys.has(row.fromKey) || !keys.has(row.toKey)) {
      // An edge whose endpoints no declaration names cannot be stated without inventing them: counted,
      // never guessed. The document path's refusal names the same condition for the same reason.
      tally.unaddressed += 1;
      continue;
    }
    // `compatibility` is part of the same decision, so it is unstated only when the decision is.
    if (catalogUnstated(row.catalog) || (row.catalog.state === null && row.compatibility !== null)) {
      tally.unstatedCatalog += 1;
    }
    await declareSubject(emitter, edgeSubject(row, attribution), tally);
    tally.declaredEdges += 1;
  }
}

/**
 * The genesis backfill: state every existing row of one Stack as of T0, so the log covers the estate.
 *
 * Run it ONCE at cutover (and again after any out-of-band import). It is idempotent by reading
 * coverage from the log: a subject the fold already holds is left alone, so a second run appends
 * nothing. It writes no table ITSELF: it ends with the SAME `projectStack` call every other command
 * makes (`S13`), which is what keeps the one-writer rule a property of the code rather than of this
 * function's restraint. That call was ADDED by `(c)`, and the reason is measured rather than tidy: with
 * the validity marks compared BY VALUE (`S35c`) a genesis that only stated facts left the live rows
 * holding the pre-log instant while the log stated T0, so `replayAgainstLive` reported exactly those
 * two cells — the estate was covered but not reconciled. Projecting closes that gap, and it re-states
 * the covered rows' clocks at T0, which is the consequence this file already documents below (the
 * genesis knows when it surveyed, not when each row was first seen).
 *
 * @param tx - Transaction carrying the reads and the appends; the caller owns the commit.
 * @param stackId - The Stack being surveyed.
 * @param t0 - The instant the survey states. Every event this run appends is dated at it, so the
 *   genesis is identifiable in the log and never reads as history.
 * @returns What the run stated.
 */
export async function backfillGenesis(
  tx: DatabaseHandle,
  stackId: string,
  t0: Date,
): Promise<GenesisReport> {
  await bindCallerStack(tx, stackId, null);
  // ONE instant for the whole run: a genesis is a survey, and a survey with a moving clock would date
  // the same estate differently on every statement (S22b's argument, one level up).
  const emitter = createKgEmitter(tx, stackId, { clock: () => t0 });
  const tally: Tally = {
    declaredNodes: 0,
    declaredEdges: 0,
    attachments: 0,
    detachments: 0,
    retirements: 0,
    forgottenDocuments: 0,
    classifications: 0,
    unstatedCatalog: 0,
    coveredNodes: 0,
    coveredEdges: 0,
    unaddressed: 0,
  };
  await declareNodes(tx, stackId, emitter, tally);
  await declareEdges(tx, stackId, emitter, tally);
  const covered = await foldedStack(tx, stackId);
  for (const documentId of await readForgottenDocuments(tx, stackId)) {
    if (covered.forgottenDocuments.has(documentId)) continue;
    await emitter.emit({ eventType: "DocumentForgotten", documentId });
    tally.forgottenDocuments += 1;
  }
  // The one writer, once, at the end of the command: the rows this run covered are stated as the log
  // now holds them, so the estate is RECONCILED and not merely covered.
  await projectStack(tx, stackId);
  return { t0: t0.toISOString(), ...tally };
}
