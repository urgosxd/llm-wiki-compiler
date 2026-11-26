/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-contradiction-verdicts.ts
 * @description The HTTP twin of `list_contradiction_verdicts`: `GET
 * /stacks/:stackId/contradiction-verdicts`, serving the tool's own payload unwrapped.
 *
 * ## Why its own module and its own route
 *
 * A verdict is not a finding, so it is not served under `/contradictions`: a client reading a
 * withheld evaluation as a contradiction would be told to resolve something no rule reported. The
 * two surfaces are separate for the reason the two tables are separate, and this handler composes
 * nothing — `listContradictionVerdicts` is imported and its answer served — so the two transports
 * cannot disagree about a column, an order or a refusal.
 *
 * ## Why an absent Stack is a refusal and not an empty answer
 *
 * `[]` means "this Stack's compiles billed nothing", and answering it for an id nothing holds would
 * report a Stack that never paid for a judgement. The check runs BEFORE the tool so the refusal
 * arrives as a status, not as the tool's `isError` text, which `toolPayload` rightly refuses to
 * treat as a body.
 */
import type { Request, Response } from "express";

import type { Database } from "../db.js";
import { apiError } from "../errors.js";
import { listContradictionVerdicts } from "../mcp/contradiction-verdicts.js";
import { boundStackId, sendApiError, stackRowExists } from "./stack-request.js";
import { toolPayload } from "./tool-payload.js";

/** The 404 this router answers for a Stack no row carries, in the sibling routes' own wording. */
function stackNotFound(stackId: string): string {
  return `Stack '${stackId}' not found`;
}

/**
 * `GET /stacks/:stackId/contradiction-verdicts` — the HTTP twin of `list_contradiction_verdicts`.
 *
 * The body IS the payload (`[{...}]`, or `[]`), not a `{content: [{type: "text"}]}` envelope: MCP
 * needs the envelope, HTTP does not, and a client that has read one transport already knows how to
 * read the other.
 *
 * @param req - The request, for its `:stackId` path parameter.
 * @param res - The response to write the payload or the refusal to.
 * @param tx - The transaction the request runs in.
 */
export async function listStackContradictionVerdicts(
  req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  const stackId = await boundStackId(req, res, tx);
  if (stackId === undefined) {
    return;
  }
  if (!(await stackRowExists(tx, stackId))) {
    sendApiError(res, apiError(404, stackNotFound(stackId)));
    return;
  }
  res.json(toolPayload(await listContradictionVerdicts({ stackId }, { database: tx })));
}
