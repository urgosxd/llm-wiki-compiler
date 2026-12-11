/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/live-projection.ts
 * @description The flip's writer (S13): the ONE thing that writes `ontology_entities`,
 * `ontology_relationships`, `entity_source_documents` and `relationship_source_documents` — and it writes
 * them from the fold of the Stack's log, never from a decision it made about a row.
 *
 * ## What changed, in one paragraph
 *
 * Until the flip two things wrote these tables: the command paths, deciding from a `select` and
 * writing SQL, and the log, stating the same facts beside them. Now the command paths STATE and this
 * module PROJECTS: {@link projectStack} folds the Stack's committed log — including the events the
 * caller's own transaction has just appended, because it reads through that transaction — and states
 * every record the fold holds as the row it is. A command that wants to know what a row became asks the
 * same fold (`foldedStack`) instead of reading the row back.
 *
 * ## Why ONE call per transaction is the contract, and what a second call costs
 *
 * The projection is idempotent: a second pass over the same log reaches the same rows, because every
 * value comes from a fact and the upserts settle on the domain identity. So repeating it is not
 * corruption, only waste. What the contract forbids is a caller that writes a row of these four tables
 * some OTHER way: there is exactly one writer, and `writer-scan.ts` is the instrument that says so.
 *
 * ## What it does NOT do
 *
 * It does not delete. A row the log does not state is left exactly as it is, because absence of a fact
 * is not a fact (S20: forget is a mark, never an erasure). It does not read the tables either: the one
 * `select` it performs is the log, so the projection depends on no statement an earlier pass ran. And
 * it dates nothing with `now()`: every clock comes from `clockValues`, which takes each instant from the
 * `occurredAt` of the event that made it true.
 *
 * ## The live target, and why the scratch guard stays
 *
 * The target is {@link liveProjectionTarget}, whose only caller is this module. A replay still cannot
 * reach it: `projectionTarget` refuses every schema that is not `pg_temp` or a `kg_replay_` schema this
 * package generated, and the replay writer uses that constructor. The consequence is mechanical rather
 * than promised — the only way to a live row is through this file — and it is what makes "the projector
 * is the only writer" a property of the code rather than of a reviewer's attention.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

import { bindCallerStack } from "../stack_resolver.js";
import { assertEndpointsDeclared, foldedStack } from "./declared-ids.js";
import { liveProjectionTarget } from "./projection-materialization.js";
import type { PolicyTable } from "./column-policy.js";
import { liveWrites, writtenColumns } from "./live-rows.js";
import type { LiveCell, LiveRow, LiveWrite } from "./live-rows.js";
import type { KgGraphState } from "./state.js";

/** How many rows one statement carries. Parameter counts are capped by the driver, not by taste. */
const ROWS_PER_STATEMENT = 200;

/** What one projection wrote, so a caller can report the projection instead of guessing at it. */
export interface ProjectionStamp {
  /** How many node rows and edge rows the fold states. */
  readonly nodes: number;
  readonly edges: number;
  /** How many attributions the fold holds OPEN, per surface. */
  readonly entityAttribution: number;
  readonly edgeAttribution: number;
  /** How many attributions the fold holds CLOSED, which this pass applies as a mark. */
  readonly closedEntityAttribution: number;
  readonly closedEdgeAttribution: number;
}

/** One cell as a bound value, with the JSON columns stated as text for their cast. */
function boundValue(column: string, value: LiveCell, jsonColumns: readonly string[]): SQL {
  if (jsonColumns.includes(column)) return sql`${JSON.stringify(value ?? {})}::jsonb`;
  if (value !== null && typeof value === "object") {
    throw new Error(`the column "${column}" holds an object but is not declared as JSON`);
  }
  return sql`${value}`;
}

/** One row as a bound tuple, in the statement's column order. */
function boundTuple(row: LiveRow, columns: readonly string[], jsonColumns: readonly string[]): SQL {
  return sql`(${sql.join(
    columns.map((column) => boundValue(column, row[column] ?? null, jsonColumns)),
    sql`, `,
  )})`;
}

/**
 * The `insert into <table>` head of one statement, spelled PER TABLE.
 *
 * The table comes from the policy, so a variable would be enough for the statement — and it is what the
 * instrument cannot see. `writer-scan.ts` recognises a writer by a statement that NAMES one of
 * `ontology_entities` / `ontology_relationships`, which is the pattern every earlier writer was found
 * by; a statement built from a bound identifier would make the ONE writer of the flip invisible to the
 * scan that proves there is only one. So the head is written out per table: the literal in the
 * statement is the literal the scan reads, and the four arms are exhaustive over {@link PolicyTable},
 * which the compiler checks.
 *
 * @param table - Which of the four policy tables this statement writes.
 * @returns The `insert into <table>` fragment.
 */
function insertHead(table: PolicyTable): SQL {
  switch (table) {
    case "ontology_entities":
      return sql`insert into ontology_entities`;
    case "ontology_relationships":
      return sql`insert into ontology_relationships`;
    case "entity_source_documents":
      return sql`insert into entity_source_documents`;
    case "relationship_source_documents":
      return sql`insert into relationship_source_documents`;
  }
}

/** The `do update set` arm: every written column but the immutable ones follows the fold. */
function updateArm(columns: readonly string[], immutable: readonly string[]): SQL {
  const assigned = columns
    .filter((column) => !immutable.includes(column))
    .map((column) => sql`${sql.identifier(column)} = excluded.${sql.identifier(column)}`);
  return sql`do update set ${sql.join(assigned, sql`, `)}`;
}

/**
 * One table's rows, as one upsert per chunk, settled on the conflict the table declares.
 *
 * @param tx - The caller's transaction.
 * @param write - The table, its rows and its conflict.
 */
async function upsertRows(tx: DatabaseHandle, write: LiveWrite): Promise<void> {
  const columns = writtenColumns(write);
  if (write.rows.length === 0 || columns.length === 0) return;
  for (let offset = 0; offset < write.rows.length; offset += ROWS_PER_STATEMENT) {
    const chunk = write.rows.slice(offset, offset + ROWS_PER_STATEMENT);
    await tx.execute(sql`
      ${insertHead(write.table)} (${sql.join(
        columns.map((column) => sql.identifier(column)),
        sql`, `,
      )})
      values ${sql.join(
        chunk.map((row) => boundTuple(row, columns, write.jsonColumns)),
        sql`, `,
      )}
      on conflict (${sql.join(
        write.conflict.map((column) => sql.identifier(column)),
        sql`, `,
      )}) ${updateArm(columns, write.immutable)}`);
  }
}

/** One closed attribution: the subject's id, the document's id, and when the closure happened. */
interface ClosedClaim {
  readonly subject: string;
  readonly documentId: string;
  readonly closedAt: string;
}

/**
 * The attributions the fold holds CLOSED, per surface.
 *
 * The closure is a fact (`DocumentDetached`, S21a) and the row keeps its `contributed_at`, so a rebuild
 * has to apply the mark rather than omit the row: omitting it would leave the attribution open on the
 * second pass, which is precisely the divergence S7's second criterion looks for.
 *
 * @param state - The folded projection.
 * @param subjectOf - Which member of the record names the subject row's id.
 * @returns One claim per (subject, document) pair the log closed.
 */
function closedClaims(
  state: KgGraphState,
  subjectOf: "node" | "edge",
): readonly ClosedClaim[] {
  const records = subjectOf === "node" ? [...state.nodes.values()] : [...state.edges.values()];
  return records.flatMap((record) => {
    const subject = record.id;
    if (subject === null) return [];
    return [...record.detached].flatMap((documentId) => {
      const closedAt = record.detachedAt?.get(documentId);
      return closedAt === undefined ? [] : [{ subject, documentId, closedAt }];
    });
  });
}

/**
 * Apply the closures the fold holds, one statement per pair.
 *
 * `detached_at` is only moved while it is NULL, so a second projection cannot re-date a closure: the
 * fact states WHICH attribution closed and WHEN, and a rebuild that restamped it would disagree with the
 * first pass about a value it also writes.
 *
 * @param tx - The caller's transaction.
 * @param relation - The attribution table.
 * @param subjectColumn - Its subject foreign key.
 * @param claims - The closures to apply.
 */
async function applyClosures(
  tx: DatabaseHandle,
  relation: "entity_source_documents" | "relationship_source_documents",
  subjectColumn: "entity_id" | "relationship_id",
  claims: readonly ClosedClaim[],
): Promise<void> {
  for (const claim of claims) {
    await tx.execute(sql`
      update ${sql.identifier(relation)}
      set detached_at = ${claim.closedAt}
      where ${sql.identifier(subjectColumn)} = ${claim.subject}
        and document_id = ${claim.documentId}
        and detached_at is null`);
  }
}

/**
 * Project one Stack's log into the live tables: the flip's only write of them.
 *
 * One fold, four tables, in the policy's own order, then the closures. The caller's transaction is the
 * unit: the events it just appended are visible here, so a command may emit and project in one
 * transaction and no reader can observe the moment between them.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack to project; the tenant is bound here for the writes.
 * @returns What the projection wrote, as counts rather than as a claim.
 * @throws {Error} Naming an edge endpoint whose declaration states no row id (S26b).
 */
export async function projectStack(tx: DatabaseHandle, stackId: string): Promise<ProjectionStamp> {
  await bindCallerStack(tx, stackId, null);
  // The target is built here and NOWHERE else: `liveProjectionTarget` has one caller, and this is it.
  const target = liveProjectionTarget();
  if (target.schema !== "public") {
    throw new Error(`the live projection target must be public, not "${target.schema}"`);
  }
  const state = await foldedStack(tx, stackId);
  assertEndpointsDeclared(state);
  const writes = liveWrites(state, stackId);
  for (const write of writes) await upsertRows(tx, write);
  const entityClosed = closedClaims(state, "node");
  const edgeClosed = closedClaims(state, "edge");
  await applyClosures(tx, "entity_source_documents", "entity_id", entityClosed);
  await applyClosures(tx, "relationship_source_documents", "relationship_id", edgeClosed);
  const countOf = (table: string): number => writes.find((write) => write.table === table)?.rows.length ?? 0;
  return {
    nodes: countOf("ontology_entities"),
    edges: countOf("ontology_relationships"),
    entityAttribution: countOf("entity_source_documents"),
    edgeAttribution: countOf("relationship_source_documents"),
    closedEntityAttribution: entityClosed.length,
    closedEdgeAttribution: edgeClosed.length,
  };
}
