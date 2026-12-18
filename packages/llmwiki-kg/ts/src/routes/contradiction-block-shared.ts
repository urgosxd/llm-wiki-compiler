/**
 * @file packages/llmwiki-kg/ts/src/routes/contradiction-block-shared.ts
 * @description The HTTP frame the two contradiction RESOLUTION routes share: the 404 sentence for a
 * Stack no row carries, the Stack-row check that runs before the tool, the body admission that
 * refuses a malformed body on the `body` axis, and the answer that maps the tool's own `reason`
 * onto a status.
 *
 * ## Why this is its own module
 *
 * `./stacks-contradictions.ts` and `./stacks-contradiction-blocks.ts` are two transports over two
 * MCP tools that answer ONE shape: a payload whose `reason` says whether the verdict was recorded
 * or refused. The sequence around that answer — validate the body on the `body` axis, then require
 * the Stack row, then map the reason onto a status — was written twice, and two copies of one rule
 * disagree the first time one of them changes. `./stack-request.ts` already owns the path checks
 * and `./tool-payload.ts` owns the unwrapping; this module holds what those two leave to a RESOLVE
 * route, and neither of those files is edited to make room for it.
 *
 * Nothing here decides a domain rule: the vocabulary, the one-way transition and the refusal codes
 * belong to the tools and the stores they call. The status each refusal code earns stays with the
 * route that answers it, because the two routes do not refuse the same codes.
 */
import type { Response } from "express";
import type { z } from "zod";

import type { Database } from "../db.js";
import { apiError, toFastApiValidationError } from "../errors.js";
import { sendApiError, sendValidationError, stackRowExists } from "./stack-request.js";

/** The 404 this router answers for a Stack no row carries, in the sibling routes' own wording. */
export function stackNotFound(stackId: string): string {
  return `Stack '${stackId}' not found`;
}

/** The one fact a route reads out of a resolver payload: what happened, and in which words. */
export interface ResolutionAnswer {
  readonly reason: string;
  readonly message: string;
}

/**
 * Require a row for this Stack id, or answer the 404 this router's siblings answer.
 *
 * `[]` means "this Stack holds nothing in that state", and answering it for an id nothing holds
 * would report a Stack that does not exist — which is why the check runs BEFORE the tool, so the
 * refusal arrives as a status and not as the tool's `isError` text.
 *
 * @param res - The response the refusal is written to.
 * @param tx - The transaction the request runs in.
 * @param stackId - A validated Stack id.
 * @returns True when a `stacks` row carries the id; false when this call already answered 404.
 */
async function requireStackRow(
  res: Response,
  tx: Database,
  stackId: string,
): Promise<boolean> {
  if (await stackRowExists(tx, stackId)) return true;
  sendApiError(res, apiError(404, stackNotFound(stackId)));
  return false;
}

/**
 * Admit the JSON body of a resolve route: the schema's own 422 on the `body` axis, then the Stack
 * row, in that order — the same two refusals both resolve routes answer before the tool is called.
 *
 * @param res - The response a refusal is written to.
 * @param tx - The transaction the request runs in.
 * @param stackId - A validated Stack id.
 * @param schema - The route's own body schema.
 * @param rawBody - `req.body`, unread.
 * @returns The parsed body, or `undefined` when this call already answered 422 or 404.
 */
export async function admittedBody<T>(
  res: Response,
  tx: Database,
  stackId: string,
  schema: z.ZodType<T>,
  rawBody: unknown,
): Promise<T | undefined> {
  const body = schema.safeParse(rawBody);
  if (!body.success) {
    sendValidationError(res, toFastApiValidationError(body.error, "body", rawBody));
    return undefined;
  }
  return (await requireStackRow(res, tx, stackId)) ? body.data : undefined;
}

/**
 * Serve the resolver's answer: the payload itself for a recorded verdict, or the status its refusal
 * `reason` earns, carrying the tool's own sentence so the two transports state one fact in the same
 * words.
 *
 * @param res - The response the answer is written to.
 * @param payload - The unwrapped tool payload.
 * @param refusalStatus - The route's own mapping from a refusal code to a status.
 */
export function sendResolutionAnswer(
  res: Response,
  payload: ResolutionAnswer,
  refusalStatus: (reason: string) => number | undefined,
): void {
  const status = refusalStatus(payload.reason);
  if (status === undefined) {
    res.json(payload);
    return;
  }
  sendApiError(res, apiError(status, payload.message));
}
