/**
 * @file packages/llmwiki-kg/ts/src/mcp/supersede-relationship.ts
 * @description S11 part 3: `supersede_relationship` marks one live relationship row REPLACED by
 * APPENDING an `EdgeSuperseded` event and letting the single projector write the mark.
 *
 * ## Why the row is read but never written
 *
 * "retract an edge by EVENT, never by writing `ontology_relationships`": the lock is a READ, the
 * payload is built from the row's five-part identity, and the mark is projected by `projectStack`
 * from the folded state. This module holds no `insert`, `update` or `delete` over the graph tables,
 * and the row is MARKED rather than deleted — it still exists after a supersession. The two acts are
 * distinct (Q5): `retired` records that the edge was FALSE, `superseded` that it was TRUE and is
 * replaced, so an edge already retired is refused `already_retired` instead of being marked replaced.
 *
 * ## Why a refusal is a PAYLOAD and not an error
 *
 * The idiom `retire_relationship` and the block tools established: a well-formed request about a row
 * nothing carries, a Stack nothing carries, a row already superseded or a row already retired is a
 * real question with a real answer, so it is a JSON payload with `isError` unset and the HTTP twin
 * maps its `reason` onto a status. Only ARGUMENT errors — a missing, non-string or blank
 * `relationshipId`, `supersededBy`, `reason` or `actor`, or a malformed `stackId` from the shared
 * Stack-authority helper — stay `errorResult`. The `reason` and the `actor` are caller-supplied and
 * recorded as PROVIDED, NOT VERIFIED: the log records who said they acted, not who did.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { sql } from "drizzle-orm";

import { foldedStack } from "../core/kg-events/declared-ids.js";
import { edgeSupersession } from "../core/kg-events/emissions.js";
import { createKgEmitter } from "../core/kg-events/emitter.js";
import type { KgEmitter } from "../core/kg-events/emitter.js";
import { projectStack } from "../core/kg-events/live-projection.js";
import { edgeKeyOf } from "../core/kg-events/streams.js";
import type { EdgeSupersededPayload } from "../core/kg-events/vocabulary.js";
import { resolveStackAuthority } from "../core/stack-authority.js";
import { createTransactionRunner, db, type Database } from "../db.js";
import { isStackId } from "../stack-id.js";
import {
  errorResult,
  stackAuthorityRequest,
  textResult,
  type McpDependencies,
} from "./handlers.js";

/** The four refusal codes this tool answers, each the `reason` of one refusal payload. */
const REFUSALS = {
  stack: "stack_not_found",
  edge: "edge_not_found",
  superseded: "already_superseded",
  retired: "already_retired",
} as const;

/** The four text fields the tool owns, in the order it checks them. */
const REQUIRED_FIELDS = ["relationshipId", "supersededBy", "reason", "actor"] as const;

/** One required text field of the supersession request. */
type RequiredField = (typeof REQUIRED_FIELDS)[number];

/** The four validated text values, keyed by their argument name. */
type SupersedeFields = Record<RequiredField, string>;

/** One relationship row as the lock read it: its five-part identity and its two marks. */
type StoredRelationshipRow = {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
  readonly retired_at: string | null;
  readonly superseded_at: string | null;
};

/** What `supersede_relationship` answers: a supersession or one of four domain refusals. */
type SupersessionAnswer =
  | {
      readonly outcome: "superseded";
      readonly relationshipId: string;
      readonly supersededBy: string;
      readonly supersededAt: string;
      readonly message: string;
    }
  | {
      readonly outcome: "refused";
      readonly relationshipId: string;
      readonly reason: string;
      readonly message: string;
    };

/** One refusal payload, so every code carries the same shape. */
function refused(relationshipId: string, reason: string, message: string): SupersessionAnswer {
  return { outcome: "refused", relationshipId, reason, message };
}

/** The refusal for a Stack id no row carries; it still names the relationship asked about. */
function stackAbsent(stackId: string, relationshipId: string): SupersessionAnswer {
  return refused(
    relationshipId,
    REFUSALS.stack,
    `Relationship '${relationshipId}' was not superseded: Stack '${stackId}' not found`,
  );
}

/** The refusal for a relationship id no row of the Stack carries. */
function edgeAbsent(relationshipId: string): SupersessionAnswer {
  return refused(relationshipId, REFUSALS.edge, `Relationship '${relationshipId}' not found`);
}

/** The refusal for a relationship row that already carries `superseded_at`. */
function alreadySuperseded(relationshipId: string): SupersessionAnswer {
  return refused(
    relationshipId,
    REFUSALS.superseded,
    `Relationship '${relationshipId}' is already superseded`,
  );
}

/** The refusal for a relationship row that already carries `retired_at`: a false claim is retracted. */
function alreadyRetired(relationshipId: string): SupersessionAnswer {
  return refused(
    relationshipId,
    REFUSALS.retired,
    `Relationship '${relationshipId}' is already retired`,
  );
}

/** The payload for a relationship this call superseded. */
function superseded(
  relationshipId: string,
  supersededBy: string,
  supersededAt: string,
): SupersessionAnswer {
  return {
    outcome: "superseded",
    relationshipId,
    supersededBy,
    supersededAt,
    message: `Relationship '${relationshipId}' superseded`,
  };
}

/** One required text argument, or the argument refusal naming the field. */
function checkedField(
  args: Record<string, unknown>,
  field: RequiredField,
): { readonly refusal: string } | { readonly value: string } {
  if (!(field in args)) return { refusal: `Error: '${field}' must be provided.` };
  const value = args[field];
  if (typeof value !== "string") return { refusal: `Error: '${field}' must be a string.` };
  return value.trim() === ""
    ? { refusal: `Error: '${field}' must not be blank.` }
    : { value };
}

/** The four required text arguments, or the first argument refusal in field order. */
function checkedFields(
  args: Record<string, unknown>,
): { readonly refusal: string } | { readonly fields: SupersedeFields } {
  const fields = {} as SupersedeFields;
  for (const field of REQUIRED_FIELDS) {
    const checked = checkedField(args, field);
    if ("refusal" in checked) return { refusal: checked.refusal };
    fields[field] = checked.value;
  }
  return { fields };
}

/**
 * Lock and read the live row for `(stackId, relationshipId)`: a READ, never a write.
 *
 * The endpoint identity keys are joined in because an edge stream is the full identity tuple and a
 * database-owned uuid cannot be rebuilt from the log. `for update of edge` is what keeps a
 * concurrent second act from appending a second event.
 *
 * @param tx - The caller's transaction, tenant already bound by Stack resolution.
 * @param stackId - The Stack the row belongs to.
 * @param relationshipId - The row id the caller named.
 * @returns The row as it stands, or `undefined` when no row of this Stack carries the id.
 */
async function lockedRelationship(
  tx: Database,
  stackId: string,
  relationshipId: string,
): Promise<StoredRelationshipRow | undefined> {
  const rows = await tx.execute<StoredRelationshipRow>(sql`
    select source_entity.identity_key as "from",
           target_entity.identity_key as "to",
           edge.type, edge.polarity, edge.modality,
           edge.retired_at, edge.superseded_at
    from ontology_relationships edge
    join ontology_entities source_entity on source_entity.id = edge.from_entity_id
    join ontology_entities target_entity on target_entity.id = edge.to_entity_id
    where edge.stack_id = ${stackId} and edge.id = ${relationshipId}
    for update of edge
  `);
  return rows[0];
}

/**
 * Append the supersession event through the emitter, fold it through the projector's `supersedeEdge`
 * arm, and answer the instant the fold derived for the mark.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack the event belongs to.
 * @param emitter - The transaction's emitter, on one clock instant.
 * @param payload - The supersession event body.
 * @returns The folded edge's `supersededAt`, which is the appended event's `occurredAt`.
 * @throws {Error} When the fold produced no supersession mark, which would mean the log never held it.
 */
async function foldedSupersededAt(
  tx: Database,
  stackId: string,
  emitter: KgEmitter,
  payload: EdgeSupersededPayload,
): Promise<string> {
  const state = await emitter.emitAndApply(await foldedStack(tx, stackId), payload);
  const supersededAt = state.edges.get(edgeKeyOf(payload))?.supersededAt;
  if (supersededAt === undefined) {
    throw new Error(`relationship '${edgeKeyOf(payload)}' folded to no supersededAt`);
  }
  return supersededAt;
}

/**
 * Supersede one Relationship row, or answer why it cannot be superseded, in ONE transaction.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack the call named.
 * @param fields - The four validated text arguments.
 * @returns The supersession payload or one of the four domain refusals.
 */
async function supersedeInTransaction(
  tx: Database,
  stackId: string,
  fields: SupersedeFields,
): Promise<SupersessionAnswer> {
  const resolved = await resolveStackAuthority(tx, { stackId });
  if (!resolved.ok) return stackAbsent(stackId, fields.relationshipId);
  const row = await lockedRelationship(tx, stackId, fields.relationshipId);
  if (row === undefined) return edgeAbsent(fields.relationshipId);
  // A retired edge was FALSE, so replacing it would mark a false claim as true-and-replaced (Q5).
  if (row.retired_at !== null) return alreadyRetired(fields.relationshipId);
  if (row.superseded_at !== null) return alreadySuperseded(fields.relationshipId);
  const payload = edgeSupersession(
    {
      from: row.from,
      to: row.to,
      type: row.type,
      polarity: row.polarity,
      modality: row.modality,
    },
    { supersededBy: fields.supersededBy, reason: fields.reason, actor: fields.actor },
  );
  const instant = new Date();
  const emitter = createKgEmitter(tx, stackId, { clock: () => instant });
  const supersededAt = await foldedSupersededAt(tx, stackId, emitter, payload);
  await projectStack(tx, stackId);
  return superseded(fields.relationshipId, fields.supersededBy, supersededAt);
}

/**
 * Supersede one live relationship row of one Stack.
 *
 * @param args - The tool arguments: `stackId`, `relationshipId`, `supersededBy`, `reason`, `actor`.
 * @param dependencies - Where the write goes through; the package's pool when none is injected.
 * @returns The supersession payload or refusal as one JSON text block, or an argument refusal marked
 *   `isError`.
 */
export async function supersedeRelationshipTool(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const checked = stackAuthorityRequest(args);
  if (checked.refusal !== undefined) return checked.refusal;
  const fields = checkedFields(args);
  if ("refusal" in fields) return errorResult(fields.refusal);
  // A value the uuid column cannot hold names no row, so it is the same domain refusal as an id no
  // row carries — answered BEFORE any query, so raw SQL never leaks as an internal error.
  if (!isStackId(fields.fields.relationshipId)) {
    return textResult(JSON.stringify(edgeAbsent(fields.fields.relationshipId)));
  }
  const run = createTransactionRunner(dependencies.database ?? db);
  const answer = await run((tx) =>
    supersedeInTransaction(tx, checked.request.stackId, fields.fields),
  );
  return textResult(JSON.stringify(answer));
}
