/**
 * @file packages/llmwiki-kg/ts/src/mcp/contradiction-verdicts.ts
 * @description `list_contradiction_verdicts`: one Stack's stored contradiction VERDICTS — one row
 * per evaluation the engine was BILLED for, whether or not it became a finding.
 *
 * ## Why this is a sibling tool and never a field on `list_contradictions`
 *
 * A finding and an evaluation are different things: one is a conclusion the store kept, the other
 * is an answer that was paid for whether or not it concluded anything. Serving them in one payload
 * would make a client read a withheld candidate as a contradiction somebody has to resolve, which
 * is exactly the confusion the counters `withheld` and `suppressed` could not resolve — they said
 * how many were dropped and never which pair, with what classification, band, confidence or
 * explanation, or whether it became a finding.
 *
 * ## Why nothing is composed here
 *
 * The rows are `readContradictionVerdicts`'s own `StoredContradictionVerdict` values, serialised. A
 * projection would be a second definition of the row: the day the store gains a column, a
 * hand-written mapper would silently stop serving it.
 *
 * ## Why the read opens its own transaction, and why an absent Stack is a refusal
 *
 * Both answers are `list_contradictions`'s, for its reasons: tenancy is bound with
 * `set_config(..., is_local = true)`, so the handle is wrapped in one transaction or the forced
 * policy would answer an empty list; and `[]` means "this Stack's assessment billed nothing", so
 * answering it for an id nothing holds would report a Stack that never paid for a judgement.
 *
 * Read-only and deterministic: no LLM call, nothing written.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createTransactionRunner, db } from "../db.js";
import type { Database } from "../db.js";
import { resolveStackAuthority } from "../core/stack-authority.js";
import { readContradictionVerdicts } from "../core/lint/contradiction-verdict-store.js";
import type { StoredContradictionVerdict } from "../core/lint/contradiction-verdict-store.js";
import type { McpDependencies } from "./handlers.js";
import { errorResult, stackAuthorityRequest, textResult } from "./handlers.js";

/**
 * What one read in a transaction answers: the rows, or the sentence refusing an absent Stack.
 *
 * A tagged union rather than `rows | string`, because a Stack id is a string too and a case that
 * discriminated on `typeof` would be one refactor away from reading a refusal as a verdict list.
 */
type StackRead =
  | { readonly refusal: string }
  | { readonly verdicts: readonly StoredContradictionVerdict[] };

/**
 * Resolve the Stack and read its rows in ONE transaction, so the tenant binding outlives both.
 *
 * @param tx - The transaction the tenant is bound in and the rows are read through.
 * @param stackId - The Stack the call named.
 * @returns Its stored verdicts, or the resolver's refusal sentence.
 */
async function readOneStack(tx: Database, stackId: string): Promise<StackRead> {
  const resolved = await resolveStackAuthority(tx, { stackId });
  if (!resolved.ok) {
    return { refusal: resolved.error.body.detail };
  }
  return { verdicts: await readContradictionVerdicts(tx, stackId) };
}

/**
 * List one Stack's stored contradiction verdicts, as JSON.
 *
 * The refusals come first and come from the shared prologue, so this tool refuses in the same words
 * as its siblings. The answer is the verdicts array and nothing else — no count, no envelope.
 *
 * @param args - The tool arguments; only `stackId` is read.
 * @param dependencies - Where the read goes through; the package's pool when none is injected.
 * @returns The verdicts as one JSON text block, or a refusal marked `isError`.
 */
export async function listContradictionVerdicts(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const checked = stackAuthorityRequest(args);
  if (checked.refusal !== undefined) {
    return checked.refusal;
  }
  const run = createTransactionRunner(dependencies.database ?? db);
  const answer = await run((tx) => readOneStack(tx, checked.request.stackId));
  if ("refusal" in answer) {
    return errorResult(`Error: ${answer.refusal}`);
  }
  return textResult(JSON.stringify(answer.verdicts));
}
