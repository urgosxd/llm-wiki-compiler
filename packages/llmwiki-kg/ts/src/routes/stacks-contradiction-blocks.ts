/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-contradiction-blocks.ts
 * @description The two HTTP twins of the quarantine block surface: the queue a human works from
 * (`GET`) and the one-way transition that closes one block (`POST`). Both serve an MCP tool's own
 * payload, unwrapped.
 *
 * ## Why these handlers are their own module
 *
 * They are one population — the rows the reader lists are the rows the resolver writes — and the
 * two contradiction handlers beside them already live in their own file for the same reason
 * `routes/stacks.ts` gives: the router is at the size budget the house rule enforces, and a route
 * group that is one story reads better than four more lines in a dispatch table.
 *
 * ## Why the resolver's statuses are HTTP's and not the tool's
 *
 * `resolve_contradiction_block` answers every well-formed request with a payload and `isError`
 * unset: a refusal is a real answer, not a failed call. But a caller writing a verdict over HTTP
 * needs to tell "recorded" from "someone already answered this" from "no such block" without
 * parsing prose, so this route maps the payload's `reason` onto a status — **200** recorded, **404**
 * no such Stack or block, **409** a verdict already stands or the block's finding states no
 * answerable pair. The BODY is the payload in every case
 * except the refusals, which answer this router's own `{detail}` envelope carrying the tool's own
 * sentence, so the two transports state the same fact in the same words.
 *
 * The one ARGUMENT error a URL or a JSON body can carry — a blank path id, a `status` or
 * `resolution` outside its vocabulary — is refused **422** before the domain is consulted, on the
 * axis that carried it.
 *
 * ## Why the reader refuses a Stack no row carries
 *
 * `[]` means "this Stack holds no block in that state", and answering it for an id nothing holds
 * would report a quarantine-free Stack that does not exist. The check runs BEFORE the tool so the
 * refusal arrives as a status, not as the tool's `isError` text, which `toolPayload` rightly refuses
 * to treat as a body.
 */
import type { Request, Response } from "express";
import { z } from "zod";

import {
  BLOCK_RESOLUTIONS,
  BLOCK_STATUSES,
} from "../core/lint/contradiction-quarantine-store.js";
import type { Database } from "../db.js";
import { apiError, toFastApiValidationError } from "../errors.js";
import {
  listContradictionBlocks,
  resolveContradictionBlockTool,
} from "../mcp/contradiction-blocks.js";
import {
  boundStackId,
  parseBlockToken,
  sendApiError,
  sendValidationError,
  stackRowExists,
} from "./stack-request.js";
import { toolPayload } from "./tool-payload.js";

/** The 404 this router answers for a Stack no row carries, in the sibling routes' own wording. */
function stackNotFound(stackId: string): string {
  return `Stack '${stackId}' not found`;
}

/**
 * The query the listing accepts: one optional state, and nothing else.
 *
 * The enum IS the closed vocabulary from the store, so a value this package cannot list is refused
 * as `literal_error` on `["query", "status"]` instead of reaching a statement. Absent stays absent,
 * which is what makes the OPEN queue the default.
 */
const BlockListQuery = z.object({ status: z.enum(BLOCK_STATUSES).optional() });

/**
 * The resolve route's body: the verdict, the reason it was reached and the actor who stated it.
 *
 * `resolution` is the closed union, so `maybe` is refused as Pydantic's `literal_error` naming the
 * two values it expected; `reason` and `actor` are required and must not be blank, because a
 * resolution records the four parts S2 names and the log is the only place they live.
 */
const nonBlankText = (field: string) =>
  z
    .string()
    .refine((value) => value.trim() !== "", { message: `${field} must not be blank` });

const BlockResolutionBody = z.object({
  resolution: z.enum(BLOCK_RESOLUTIONS),
  reason: nonBlankText("reason"),
  actor: nonBlankText("actor"),
});

/** The one fact the route reads out of a resolver payload: what happened, and in which words. */
interface ResolutionAnswer {
  readonly reason: string;
  readonly message: string;
}

/**
 * The HTTP status one refusal `reason` earns, or `undefined` for a recorded verdict.
 *
 * A switch on the tool's own refusal codes rather than a lookup table, so a code the resolver starts
 * answering without a status here fails the type check of the `default` branch instead of silently
 * arriving as a 200 that reads like a recorded decision.
 *
 * @param reason - The payload's own `reason`.
 * @returns The status, or `undefined` when the verdict was recorded.
 */
function refusalStatus(reason: string): number | undefined {
  switch (reason) {
    case "stack_not_found":
    case "block_not_found":
      return 404;
    case "already_resolved":
    case "unanswerable":
      return 409;
    default:
      return undefined;
  }
}

/**
 * `GET /stacks/:stackId/contradiction-blocks` — the HTTP twin of `list_contradiction_blocks`.
 *
 * The body IS the payload (`[{...}]`, or `[]`), not a `{content: [{type: "text"}]}` envelope: MCP
 * needs the envelope, HTTP does not, and a client that has read one transport already knows how to
 * read the other.
 *
 * @param req - The request, for its `:stackId` parameter and its optional `?status=`.
 * @param res - The response to write the payload or the refusal to.
 * @param tx - The transaction the request runs in.
 */
export async function listStackContradictionBlocks(
  req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  const stackId = await boundStackId(req, res, tx);
  if (stackId === undefined) return;
  const query = BlockListQuery.safeParse({ status: req.query["status"] });
  if (!query.success) {
    sendValidationError(res, toFastApiValidationError(query.error, "query", { status: req.query["status"] }));
    return;
  }
  if (!(await stackRowExists(tx, stackId))) {
    sendApiError(res, apiError(404, stackNotFound(stackId)));
    return;
  }
  const args = query.data.status === undefined ? { stackId } : { stackId, status: query.data.status };
  res.json(toolPayload(await listContradictionBlocks(args, { database: tx })));
}

/**
 * `POST /stacks/:stackId/contradiction-blocks/:token/resolve` — the HTTP twin of
 * `resolve_contradiction_block`.
 *
 * The decision is NOT here: the tool owns the vocabulary, the one-way transition and the three
 * refusals, and this handler only maps its answer onto a status. So the sequence is fixed: the two
 * path ids and the body validate (422 on the axis that failed), then the Stack has to exist (404),
 * then the tool answers and its `reason` decides between a recorded verdict and its two refusals.
 *
 * @param req - The request: `:stackId`, `:token` and the `{resolution, reason, actor}` body.
 * @param res - The response to write the payload or the refusal to.
 * @param tx - The transaction the request runs in; the write rides it.
 */
export async function resolveStackContradictionBlock(
  req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  const stackId = await boundStackId(req, res, tx);
  if (stackId === undefined) return;
  const token = parseBlockToken(req.params["token"]);
  if (!token.ok) {
    sendValidationError(res, token.failure);
    return;
  }
  const rawBody: unknown = req.body;
  const body = BlockResolutionBody.safeParse(rawBody);
  if (!body.success) {
    sendValidationError(res, toFastApiValidationError(body.error, "body", rawBody));
    return;
  }
  if (!(await stackRowExists(tx, stackId))) {
    sendApiError(res, apiError(404, stackNotFound(stackId)));
    return;
  }

  const args = {
    stackId,
    token: token.value,
    resolution: body.data.resolution,
    reason: body.data.reason,
    actor: body.data.actor,
  };
  const answer = toolPayload(await resolveContradictionBlockTool(args, { database: tx })) as ResolutionAnswer;
  const status = refusalStatus(answer.reason);
  if (status === undefined) {
    res.json(answer);
    return;
  }
  sendApiError(res, apiError(status, answer.message));
}
