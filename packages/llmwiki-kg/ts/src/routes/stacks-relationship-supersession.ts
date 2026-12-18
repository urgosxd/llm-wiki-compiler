/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-relationship-supersession.ts
 * @description The HTTP twin of `supersede_relationship`: `POST
 * /stacks/:stackId/relationships/:relationshipId/supersede`, serving the tool's own payload
 * unwrapped.
 *
 * ## Why its own module and its own route
 *
 * Every mutating KG tool has an HTTP twin, and `routes/stacks.ts` is at its size budget. The
 * handler composes nothing: it validates the path ids and the JSON body, calls the tool, unwraps its
 * answer and maps its `reason` onto a status, so the two transports cannot disagree about a sentence.
 *
 * ## Why the statuses are HTTP's and not the tool's
 *
 * An argument error is `422` on the axis that carried it (the path-id idiom every `/stacks` route
 * uses, and the `body` axis the block resolve route uses) before the domain is consulted. A domain
 * refusal maps the payload's `reason` to **404** (`stack_not_found`, `edge_not_found`) or **409**
 * (`already_superseded`, `already_retired`), carrying the tool's own sentence in `detail`; a recorded
 * supersession answers **200** with the payload itself.
 *
 * ## Why every refusal code has its OWN `case`
 *
 * The switch below names all four codes explicitly. A `default` that answered "success" would make a
 * refusal nobody handled arrive as a 200 that reads like a recorded supersession, so each code has a
 * branch and the route suite exercises every one of them through this handler.
 */
import type { Request, Response } from "express";
import { z } from "zod";

import type { Database } from "../db.js";
import { apiError, pydanticString, toFastApiValidationError } from "../errors.js";
import { supersedeRelationshipTool } from "../mcp/supersede-relationship.js";
import { boundStackId, sendApiError, sendValidationError } from "./stack-request.js";
import { toolPayload } from "./tool-payload.js";

/** The relationship path parameter: a present-but-blank id is refused on the path axis. */
const RelationshipIdParams = z.object({
  relationshipId: pydanticString({ pattern: { regex: /\S/, source: "\\S" } }),
});

/** A required text field of the body: present, a string, and not blank. */
const nonBlankText = (field: string) =>
  z
    .string()
    .refine((value) => value.trim() !== "", { message: `${field} must not be blank` });

/**
 * The supersede route's body: the opaque reference, the reason it was reached and the actor who
 * stated it. All three are required and must not be blank, because the event records all three and
 * the log is the only place they live.
 */
const SupersessionBody = z.object({
  supersededBy: nonBlankText("supersededBy"),
  reason: nonBlankText("reason"),
  actor: nonBlankText("actor"),
});

/** The one fact this route reads out of a tool payload: what happened, and in which words. */
interface SupersessionAnswer {
  readonly reason?: string;
  readonly message: string;
}

/** The validated arguments one supersession request carries, path ids and body together. */
type SupersedeRequest = {
  readonly stackId: string;
  readonly relationshipId: string;
  readonly supersededBy: string;
  readonly reason: string;
  readonly actor: string;
};

/**
 * Validate the path ids and the JSON body, answering 422 on the axis that failed.
 *
 * @param req - The request, for its path parameters and body.
 * @param res - The response a validation failure is written to.
 * @param tx - The transaction the request runs in, for the Stack binding.
 * @returns The validated arguments, or `undefined` when this call already answered 422.
 */
async function validatedRequest(
  req: Request,
  res: Response,
  tx: Database,
): Promise<SupersedeRequest | undefined> {
  const stackId = await boundStackId(req, res, tx);
  if (stackId === undefined) return undefined;
  const rawId = req.params["relationshipId"];
  const id = RelationshipIdParams.safeParse({ relationshipId: rawId });
  if (!id.success) {
    sendValidationError(
      res,
      toFastApiValidationError(id.error, "path", { relationshipId: rawId }),
    );
    return undefined;
  }
  const rawBody: unknown = req.body;
  const body = SupersessionBody.safeParse(rawBody);
  if (!body.success) {
    sendValidationError(res, toFastApiValidationError(body.error, "body", rawBody));
    return undefined;
  }
  return { stackId, relationshipId: id.data.relationshipId, ...body.data };
}

/**
 * The HTTP status one refusal `reason` earns, or `undefined` for a recorded supersession.
 *
 * Every one of the tool's four refusal codes carries its own explicit `case`, so a code that lost
 * its branch answers 200 and fails the route suite instead of silently reading as a supersession.
 *
 * @param reason - The payload's own `reason`, absent on a recorded supersession.
 * @returns The status, or `undefined` when the supersession was recorded.
 */
function refusalStatus(reason: string | undefined): number | undefined {
  switch (reason) {
    case "already_superseded":
    case "already_retired":
      return 409;
    case "stack_not_found":
    case "edge_not_found":
      return 404;
    default:
      return undefined;
  }
}

/**
 * `POST /stacks/:stackId/relationships/:relationshipId/supersede` — the HTTP twin of
 * `supersede_relationship`.
 *
 * @param req - The request: `:stackId`, `:relationshipId` and the `{supersededBy, reason, actor}` body.
 * @param res - The response to write the payload or the refusal to.
 * @param tx - The transaction the request runs in; the write rides it.
 */
export async function supersedeStackRelationship(
  req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  const request = await validatedRequest(req, res, tx);
  if (request === undefined) return;
  const answer = toolPayload(
    await supersedeRelationshipTool({ ...request }, { database: tx }),
  ) as SupersessionAnswer;
  const status = refusalStatus(answer.reason);
  if (status === undefined) {
    res.json(answer);
    return;
  }
  sendApiError(res, apiError(status, answer.message));
}
