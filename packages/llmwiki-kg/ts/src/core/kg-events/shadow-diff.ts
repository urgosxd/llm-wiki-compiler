/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/shadow-diff.ts
 * @description S7's first acceptance criterion as a measurement: fold one Stack's log, materialize
 * the projection into `pg_temp` tables on the caller's transaction, and `EXCEPT` it against the
 * live tables in BOTH directions.
 *
 * ## Why the projection is materialized instead of compared in memory
 *
 * The criterion is a SQL `EXCEPT` that returns empty, not an assertion that passed. A JS comparison
 * would be a second implementation of "the same row" — free to normalize a NULL, to compare a
 * number after its own rounding, or to forget a surface — and a comparison nobody can read is not
 * evidence about the log. Materializing the fold into `pg_temp` puts both sides in the same engine,
 * with the same types, under one snapshot, so the answer is the SET DIFFERENCE of two relations.
 *
 * ## Why `pg_temp`, and why that owes no DDL
 *
 * B3: the shadow projection is a value materialized inside the caller's transaction. A permanent
 * table would need an RLS policy and a `REQUIRED_TENANT_TABLES` entry (S16), and it would also
 * become a second read model that can disagree with the log — a projection of a projection. A temp
 * table lives in the session's own schema, dies with the transaction (`on commit drop`), and cannot
 * be reached by any other writer. Nothing here adds a table the schema gate must see.
 *
 * ## Why confidence is compared as `real` on both sides
 *
 * `ontology_entities.confidence` and `ontology_relationships.confidence` are `real` (float4) while
 * the fold's arithmetic is float64, so a raw double comparison is red for a NON-defect:
 * `0.44999998807907104` live against `0.45` folded. The temp column is declared `real` — the fold's
 * value is rounded by the column's own precision on the way in, not by hand — and the live side is
 * cast `::real` so the intent is visible at the comparison rather than implied by the DDL. The
 * `EXCEPT` then compares float4 to float4, which is exact. Rounding by hand, dropping the column or
 * widening the temp table to `double precision` would all replace this with something that can no
 * longer see a confidence defect.
 *
 * ## Why the compared columns are B2's, and no others
 *
 * `id` is database-owned and cannot be rebuilt; the four clock columns would make a faithful log
 * look broken; `verified`, `proposed_type`, `classification_state`, `extracted_by_model`,
 * `source_kind` and `pipeline` are outside S2's Alcance. What IS compared is the identity the log
 * can derive plus the columns the merge rules decide. A bug in a column outside that surface is
 * invisible here, which is a limit of the criterion and is stated instead of being discovered.
 *
 * ## Why attribution is keyed on the document's `source_hash`
 *
 * B2's key, and not the document uuid: the identity of a source is its content (`source_hash`), so
 * two writes of one document resolve to one row and a re-ingest cannot look like a second source.
 * The projection carries document IDS — that is what the events state — so materialization joins
 * `stack_documents` to reach the hash, and an id that names no row becomes a visible
 * `unknown-document:<id>` key rather than a silently dropped attribution.
 *
 * ## Why a CLOSED attribution is on neither side
 *
 * S21a closes an attribution instead of erasing it: the row keeps `contributed_at` and gains
 * `detached_at`, and the projection keeps the member in `documents` and adds it to `detached`. What
 * a READ is served is the difference, so the compared surface is `documents − detached` on the
 * projection side and `detached_at is null` on the live side. Comparing `documents` alone would
 * report a closed attribution as missing from the tables — a red for a projection that is correct,
 * which is the same defect class L11 measured for `real` confidence.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";
import { REPLAY_START, createEventStore } from "@repo/foundation/graph-events";
import type { StoredEvent } from "@repo/foundation/graph-events";

import { createDatabase } from "../../db.js";
import { withClient } from "../../testing/per-run-database.js";
import { bindCallerStack } from "../stack_resolver.js";
import { kgGraphProjector } from "./projector.js";
import { initialKgState, openDocuments } from "./state.js";
import type { KgEdgeState, KgGraphState, KgNodeState } from "./state.js";
import type { KgEventPayload } from "./vocabulary.js";

/** One value bound into a materialized row: the three shapes these columns hold. */
type Cell = string | number | null;

/** The key an attribution takes when its document id names no `stack_documents` row. */
const MISSING_DOCUMENT_PREFIX = "unknown-document:";

/** How many differing rows a direction quotes. The count is exact; this only bounds the sample. */
const SAMPLE_ROWS = 12;

/** One direction of one surface: how many rows differ, and a readable sample of them. */
export interface DiffSide {
  /** How many rows `EXCEPT` returned. Zero is the criterion. */
  readonly count: number;
  /** The first {@link SAMPLE_ROWS} of them, one `column=value` line each. */
  readonly sample: readonly string[];
}

/** One compared surface, in both directions. */
export interface SurfaceDiff {
  /** Rows the folded log states and the live tables do not hold. */
  readonly logNotInTable: DiffSide;
  /** Rows the live tables hold and the folded log does not state. */
  readonly tableNotInLog: DiffSide;
}

/** S7's comparison: the four surfaces B2 names, each measured in both directions. */
export interface ShadowDiff {
  readonly nodes: SurfaceDiff;
  readonly edges: SurfaceDiff;
  readonly entityAttribution: SurfaceDiff;
  readonly edgeAttribution: SurfaceDiff;
}

/** What one measurement observed: the log's size, the projection's size, and the diff itself. */
export interface ShadowMeasurement {
  /** How many events the Stack's `kg` log holds. */
  readonly events: number;
  /** How many nodes the fold produced. */
  readonly projectedNodes: number;
  /** How many edges the fold produced. */
  readonly projectedEdges: number;
  /** How many node attributions the fold produced. */
  readonly projectedEntityAttribution: number;
  /** How many edge attributions the fold produced. */
  readonly projectedEdgeAttribution: number;
  /** The comparison. */
  readonly diff: ShadowDiff;
  /** `true` when all four surfaces are empty in both directions — S7's first criterion. */
  readonly empty: boolean;
}

/** A step applied to the folded projection, so a test can prove the comparison can fail. */
export type ProjectionStep = (state: KgGraphState) => KgGraphState;

/** The identity step: the measurement compares the fold as it is. */
function unchanged(state: KgGraphState): KgGraphState {
  return state;
}

/**
 * The projection step that leaves nothing as it was, for the vacuity test.
 *
 * Named here rather than in the suite because it is the only caller-visible way to feed the
 * comparison a projection the log does not state, and a suite re-implementing it would be free to
 * inject a difference the comparator cannot see. It injects ONE difference per compared surface, so
 * "the diff is empty" cannot be true because a surface was never populated or its columns never
 * lined up.
 *
 * @param state - The folded projection.
 * @returns The same projection with each surface carrying one difference.
 */
export function oneTamperedSubject(state: KgGraphState): KgGraphState {
  const nodes = new Map(state.nodes);
  const edges = new Map(state.edges);
  const node = [...state.nodes.values()][0];
  const edge = [...state.edges.values()][0];
  if (node !== undefined) {
    const dropped = [...node.documents][0];
    const documents = new Set([...node.documents].filter((id) => id !== dropped));
    nodes.set(node.identityKey, { ...node, confidence: node.confidence + 0.01, documents });
  }
  if (edge !== undefined) {
    const dropped = [...edge.documents][0];
    const documents = new Set([...edge.documents].filter((id) => id !== dropped));
    edges.set(edge.streamKey, { ...edge, predicate: `${edge.predicate} tampered`, documents });
  }
  return { ...state, nodes, edges };
}

/** One `column=value` line, so a failing diff says WHAT differs instead of only how many. */
function describeRow(row: Record<string, unknown>): string {
  return Object.entries(row)
    .filter(([column]) => column !== "total")
    .map(([column, value]) => `${column}=${JSON.stringify(value)}`)
    .join(", ");
}

/**
 * One direction of a comparison: `include EXCEPT exclude`, counted exactly and sampled.
 *
 * `count(*) over ()` is evaluated before `LIMIT`, so the count is the whole difference while the
 * rows quoted stay bounded — a truncated sample that also truncated the count would let a badly
 * broken projection report a small number.
 *
 * @param tx - The caller's transaction.
 * @param include - The rows this direction is about.
 * @param exclude - The rows it is compared against.
 * @returns The count and the sample.
 */
async function direction(tx: DatabaseHandle, include: SQL, exclude: SQL): Promise<DiffSide> {
  const rows = await tx.execute(sql`
    select *, (count(*) over ())::int as total from (${include} except ${exclude}) as difference
    limit ${SAMPLE_ROWS}
  `);
  return { count: Number(rows[0]?.["total"] ?? 0), sample: rows.map(describeRow) };
}

/**
 * Both directions of one surface.
 *
 * @param tx - The caller's transaction.
 * @param projected - The folded rows.
 * @param live - The stored rows.
 * @returns The two directions.
 */
async function surfaceDiff(tx: DatabaseHandle, projected: SQL, live: SQL): Promise<SurfaceDiff> {
  return {
    logNotInTable: await direction(tx, projected, live),
    tableNotInLog: await direction(tx, live, projected),
  };
}

/**
 * The node surface on B2's compared columns, from both sides.
 *
 * B2 excludes `id`, the clock, `verified`, `proposed_type`, `classification_state`,
 * `extracted_by_model`, `source_kind` and `pipeline`. `confidence` is `real` on both sides; see the
 * header for why that is the only honest comparison.
 *
 * @param stackId - The Stack being measured.
 * @returns The two relations, column for column.
 */
function nodeSides(stackId: string): { readonly projected: SQL; readonly live: SQL } {
  return {
    projected: sql`select identity_key, name, type, description, confidence, ontology_verdict,
        ontology_rejection_reason, ontology_offending_type from pg_temp.kg_shadow_nodes`,
    live: sql`select e.identity_key, e.name, e.type, e.description, e.confidence::real as confidence,
        e.ontology_verdict, e.ontology_rejection_reason, e.ontology_offending_type
      from ontology_entities e where e.stack_id = ${stackId}`,
  };
}

/**
 * The edge surface on B2's compared columns, keyed on the full identity tuple.
 *
 * @param stackId - The Stack being measured.
 * @returns The two relations, column for column.
 */
function edgeSides(stackId: string): { readonly projected: SQL; readonly live: SQL } {
  return {
    projected: sql`select from_key, to_key, type, polarity, modality, predicate, description,
        confidence, ontology_verdict, ontology_rejection_reason, ontology_offending_type
      from pg_temp.kg_shadow_edges`,
    live: sql`select f.identity_key as from_key, t.identity_key as to_key, r.type, r.polarity,
        r.modality, r.predicate, r.description, r.confidence::real as confidence,
        r.ontology_verdict, r.ontology_rejection_reason, r.ontology_offending_type
      from ontology_relationships r
      join ontology_entities f on f.id = r.from_entity_id
      join ontology_entities t on t.id = r.to_entity_id
      where r.stack_id = ${stackId}`,
  };
}

/**
 * The node attribution surface: `(identity_key, document source_hash)`.
 *
 * @param stackId - The Stack being measured.
 * @returns The two relations.
 */
function entityAttributionSides(stackId: string): { readonly projected: SQL; readonly live: SQL } {
  return {
    projected: sql`select identity_key, document_hash
      from pg_temp.kg_shadow_entity_attribution`,
    live: sql`select e.identity_key, d.source_hash as document_hash
      from entity_source_documents esd
      join ontology_entities e on e.id = esd.entity_id
      join stack_documents d on d.id = esd.document_id
      where e.stack_id = ${stackId} and esd.detached_at is null`,
  };
}

/**
 * The edge attribution surface: the full identity tuple plus the document hash.
 *
 * @param stackId - The Stack being measured.
 * @returns The two relations.
 */
function edgeAttributionSides(stackId: string): { readonly projected: SQL; readonly live: SQL } {
  return {
    projected: sql`select from_key, to_key, type, polarity, modality, document_hash
      from pg_temp.kg_shadow_edge_attribution`,
    live: sql`select f.identity_key as from_key, t.identity_key as to_key, r.type, r.polarity,
        r.modality, d.source_hash as document_hash
      from relationship_source_documents rsd
      join ontology_relationships r on r.id = rsd.relationship_id
      join ontology_entities f on f.id = r.from_entity_id
      join ontology_entities t on t.id = r.to_entity_id
      join stack_documents d on d.id = rsd.document_id
      where r.stack_id = ${stackId} and rsd.detached_at is null`,
  };
}

/** Drop this session's shadow tables, so a second measurement starts from nothing. */
async function dropTempTables(tx: DatabaseHandle): Promise<void> {
  for (const table of ["nodes", "edges", "entity_attribution", "edge_attribution"]) {
    await tx.execute(sql.raw(`drop table if exists pg_temp.kg_shadow_${table}`));
  }
}

/** The four tables a measurement materializes into, on the caller's transaction. */
async function createTempTables(tx: DatabaseHandle): Promise<void> {
  await tx.execute(sql`
    create temp table pg_temp.kg_shadow_nodes (
      identity_key text primary key, name text, type text, description text, confidence real,
      ontology_verdict text, ontology_rejection_reason text, ontology_offending_type text
    ) on commit drop`);
  await tx.execute(sql`
    create temp table pg_temp.kg_shadow_edges (
      from_key text, to_key text, type text, polarity text, modality text, predicate text,
      description text, confidence real, ontology_verdict text, ontology_rejection_reason text,
      ontology_offending_type text
    ) on commit drop`);
  await tx.execute(sql`
    create temp table pg_temp.kg_shadow_entity_attribution (
      identity_key text, document_hash text
    ) on commit drop`);
  await tx.execute(sql`
    create temp table pg_temp.kg_shadow_edge_attribution (
      from_key text, to_key text, type text, polarity text, modality text, document_hash text
    ) on commit drop`);
}

/** A `values (...), (...)` list, so one statement materializes a whole collection. */
function valuesFragment(rows: readonly (readonly Cell[])[]): SQL {
  const tuples = rows.map((row) => sql`(${sql.join(row.map((value) => sql`${value}`), sql`, `)})`);
  return sql.join(tuples, sql`, `);
}

/** Materialize the folded nodes. */
async function insertNodes(tx: DatabaseHandle, nodes: readonly KgNodeState[]): Promise<void> {
  const rows = nodes.map((node): readonly Cell[] => [
    node.identityKey,
    node.name,
    node.type,
    node.description,
    node.confidence,
    node.verdict,
    node.reason,
    node.offending,
  ]);
  if (rows.length === 0) return;
  await tx.execute(sql`
    insert into pg_temp.kg_shadow_nodes (identity_key, name, type, description, confidence,
      ontology_verdict, ontology_rejection_reason, ontology_offending_type)
    values ${valuesFragment(rows)}`);
}

/** Materialize the folded edges. */
async function insertEdges(tx: DatabaseHandle, edges: readonly KgEdgeState[]): Promise<void> {
  const rows = edges.map((edge): readonly Cell[] => [
    edge.from,
    edge.to,
    edge.type,
    edge.polarity,
    edge.modality,
    edge.predicate,
    edge.description,
    edge.confidence,
    edge.verdict,
    edge.reason,
    edge.offending,
  ]);
  if (rows.length === 0) return;
  await tx.execute(sql`
    insert into pg_temp.kg_shadow_edges (from_key, to_key, type, polarity, modality, predicate,
      description, confidence, ontology_verdict, ontology_rejection_reason, ontology_offending_type)
    values ${valuesFragment(rows)}`);
}

/**
 * Materialize the node attributions, resolving each document id to the source's own identity.
 *
 * The join is the point: a document id that names no row keeps a `unknown-document:<id>` key, so it
 * shows up as a difference instead of vanishing into an inner join.
 */
async function insertEntityAttribution(
  tx: DatabaseHandle,
  nodes: readonly KgNodeState[],
): Promise<void> {
  const rows = nodes.flatMap((node) =>
    openDocuments(node).map((document): readonly Cell[] => [node.identityKey, document]),
  );
  if (rows.length === 0) return;
  await tx.execute(sql`
    insert into pg_temp.kg_shadow_entity_attribution (identity_key, document_hash)
    select claim.identity_key,
           coalesce(d.source_hash, ${MISSING_DOCUMENT_PREFIX} || claim.document_id)
    from (values ${valuesFragment(rows)}) as claim(identity_key, document_id)
    left join stack_documents d on d.id = claim.document_id::uuid`);
}

/** Materialize the edge attributions, on the full identity tuple plus the document's hash. */
async function insertEdgeAttribution(
  tx: DatabaseHandle,
  edges: readonly KgEdgeState[],
): Promise<void> {
  const rows = edges.flatMap((edge) =>
    openDocuments(edge).map((document): readonly Cell[] => [
      edge.from,
      edge.to,
      edge.type,
      edge.polarity,
      edge.modality,
      document,
    ]),
  );
  if (rows.length === 0) return;
  await tx.execute(sql`
    insert into pg_temp.kg_shadow_edge_attribution (from_key, to_key, type, polarity, modality,
      document_hash)
    select claim.from_key, claim.to_key, claim.type, claim.polarity, claim.modality,
           coalesce(d.source_hash, ${MISSING_DOCUMENT_PREFIX} || claim.document_id)
    from (values ${valuesFragment(rows)}) as claim(from_key, to_key, type, polarity, modality,
      document_id)
    left join stack_documents d on d.id = claim.document_id::uuid`);
}

/** How many attributions the projection PRESENTS, across every subject. */
function attributionCount(sets: readonly (readonly string[])[]): number {
  return sets.reduce((total, members) => total + members.length, 0);
}

/** `true` when every surface agrees in both directions. */
export function isEmptyDiff(diff: ShadowDiff): boolean {
  return [diff.nodes, diff.edges, diff.entityAttribution, diff.edgeAttribution].every(
    (surface) => surface.logNotInTable.count === 0 && surface.tableNotInLog.count === 0,
  );
}

/**
 * Materialize a folded projection and compare it with the live tables, in one transaction.
 *
 * @param tx - The caller's transaction; the temp tables live and die with it.
 * @param stackId - The Stack whose live rows are compared.
 * @param state - The folded projection.
 * @returns The four surfaces, in both directions.
 */
export async function diffAgainstTables(
  tx: DatabaseHandle,
  stackId: string,
  state: KgGraphState,
): Promise<ShadowDiff> {
  await dropTempTables(tx);
  await createTempTables(tx);
  await insertNodes(tx, [...state.nodes.values()]);
  await insertEdges(tx, [...state.edges.values()]);
  await insertEntityAttribution(tx, [...state.nodes.values()]);
  await insertEdgeAttribution(tx, [...state.edges.values()]);
  const nodes = nodeSides(stackId);
  const edges = edgeSides(stackId);
  const entityAttribution = entityAttributionSides(stackId);
  const edgeAttribution = edgeAttributionSides(stackId);
  return {
    nodes: await surfaceDiff(tx, nodes.projected, nodes.live),
    edges: await surfaceDiff(tx, edges.projected, edges.live),
    entityAttribution: await surfaceDiff(tx, entityAttribution.projected, entityAttribution.live),
    edgeAttribution: await surfaceDiff(tx, edgeAttribution.projected, edgeAttribution.live),
  };
}

/**
 * Every event one Stack's `kg` log holds, in registration order.
 *
 * @param url - This process's suite database.
 * @param stackId - The Stack whose log is read.
 * @returns The committed events.
 */
export async function readKgLog(
  url: string,
  stackId: string,
): Promise<readonly StoredEvent<KgEventPayload>[]> {
  return withClient(url, (client) =>
    createDatabase(client).transaction(async (tx) => {
      await bindCallerStack(tx, stackId, null);
      return await createEventStore(tx).readFrom<KgEventPayload>(stackId, "kg", REPLAY_START);
    }),
  );
}

/**
 * Fold one Stack's log and measure it against the live tables, inside one transaction.
 *
 * One transaction, not two, because the log and the tables must be read under ONE snapshot: a
 * comparison across two snapshots could mix a committed ingest's events with the tables it did not
 * write yet, and report a difference that is a timing artifact rather than a projection defect.
 *
 * @param url - This process's suite database.
 * @param stackId - The Stack being measured.
 * @param project - A step applied to the fold; the measurement's own use is `unchanged`, and a test
 *   passes a tampered fold to prove the comparison can fail.
 * @returns What the log states, what the fold produced, and the diff.
 */
export async function measureShadowDiff(
  url: string,
  stackId: string,
  project: ProjectionStep = unchanged,
): Promise<ShadowMeasurement> {
  return withClient(url, (client) =>
    createDatabase(client).transaction(async (tx) =>
      measureInTransaction(tx, stackId, project),
    ),
  );
}

/**
 * The body of one measurement, factored out so the transaction wrapper stays one statement.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack being measured.
 * @param project - The step applied to the folded projection.
 * @returns The measurement.
 */
async function measureInTransaction(
  tx: DatabaseHandle,
  stackId: string,
  project: ProjectionStep,
): Promise<ShadowMeasurement> {
  await bindCallerStack(tx, stackId, null);
  const events = await createEventStore(tx).readFrom<KgEventPayload>(stackId, "kg", REPLAY_START);
  const folded = events.reduce((state, event) => kgGraphProjector.apply(state, event), initialKgState());
  const state = project(folded);
  const diff = await diffAgainstTables(tx, stackId, state);
  return {
    events: events.length,
    projectedNodes: state.nodes.size,
    projectedEdges: state.edges.size,
    projectedEntityAttribution: attributionCount(
      [...state.nodes.values()].map((node) => openDocuments(node)),
    ),
    projectedEdgeAttribution: attributionCount(
      [...state.edges.values()].map((edge) => openDocuments(edge)),
    ),
    diff,
    empty: isEmptyDiff(diff),
  };
}

/** One surface as a printed line: both directions, and the sample when one is not empty. */
function describeSurface(name: string, surface: SurfaceDiff): string {
  const line = `${name}: log-not-in-table=${surface.logNotInTable.count} table-not-in-log=${surface.tableNotInLog.count}`;
  const differing = [...surface.logNotInTable.sample, ...surface.tableNotInLog.sample];
  return differing.length === 0 ? line : `${line}\n  ${differing.join("\n  ")}`;
}

/**
 * The measurement as the evidence it is: the counts, in both directions, on every surface.
 *
 * Printed by the suite rather than only asserted, because S7's criterion is the NUMBER the `EXCEPT`
 * returned — a passing assertion says a comparison happened, and this says what it found.
 *
 * @param measurement - What {@link measureShadowDiff} observed.
 * @returns A readable, multi-line report.
 */
export function describeMeasurement(measurement: ShadowMeasurement): string {
  return [
    `shadow-diff: events=${measurement.events} nodes=${measurement.projectedNodes} edges=${measurement.projectedEdges} entity-attribution=${measurement.projectedEntityAttribution} edge-attribution=${measurement.projectedEdgeAttribution}`,
    describeSurface("nodes", measurement.diff.nodes),
    describeSurface("edges", measurement.diff.edges),
    describeSurface("entity-attribution", measurement.diff.entityAttribution),
    describeSurface("edge-attribution", measurement.diff.edgeAttribution),
    `shadow-diff: empty=${measurement.empty}`,
  ].join("\n");
}
