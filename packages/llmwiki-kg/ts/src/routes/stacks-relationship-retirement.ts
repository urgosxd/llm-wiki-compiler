/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-relationship-retirement.ts
 * @description The HTTP twin of `retire_relationship`: `POST
 * /stacks/:stackId/relationships/:relationshipId/retire`, serving the tool's own payload unwrapped.
 *
 * ## Why its own module and its own route
 *
 * Every mutating KG tool has an HTTP twin, and `routes/stacks.ts` is at its size budget. The
 * handler composes nothing: it validates the two path ids and the JSON body, calls the tool,
 * unwraps its answer and maps its `reason` onto a status, so the two transports cannot disagree
 * about a sentence.
 *
 * ## Why the statuses are HTTP's and not the tool's
 *
 * An argument error is `422` on the axis that carried it (the path-id idiom every `/stacks` route
 * uses, and the `body` axis the block resolve route uses) before the domain is consulted. A domain
 * refusal maps the payload's `reason` to **404** (`stack_not_found`, `edge_not_found`) or **409**
 * (`already_retired`), carrying the tool's own sentence in `detail`; a recorded retirement answers
 * **200** with the payload itself.
 *
 * ## Why every refusal code has its OWN `case`
 *
 * The switch below names all three codes explicitly, and a code with no branch throws instead of
 * answering 200: a `default` that answered "success" would make a refusal nobody handled arrive as a
 * 200 that reads like a recorded retirement, so each code has a branch and the route suite exercises
 * every one of them through this handler.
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

/**
 * The retirement route's body: the reason the decision was reached and the actor who stated it.
 * Both are required and must not be blank, because the event records both and the log is the only
 * place they live.
 */
const RetirementBody = z.object({
  reason: z
    .string()
    .refine((text) => text.trim().length > 0, { message: "reason must not be blank" }),
  actor: z
    .string()
    .refine((text) => text.trim().length > 0, { message: "actor must not be blank" }),
});

/** The one fact this route reads out of a tool payload: what happened, and in which words. */
interface RetirementAnswer {
  readonly reason?: string;
  readonly message: string;
}

/**
 * The HTTP status one refusal `reason` earns, or `undefined` for a recorded retirement.
 *
 * Every one of the tool's three refusal codes carries its own explicit `case`; a recorded retirement
 * is the ONLY payload with no `reason`, and a code no branch names throws instead of answering 200.
 *
 * @param reason - The payload's own `reason`, absent on a recorded retirement.
 * @returns The status, or `undefined` when the retirement was recorded.
 * @throws {Error} Naming a refusal code this route has no branch for.
 */
function refusalStatus(reason: string | undefined): number | undefined {
  if (reason === undefined) return undefined;
  switch (reason) {
    case "stack_not_found":
    case "edge_not_found":
      return 404;
    case "already_retired":
      return 409;
    default:
      throw new Error(`the retirement route has no status for refusal '${reason}'`);
  }
}

/**
 * `POST /stacks/:stackId/relationships/:relationshipId/retire` — the HTTP twin of
 * `retire_relationship`.
 *
 * @param req - The request: `:stackId`, `:relationshipId` and the `{reason, actor}` body.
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
  const path = RelationshipIdParams.safeParse(req.params);
  if (!path.success) {
    sendValidationError(
      res,
      toFastApiValidationError(path.error, "path", req.params),
    );
    return;
  }
  const rawBody: unknown = req.body;
  const ground = RetirementBody.safeParse(rawBody);
  if (!ground.success) {
    sendValidationError(res, toFastApiValidationError(ground.error, "body", rawBody));
    return;
  }
  const answer = toolPayload(
    await retireRelationshipTool(
      {
        stackId,
        relationshipId: path.data.relationshipId,
        reason: ground.data.reason,
        actor: ground.data.actor,
      },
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
