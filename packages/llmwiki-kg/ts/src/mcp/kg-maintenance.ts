/**
 * @file packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts
 * @description `kg_maintenance`: ONE tool whose `mode` reaches the three maintenance operations the
 * graph dimension already serves over HTTP — reclassification, classification-log retention and
 * description backfill.
 *
 * ## Why one tool with a `mode` and not three tools
 *
 * Because the operation the flow names is ONE: `maintenance`, declared in
 * `odd/tasks/flow-surface-parity.md` S1 and in this dimension's register
 * (`mcp/flow-surface.ts`), whose MCP side names a single tool with a single name. Three tools would
 * have made the register's declaration false and the union's inventory grow by two more names than
 * the flow has operations, and a client picking tools by reading them would have had to learn which
 * three of them are one.
 *
 * ## Why every mode calls the operation's own core function
 *
 * The HTTP routes are the specification, so their logic is imported and never restated:
 *
 * | mode | core function | source |
 * | --- | --- | --- |
 * | `reclassify` | `reclassifyStack(run, runtime, request)` | `routes/reclassify/run.ts` |
 * | `prune` | `pruneClassificationFailures(run, request)` | `routes/classification-log/prune.ts` |
 * | `synthesize` | `backfillStack(req, res, tx)` | `routes/synthesize/backfill.ts` |
 *
 * A copy of any of them here would be a second implementation of one operation, free to disagree
 * with the first the moment either changed — which is the defect this campaign exists to remove,
 * not to add in a new place.
 *
 * `reclassify` and `prune` expose a core function the route handler merely validates and forwards,
 * so this tool calls exactly what the handler calls and adds only the argument mapping. `synthesize`
 * does NOT: `backfillStack` IS the operation — it validates, selects, grounds and answers inside one
 * transaction — and it lives under `routes/synthesize/`, which this unit may not edit (S8: a
 * parallel unit owns `routes/`). So it is invoked through a minimal request/response adapter
 * ({@link CapturingResponse}) that supplies the path parameter and captures the JSON body the
 * handler would have sent, rather than through a copy of its logic. Extracting a `backfillStackCore`
 * would be the cleaner shape and belongs to whoever owns that directory.
 *
 * ## Why the two gates are the routes' own
 *
 * `reclassify` refuses when no classifier is configured, in {@link NOT_CONFIGURED_DETAIL}'s words —
 * the same sentence the route answers with 503, because a reclassification that decided nothing and
 * answered success is indistinguishable from one that found nothing stale (S43). A Stack nothing
 * holds is refused with the routes' `Stack '<id>' not found`.
 *
 * ## What the modes do NOT take
 *
 * One optional argument and no others: `confirm`, a boolean that defaults to `false` and is read by
 * `prune` alone. `reclassify` runs the route's default bound ({@link DEFAULT_RECLASSIFY_LIMIT} rows
 * per kind) and `synthesize` runs the route's default backfill (missing descriptions only, no entity
 * filter), and both IGNORE `confirm`: the wire reads no `confirm` on those two routes either.
 *
 * ## Why `confirm` exists here at all
 *
 * The operation is destructive on both transports or on neither. `POST
 * /stacks/:stackId/classification-log/prune` deletes exactly the rows its own report matched when the
 * caller spells `?confirm=true`, so a tool that could never send the flag made one operation name
 * mean "report" over MCP and "report or delete" over HTTP. The tool now forwards the caller's
 * decision instead of taking it away, and the DEFAULT on both transports stays the dry run: absent or
 * `false` reports and deletes nothing, any other value is refused by name and never coerced, and the
 * last word is `pruneClassificationFailures`'s own rule (`request.confirm !== true`).
 *
 * `confirm` is meaningful only for `prune`. The HTTP maintenance routes read no `confirm` on
 * reclassify or synthesize — an unrecognized query parameter is stripped by their own validator — so
 * an MCP refusal for the same request would be one transport inventing a refusal the other does not
 * have, which is the divergence this campaign removes rather than adds. It is therefore ignored and
 * said so in the description, and a value that is not a boolean is refused before any operation runs
 * (the `accepted_only` precedent: the argument channel enforces nothing, and `"false"` as text is
 * true in JavaScript).
 */
import type { Request, Response } from "express";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createTransactionRunner, db } from "../db.js";
import type { TransactionRunner } from "../db.js";
import type { ClassificationRuntime } from "../routes/ingest/classify-stage.js";
import { classificationRuntime } from "../routes/ingest/classify-stage.js";
import { pruneClassificationFailures } from "../routes/classification-log/prune.js";
import { DEFAULT_RECLASSIFY_LIMIT, NOT_CONFIGURED_DETAIL } from "../routes/reclassify/router.js";
import { reclassifyStack } from "../routes/reclassify/run.js";
import { backfillStack } from "../routes/synthesize/backfill.js";
import type { McpDependencies } from "./handlers.js";
import { checkedStackId, errorResult, textResult } from "./handlers.js";

/** The modes the tool accepts, in the order it advertises them. */
export const MAINTENANCE_MODES = ["reclassify", "prune", "synthesize"] as const;

/** One accepted mode. */
export type MaintenanceMode = (typeof MAINTENANCE_MODES)[number];

/**
 * The refusal for a present-but-non-boolean `confirm`.
 *
 * The `accepted_only` refusal's own wording and the same reason: the MCP argument channel enforces
 * nothing, and a truthiness test on the text `"false"` is the defect the flag must not have. So a
 * non-boolean is refused by name before any transaction is opened.
 */
const CONFIRM_TYPE_ERROR = "Error: 'confirm' must be a boolean.";

/**
 * The refusal for a present-but-non-boolean `confirm`, or `undefined`.
 *
 * Absent is not a refusal: omitting the argument IS the dry run, which is what `false` means here.
 *
 * @param args - The tool arguments.
 * @returns The refusal text, or `undefined` when the argument is usable.
 */
function confirmRefusal(args: Record<string, unknown>): string | undefined {
  if (!("confirm" in args)) return undefined;
  return typeof args["confirm"] === "boolean" ? undefined : CONFIRM_TYPE_ERROR;
}

/**
 * Whether a call asked for the deletion.
 *
 * Only the boolean `true` does, which is the storage function's own rule; everything else is the dry
 * run. Called only after {@link confirmRefusal} accepted the argument.
 *
 * @param args - The tool arguments.
 * @returns True when the caller confirmed the deletion.
 */
function confirmed(args: Record<string, unknown>): boolean {
  return args["confirm"] === true;
}

/** The sentence `mode` is refused with, so the accepted set is stated once. */
const ACCEPTED_MODES = MAINTENANCE_MODES.join(", ");

/** The refusal for a call that names no `mode`. */
const MISSING_MODE_ERROR = `Error: 'mode' must be provided. Accepted modes: ${ACCEPTED_MODES}.`;

/**
 * The refusal for a `mode` outside {@link MAINTENANCE_MODES}.
 *
 * @param mode - The value the call carried, echoed so the caller sees what was read.
 * @returns The refusal text.
 */
function unknownModeError(mode: unknown): string {
  return `Error: 'mode' ${JSON.stringify(mode)} is not a maintenance mode. Accepted modes: ${ACCEPTED_MODES}.`;
}

/**
 * The mode a call named, or the refusal to answer with.
 *
 * @param args - The tool arguments.
 * @returns The accepted mode, or the refusal result.
 */
function checkedMode(
  args: Record<string, unknown>,
): { readonly mode: MaintenanceMode; readonly refusal?: undefined } | { readonly refusal: CallToolResult } {
  if (!("mode" in args)) {
    return { refusal: errorResult(MISSING_MODE_ERROR) };
  }
  const mode = args["mode"];
  const match = MAINTENANCE_MODES.find((accepted) => accepted === mode);
  if (match === undefined) {
    return { refusal: errorResult(unknownModeError(mode)) };
  }
  return { mode: match };
}

/**
 * A response that captures what a route handler would have sent.
 *
 * `backfillStack` answers by calling `res.status(...).json(...)`, so this supplies exactly that
 * surface and nothing else: no socket, no headers, no Express. The captured status is what tells a
 * success (200) from a validation failure (422) or a missing Stack (404).
 */
class CapturingResponse {
  /** The status the handler set; 200 until it says otherwise, as Express starts. */
  statusCode = 200;
  /** The JSON body the handler sent, if it sent one. */
  body: unknown;

  /**
   * Record a status.
   *
   * @param code - The status the handler is setting.
   * @returns This response, so the handler can chain `.json(...)`.
   */
  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  /**
   * Record a JSON body.
   *
   * @param value - The body the handler is sending.
   * @returns This response.
   */
  json(value: unknown): this {
    this.body = value;
    return this;
  }
}

/**
 * The request `backfillStack` needs, without a socket.
 *
 * `readRequestBody` reads `req.body` first and only falls back to the stream when it is absent
 * (`routes/synthesize/request-body.ts`), and `validateRequest` reads `req.params.stackId`. Both are
 * supplied here; the body is `{}` so the route's own model applies its defaults (`entity_ids: null`,
 * `only_missing: true`) instead of receiving a hand-built payload this tool invented.
 *
 * @param stackId - The Stack the call named, already validated.
 * @returns The request, narrowed to the two fields the handler reads.
 */
function backfillRequest(stackId: string): Request {
  return { params: { stackId }, body: {}, headers: {} } as unknown as Request;
}

/**
 * The refusal text for a body a handler answered with a non-200 status.
 *
 * Both failure envelopes this route can send carry a `detail`: a string for the 404
 * (`Stack '<id>' not found`) and an array of Pydantic entries for the 422. An array is serialised
 * whole rather than flattened, so a caller sees the same document the wire would have carried.
 *
 * @param body - The captured body.
 * @returns The refusal text.
 */
function refusalText(body: unknown): string {
  const detail = (body as { detail?: unknown } | undefined)?.detail;
  return typeof detail === "string" ? detail : JSON.stringify(body);
}

/**
 * The transaction runner a call transacts through.
 *
 * The default is bound to the SAME handle the rest of the tool reads through
 * ({@link McpDependencies.database}, or the package pool), so a caller that pointed the tool at its
 * own database gets maintenance transactions there too instead of on the process pool.
 *
 * @param dependencies - The tool dependencies.
 * @returns The runner.
 */
function runnerOf(dependencies: McpDependencies): TransactionRunner {
  return dependencies.maintenance?.run ?? createTransactionRunner(dependencies.database ?? db);
}

/**
 * Run the reclassification pass over one Stack.
 *
 * The operation opens its own short transactions through {@link runnerOf}, so no transaction is
 * held across a classifier call (S44).
 *
 * @param dependencies - The tool dependencies, read for the runner and the runtime factory.
 * @param stackId - The Stack to re-decide.
 * @returns The report as JSON, or the route's own refusals.
 */
async function reclassifyMode(
  dependencies: McpDependencies,
  stackId: string,
): Promise<CallToolResult> {
  const runtime: ClassificationRuntime | undefined =
    (dependencies.maintenance?.decisions ?? classificationRuntime)();
  if (runtime === undefined) {
    return errorResult(`Error: ${NOT_CONFIGURED_DETAIL}`);
  }
  const report = await reclassifyStack(runnerOf(dependencies), runtime, {
    stackId,
    limit: DEFAULT_RECLASSIFY_LIMIT,
  });
  if (report === undefined) {
    return errorResult(`Error: Stack '${stackId}' not found`);
  }
  return textResult(JSON.stringify({ mode: "reclassify", ...report }));
}

/**
 * Run the classification-log retention operation over one Stack.
 *
 * A dry run unless the caller confirmed, in `pruneClassificationFailures`'s own terms: the flag is
 * forwarded rather than decided here, so the tool and the route delete on one rule.
 *
 * @param dependencies - The tool dependencies, read for the runner.
 * @param stackId - The Stack whose failure events are under retention.
 * @param confirm - True only when the caller asked for the deletion.
 * @returns The report as JSON, including how many rows a confirmed run deleted.
 */
async function pruneMode(
  dependencies: McpDependencies,
  stackId: string,
  confirm: boolean,
): Promise<CallToolResult> {
  const outcome = await pruneClassificationFailures(runnerOf(dependencies), { stackId, confirm });
  return textResult(JSON.stringify({ mode: "prune", ...outcome }));
}

/**
 * Run the description backfill over one Stack.
 *
 * @param dependencies - The tool dependencies, read for the runner.
 * @param stackId - The Stack whose descriptions are backfilled.
 * @returns The backfill result as JSON, or the handler's own refusal envelope.
 */
async function synthesizeMode(
  dependencies: McpDependencies,
  stackId: string,
): Promise<CallToolResult> {
  const captured = new CapturingResponse();
  await runnerOf(dependencies)(async (tx) => {
    await backfillStack(backfillRequest(stackId), captured as unknown as Response, tx);
  });
  if (captured.statusCode !== 200) {
    return errorResult(`Error: ${refusalText(captured.body)}`);
  }
  return textResult(JSON.stringify({ mode: "synthesize", ...(captured.body as object) }));
}

/**
 * Run one maintenance operation over one Stack, chosen by `mode`.
 *
 * The argument checks run in the order the other graph tools run theirs: the Stack first, so a call
 * that gets both arguments wrong learns about the Stack, then the mode, whose refusal names the
 * accepted set, and only then `confirm`'s type — an argument no mode but `prune` reads still has to
 * be a boolean to be ignored honestly.
 *
 * @param args - The tool arguments; `stackId` and `mode` are required, `confirm` is optional.
 * @param dependencies - Where the run transacts, and which classifier it uses.
 * @returns A JSON payload summarising what ran, or a refusal marked `isError`.
 */
export async function kgMaintenance(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const stack = checkedStackId(args);
  if (stack.refusal !== undefined) {
    return stack.refusal;
  }
  const mode = checkedMode(args);
  if (mode.refusal !== undefined) {
    return mode.refusal;
  }
  const confirmProblem = confirmRefusal(args);
  if (confirmProblem !== undefined) {
    return errorResult(confirmProblem);
  }
  switch (mode.mode) {
    case "reclassify":
      return await reclassifyMode(dependencies, stack.stackId);
    case "prune":
      return await pruneMode(dependencies, stack.stackId, confirmed(args));
    case "synthesize":
      return await synthesizeMode(dependencies, stack.stackId);
  }
}
