/**
 * @file packages/llmwiki-kg/ts/src/routes/stack_graph.ts
 * @description `GET /domain/kg/stacks/{stackId}/graph` — the KG render payload.
 *
 * ## Why this is its own router, under a `/domain` prefix
 *
 * `/aks/v1` is a 1:1 port of the Python reference server, and
 * `oracle/contracts/openapi.json` plus the 422 corpus pin its path set: a route
 * added there is a route the oracle does not answer, which breaks the parity the
 * port exists to prove. This endpoint has no Python counterpart at all, so it is
 * declared outside that tree.
 *
 * It lives under `/domain/kg` rather than directly on `/stacks` because `/stacks`
 * is an oracle-owned prefix: sharing it meant a second mount at the same prefix,
 * and every such mount is a chance for the 405 walk below to observe a different
 * layer order than the oracle does. A prefix the oracle does not use cannot
 * disturb it, so the extension keeps its own addressable namespace instead.
 *
 * The router declares its **full absolute path** and is mounted with no prefix,
 * the same way `documents.ts`, `ingest.ts` and `synthesize.ts` do, so there is no
 * mount-prefix arithmetic to get wrong.
 *
 * ## The 405 contract is not reopened
 *
 * `http-contract.ts` walks `app.router.stack` and reports the methods of the
 * **first** partial match. Because no oracle path begins with `/domain`, this
 * router can never be the first partial match for one: every `/stacks/...`
 * `Allow` value is unchanged, which is pinned by a test in
 * `http-contract.test.ts`.
 *
 * ## Query parameters
 *
 * Three, all narrowings of the same graph, all bounded:
 *
 * | Parameter | Default | Bounds | Effect |
 * | --- | --- | --- | --- |
 * | `min_confidence` | `0` | `[0, 1]` | drops entities below the bound |
 * | `limit` | `500` | `[1, 2000]` | caps nodes; edges follow endpoints |
 * | `accepted_only` | `false` | boolean | drops the nodes and edges the ontology rejected |
 *
 * `accepted_only` is what removes rejected edges. `min_confidence` is NOT a
 * substitute for it and never was: that bound is applied to NODES only — the node
 * count and the node select — and the edge select carries no confidence predicate at
 * all, so an edge the ontology refused passes any threshold a caller sets. Validity is
 * a class, not a score; the rejected rows keep their real extracted confidence.
 *
 * Its default is the wide graph, matching every other graph surface: a caller who
 * does nothing receives the rejected rows too, which is why the parameter is stated
 * here rather than left to be discovered.
 *
 * The default `limit` is not the AKS entity default of 100: a graph view is
 * unreadable past a few hundred nodes anyway, but 100 would truncate an ordinary
 * Stack and force a renderer to paginate on its first request. The upper bound
 * keeps one response from materializing an unbounded Stack in memory.
 *
 * A truncated response says so (`truncated: true`) instead of silently returning
 * a partial graph, so a caller can decide to narrow rather than misread.
 *
 * ## The health report, alongside it
 *
 * `GET /domain/kg/stacks/{stackId}/graph/health` is the second route this router owns: the
 * same Stack, the same wide graph, measured instead of drawn. It is here rather than under
 * `/aks/v1` for the reason this whole file exists — that namespace is a 1:1 oracle port and
 * cannot grow a route the oracle does not answer (S9) — and it is here rather than in a third
 * router because a second transport for the same report is the defect one step removed from
 * two report shapes. It reads: no query parameters, no body, and the report's own
 * {@link HEALTH_SCOPE_STATEMENT} carries the scope in words (S6).
 *
 * `accepted_only` has no counterpart there on purpose. The axes count BOTH verdict classes,
 * because the complaint this report answers is that composition is invisible everywhere else;
 * a `no-verificado` axis and a class split that a query parameter could hide from a caller
 * would be two ways of saying the same number differently. The statement says so in words.
 *
 * ## What a response now says about contradiction, and what it refuses to say
 *
 * Two ADDITIONAL members of the graph payload, neither of which renames or restructures anything
 * a caller already reads (`packages/llmwiki-kg/ts/src/core/stack_graph.ts`):
 *
 * - `edges[].contested` — a NAMED state, derived at read time from `kg_contradiction_verdicts`.
 *   `{ resolution: "contested", rules }` is an ASSERTION that a stored judgement found a pair
 *   this edge belongs to contradictory. `{ resolution: "unknown" }` is everything else, and the
 *   payload never emits "uncontested": a verdict row exists only for the candidate pairs the
 *   linter PAID to evaluate, so an edge without one was either never considered or considered and
 *   found compatible, and this read cannot tell those apart. NODES CARRY NO MARK — a verdict
 *   anchors relationship rows only, and inferring a node's state from its edges would manufacture
 *   a claim the data does not contain.
 * - `withheld` — how many rows of each kind the STACK is holding under a non-justified block, and
 *   which findings hold them. Stack-wide on purpose: it is not a diff against the page, so a row
 *   `limit`, `min_confidence`, `accepted_only` or retirement already excluded is still counted.
 *   The predicate is the SAME one `core/lint/contradiction-quarantine-filter.ts` hides rows with
 *   (`<> 'justified'`, so an uninterpretable status fails closed), and the summary names the
 *   FINDING and never the row: a client can take a finding id to `list_contradiction_blocks` and
 *   ask what is being held, while the payload itself discloses nothing about it. Absence stops
 *   being silent without becoming a disclosure.
 *
 * The graph is unchanged in what it SERVES: a held row still hides. This response now says how
 * many rows the Stack is holding, which is reportability, not visibility.
 */

import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import { z } from "zod";

import { requireApiKey, type ApiKeyMiddleware } from "../auth.js";
import { measureStackHealth } from "../core/health/report.js";
import { resolveStackAuthority } from "../core/stack-authority.js";
import { readStackGraph } from "../core/stack_graph.js";
import { withRequestTransaction, type Database, type TransactionalHandler } from "../db.js";
import { toFastApiValidationError, pydanticBoolean } from "../errors.js";
import type { ValidationFailure } from "../errors.js";
import { readQuery } from "./aks/query-params.js";
import { parseStackId, sendApiError, sendValidationError } from "./documents/params.js";

/** Entities a response carries when the caller does not say otherwise. */
const DEFAULT_NODE_LIMIT = 500;

/**
 * Largest page this endpoint will materialize.
 *
 * A named constant rather than a literal because it is the one number that
 * bounds this endpoint's memory cost, and it is stated in the query schema's
 * error message when a caller exceeds it.
 */
const MAX_NODE_LIMIT = 2000;

/** FastAPI's inclusive lower confidence bound. */
const MIN_CONFIDENCE_FLOOR = 0;

/** FastAPI's inclusive upper confidence bound. */
const MIN_CONFIDENCE_CEILING = 1;

/**
 * Query schema for the graph endpoint.
 *
 * Every field coerces from text, because a query string is text: `limit=2` must
 * become the number `2` rather than failing as `"2"` is not a number. `z.coerce`
 * is what does that, and the bounds are inclusive on both ends, matching how the
 * AKS query parameters behave next door.
 *
 * Defaults apply only to an **absent** parameter. A present-but-empty value
 * (`?limit=`) is passed through and rejected, exactly as the AKS endpoints treat
 * `""`: silently substituting the default would hide a caller's mistake.
 */
export const StackGraphQuery = z.object({
  min_confidence: z.coerce
    .number()
    .min(MIN_CONFIDENCE_FLOOR)
    .max(MIN_CONFIDENCE_CEILING)
    .default(MIN_CONFIDENCE_FLOOR),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_NODE_LIMIT)
    .default(DEFAULT_NODE_LIMIT),
  // Parsed by the contract's own boolean primitive, not `z.coerce.boolean()`. That
  // coercion is JavaScript truthiness, so the string `"false"` — the one value a
  // caller is most likely to send — would arrive as TRUE and silently narrow the
  // graph. This primitive reads the textual forms uniformly with the AKS routes and
  // refuses anything that cannot mean either boolean.
  accepted_only: pydanticBoolean().default(false),
});

/** The query keys this endpoint reads, in declaration order. */
const GRAPH_QUERY_KEYS = ["min_confidence", "limit", "accepted_only"] as const;

/** Query-schema outcome, narrowed once so the handler reads no `success` flag. */
type QueryParse =
  | { readonly ok: true; readonly data: z.infer<typeof StackGraphQuery> }
  | { readonly ok: false; readonly failure: ValidationFailure };

/**
 * Reads `min_confidence` and `limit`, applying the defaults.
 *
 * Uses the AKS `readQuery` rather than reading `req.query` directly: that helper
 * collapses a repeated parameter to its last occurrence and omits absent keys so
 * `.default(...)` can fire. Two query readers in one app would disagree on
 * `?limit=1&limit=2`, and a caller has no way to tell which one it reached.
 */
function parseQuery(req: Request): QueryParse {
  const raw = readQuery(req, GRAPH_QUERY_KEYS);
  const parsed = StackGraphQuery.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, failure: toFastApiValidationError(parsed.error, "query", raw) };
  }
  return { ok: true, data: parsed.data };
}

/**
 * `GET /domain/kg/stacks/{stackId}/graph`.
 *
 * Validation runs in the order a caller can act on: the path parameter first
 * (a malformed UUID is a 422 on the path axis), then the query, then the read —
 * which is where an unknown Stack becomes a 404 raised by the resolver.
 */
async function getStackGraph(req: Request, res: Response, tx: Database): Promise<void> {
  const stackId = parseStackId(req.params["stackId"]);
  if (!stackId.ok) {
    sendValidationError(res, stackId.failure);
    return;
  }

  const query = parseQuery(req);
  if (!query.ok) {
    sendValidationError(res, query.failure);
    return;
  }

  const result = await readStackGraph(tx, {
    stackId: stackId.value,
    minConfidence: query.data.min_confidence,
    limit: query.data.limit,
    acceptedOnly: query.data.accepted_only,
  });
  if (!result.ok) {
    sendApiError(res, result.error);
    return;
  }

  res.json(result.value);
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
/** Injectable collaborators, so integration tests can bind their own pool. */
export interface StackGraphRouterDependencies {
  /** Request-scoped transaction wrapper; defaults to the process-wide pool. */
  readonly wrap: (handler: TransactionalHandler) => RequestHandler;
  /** Router-level auth; defaults to the process-wide `requireApiKey`. */
  readonly apiKey: ApiKeyMiddleware;
}

const DEFAULT_DEPENDENCIES: StackGraphRouterDependencies = {
  wrap: withRequestTransaction,
  apiKey: requireApiKey,
};

/**
 * The absolute path this router owns.
 *
 * Named rather than inlined because a test asserts it is a full match, and a
 * second copy of the string could drift from the route it describes.
 */
export const STACK_GRAPH_PATH = "/domain/kg/stacks/:stackId/graph";

/**
 * The health report's absolute path: the graph endpoint's own prefix plus `/health`.
 *
 * A sibling of {@link STACK_GRAPH_PATH} rather than a query parameter on it, so a caller
 * cannot mistake a measurement for a payload, and append-only in the sense that matters: a
 * client that only knows the graph route keeps the route it knew.
 */
export const STACK_GRAPH_HEALTH_PATH = "/domain/kg/stacks/:stackId/graph/health";

/**
 * `GET /domain/kg/stacks/{stackId}/graph/health` — the read-only graph health report.
 *
 * Three steps, in the order a caller can act on, mirroring the graph handler next door: the
 * path parameter first (a malformed UUID is a 422 on the path axis), then the Stack lookup —
 * which is the SAME resolver every other Stack route uses, so an unknown Stack gets that
 * resolver's own 404 rather than a guard here that could disagree with it — then the axes.
 *
 * The resolver is also what binds the tenant under row-level security, so the axes run with
 * the caller's own claim established and no elevated rights anywhere in the path.
 */
async function getStackGraphHealth(req: Request, res: Response, tx: Database): Promise<void> {
  const stackId = parseStackId(req.params["stackId"]);
  if (!stackId.ok) {
    sendValidationError(res, stackId.failure);
    return;
  }

  const resolved = await resolveStackAuthority(tx, { stackId: stackId.value, domain: null });
  if (!resolved.ok) {
    sendApiError(res, resolved.error);
    return;
  }

  res.json(await measureStackHealth(tx, resolved.stack.id));
}

/**
 * Builds the graph router, mounted at the root with its absolute path.
 *
 * Auth is on the router for the same reason it is on the stacks router: this
 * reads tenant data, and leaving it open because a sibling router guards its
 * own paths would make the guard depend on mount order.
 *
 * The single handler is wrapped in its own transaction (never a
 * transaction-owning `app.use` middleware — see `db.ts` for why that cannot work
 * on Express 5).
 */
export function createStackGraphRouter(
  deps: StackGraphRouterDependencies = DEFAULT_DEPENDENCIES,
): Router {
  const router = Router();
  router.use(deps.apiKey);
  router.get(STACK_GRAPH_PATH, deps.wrap(getStackGraph));
  router.get(STACK_GRAPH_HEALTH_PATH, deps.wrap(getStackGraphHealth));
  return router;
}
