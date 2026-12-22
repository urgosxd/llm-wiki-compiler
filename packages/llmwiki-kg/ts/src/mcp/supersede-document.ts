/**
 * @file packages/llmwiki-kg/ts/src/mcp/supersede-document.ts
 * @description S12 part 3: `supersede_document` marks one live `stack_documents` row REPLACED by
 * APPENDING a `DocumentSuperseded` event and writing that row's mark in the SAME transaction.
 *
 * ## Why this command writes the row and the claim axis does not
 *
 * `stack_documents` is not one of the four tables `column-policy.ts` polices and the single
 * projector `projectStack` writes, so there is no projector arm to write the document's mark: the
 * command that appends the fact writes `superseded_at` and `superseded_by` itself, mirroring
 * `core/kg-events/attribution-detach.ts`'s `markDocumentsForgotten`, which is the same pair of mark
 * and fact at the same grain. What it must NOT copy from that file is `now()`: the instant is the
 * one the event's envelope carries (`column-policy.ts`'s event-clock rule), minted ONCE here and
 * used for both sides, so the log and the row cannot disagree about when the mark became true.
 *
 * ## Why the append comes BEFORE the mark
 *
 * The mark's own statement carries the guards (`forgotten_at is null`, `superseded_at is null`) and
 * its `returning id` is what proves the mark landed. Appending first and marking second means an
 * update that unexpectedly returned nothing leaves an event with no mark — and that throws, which
 * rolls the whole transaction back, event included. The other order would have to undo a persisted
 * mark, and the log is append-only: a fact that is never committed is not a fact, while a mark
 * without its fact is the defect the pair exists to prevent.
 *
 * ## Why a refusal is a PAYLOAD and not an error
 *
 * The idiom `supersede_relationship` and `retire_relationship` established: a well-formed request
 * about a document nothing carries, a Stack nothing carries or a row already marked is a real
 * question with a real answer, so it is a JSON payload with `isError` unset and the HTTP twin maps
 * its `reason` onto a status. Only ARGUMENT errors — a missing, non-string or blank `documentId`,
 * `supersededBy`, `reason` or `actor`, or a malformed `stackId` from the shared Stack-authority
 * helper — stay `errorResult`. The `reason` and the `actor` are caller-supplied and recorded as
 * PROVIDED, NOT VERIFIED: the log records who said they acted, not who did.
 *
 * ## What it does NOT do
 *
 * No generic graph mutation: the reconciliation below is the shared `reconcileDocumentAttributions`
 * (`core/document-reconciliation.ts`), which appends through the one emitter and lets the single
 * projector write the graph. It never deletes a row: a subject whose ONLY live attribution is the
 * superseded document is RETIRED with this act's `reason` and `actor`, while a subject another
 * document still supports keeps living and only loses this document's attribution (S4/S5). A
 * superseded document therefore stops feeding served edges because of the reconciliation performed
 * here, not because the served read joins `superseded_at`. `superseded_reason` is never written, and
 * no statement here touches `ontology_entities`, `ontology_relationships` or
 * `public.graph_events` except to append events through the store and let `projectStack` project
 * them.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { sql } from "drizzle-orm";

import { NOTHING_SUPPORTED, reconcileDocumentAttributions } from "../core/document-reconciliation.js";
import { documentSupersession } from "../core/kg-events/emissions.js";
import { createKgEmitter } from "../core/kg-events/emitter.js";
import { resolveStackAuthority } from "../core/stack-authority.js";
import { createTransactionRunner, db, type Database } from "../db.js";
import { isStackId } from "../stack-id.js";
import {
  errorResult,
  stackAuthorityRequest,
  textResult,
  type McpDependencies,
} from "./handlers.js";

/** The three refusal codes this tool answers, each the `reason` of one refusal payload. */
type RefusalCode = "stack_not_found" | "document_not_found" | "already_superseded";

/** The four text fields the tool owns, in the order it checks them. */
const REQUIRED_FIELDS = ["documentId", "supersededBy", "reason", "actor"] as const;

/** The four validated text values, keyed by their argument name. */
interface SupersedeFields {
  readonly documentId: string;
  readonly supersededBy: string;
  readonly reason: string;
  readonly actor: string;
}

/** The ids a refusal sentence can name. */
interface RefusalIds {
  readonly documentId: string;
  readonly stackId?: string;
}

/**
 * One document row as the lock read it: the two marks that decide whether it may be superseded.
 *
 * A type alias and not an interface on purpose: `tx.execute<T>` requires `Record<string, unknown>`,
 * which an interface has no implicit index signature for and an object type alias does.
 */
type StoredDocumentRow = {
  readonly forgotten_at: string | null;
  readonly superseded_at: string | null;
};

/** What `supersede_document` answers: a recorded supersession or one of three refusals. */
type DocumentSupersessionAnswer =
  | {
      readonly outcome: "superseded";
      readonly documentId: string;
      readonly supersededBy: string;
      readonly supersededAt: string;
      readonly message: string;
    }
  | {
      readonly outcome: "refused";
      readonly documentId: string;
      readonly reason: string;
      readonly message: string;
    };

/**
 * The sentence each refusal code answers, in the tool's voice.
 *
 * A table and not four functions: the codes are closed and every sentence names the document asked
 * about — the Stack refusal names the Stack as well — so a refusal payload's three fields are
 * written in ONE place and cannot drift per code.
 */
const REFUSAL_SENTENCES: Readonly<Record<RefusalCode, (ids: RefusalIds) => string>> = {
  stack_not_found: (ids) =>
    `Document '${ids.documentId}' was not superseded: Stack '${ids.stackId ?? ""}' not found`,
  document_not_found: (ids) => `Document '${ids.documentId}' not found`,
  already_superseded: (ids) => `Document '${ids.documentId}' is already superseded`,
};

/** One refusal payload, built from the code table so every code carries the same shape. */
function refusal(code: RefusalCode, ids: RefusalIds): DocumentSupersessionAnswer {
  return {
    outcome: "refused",
    documentId: ids.documentId,
    reason: code,
    message: REFUSAL_SENTENCES[code](ids),
  };
}

/**
 * The first argument refusal among the four required text fields, or `undefined` when all four are
 * present, strings and non-blank. One pass in field order, so the sentence a caller sees is
 * deterministic.
 *
 * @param args - The tool arguments as the transport decoded them.
 * @returns The exact refusal sentence, or `undefined` when every field passed.
 */
function argumentRefusal(args: Record<string, unknown>): string | undefined {
  for (const field of REQUIRED_FIELDS) {
    if (!Object.hasOwn(args, field)) return `Error: '${field}' must be provided.`;
    const value = args[field];
    if (typeof value !== "string") return `Error: '${field}' must be a string.`;
    if (value.trim() === "") return `Error: '${field}' must not be blank.`;
  }
  return undefined;
}

/** The four validated text values. Only call once {@link argumentRefusal} answered `undefined`. */
function fieldsOf(args: Record<string, unknown>): SupersedeFields {
  return {
    documentId: args["documentId"] as string,
    supersededBy: args["supersededBy"] as string,
    reason: args["reason"] as string,
    actor: args["actor"] as string,
  };
}

/**
 * Lock and read the live document row for `(stackId, documentId)`: a READ, never a write.
 *
 * `for update` is what keeps a concurrent second act from appending a second event, and the two
 * mark columns are read so the refusals are decided BEFORE anything is appended.
 *
 * @param tx - The caller's transaction, tenant already bound by Stack resolution.
 * @param stackId - The Stack the row must belong to.
 * @param documentId - The row id the caller named, already known to be a uuid.
 * @returns The row as it stands, or `undefined` when no row of this Stack carries the id.
 */
async function lockedDocument(
  tx: Database,
  stackId: string,
  documentId: string,
): Promise<StoredDocumentRow | undefined> {
  const rows = await tx.execute<StoredDocumentRow>(sql`
    select document.forgotten_at::text as forgotten_at,
           document.superseded_at::text as superseded_at
    from stack_documents document
    where document.stack_id = ${stackId} and document.id = ${documentId}::uuid
    for update
  `);
  return rows[0];
}

/**
 * Write the row's mark from the instant the event carries, and refuse to leave an event unmarked.
 *
 * `superseded_reason` is NEVER written: the why lives in the log. `returning id` is the proof the
 * mark landed, and an empty answer after the locked read means the row moved under this
 * transaction — a throw, so the transaction (and the append above it) rolls back.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack the row belongs to.
 * @param fields - The validated arguments, whose `supersededBy` is the row's reference.
 * @param instant - The one instant the event and the mark both carry.
 * @throws {Error} When the mark updated no row, which would leave an event without its mark.
 */
async function markDocument(
  tx: Database,
  stackId: string,
  fields: SupersedeFields,
  instant: Date,
): Promise<void> {
  const rows = await tx.execute<{ id: string }>(sql`
    update stack_documents document
    set superseded_at = ${instant.toISOString()}::timestamptz,
        superseded_by = ${fields.supersededBy}
    where document.stack_id = ${stackId}
      and document.id = ${fields.documentId}::uuid
      and document.forgotten_at is null
      and document.superseded_at is null
    returning document.id as id
  `);
  if (rows[0] === undefined) {
    throw new Error(`document '${fields.documentId}' was locked and marked nothing`);
  }
}

/**
 * Supersede one document row, or answer why it cannot be superseded, in ONE transaction.
 *
 * @param tx - The caller's transaction.
 * @param stackId - The Stack the call named.
 * @param fields - The four validated text arguments.
 * @returns The supersession payload or one of the three domain refusals.
 */
async function supersedeInTransaction(
  tx: Database,
  stackId: string,
  fields: SupersedeFields,
): Promise<DocumentSupersessionAnswer> {
  const resolved = await resolveStackAuthority(tx, { stackId });
  if (!resolved.ok) return refusal("stack_not_found", { documentId: fields.documentId, stackId });
  const row = await lockedDocument(tx, stackId, fields.documentId);
  // An absent row and a row that left the Stack are the same answer: neither is a live document.
  if (row === undefined || row.forgotten_at !== null) {
    return refusal("document_not_found", fields);
  }
  if (row.superseded_at !== null) return refusal("already_superseded", fields);
  const instant = new Date();
  const emitter = createKgEmitter(tx, stackId, { clock: () => instant });
  await emitter.emit(documentSupersession({ ...fields }));
  await markDocument(tx, stackId, fields, instant);
  await reconcileSuperseded(tx, stackId, fields);
  return {
    outcome: "superseded",
    documentId: fields.documentId,
    supersededBy: fields.supersededBy,
    supersededAt: instant.toISOString(),
    message: `Document '${fields.documentId}' superseded`,
  };
}

/**
 * Reconcile the subjects the superseded document was the only source of (S4/S5).
 *
 * The whole-document mode: a superseded document supports NOTHING any more, so every open
 * attribution it holds is closed and a subject no other document still holds is retired with this
 * act's `reason` and `actor`. Called inside the same transaction as the mark, so a refusal or a
 * failed append rolls the whole act back; an unchanged document graph is a no-op.
 *
 * @param tx - The caller's transaction, tenant already bound by Stack resolution.
 * @param stackId - The Stack the document belongs to.
 * @param fields - The validated arguments, whose `reason` and `actor` the retirements state.
 */
async function reconcileSuperseded(
  tx: Database,
  stackId: string,
  fields: SupersedeFields,
): Promise<void> {
  await reconcileDocumentAttributions(tx, stackId, fields.documentId, NOTHING_SUPPORTED, {
    reason: fields.reason,
    actor: fields.actor,
  });
}

/** What a validated call carries: the Stack and the four fields, or the refusal to return. */
type CheckedCall =
  | { readonly refusal: CallToolResult }
  | { readonly stackId: string; readonly fields: SupersedeFields };

/**
 * Resolve the Stack and validate the four arguments, answering the refusal to return or the
 * validated call.
 *
 * A `documentId` that is not a uuid names no row, so it is the same domain refusal as an id no row
 * carries — answered BEFORE any query, so raw SQL never leaks as an internal error.
 *
 * @param args - The tool arguments as the transport decoded them.
 * @returns The validated call, or the refusal result to return as it stands.
 */
function checkedCall(args: Record<string, unknown>): CheckedCall {
  const authority = stackAuthorityRequest(args);
  if (authority.refusal !== undefined) return { refusal: authority.refusal };
  const refusalText = argumentRefusal(args);
  if (refusalText !== undefined) return { refusal: errorResult(refusalText) };
  const fields = fieldsOf(args);
  if (!isStackId(fields.documentId)) {
    const answer = refusal("document_not_found", { documentId: fields.documentId });
    return { refusal: textResult(JSON.stringify(answer)) };
  }
  return { stackId: authority.request.stackId, fields };
}

/**
 * Supersede one live document row of one Stack.
 *
 * @param args - The tool arguments: `stackId`, `documentId`, `supersededBy`, `reason`, `actor`.
 * @param dependencies - Where the write goes through; the package's pool when none is injected.
 * @returns The supersession payload or refusal as one JSON text block, or an argument refusal marked
 *   `isError`.
 */
export async function supersedeDocumentTool(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const checked = checkedCall(args);
  if ("refusal" in checked) return checked.refusal;
  const run = createTransactionRunner(dependencies.database ?? db);
  const answer = await run((tx) => supersedeInTransaction(tx, checked.stackId, checked.fields));
  return textResult(JSON.stringify(answer));
}
