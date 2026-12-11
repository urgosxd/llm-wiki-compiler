/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/projection-materialization.ts
 * @description The fold's records, written into a relation a MEASUREMENT owns: a `pg_temp` schema for
 * the shadow diff, or a scratch schema for the replay writer. One implementation, two targets.
 *
 * ## Why the target is a value and not a global
 *
 * Two measurements materialize the same projection: the shadow diff compares it against the live
 * tables beside them (`pg_temp`, B3), and the replay writer rebuilds from the log alone into an empty
 * schema so that a missing FACT shows up as a missing ROW. A second copy of this mapping would be a
 * second answer to "what does a node look like as a row", and the two would drift exactly like two
 * copies of a merge rule — with the extra harm that the drift would look like a diff.
 *
 * ## The guard is the safety property, and it is a refusal
 *
 * {@link projectionTarget} accepts TWO shapes and refuses everything else: `pg_temp`, which
 * PostgreSQL makes session-local and drops with the transaction, and a schema name this package
 * generated for a scratch replay (`kg_replay_` + twelve hex characters). There is no branch in which a
 * materialized row can reach `public` or any other schema, so "this unit cannot write a live row" is a
 * property of the only constructor the writer has rather than of the writer's discipline. Nothing here
 * ever names `ontology_entities` or `ontology_relationships` as an insert target: the names come from
 * {@link ComparedSurface.table}, which are `nodes` / `edges` / `entity_attribution` /
 * `edge_attribution` under the target schema.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

import { randomUUID } from "node:crypto";

import { COMPARED_SURFACES, selectList, tableBody } from "./compared-columns.js";
import { POLICY_TABLES } from "./column-policy.js";
import type { ComparedSurface } from "./compared-columns.js";
import { closedDocuments, openDocuments } from "./state.js";
import type { KgEdgeState, KgGraphState, KgNodeState } from "./state.js";

/** One value bound into a materialized row: the three shapes these columns hold. */
type Cell = string | number | boolean | null;

/**
 * Where a projection is materialized: the shadow diff's `pg_temp`, or a scratch schema of ours.
 *
 * Built only by {@link projectionTarget}, which is the guard described in this file's header.
 */
export interface ProjectionTarget {
  /** The schema the tables live in. `pg_temp` or a `kg_replay_` schema this package created. */
  readonly schema: string;
  /** The prefix the shadow tables carry, so a `pg_temp` run cannot collide with a physical table. */
  readonly prefix: string;
  /** Whether the tables are `temporary`, which changes only the DDL keyword. */
  readonly temporary: boolean;
}

/** `pg_temp` is the shadow diff's own schema: session-local, dropped with the transaction. */
const PG_TEMP = "pg_temp";

/** The one live schema, named here so no caller spells it. */
const PUBLIC_SCHEMA = "public";

/** The shape a scratch replay schema must have, so nothing can pass a live schema through it. */
const REPLAY_SCHEMA = /^kg_replay_[0-9a-z]{12}$/;

/** The prefix the shadow tables carry inside `pg_temp`. */
const SHADOW_PREFIX = "kg_shadow_";

/**
 * The `pg_temp` target the shadow diff materializes into.
 *
 * @returns The target, in the one shape the DDL accepts for a session-local relation.
 */
export function shadowTarget(): ProjectionTarget {
  return { schema: PG_TEMP, prefix: SHADOW_PREFIX, temporary: true };
}

/**
 * The target for a scratch schema, or a refusal.
 *
 * @param schema - The schema name a replay created.
 * @returns The target the materialization is allowed to write.
 * @throws {Error} When the name is not one this package generates, so a caller cannot aim a
 *   materialized row at a live schema.
 */
export function projectionTarget(schema: string): ProjectionTarget {
  if (!REPLAY_SCHEMA.test(schema)) {
    throw new Error(
      `refusing to materialize a projection into "${schema}": the only targets are pg_temp and a ` +
        "kg_replay_ scratch schema this package created",
    );
  }
  return { schema, prefix: "", temporary: false };
}

/**
 * The ONE live target: the tables the graph is served from (S13, the flip).
 *
 * Its only caller is the projection writer (`live-projection.ts`), and it exists as a constructor here
 * rather than as a string at the call site so the live schema is named in exactly one place. The scratch
 * guard above is untouched: {@link projectionTarget} still refuses everything `pg_temp` and
 * `kg_replay_` do not cover, which is what keeps a REPLAY unable to aim a materialized row at a live
 * schema. The two constructors are the whole of the target space, and neither can produce the other's
 * shape.
 *
 * @returns The target the live projection writes.
 */
export function liveProjectionTarget(): ProjectionTarget {
  return { schema: PUBLIC_SCHEMA, prefix: "", temporary: false };
}

/**
 * A fresh scratch schema name this package generates, so no caller can aim a writer at a live schema.
 *
 * One generator for every scratch consumer (the replay writer and the certificate's replay): two
 * generators of the same shape are two definitions of "a schema I may write", which is the defect class
 * F11 names.
 *
 * @returns `kg_replay_` plus twelve hex characters, which is the only shape {@link projectionTarget}
 *   accepts besides `pg_temp`.
 */
export function scratchSchemaName(): string {
  return `kg_replay_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

/**
 * Create the four POLICY tables in a scratch schema, in the shape the live tables have.
 *
 * `like public.<table> including all` is what makes the replay able to state what the live writer
 * states: the same 78 columns, the same types, the same column defaults, and — the part the upsert
 * needs — the same unique constraints, because `on conflict (…)` requires a matching index. Foreign keys
 * and row policies are NOT copied by `like`, which is right here: the scratch rows must not depend on a
 * live row, and the projection binds the tenant itself.
 *
 * The two `fill_identity_key` triggers ARE installed, and that is not ceremony: they are part of the
 * live SHAPE (`db/schema.sql`), and a scratch table without them would not be the table the projection
 * writes into — a caller that lists fewer columns than the projection does would derive nothing where
 * the live table derives something. This instrument's first run needed them for a stronger reason:
 * `proposed_type` was then `trigger-owned`, and a scratch table without the trigger answered
 * `ontology_entities[…] proposed_type: expected "ALPHA", observed null` on every node. `(c)` made that
 * column `folded-state` (the log states it) and removed the label, so shape fidelity is what the two
 * triggers are for now.
 *
 * The guard is the same one every scratch target passes through, so this function cannot create
 * anything in `public`.
 *
 * @param tx - The caller's transaction; the tables live and die with it.
 * @param schema - A `kg_replay_<12 hex>` schema this package created.
 * @throws {Error} When the schema name is not one this package generates.
 */
export async function createLiveShapeTables(tx: DatabaseHandle, schema: string): Promise<void> {
  projectionTarget(schema);
  for (const table of POLICY_TABLES) {
    await tx.execute(sql.raw(`create table ${schema}.${table} (like public.${table} including all)`));
  }
  // The live tables derive their identity key here on INSERT (see this file's comment above): the
  // scratch shape installs the same triggers rather than imitating what they would have derived.
  await tx.execute(sql.raw(
    `create trigger fill_identity_key before insert on ${schema}.ontology_entities ` +
      "for each row execute function public.kg_entity_identity_key()",
  ));
  await tx.execute(sql.raw(
    `create trigger fill_identity_key before insert on ${schema}.ontology_relationships ` +
      "for each row execute function public.kg_relationship_identity_key()",
  ));
}

/**
 * The `schema.table` name of one surface under one target.
 *
 * @param target - The target.
 * @param surface - The surface.
 * @returns The relation name, with both parts raw-safe: neither comes from a caller.
 */
function relationOf(target: ProjectionTarget, surface: ComparedSurface): string {
  return `${target.schema}.${target.prefix}${surface.table}`;
}

/** The same name as a drizzle fragment, for a statement that must interpolate it. */
function relationSql(target: ProjectionTarget, surface: ComparedSurface): SQL {
  return sql.raw(relationOf(target, surface));
}

/**
 * Create the four compared relations for this target.
 *
 * @param tx - The caller's transaction; the tables live and die with it.
 * @param target - Where to create them.
 */
export async function createProjectionTables(
  tx: DatabaseHandle,
  target: ProjectionTarget,
): Promise<void> {
  for (const surface of COMPARED_SURFACES) {
    const keyword = target.temporary ? "create temp table" : "create table";
    await tx.execute(sql.raw(`${keyword} ${relationOf(target, surface)} (${tableBody(surface)})`));
  }
}

/**
 * Drop the four compared relations, so a second materialization starts from nothing.
 *
 * @param tx - The caller's transaction.
 * @param target - Where the tables are.
 */
export async function dropProjectionTables(
  tx: DatabaseHandle,
  target: ProjectionTarget,
): Promise<void> {
  for (const surface of COMPARED_SURFACES) {
    await tx.execute(sql.raw(`drop table if exists ${relationOf(target, surface)}`));
  }
}

/** A `values (...), (...)` list, so one statement materializes a whole collection. */
function valuesFragment(rows: readonly (readonly Cell[])[]): SQL {
  const tuples = rows.map((row) => sql`(${sql.join(row.map((value) => sql`${value}`), sql`, `)})`);
  return sql.join(tuples, sql`, `);
}

/**
 * The model each BIRTH event stated, or `null` when the log does not carry one.
 *
 * `extracted_by_model` is bound on the INSERT and never on the UPDATE, so it is a BIRTH-ONLY value:
 * a corroboration, an approval, a synthesis or a catalog decision must not move it, and this is the
 * only place the materialized row learns it.
 *
 * @param record - The node or edge as the fold holds it.
 * @returns The model the event named, or `null` for a projection built from a log without one.
 */
function extractedModelOf(record: KgNodeState | KgEdgeState): string | null {
  return record.extractedByModel;
}

/**
 * The catalog family one record states, as the compared cells that carry it (S31).
 *
 * A record with no decision states NULL in every one of them, which is what the table holds for a row
 * nobody classified — so the comparison is exact in both arms instead of only in the classified one.
 *
 * @param classification - The decision the fold holds, or `null` while none was recorded.
 * @returns The family's cells, in the compared surface's order, WITHOUT the edge-only `compatibility`.
 */
function catalogCells(classification: KgNodeState["classification"]): readonly Cell[] {
  if (classification === null) return [null, null, null, null, null, null, null, null, null];
  return [
    classification.state,
    classification.canonicalType,
    classification.supportState,
    classification.readout.choice,
    classification.readout.confidence,
    classification.readout.topProbability,
    classification.readout.model,
    classification.catalogVersion,
    classification.classifierVersion,
  ];
}

/** The node rows, in the surface's own column order. */
function nodeRows(nodes: readonly KgNodeState[]): readonly (readonly Cell[])[] {
  return nodes.map((node): readonly Cell[] => [
    node.identityKey,
    node.name,
    node.type,
    node.description,
    node.confidence,
    node.verdict,
    node.reason,
    node.offending,
    // The INSTANT, not the boolean (S35c): the fold holds the instant the closing event dated.
    node.retired ? node.retiredAt ?? null : null,
    extractedModelOf(node),
    ...catalogCells(node.classification),
  ]);
}

/** The edge rows, in the surface's own column order. */
function edgeRows(edges: readonly KgEdgeState[]): readonly (readonly Cell[])[] {
  return edges.map((edge): readonly Cell[] => [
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
    edge.retired ? edge.retiredAt ?? null : null,
    extractedModelOf(edge),
    ...catalogCells(edge.classification),
    edge.classification === null ? null : edge.classification.compatibility,
  ]);
}

/**
 * An attribution claim: the subject's identity components, the document, the closure INSTANT and the
 * document mark.
 *
 * The document travels as an ID because that is what the events state; the hash is the TABLE's key,
 * so the insert resolves it by join and an id that names no row becomes a visible
 * `unknown-document:<id>` key rather than a silently dropped attribution.
 *
 * `detachedAt` is the instant the closing fact dated (S35c), not a boolean: the boundary compares the
 * value, and the fold records it exactly as the event stated it.
 *
 * @param claim - The identity components plus the document, the closure instant and the mark.
 * @returns One row, in claim order.
 */
function claimRow(claim: {
  readonly keys: readonly Cell[];
  readonly documentId: string;
  readonly detachedAt: string | null;
  readonly forgotten: boolean;
}): readonly Cell[] {
  return [...claim.keys, claim.documentId, claim.detachedAt, claim.forgotten];
}

/** The node attributions, including the CLOSED ones: the closure is a column, not a row filter. */
function entityClaimRows(
  nodes: readonly KgNodeState[],
  forgottenDocuments: ReadonlySet<string>,
): readonly (readonly Cell[])[] {
  return nodes.flatMap((node) =>
    [...node.documents].map((documentId) =>
      claimRow({
        keys: [node.identityKey],
        documentId,
        detachedAt: node.detachedAt?.get(documentId) ?? null,
        forgotten: forgottenDocuments.has(documentId),
      }),
    ),
  );
}

/** The edge attributions, on the full identity tuple plus the document. */
function edgeClaimRows(
  edges: readonly KgEdgeState[],
  forgottenDocuments: ReadonlySet<string>,
): readonly (readonly Cell[])[] {
  return edges.flatMap((edge) =>
    [...edge.documents].map((documentId) =>
      claimRow({
        keys: [edge.from, edge.to, edge.type, edge.polarity, edge.modality],
        documentId,
        detachedAt: edge.detachedAt?.get(documentId) ?? null,
        forgotten: forgottenDocuments.has(documentId),
      }),
    ),
  );
}

/**
 * Insert rows with no document to resolve: nodes and edges address subjects by identity only.
 *
 * @param tx - The caller's transaction.
 * @param target - Where to write.
 * @param surface - Which surface.
 * @param rows - The rows, already in the surface's column order.
 */
async function insertDirect(
  tx: DatabaseHandle,
  target: ProjectionTarget,
  surface: ComparedSurface,
  rows: readonly (readonly Cell[])[],
): Promise<void> {
  if (rows.length === 0) return;
  const columns = selectList(surface);
  await tx.execute(sql`
    insert into ${relationSql(target, surface)} (${sql.raw(columns)})
    values ${valuesFragment(rows)}`);
}

/**
 * Insert attribution rows, resolving each document id to its content hash.
 *
 * @param tx - The caller's transaction.
 * @param target - Where to write.
 * @param surface - Which attribution surface.
 * @param rows - Claim rows: the subject keys, the document id, then the marks.
 */
async function insertClaims(
  tx: DatabaseHandle,
  target: ProjectionTarget,
  surface: ComparedSurface,
  rows: readonly (readonly Cell[])[],
): Promise<void> {
  if (rows.length === 0) return;
  const claimColumns = [
    ...surface.key.slice(0, surface.key.length - 1),
    "document_id",
    ...surface.columns.map((entry) => entry.name),
  ].join(", ");
  const resolved = `${surface.key.slice(0, -1).join(", ")}, coalesce(document.source_hash, 'unknown-document:' || claim.document_id), ${surface.columns.map((entry) => `claim.${entry.name}`).join(", ")}`;
  await tx.execute(sql`
    insert into ${relationSql(target, surface)} (${sql.raw(selectList(surface))})
    select ${sql.raw(resolved)}
    from (values ${valuesFragment(rows)}) as claim(${sql.raw(claimColumns)})
    left join stack_documents document on document.id = claim.document_id::uuid`);
}

/**
 * Materialize a folded projection into the target's four compared relations.
 *
 * @param tx - The caller's transaction.
 * @param state - The projection the log folds to.
 * @param target - Where to write: `pg_temp` or a scratch schema.
 */
export async function materializeProjection(
  tx: DatabaseHandle,
  state: KgGraphState,
  target: ProjectionTarget,
): Promise<void> {
  const nodes = [...state.nodes.values()];
  const edges = [...state.edges.values()];
  for (const surface of COMPARED_SURFACES) {
    const rows =
      surface.name === "nodes"
        ? nodeRows(nodes)
        : surface.name === "edges"
          ? edgeRows(edges)
          : surface.name === "entity-attribution"
            ? entityClaimRows(nodes, state.forgottenDocuments)
            : edgeClaimRows(edges, state.forgottenDocuments);
    if (surface.name === "nodes" || surface.name === "edges") {
      await insertDirect(tx, target, surface, rows);
    } else {
      await insertClaims(tx, target, surface, rows);
    }
  }
}

/** How many attributions the projection presents, and how many it holds closed, per surface. */
export interface AttributionCounts {
  readonly entityAttribution: number;
  readonly edgeAttribution: number;
  readonly closedEntityAttribution: number;
  readonly closedEdgeAttribution: number;
}

/** Count one collection's members, so the four numbers are computed the same way. */
function members(state: KgGraphState, select: (state: KgGraphState) => readonly (readonly string[])[]): number {
  return select(state).reduce((total, record) => total + record.length, 0);
}

/**
 * The two grains of attribution, for a report that prints how much the comparison actually saw.
 *
 * Presented means a reader is served it; closed means the projection holds it and a read hides it. A
 * projection that presented nothing would make every attribution surface agree with an empty table.
 *
 * @param state - The projection.
 * @returns The four counts.
 */
export function attributionCounts(state: KgGraphState): AttributionCounts {
  return {
    entityAttribution: members(state, (folded) =>
      [...folded.nodes.values()].map((node) => openDocuments(node)),
    ),
    edgeAttribution: members(state, (folded) =>
      [...folded.edges.values()].map((edge) => openDocuments(edge)),
    ),
    closedEntityAttribution: members(state, (folded) =>
      [...folded.nodes.values()].map((node) => closedDocuments(node)),
    ),
    closedEdgeAttribution: members(state, (folded) =>
      [...folded.edges.values()].map((edge) => closedDocuments(edge)),
    ),
  };
}
