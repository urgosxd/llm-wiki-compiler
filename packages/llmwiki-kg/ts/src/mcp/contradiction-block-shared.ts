/**
 * @file packages/llmwiki-kg/ts/src/mcp/contradiction-block-shared.ts
 * @description The frame the two contradiction ANSWER tools share: check the Stack authority,
 * narrow the remaining arguments, then open ONE transaction that writes and answers the resolver's
 * payload as a single JSON text block.
 *
 * ## Why this is its own module
 *
 * `resolve_contradiction` and `resolve_contradiction_block` answer two different rows, and what each
 * one records — the vocabulary, the one-way transition and its refusal codes — stays in its own
 * module. What the two do IDENTICALLY is the frame around that answer: the Stack authority is
 * checked BEFORE any argument is read, the arguments are narrowed next, and then the transaction is
 * opened through the caller's handle and its payload serialised as one JSON text block. Written
 * twice, that frame is two copies of one call, and the second copy drifts the day the runner or the
 * answer envelope changes.
 *
 * ## Why the builder is passed in rather than the validated fields
 *
 * The two tools narrow different arguments and answer their refusals in a fixed order, so the
 * builder returns either the validated request or the one refusal to answer with, and it runs AFTER
 * the Stack check — the order both tools have always answered in. Nothing here reads a field of a
 * request: it carries the request from the builder to the resolver without an opinion about it.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createTransactionRunner, db } from "../db.js";
import type { Database } from "../db.js";
import type { McpDependencies } from "./handlers.js";
import { errorResult, stackAuthorityRequest, textResult } from "./handlers.js";

/** One validated request, or the argument refusal naming what was wrong with it. */
export type BuiltRequest<Request> =
  | { readonly refusal: string }
  | { readonly request: Request };

/**
 * Run one resolution tool: check the Stack authority, build the request, then write and answer it
 * in ONE transaction, on the caller's handle when one is injected.
 *
 * @param args - The tool arguments, as the MCP transport delivered them.
 * @param dependencies - Where the write goes through; the package's pool when none is injected.
 * @param build - The tool's own argument narrowing, handed the resolved Stack id.
 * @param resolve - The tool's own transaction body.
 * @returns The answer as one JSON text block, or an argument refusal marked `isError`.
 */
export async function runResolutionTool<Request, Payload>(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
  build: (stackId: string) => BuiltRequest<Request>,
  resolve: (tx: Database, request: Request) => Promise<Payload>,
): Promise<CallToolResult> {
  const checked = stackAuthorityRequest(args);
  if (checked.refusal !== undefined) return checked.refusal;
  const built = build(checked.request.stackId);
  if ("refusal" in built) return errorResult(built.refusal);
  const run = createTransactionRunner(dependencies.database ?? db);
  const payload = await run((tx) => resolve(tx, built.request));
  return textResult(JSON.stringify(payload));
}
