/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts
 * @description The two HTTP twins of the contradiction surfaces: the READER (`GET`, unit T4) and the
 * RESOLVER (`POST`, unit T5). Both serve an MCP tool's own payload, unwrapped.
 *
 * ## Why these handlers are their own module
 *
 * They used to live in `stacks.ts`, where the router's size budget had no room for the second one.
 * They are one module because they are one population: the rows the reader lists are the rows the
 * resolver writes. Nothing here composes a payload — `listContradictions` and `resolveContradiction`
 * are imported and their answers served — so the two transports cannot disagree about a column, an
 * order or a refusal, and there is exactly one place that does the work.
 *
 * ## Why the resolver's statuses are HTTP's and not the tool's
 *
 * `resolve_contradiction` answers every well-formed request with a payload and `isError` unset, the
 * way `accept_finding` does: a refusal is a real answer, not a failed call. But a caller writing a
 * verdict over HTTP needs to tell "recorded" from "already recorded by someone else" from "no such
 * finding" without parsing prose, so this route maps the payload's `reason` onto a status —
 * **200** recorded, **404** no such Stack or finding, **409** a verdict already stands or the
 * finding names no refutable relationship side (`no_refutable_claim`), **422** an argument refusal
 * decided against the row (`not_an_affected_relationship`, `refuted_by_required`). The BODY is
 * the payload in every case except the refusals, which answer this router's own `{detail}` envelope
 * carrying the tool's own sentence, so the two transports state the same fact in the same words.
 *
 * The deliberate mapping is by what the refusal depends on: a refusal about ARGUMENTS the row's
 * sides decide (`not_an_affected_relationship`, `refuted_by_required`) answers **422**, because the
 * body named something this finding cannot accept; a refusal about the ROW'S STATE
 * (`already_resolved`, `no_refutable_claim`) answers **409**, because the request was well formed
 * against what stands. Every refusal message carries its code verbatim.
 *
 * The body of a resolve call is `{status, reason?, actor?, refutedBy?}`: `reason` and `actor` are
 * required non-blank only when `status` is `refuted` (the existing six statuses accept and ignore
 * them), and `refutedBy` names which relationship sides to retire.
 *
 * The one ARGUMENT error a URL or a JSON body can carry — a blank path id, a `status` outside the
 * vocabulary — is refused **422** before the domain is consulted, on the axis that carried it.
 *
 * ## Why the reader refuses a Stack no row carries
 *
 * `[]` means "this Stack's assessment has stored nothing", and answering it for an id nothing holds
 * would report a contradiction-free Stack that does not exist. The check runs BEFORE the tool so the
 * refusal arrives as a status, not as the tool's `isError` text, which `toolPayload` rightly refuses
 * to treat as a body.
 */
import type { Request, Response } from "express";
import { z } from "zod";

import {
  RESOLUTION_STATUSES,
} from "../core/lint/contradiction-store.js";
import type { Database } from "../db.js";
import { apiError } from "../errors.js";
import { listContradictions } from "../mcp/contradictions.js";
import { resolveContradiction } from "../mcp/resolve-contradiction.js";
import type { ResolutionAnswer } from "./contradiction-block-shared.js";
import {
  admittedBody,
  sendResolutionAnswer,
  stackNotFound,
} from "./contradiction-block-shared.js";
import {
  boundStackId,
  parseFindingId,
  sendApiError,
  sendValidationError,
  stackRowExists,
} from "./stack-request.js";
import { toolPayload } from "./tool-payload.js";

/**
 * The request body of the resolve route: the verdict, and for a refutation its ground and sides.
 *
 * The enum IS the closed vocabulary from the store, so a body listing a status this package cannot
 * record is refused as Pydantic's `literal_error` on `["body", "status"]` — naming the values it
 * expected — instead of reaching a statement. `reported` is not a member for the reason the store
 * states: it is the state before a verdict, so resolving a row back to it is a reset, not a verdict.
 *
 * `reason` and `actor` are required non-blank only when `status` is `refuted`, and `refutedBy` is an
 * optional array of relationship-id strings; every other status accepts and ignores them exactly as
 * it always has. The refinement runs on the `body` axis, so a blank ground answers this router's
 * existing 422 envelope.
 */
const nonBlankText = (field: string, value: string | undefined, ctx: z.RefinementCtx): void => {
  if (value === undefined || value.trim() === "") {
    ctx.addIssue({ code: "custom", path: [field], message: `${field} must not be blank` });
  }
};

const ResolutionBody = z
  .object({
    status: z.enum(RESOLUTION_STATUSES),
    reason: z.string().optional(),
    actor: z.string().optional(),
    refutedBy: z.array(z.string()).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.status !== "refuted") return;
    nonBlankText("reason", body.reason, ctx);
    nonBlankText("actor", body.actor, ctx);
  });

/** The HTTP status one refusal `reason` earns, or `undefined` for a recorded verdict.
 *
 * A switch on the store's own refusal codes rather than a lookup table, so a code the resolver
 * starts answering without a status here fails the type check of the switch's `default` branch
 * instead of silently arriving as a 200 that reads like a recorded decision.
 *
 * @param reason - The payload's own `reason`.
 * @returns The status, or `undefined` when the verdict was recorded.
 */
function refusalStatus(reason: string): number | undefined {
  switch (reason) {
    case "stack_not_found":
    case "finding_not_found":
      return 404;
    case "already_resolved":
    case "no_refutable_claim":
      return 409;
    case "not_an_affected_relationship":
    case "refuted_by_required":
      return 422;
    case "resolved":
      return undefined;
    default:
      throw new Error(`unknown resolution refusal code '${reason}'`);
  }
}

/**
 * `GET /stacks/:stackId/contradictions` — the HTTP twin of `list_contradictions`.
 *
 * The body IS the payload (`[{...}]`, or `[]`), not a `{content: [{type: "text"}]}` envelope: MCP
 * needs the envelope, HTTP does not, and a client that has read one transport already knows how to
 * read the other.
 *
 * @param req - The request, for its `:stackId` path parameter.
 * @param res - The response to write the payload or the refusal to.
 * @param tx - The transaction the request runs in.
 */
export async function listStackContradictions(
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
  res.json(toolPayload(await listContradictions({ stackId }, { database: tx })));
}

/**
 * `POST /stacks/:stackId/contradictions/:findingId/resolve` — the HTTP twin of
 * `resolve_contradiction`, and the write the flow's `contradiction_cases` operation was missing.
 *
 * The decision is NOT here: the tool owns the vocabulary, the transition rule and the three
 * refusals, and this handler only maps its answer onto a status. So the sequence is fixed: the two
 * path ids and the body validate (422 on the axis that failed), then the Stack has to exist (404),
 * then the tool answers and its `reason` decides between a recorded verdict and its two refusals.
 *
 * @param req - The request: `:stackId`, `:findingId` and the `{status}` body.
 * @param res - The response to write the payload or the refusal to.
 * @param tx - The transaction the request runs in; the write rides it.
 */
export async function resolveStackContradiction(
  req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  const stackId = await boundStackId(req, res, tx);
  if (stackId === undefined) {
    return;
  }
  const findingId = parseFindingId(req.params["findingId"]);
  if (!findingId.ok) {
    sendValidationError(res, findingId.failure);
    return;
  }
  const rawBody: unknown = req.body;
  const body = await admittedBody(res, tx, stackId, ResolutionBody, rawBody);
  if (body === undefined) return;

  const args: Record<string, unknown> = {
    stackId,
    findingId: findingId.value,
    status: body.status,
  };
  if (body.reason !== undefined) args["reason"] = body.reason;
  if (body.actor !== undefined) args["actor"] = body.actor;
  if (body.refutedBy !== undefined) args["refutedBy"] = body.refutedBy;
  const answer = toolPayload(
    await resolveContradiction(args, { database: tx }),
  ) as ResolutionAnswer;
  sendResolutionAnswer(res, answer, refusalStatus);
}
