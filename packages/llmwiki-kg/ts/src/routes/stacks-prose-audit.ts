/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-prose-audit.ts
 * @description The explicit whole-Stack prose backfill audit: `POST
 * /stacks/:stackId/contradictions/prose-audit`. The handler imports the prose pass and serves its
 * own answer — nothing here composes a payload, and there is no MCP twin (the exact-nineteen tool
 * registry is untouched; the flow-surface register declares the route out of flow).
 *
 * ## Why this is an explicit audit and not a second trigger
 *
 * Q7 approved compile-time detection with change-set gating PLUS an explicit backfill through an
 * audit. The compile trigger judges only the page a compile touched; a Stack whose pages predate
 * the trigger, or whose sources changed without a compile, has findings the compile path never
 * judged. This route hands the pass the WHOLE Stack (the named `all` change set) so an operator
 * can audit it on demand.
 *
 * ## Why a second identical call is free
 *
 * The pass skips every pair whose derived finding id is already stored (no vendor call) and
 * refreshes the row through the store's upsert: one row, `runs` bumped, `first_seen_at` kept. A
 * pair that produced NO finding leaves no row and is re-judged on a later call — the limitation the
 * pass module states.
 *
 * ## The frame is the router's
 *
 * Auth and the `{detail}` error envelope are the `/stacks` router's (`deps.apiKey`, `apiError`). The
 * route is registered WITHOUT `deps.wrap`: the billed pass must run with NO transaction open (`S44`),
 * so the handler uses the router's bounded transaction runner (`deps.run`) and the pass opens its
 * own short read and write transactions around the vendor calls. The Stack id is validated on the
 * path axis before the Stack row is consulted (422 on a malformed id, 404 `Stack '<id>' not found`
 * when no row carries it), the same order the sibling contradiction routes keep.
 */
import type { Request, RequestHandler, Response } from "express";

import type { ProseCandidatesPort } from "@repo/foundation/prose-candidates-port";

import { PROSE_AUDIT_CHANGE_SET, runProseContradictionPass } from "../core/contradiction/prose-pass.js";
import { bindCallerStack } from "../core/stack_resolver.js";
import type { TransactionRunner } from "../db.js";
import { apiError } from "../errors.js";
import { stackNotFound } from "./contradiction-block-shared.js";
import { IngestWiringError } from "./ingest/wiring.js";
import { parseStackId, sendApiError, sendValidationError, stackRowExists } from "./stack-request.js";

/** Message of the refusal a prose-audit wiring without a bounded runner gets. */
const PROSE_AUDIT_MISSING_RUNNER_MESSAGE =
  "prose audit requires a bounded transaction runner: pass `run: " +
  "createTransactionRunner(database)` over your pool. Refusing to keep a " +
  "database transaction open across vendor calls (S44).";

/** Injectable collaborators for the prose-audit handler. */
export interface ProseAuditDependencies {
  /** Bounded transaction runner; the router defaults it to the process-wide one. */
  readonly run?: TransactionRunner | undefined;
  /** The candidate port the router resolved (the injected reader or the no-op default). */
  readonly port: ProseCandidatesPort;
}

/**
 * `POST /stacks/:stackId/contradictions/prose-audit` — audit every wiki claim of one Stack.
 *
 * The body IS the pass's own summary (`{stackId, candidatesRead, pairsJudged, findingsKept,
 * engineOff}`), served unwrapped. A deployment that configured no engine answers 200 with
 * `engineOff: true` and zero counts — a clean no-op, never an error. A KG-only deployment that
 * injected no port answers 200 with zero candidates: the named no-op default, not an absent field.
 *
 * @param req - The request, for its `:stackId` path parameter.
 * @param res - The response to write the summary or the refusal to.
 * @param deps - The router's bounded runner and the candidate port.
 */
async function auditStackProse(
  req: Request,
  res: Response,
  deps: ProseAuditDependencies,
): Promise<void> {
  const parsed = parseStackId(req.params["stackId"]);
  if (!parsed.ok) {
    sendValidationError(res, parsed.failure);
    return;
  }
  const run = deps.run;
  if (run === undefined) throw new IngestWiringError(PROSE_AUDIT_MISSING_RUNNER_MESSAGE);
  const exists = await run(async (tx) => {
    await bindCallerStack(tx, parsed.stackId, null);
    return await stackRowExists(tx, parsed.stackId);
  });
  if (!exists) {
    sendApiError(res, apiError(404, stackNotFound(parsed.stackId)));
    return;
  }
  res.json(await runProseContradictionPass(run, parsed.stackId, deps.port, PROSE_AUDIT_CHANGE_SET));
}

/**
 * Builds the audit handler on the router's bounded transaction runner.
 *
 * @param deps - The runner and the candidate port.
 * @returns The Express handler.
 */
export function createProseAuditHandler(deps: ProseAuditDependencies): RequestHandler {
  return (req, res, next) => {
    void auditStackProse(req, res, deps).catch((error: unknown) => {
      if (!res.headersSent) next(error);
    });
  };
}
