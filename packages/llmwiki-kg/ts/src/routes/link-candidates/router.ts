/**
 * @file packages/llmwiki-kg/ts/src/routes/link-candidates/router.ts
 * @description The `/aks/v1/link-candidates` router: the read that turns one Stack's stored evidence
 * into proposed page links.
 *
 * ## One read, and nothing else
 *
 * `GET /aks/v1/link-candidates/:stackId` is the only route here, and it is a `GET` because the
 * candidate set is computed and returned, never stored (S1): the handler runs one read through
 * `detectLinkCandidates` and answers with the records that read produced. There is no `POST`, no
 * `PUT`, no `DELETE`, and no write path waiting behind a flag.
 *
 * ## The Stack comes from the path, always
 *
 * `:stackId` is a required segment, validated by {@link parseStackId} — the validator
 * `routes/documents/params.ts` already exports and `routes/stack_graph.ts` already uses for its own
 * `:stackId` — so the accepted shapes and the 422 body are this API's existing ones, not a second
 * copy that could drift. Nothing defaults: a malformed id is refused before any statement runs, and a
 * request whose path carries no segment never reaches this router at all, so neither can read another
 * Stack's rows.
 *
 * A well-formed id this deployment holds no rows for is a different case and is NOT an error: the
 * read simply finds nothing and the answer is `[]`. The endpoint reports candidates, and "no evidence
 * supports a link here" is a measurement, not a refusal.
 *
 * ## Where the mount prefix lives
 *
 * Mounted at `/aks/v1/link-candidates` with the route declared relative (`/:stackId`), the same split
 * `routes/pages/router.ts` and `routes/backfeed/router.ts` use: the versioned namespace appears once,
 * on the mount. Auth is on the router, as `dependencies=[Depends(require_api_key)]` is in Python, so
 * this read is guarded exactly like every other KG route and `/health` stays open.
 */

import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";

import { requireApiKey, type ApiKeyMiddleware } from "../../auth.js";
import { detectLinkCandidates } from "../../core/link-candidates/detect.js";
import { withRequestTransaction, type Database, type TransactionalHandler } from "../../db.js";
import { parseStackId, sendValidationError } from "../documents/params.js";

/** Injectable collaborators, so tests can bind their own pool and guard. */
export interface LinkCandidatesRouterDependencies {
  /** Request-scoped transaction wrapper; defaults to the process-wide pool. */
  readonly wrap: (handler: TransactionalHandler) => RequestHandler;
  /** Router-level auth; defaults to the process-wide `requireApiKey`. */
  readonly apiKey: ApiKeyMiddleware;
}

const DEFAULT_DEPENDENCIES: LinkCandidatesRouterDependencies = {
  wrap: withRequestTransaction,
  apiKey: requireApiKey,
};

/**
 * `GET /aks/v1/link-candidates/:stackId` — the candidates one Stack's evidence supports.
 *
 * A bare JSON array, like `GET /aks/v1/entities`: the candidates ARE the answer, so no envelope is
 * invented around them. The records arrive already ordered and bounded by the detector, which keeps
 * the ordering rule in the one module that scores.
 */
async function listLinkCandidates(req: Request, res: Response, tx: Database): Promise<void> {
  const stack = parseStackId(req.params["stackId"]);
  if (!stack.ok) {
    sendValidationError(res, stack.failure);
    return;
  }

  res.json(await detectLinkCandidates(tx, stack.value));
}

/**
 * Builds the `/aks/v1/link-candidates` router.
 *
 * The handler runs through the route-level transaction wrapper like every other read in this server —
 * `withRequestTransaction` opens, commits and closes a transaction around the handler, and the
 * handler issues nothing but `select`s, so the read has no effect on the Stack it reads.
 */
export function createLinkCandidatesRouter(
  deps: LinkCandidatesRouterDependencies = DEFAULT_DEPENDENCIES,
): Router {
  const router = Router();

  router.use(deps.apiKey);

  router.get("/:stackId", deps.wrap(listLinkCandidates));

  return router;
}
