/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-contradiction-veracity.ts
 * @description The HTTP twin of `contradiction_veracity`: `GET
 * /stacks/:stackId/contradiction-veracity`, serving the tool's own payload unwrapped.
 *
 * ## Why its own route and its own module
 *
 * An aggregate is not a list, so it is not served under `/contradiction-verdicts`: a client that
 * read the page as one more row collection would page it, and a client that read the row collection
 * as an aggregate would believe a Stack's shape was measured when only one page of it was. The
 * handler composes nothing — `contradictionVeracity` is imported and its answer served — so the two
 * transports cannot disagree about a key, an order or a refusal.
 *
 * ## Why the refusal arrives as a STATUS here
 *
 * `toolPayload` refuses an error result rather than parsing it, and rightly: the tool marks a
 * refusal with `isError`, which is not a body. So the empty population is answered `409` — this
 * router's state refusal about rows, the status its compile route already uses for a refusal no
 * caller caused — carrying the SAME sentence the tool's `isError` carries, from the same builder.
 * An ABSENT Stack keeps the sibling routes' `404`, because an unreadable population and a Stack
 * that does not exist are two different answers and must stay distinguishable.
 */
import type { Request, Response } from "express";

import type { Database } from "../db.js";
import { apiError } from "../errors.js";
import { noVerdictRowsRefusal } from "../core/lint/contradiction-veracity.js";
import { contradictionVeracity } from "../mcp/contradiction-veracity.js";
import { boundStackId, sendApiError, stackRowExists } from "./stack-request.js";
import { toolPayload } from "./tool-payload.js";

/**
 * The status a Stack with no verdict row is refused with.
 *
 * `409 Conflict`, for the reason `routes/ingest/compile.ts` states for its own state refusals: the
 * request is well formed and the Stack exists, and what refuses it is the state of the ROWS. A
 * `404` would say the Stack is missing (it is not), and a `200` with a zeroed document is exactly
 * the false green this tool refuses to answer.
 */
const EMPTY_POPULATION_STATUS = 409;

/** The 404 this router answers for a Stack no row carries, in the sibling routes' own wording. */
function stackNotFound(stackId: string): string {
  return `Stack '${stackId}' not found`;
}

/**
 * `GET /stacks/:stackId/contradiction-veracity` — the HTTP twin of `contradiction_veracity`.
 *
 * The body IS the payload (one JSON document), not a `{content: [{type: "text"}]}` envelope: MCP
 * needs the envelope, HTTP does not, and a client that has read one transport already knows how to
 * read the other.
 *
 * @param req - The request, for its `:stackId` path parameter.
 * @param res - The response to write the payload or the refusal to.
 * @param tx - The transaction the request runs in.
 */
export async function getStackContradictionVeracity(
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
  const answer = await contradictionVeracity({ stackId }, { database: tx });
  if (answer.isError === true) {
    // The empty population, and only it: this route's own guards have already answered a malformed
    // id and an absent Stack, so a remaining `isError` is the population refusal — and it carries
    // the tool's sentence rather than a second opinion about the same rows.
    sendApiError(res, apiError(EMPTY_POPULATION_STATUS, noVerdictRowsRefusal(stackId)));
    return;
  }
  res.json(toolPayload(answer));
}
