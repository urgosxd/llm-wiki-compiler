/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-relationship-retirement.ts
 * @description The HTTP twin of `retire_relationship`: `POST
 * /stacks/:stackId/relationships/:relationshipId/retire`, serving the tool's own payload unwrapped.
 *
 * ## Why its own module and its own route
 *
 * Every mutating KG tool has an HTTP twin, and `routes/stacks.ts` is at its size budget. The
 * handler composes nothing: it validates the two path ids, calls the tool, unwraps its answer and
 * maps its `reason` onto a status, so the two transports cannot disagree about a sentence.
 *
 * ## Why the statuses are HTTP's and not the tool's
 *
 * An argument error is `422` on the `path` axis before the domain is consulted (the path-id idiom
 * every `/stacks` route uses). A domain refusal maps the payload's `reason` to **404** (`stack_not_found`,
 * `edge_not_found`) or **409** (`already_retired`), carrying the tool's own sentence in `detail`;
 * a recorded retirement answers **200** with the payload itself.
 */
import type { Request, Response } from "express";
import { z } from "zod";

import type { Database } from "../db.js";
import { apiError, pydanticString, toFastApiValidationError } from "../errors.js";
import { retireRelationshipTool } from "../mcp/retire-relationship.js";
import { boundStackId, sendApiError, sendValidationError } from "./stack-request.js";
import { toolPayload } from "./tool-payload.js";

/** The relationship path parameter: a present-but-blank id is refused on the path axis. */
const RelationshipIdParams = z.object({
  relationshipId: pydanticString({ pattern: { regex: /\S/, source: "\\S" } }),
});

/** The one fact this route reads out of a tool payload: what happened, and in which words. */
interface RetirementAnswer {
  readonly reason?: string;
  readonly message: string;
}

/**
 * The HTTP status one refusal `reason` earns, or `undefined` for a recorded retirement.
 *
 * A switch on the tool's own refusal codes rather than a lookup table, so a code the tool starts
 * answering without a status here fails the type check of the `default` branch instead of
 * silently arriving as a 200 that reads like a recorded retirement.
 *
 * @param reason - The payload's own `reason`, absent on a recorded retirement.
 * @returns The status, or `undefined` when the retirement was recorded.
 */
function refusalStatus(reason: string | undefined): number | undefined {
  switch (reason) {
    case "stack_not_found":
    case "edge_not_found":
      return 404;
    case "already_retired":
      return 409;
    default:
      return undefined;
  }
}

/**
 * `POST /stacks/:stackId/relationships/:relationshipId/retire` — the HTTP twin of
 * `retire_relationship`.
 *
 * @param req - The request, for its `:stackId` and `:relationshipId` path parameters.
 * @param res - The response to write the payload or the refusal to.
 * @param tx - The transaction the request runs in; the write rides it.
 */
export async function retireStackRelationship(
  req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  const stackId = await boundStackId(req, res, tx);
  if (stackId === undefined) return;
  const rawRelationshipId = req.params["relationshipId"];
  const parsed = RelationshipIdParams.safeParse({ relationshipId: rawRelationshipId });
  if (!parsed.success) {
    sendValidationError(
      res,
      toFastApiValidationError(parsed.error, "path", { relationshipId: rawRelationshipId }),
    );
    return;
  }
  const answer = toolPayload(
    await retireRelationshipTool(
      { stackId, relationshipId: parsed.data.relationshipId },
      { database: tx },
    ),
  ) as RetirementAnswer;
  const status = refusalStatus(answer.reason);
  if (status === undefined) {
    res.json(answer);
    return;
  }
  sendApiError(res, apiError(status, answer.message));
}
