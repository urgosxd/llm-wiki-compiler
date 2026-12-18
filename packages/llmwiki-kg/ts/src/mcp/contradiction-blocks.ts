/**
 * @file packages/llmwiki-kg/ts/src/mcp/contradiction-blocks.ts
 * @description The two tools that ANSWER a quarantine block: `list_contradiction_blocks` reads the
 * blocks one Stack holds, and `resolve_contradiction_block` records the human verdict that closes
 * one of them.
 *
 * ## Why two tools and not three
 *
 * `justified` and `rejected` are one QUESTION with two answers, and the repository already answers
 * that shape elsewhere: `resolve_pending_resolution` takes the decision as an argument and records
 * it in one call, and `resolve_contradiction` does the same for a finding's six verdicts. A second
 * tool per verb would double the registry for no new capability, and it would make a client pick a
 * tool name from the answer it wants instead of passing the answer it reached — which is exactly
 * the shape that drifts when a third verdict ever appears.
 *
 * ## Why the listing defaults to OPEN, and takes the state as an argument
 *
 * The two questions are different ones. The queue a human works from is the OPEN blocks; the record
 * of what was decided is the answered ones. An unfiltered list would answer neither, and a caller
 * filtering it would have to know, from documentation, which state means "still waiting". So the
 * default is the queue and the state is a closed argument, and a block that disappears from the
 * queue is still readable as the decision it became.
 *
 * ## Why a refusal is a PAYLOAD and not an error
 *
 * The idiom `accept_finding` established: a well-formed request about a token nothing carries, or
 * one a human already answered, is a real question with a real answer, so it is a JSON payload with
 * `isError` unset and the HTTP twin maps its `reason` onto a status. Only ARGUMENT errors — a
 * `stackId` or a `token` that is missing or not a string, a `resolution` outside the vocabulary —
 * stay `errorResult`, because a call that named no subject was never a question.
 *
 * ## Why the store does the whole transition
 *
 * This module decides no rule: `resolveContradictionBlock` (`core/lint/contradiction-quarantine-store.ts`)
 * owns the one-way predicate, appends the `ResolutionRecorded` event the answer IS (S5, Q4) and
 * reports which of the outcomes happened, and the listing is `readContradictionBlocks`'s own rows
 * serialised. A second copy of "only `open` may be answered" here would be a second answer to the
 * same rule, and the two would disagree the first time one of them changed.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { resolveStackAuthority } from "../core/stack-authority.js";
import {
  BLOCK_RESOLUTIONS,
  BLOCK_STATUSES,
  blockResolutionOf,
  blockStatusOf,
  readContradictionBlocks,
  resolveContradictionBlock,
} from "../core/lint/contradiction-quarantine-store.js";
import type {
  ContradictionBlockResolution,
  ContradictionBlockStatus,
  StoredContradictionBlock,
} from "../core/lint/contradiction-quarantine-store.js";
import { createTransactionRunner, db } from "../db.js";
import type { Database } from "../db.js";
import type { BuiltRequest } from "./contradiction-block-shared.js";
import { runResolutionTool } from "./contradiction-block-shared.js";
import type { McpDependencies } from "./handlers.js";
import { errorResult, stackAuthorityRequest, textResult } from "./handlers.js";

/** The token a recorded verdict answers with. */
const RESOLVED = "resolved";

/** The refusal code for a token no block of the Stack carries. */
const BLOCK_NOT_FOUND = "block_not_found";

/** The refusal code for a block a human already answered. */
const ALREADY_RESOLVED = "already_resolved";

/** The refusal code for a block whose finding names no row or more than two. */
const UNANSWERABLE = "unanswerable";

/** The refusal code for a Stack id no row carries. */
const STACK_NOT_FOUND = "stack_not_found";

/** What the tools answer for a `token` that is present and not a string. */
const TOKEN_TYPE_ERROR = "Error: 'token' must be a string.";

/** What they answer when the caller names no `token` at all. */
const MISSING_TOKEN_ERROR = "Error: 'token' must be provided.";

/**
 * One answer shape, for both outcomes, so a client reads a refusal with the same code it reads a
 * resolution with.
 *
 * `status`, `note` and `resolvedAt` describe the ROW: on a refusal they carry what the row holds
 * now (`null` when no block carries the token), which is what makes "already resolved as X" checked
 * against the table instead of trusted from the request.
 *
 * NOT exported: only the builders below may name it.
 */
interface BlockResolutionPayload {
  /** `resolved` when a verdict was recorded, `refused` when nothing was written. */
  readonly outcome: "resolved" | "refused";
  /** The token the call carried, echoed so a caller can match the answer to its request. */
  readonly token: string;
  /** The finding the block holds, or `null` when no block carries the token. */
  readonly findingId: string | null;
  /** The block's status after this call, or `null` when no block carries the token. */
  readonly status: string | null;
  /** `resolved`, or one of the four refusal codes. */
  readonly reason: string;
  /** The note the row carries, or `null`: the answer never writes the legacy column. */
  readonly note: string | null;
  /** When the block was answered, or `null` while it is open. */
  readonly resolvedAt: string | null;
  /** One sentence naming what happened, in the caller's own vocabulary. */
  readonly message: string;
}

/** What a well-formed resolution asks for: the values it must carry. */
interface BlockResolutionRequest {
  readonly stackId: string;
  readonly token: string;
  readonly resolution: ContradictionBlockResolution;
  readonly reason: string;
  readonly actor: string;
}

/** The payload for a Stack id nothing carries, with the resolver's own sentence. */
function stackAbsent(token: string, detail: string): BlockResolutionPayload {
  return {
    outcome: "refused",
    token,
    findingId: null,
    status: null,
    reason: STACK_NOT_FOUND,
    note: null,
    resolvedAt: null,
    message: detail,
  };
}

/** The payload for a token no block of the Stack carries. */
function blockAbsent(token: string): BlockResolutionPayload {
  return {
    outcome: "refused",
    token,
    findingId: null,
    status: null,
    reason: BLOCK_NOT_FOUND,
    note: null,
    resolvedAt: null,
    message: `Contradiction block '${token}' not found`,
  };
}

/** The payload for a block a human already answered, naming the verdict that stands. */
function alreadyResolved(block: StoredContradictionBlock): BlockResolutionPayload {
  return {
    outcome: "refused",
    token: block.token,
    findingId: block.findingId,
    status: block.status,
    reason: ALREADY_RESOLVED,
    note: block.note,
    resolvedAt: block.resolvedAt,
    message: `Contradiction block '${block.token}' is already resolved as ${block.status}`,
  };
}

/** The payload for a verdict this call recorded. */
function recorded(block: StoredContradictionBlock): BlockResolutionPayload {
  return {
    outcome: "resolved",
    token: block.token,
    findingId: block.findingId,
    status: block.status,
    reason: RESOLVED,
    note: block.note,
    resolvedAt: block.resolvedAt,
    message: `Contradiction block '${block.token}' recorded as ${block.status}`,
  };
}

/** The payload for a block whose finding states no answerable pair. */
function unanswerable(block: StoredContradictionBlock, detail: string): BlockResolutionPayload {
  return {
    outcome: "refused",
    token: block.token,
    findingId: block.findingId,
    status: block.status,
    reason: UNANSWERABLE,
    note: block.note,
    resolvedAt: block.resolvedAt,
    message: detail,
  };
}

/**
 * Resolve the Stack and record the verdict in ONE transaction, so the tenant binding outlives both.
 *
 * @param tx - The transaction the tenant is bound in and the row is written through.
 * @param request - The validated call.
 * @returns The answer, refusal or resolution, both carrying what the row now holds.
 */
async function resolveInTransaction(
  tx: Database,
  request: BlockResolutionRequest,
): Promise<BlockResolutionPayload> {
  const resolved = await resolveStackAuthority(tx, { stackId: request.stackId });
  if (!resolved.ok) return stackAbsent(request.token, resolved.error.body.detail);

  const outcome = await resolveContradictionBlock(
    tx,
    request.stackId,
    request.token,
    request.resolution,
    request.reason,
    request.actor,
  );
  switch (outcome.kind) {
    case "resolved":
      return recorded(outcome.block);
    case "already_resolved":
      return alreadyResolved(outcome.block);
    case "unanswerable":
      return unanswerable(outcome.block, outcome.detail);
    case "absent":
      return blockAbsent(request.token);
  }
}

/**
 * List one Stack's blocks, as JSON.
 *
 * @param args - The tool arguments: `stackId`, and an optional `status`.
 * @param dependencies - Where the read goes through; the package's pool when none is injected.
 * @returns The blocks as one JSON text block, or a refusal marked `isError`.
 */
export async function listContradictionBlocks(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const checked = stackAuthorityRequest(args);
  if (checked.refusal !== undefined) return checked.refusal;
  const status = checkedBlockStatus(args);
  if ("refusal" in status) return errorResult(status.refusal);

  const run = createTransactionRunner(dependencies.database ?? db);
  const blocks = await run(async (tx) => {
    const stackId = checked.request.stackId;
    const resolved = await resolveStackAuthority(tx, { stackId });
    // An absent argument means the QUEUE and not "anything": the state a human still owes an answer
    // for is the one thing this listing is for, and a mixed list would answer neither question.
    return resolved.ok
      ? readContradictionBlocks(tx, stackId, status.status ?? "open")
      : resolved.error.body.detail;
  });
  return typeof blocks === "string" ? errorResult(`Error: ${blocks}`) : textResult(JSON.stringify(blocks));
}

/**
 * The optional `status` filter, narrowed onto the closed vocabulary, or the refusal to answer with.
 *
 * `undefined` stays `undefined` — which is what makes the OPEN queue the default and an absent
 * argument different from a malformed one only in which answer the caller gets, never in whether
 * the value was read.
 *
 * @param args - The tool arguments.
 * @returns The state, or the refusal text.
 */
function checkedBlockStatus(
  args: Record<string, unknown>,
): { readonly refusal: string } | { readonly status: ContradictionBlockStatus | undefined } {
  if (!("status" in args) || args["status"] === undefined) return { status: undefined };
  const status = blockStatusOf(args["status"]);
  return status === undefined
    ? { refusal: `Error: 'status' must be one of ${BLOCK_STATUSES.join(", ")}.` }
    : { status };
}

/**
 * The `resolution` argument, narrowed onto the closed vocabulary.
 *
 * @param args - The tool arguments.
 * @returns The verdict, or the refusal text naming every member.
 */
function checkedResolution(
  args: Record<string, unknown>,
): { readonly refusal: string } | { readonly resolution: ContradictionBlockResolution } {
  const resolution = blockResolutionOf(args["resolution"]);
  return resolution === undefined
    ? { refusal: `Error: 'resolution' must be one of ${BLOCK_RESOLUTIONS.join(", ")}.` }
    : { resolution };
}

/**
 * One required text argument, or the argument refusal naming the field.
 *
 * `undefined` is absent, a non-string is the wrong type and a whitespace-only value states nothing:
 * all three are refusals BEFORE any write, because the reason and the actor are two of the four
 * parts a resolution records (S2). The value is passed on verbatim once it is non-blank.
 *
 * @param args - The tool arguments.
 * @param field - The argument's name, as the refusal must spell it.
 * @returns The value, or the refusal text.
 */
function checkedRequiredText(
  args: Record<string, unknown>,
  field: string,
): { readonly refusal: string } | { readonly text: string } {
  const value = args[field];
  if (value === undefined) return { refusal: `Error: '${field}' must be provided.` };
  if (typeof value !== "string") return { refusal: `Error: '${field}' must be a string.` };
  return value.trim() === ""
    ? { refusal: `Error: '${field}' must not be blank.` }
    : { text: value };
}

/**
 * The `token`, `reason` and `actor` arguments, or the refusal to answer with.
 *
 * @param args - The tool arguments.
 * @returns The three validated values, or the refusal text.
 */
function checkedTokenReasonActor(
  args: Record<string, unknown>,
):
  | { readonly refusal: string }
  | { readonly token: string; readonly reason: string; readonly actor: string } {
  if (!("token" in args)) return { refusal: MISSING_TOKEN_ERROR };
  const token = args["token"];
  if (typeof token !== "string") return { refusal: TOKEN_TYPE_ERROR };
  const reason = checkedRequiredText(args, "reason");
  if ("refusal" in reason) return reason;
  const actor = checkedRequiredText(args, "actor");
  if ("refusal" in actor) return actor;
  return { token, reason: reason.text, actor: actor.text };
}

/**
 * The validated call, or the argument refusal to answer with.
 *
 * Runs AFTER the Stack authority check the runner owns, in the order this tool has always answered
 * its refusals in: the verdict, then the token, the reason and the actor.
 *
 * @param args - The tool arguments.
 * @param stackId - The resolved Stack id.
 * @returns The request, or the refusal text.
 */
function blockResolutionRequest(
  args: Record<string, unknown>,
  stackId: string,
): BuiltRequest<BlockResolutionRequest> {
  const resolution = checkedResolution(args);
  if ("refusal" in resolution) return resolution;
  const named = checkedTokenReasonActor(args);
  if ("refusal" in named) return named;
  return {
    request: {
      stackId,
      token: named.token,
      resolution: resolution.resolution,
      reason: named.reason,
      actor: named.actor,
    },
  };
}

/**
 * Record one human verdict about one open quarantine block.
 *
 * @param args - The tool arguments: `stackId`, `token`, `resolution`, `reason` and `actor`.
 * @param dependencies - Where the write goes through; the package's pool when none is injected.
 * @returns The answer as one JSON text block, or an argument refusal marked `isError`.
 */
export async function resolveContradictionBlockTool(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  return runResolutionTool(
    args,
    dependencies,
    (stackId) => blockResolutionRequest(args, stackId),
    resolveInTransaction,
  );
}
