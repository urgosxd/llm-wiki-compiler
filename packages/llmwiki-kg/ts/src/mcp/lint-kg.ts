/**
 * @file packages/llmwiki-kg/ts/src/mcp/lint-kg.ts
 * @description `lint_kg`: one Stack's lint findings and the nine axis records, served to an MCP
 * client through the SAME aggregate entry point the graph health report runs.
 *
 * ## Why a tool exists beside a route that already serves the same records
 *
 * The record shape has one declaration and one producer, and this tool adds neither: it calls
 * `lintKgStack(tx, stackId)` and serialises what comes back. What it adds is REACHABILITY. The
 * health report answers over HTTP, and the client that acts on a lint finding is often an agent
 * that only speaks MCP — a lint an agent cannot call is a lint nobody acts on. Its twin is
 * `lint_wiki` in the wiki dimension, which is likewise MCP-only for the same reason.
 *
 * ## Why it composes nothing
 *
 * A tool that ran the detectors itself, or that assembled its own axis list, would be the second
 * composer this campaign removed once already: two surfaces would then be free to disagree about
 * which rules a Stack was judged by, and a rule quietly dropped from one of them would look
 * exactly like a graph with nothing wrong in it. So the entry point is imported, never rebuilt.
 *
 * ## Why the database handle is a dependency
 *
 * The other tools in this surface format JSON they received over HTTP; this one reads stored rows,
 * because the lint is a query over the graph and the route's envelope carries the records without
 * the findings. The handle arrives through {@link McpDependencies} so a test can point it at its
 * own per-run database, and defaults to this package's own pool — the same one every measurement
 * in the package reads through. Nothing is written through it (S1).
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { db } from "../db.js";
import type { Database } from "../db.js";
import { lintKgStack } from "../core/lint/lint-stack.js";
import type { McpDependencies } from "./handlers.js";
import {
  MISSING_STACK_ERROR,
  errorResult,
  malformedStackIdRefusal,
  textResult,
} from "./handlers.js";
import { asText } from "./narrow.js";

/**
 * Lint one Stack and answer with the composition, as JSON.
 *
 * The refusals come first and come from the shared wording: an absent `stackId` is
 * {@link MISSING_STACK_ERROR} and a malformed one is the sentence `stackIdProblem` produces, so
 * this tool refuses in the same words as every other graph tool instead of inventing a third
 * phrasing for one argument. Only a well-formed id reaches the database.
 *
 * The answer is the lint's own result, serialised unchanged: `findings` in rule order and `axes`
 * in the lint's fixed order. A payload assembled field by field here would be a second envelope
 * around one result, and the two could drift the first time the result gained a field.
 *
 * @param args - The tool arguments; only `stackId` is read.
 * @param dependencies - Where the reads go through; the package's pool when none is injected.
 * @returns The lint result as one text block, or a refusal marked `isError`.
 */
export async function lintKg(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  if (!("stackId" in args)) {
    return errorResult(MISSING_STACK_ERROR);
  }
  const malformed = malformedStackIdRefusal(args["stackId"]);
  if (malformed !== undefined) {
    return errorResult(malformed);
  }
  const database: Database = dependencies.database ?? db;
  const lint = await lintKgStack(database, asText(args["stackId"]));
  return textResult(JSON.stringify(lint));
}
