/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-document-supersession.ts
 * @description The HTTP twin of `supersede_document`: `POST
 * /stacks/:stackId/documents/:documentId/supersede`, serving the tool's own payload unwrapped.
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
 * refusal maps the payload's `reason` to **404** (`stack_not_found`, `document_not_found`) or **409**
 * (`already_superseded`), carrying the tool's own sentence in `detail`; a recorded supersession
 * answers **200** with the payload itself.
 *
 * ## Why every refusal code has its OWN `case`
 *
 * The switch below names all three codes explicitly. A `default` that answered "success" would make a
 * refusal nobody handled arrive as a 200 that reads like a recorded supersession, so each code has a
 * branch and the route suite exercises every one of them through this handler.
 */
import type { Request, Response } from "express";
import { z } from "zod";

import type { Database } from "../db.js";
import { apiError, pydanticString, toFastApiValidationError } from "../errors.js";
import { supersedeDocumentTool } from "../mcp/supersede-document.js";
import { boundStackId, sendApiError, sendValidationError } from "./stack-request.js";
import { toolPayload } from "./tool-payload.js";

/** The document path parameter: present, and not blank. */
const DocumentIdParams = z.object({
  documentId: pydanticString({ pattern: { regex: /\S/, source: "\\S" } }),
});

/**
 * The body: the opaque reference, the reason it was reached and the actor who stated it. All three
 * are required and must not be blank, because the event records all three and the log is the only
 * place they live.
 */
const BodyShape = z.object({
  supersededBy: z
    .string()
    .refine((value) => value.trim() !== "", { message: "supersededBy must not be blank" }),
  reason: z
    .string()
    .refine((value) => value.trim() !== "", { message: "reason must not be blank" }),
  actor: z
    .string()
    .refine((value) => value.trim() !== "", { message: "actor must not be blank" }),
});

/** The one fact this route reads out of a tool payload: what happened, and in which words. */
interface DocumentSupersessionAnswer {
  readonly reason?: string;
  readonly message: string;
}

/**
 * The document path parameter, or `undefined` once this call has answered 422 on the path axis.
 *
 * @param req - The request whose `:documentId` is parsed.
 * @param res - The response a validation failure is written to.
 * @returns The id as the path carried it, or `undefined`.
 */
function pathDocumentId(req: Request, res: Response): string | undefined {
  const rawId = req.params["documentId"];
  const parsed = DocumentIdParams.safeParse({ documentId: rawId });
  if (parsed.success) return parsed.data.documentId;
  sendValidationError(res, toFastApiValidationError(parsed.error, "path", { documentId: rawId }));
  return undefined;
}

/** The three validated body fields, or `undefined` once this call has answered 422 on the body axis. */
type BodyGround = {
  readonly supersededBy: string;
  readonly reason: string;
  readonly actor: string;
};

/**
 * The three body fields, or `undefined` once this call has answered 422 on the body axis.
 *
 * @param req - The request whose JSON body is parsed.
 * @param res - The response a validation failure is written to.
 * @returns The three fields, or `undefined`.
 */
function bodyGroundOf(req: Request, res: Response): BodyGround | undefined {
  const rawBody: unknown = req.body;
  const parsed = BodyShape.safeParse(rawBody);
  if (parsed.success) return parsed.data;
  sendValidationError(res, toFastApiValidationError(parsed.error, "body", rawBody));
  return undefined;
}

/**
 * The HTTP status one refusal `reason` earns, or `undefined` for a recorded supersession.
 *
 * Every one of the tool's three refusal codes carries its own explicit `case`, so a code that lost
 * its branch answers 200 and fails the route suite instead of silently reading as a supersession.
 *
 * @param reason - The payload's own `reason`, absent on a recorded supersession.
 * @returns The status, or `undefined` when the supersession was recorded.
 */
function refusalStatus(reason: string | undefined): number | undefined {
  switch (reason) {
    case "already_superseded":
      return 409;
    case "stack_not_found":
    case "document_not_found":
      return 404;
    default:
      return undefined;
  }
}

/**
 * `POST /stacks/:stackId/documents/:documentId/supersede` — the HTTP twin of `supersede_document`.
 *
 * @param req - The request: `:stackId`, `:documentId` and the `{supersededBy, reason, actor}` body.
 * @param res - The response to write the payload or the refusal to.
 * @param tx - The transaction the request runs in; the write rides it.
 */
export async function supersedeStackDocument(
  req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  const stackId = await boundStackId(req, res, tx);
  if (stackId === undefined) return;
  const documentId = pathDocumentId(req, res);
  if (documentId === undefined) return;
  const ground = bodyGroundOf(req, res);
  if (ground === undefined) return;
  const answer = toolPayload(
    await supersedeDocumentTool({ stackId, documentId, ...ground }, { database: tx }),
  ) as DocumentSupersessionAnswer;
  const status = refusalStatus(answer.reason);
  if (status === undefined) {
    res.json(answer);
    return;
  }
  sendApiError(res, apiError(status, answer.message));
}
