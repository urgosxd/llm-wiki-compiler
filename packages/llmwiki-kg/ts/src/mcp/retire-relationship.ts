/**
 * @file packages/llmwiki-kg/ts/src/mcp/retire-relationship.ts
 * @description S4's override path: `retire_relationship` retires one live relationship row by
 * APPENDING an `EdgeRetired` event and letting the single projector write the mark.
 *
 * ## Why the row is read but never written
 *
 * "retract an edge by EVENT, never by writing `ontology_relationships`": the lock is a READ, the
 * payload is built from the row's five-part identity, and the mark is projected by `projectStack`
 * from the folded state. This module holds no `insert`, `update` or `delete` over the graph
 * tables, and the row is MARKED rather than deleted — it still exists after a retirement.
 *
 * ## Why a refusal is a PAYLOAD and not an error
 *
 * The idiom `accept_finding` and the block tools established: a well-formed request about a row
 * nothing carries, a Stack nothing carries, or a row already retired is a real question with a
 * real answer, so it is a JSON payload with `isError` unset and the HTTP twin maps its `reason`
 * onto a status. Only ARGUMENT errors — a missing, non-string or blank `relationshipId`, `reason`
 * or `actor`, or a malformed `stackId` from the shared Stack-authority helper — stay
 * `errorResult`. The `reason` and the `actor` are caller-supplied and recorded as PROVIDED, NOT
 * VERIFIED: the log records who said they acted, not who did.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { sql } from "drizzle-orm";

import { foldedStack } from "../core/kg-events/declared-ids.js";
import { edgeRetirement } from "../core/kg-events/emissions.js";
import { createKgEmitter } from "../core/kg-events/emitter.js";
import { projectStack } from "../core/kg-events/live-projection.js";
import { edgeKeyOf } from "../core/kg-events/streams.js";
import type { EdgeRetiredPayload } from "../core/kg-events/vocabulary.js";
import { resolveStackAuthority } from "../core/stack-authority.js";
import { createTransactionRunner, db } from "../db.js";
import { isStackId } from "../stack-id.js";
import type { Database } from "../db.js";
import type { McpDependencies } from "./handlers.js";
import { errorResult, stackAuthorityRequest, textResult } from "./handlers.js";

/** The refusal code for a Stack id no row carries. */
const STACK_NOT_FOUND = "stack_not_found";

/** The refusal code for a relationship id no row of the Stack carries. */
const EDGE_NOT_FOUND = "edge_not_found";

/** The refusal code for a relationship row that already carries `retired_at`. */
const ALREADY_RETIRED = "already_retired";

/** The three text fields the tool owns, in the order it checks them. */
const REQUIRED_FIELDS = ["relationshipId", "reason", "actor"] as const;

/** One required text field of the retirement request. */
type RequiredField = (typeof REQUIRED_FIELDS)[number];

/** The three validated text values, keyed by their argument name. */
type RetirementFields = Record<RequiredField, string>;

/** One relationship row as the lock read it: its five-part identity and its validity mark. */
type StoredRelationshipRow = {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
  readonly retired_at: string | null;
};

/** What `retire_relationship` answers: a retirement or one of three domain refusals. */
type RetirementAnswer =
  | {
      readonly outcome: "retired";
      readonly relationshipId: string;
      readonly from: string;
      readonly to: string;
      readonly type: string;
      readonly polarity: string | null;
      readonly modality: string | null;
      readonly retiredAt: string;
      readonly message: string;
    }
  | {
      readonly outcome: "refused";
      readonly relationshipId: string;
      readonly reason: string;
      readonly message: string;
    };

/** One refusal payload, so every code carries the same shape. */
function refused(relationshipId: string, reason: string, message: string): RetirementAnswer {
  return { outcome: "refused", relationshipId, reason, message };
}

/** The refusal for a Stack id no row carries; it still names the relationship asked about. */
function stackAbsent(stackId: string, relationshipId: string): RetirementAnswer {
  return refused(
    relationshipId,
    STACK_NOT_FOUND,
    `Relationship '${relationshipId}' was not retired: Stack '${stackId}' not found`,
  );
}

/** The refusal for a relationship id no row of the Stack carries. */
function edgeAbsent(relationshipId: string): RetirementAnswer {
  return refused(relationshipId, EDGE_NOT_FOUND, `Relationship '${relationshipId}' not found`);
}

/** The refusal for a relationship row that already carries `retired_at`. */
function alreadyRetired(relationshipId: string): RetirementAnswer {
  return refused(
    relationshipId,
    ALREADY_RETIRED,
    `Relationship '${relationshipId}' is already retired`,
  );
}

/** The payload for a relationship this call retired, carrying the row's identity verbatim. */
function retired(
  relationshipId: string,
  row: StoredRelationshipRow,
  retiredAt: string,
): RetirementAnswer {
  return {
    outcome: "retired",
    relationshipId,
    from: row.from,
    to: row.to,
    type: row.type,
    polarity: row.polarity,
    modality: row.modality,
    retiredAt,
    message: `Relationship '${relationshipId}' retired`,
  };
}

/** The refusal one required text argument earns, or `undefined` when it is a non-blank string. */
function argumentProblem(args: Record<string, unknown>, field: RequiredField): string | undefined {
  if (!Object.hasOwn(args, field)) return `Error: '${field}' must be provided.`;
  const value = args[field];
  if (typeof value !== "string") return `Error: '${field}' must be a string.`;
  return value.trim() === "" ? `Error: '${field}' must not be blank.` : undefined;
}

/** The three required text arguments, or the FIRST argument refusal in field order. */
function checkedArguments(
  args: Record<string, unknown>,
): { readonly refusal: string } | { readonly fields: RetirementFields } {
  for (const field of REQUIRED_FIELDS) {
    const problem = argumentProblem(args, field);
    if (problem !== undefined) return { refusal: problem };
  }
  return {
    fields: {
      relationshipId: args["relationshipId"] as string,
      reason: args["reason"] as string,
      actor: args["actor"] as string,
    },
  };
}

/**
 * Lock and read the live row for `(stackId, relationshipId)`: a READ, never a write.
 *
 * The endpoint identity keys are joined in because an edge stream is the full identity tuple and a
 * database-owned uuid cannot be rebuilt from the log. `for update of edge` is what keeps a
 * concurrent second retirement from appending a second event.
 *
 * @param tx - The caller's transaction, tenant already bound by Stack resolution.
 * @param stackId - The Stack the row belongs to.
 * @param relationshipId - The row id the caller named.
 * @returns The row as it stands, or `undefined` when no row of this Stack carries the id.
 */
async function liveRowFor(
  tx: Database,
  stackId: string,
  relationshipId: string,
): Promise<StoredRelationshipRow | undefined> {
  const found = await tx.execute<StoredRelationshipRow>(sql`
    select src.identity_key as "from", dst.identity_key as "to",
           rel.type, rel.polarity, rel.modality, rel.retired_at
      from ontology_relationships rel
      join ontology_entities src on src.id = rel.from_entity_id
      join ontology_entities dst on dst.id = rel.to_entity_id
     where rel.stack_id = ${stackId} and rel.id = ${relationshipId}
       for update of rel
  `);
  return found.at(0);
}

/**
 * Append the retirement event through the emitter, fold it through the projector's `retireEdge`
 * arm, project the mark, and answer the instant the fold derived.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack the event belongs to.
 * @param payload - The retirement event body.
 * @returns The folded edge's `retiredAt`, which is the appended event's `occurredAt`.
 * @throws {Error} When the fold produced no retired edge, which would mean the log never declared it.
 */
async function applyRetirement(
  tx: Database,
  stackId: string,
  payload: EdgeRetiredPayload,
): Promise<string> {
  const instant = new Date();
  const emitter = createKgEmitter(tx, stackId, { clock: () => instant });
  const folded = await emitter.emitAndApply(await foldedStack(tx, stackId), payload);
  const mark = folded.edges.get(edgeKeyOf(payload))?.retiredAt;
  if (mark === undefined) {
    throw new Error(`retirement of '${edgeKeyOf(payload)}' folded to no retiredAt`);
  }
  await projectStack(tx, stackId);
  return mark;
}

/**
 * Retire one Relationship row, or answer why it cannot be retired, in ONE transaction.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack the call named.
 * @param fields - The three validated text arguments.
 * @returns The retirement payload or one of the three domain refusals.
 */
async function retireRow(
  tx: Database,
  stackId: string,
  fields: RetirementFields,
): Promise<RetirementAnswer> {
  const authority = await resolveStackAuthority(tx, { stackId });
  if (!authority.ok) return stackAbsent(stackId, fields.relationshipId);
  const row = await liveRowFor(tx, stackId, fields.relationshipId);
  if (row === undefined) return edgeAbsent(fields.relationshipId);
  if (row.retired_at !== null) return alreadyRetired(fields.relationshipId);
  const payload = edgeRetirement(
    {
      from: row.from,
      to: row.to,
      type: row.type,
      polarity: row.polarity,
      modality: row.modality,
    },
    { reason: fields.reason, actor: fields.actor },
  );
  const retiredAt = await applyRetirement(tx, stackId, payload);
  return retired(fields.relationshipId, row, retiredAt);
}

/**
 * Retire one live relationship row of one Stack.
 *
 * @param args - The tool arguments: `stackId`, `relationshipId`, `reason` and `actor`.
 * @param dependencies - Where the write goes through; the package's pool when none is injected.
 * @returns The retirement payload or refusal as one JSON text block, or an argument refusal marked
 *   `isError`.
 */
export async function retireRelationshipTool(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const authority = stackAuthorityRequest(args);
  if (authority.refusal !== undefined) return authority.refusal;
  const checked = checkedArguments(args);
  if ("refusal" in checked) return errorResult(checked.refusal);
  const { relationshipId } = checked.fields;
  // A value the uuid column cannot hold names no row, so it is the same domain refusal as an id
  // no row carries — answered BEFORE any query, so raw SQL never leaks as an internal error.
  if (!isStackId(relationshipId)) {
    return textResult(JSON.stringify(edgeAbsent(relationshipId)));
  }
  const runner = createTransactionRunner(dependencies.database ?? db);
  const answer = await runner((tx) => retireRow(tx, authority.request.stackId, checked.fields));
  return textResult(JSON.stringify(answer));
}
