/**
 * @file packages/llmwiki-kg/ts/src/mcp/contradictions.ts
 * @description `list_contradictions`: one Stack's PERSISTED contradiction findings, read back
 * through the store that wrote them.
 *
 * ## Why this tool exists
 *
 * `kg_contradiction_findings` was write-only. The engine judges a contradiction after the compile
 * has committed (a BILLED call that is never repeated for free), `persistContradictionFindings`
 * stores it, and until this module nothing in production read the table back: `readContradictionFindings`
 * had no caller, so a finding was told to the user once, in one response body, and was unreachable
 * for the rest of its life. This tool is that caller, and `routes/stacks-contradictions.ts` is its
 * HTTP twin — both going through the SAME store function, so the two surfaces cannot disagree.
 *
 * ## Why nothing is composed, mapped or re-judged here
 *
 * The rows are `readContradictionFindings`'s own `StoredContradictionFinding` values, serialised.
 * A projection here would be a second definition of the row: the day the store gains a column, a
 * hand-written mapper would silently stop serving it. That is also why nothing is invented — the
 * judgement (`confidence`, `classification`, `severityBand`, `explanation`) is written by the store
 * from the finding the rule produced (S3), so this tool serves it rather than deriving a second
 * copy of it. The provider's RAW answer is still not stored, and there is no field for it here.
 *
 * ## Why the read opens its own transaction
 *
 * `readContradictionFindings` takes a transaction, not a pool, because tenancy is bound with
 * `set_config(..., is_local = true)` — a transaction-local setting. So the handle the caller injects
 * (or this package's pool) is wrapped in one, exactly as `kg_maintenance` does for its writes:
 * outside a transaction the binding would evaporate between the `set_config` and the `select`, and
 * the forced `tenant_isolation` policy would answer an empty list instead of the Stack's rows.
 *
 * ## Why an absent Stack is a refusal and not an empty answer
 *
 * The same reason `list_findings` gives: `[]` means "this Stack's assessment has stored nothing",
 * and answering it for an id nothing holds would report a contradiction-free Stack that does not
 * exist. The refusal is the resolver's own sentence, so both tools refuse in one wording.
 *
 * Read-only and deterministic: no LLM call, nothing written.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createTransactionRunner, db } from "../db.js";
import type { Database } from "../db.js";
import { resolveStackAuthority } from "../core/stack-authority.js";
import { readContradictionFindings } from "../core/lint/contradiction-store.js";
import type { StoredContradictionFinding } from "../core/lint/contradiction-store.js";
import type { McpDependencies } from "./handlers.js";
import { errorResult, stackAuthorityRequest, textResult } from "./handlers.js";

/**
 * What one read in a transaction answers: the rows, or the sentence refusing an absent Stack.
 *
 * A tagged union rather than `rows | string`, because a Stack id is a string too and a case that
 * discriminated on `typeof` would be one refactor away from reading a refusal as a finding list.
 */
type StackRead =
  | { readonly refusal: string }
  | { readonly findings: readonly StoredContradictionFinding[] };

/**
 * Resolve the Stack and read its rows in ONE transaction, so the tenant binding outlives both.
 *
 * @param tx - The transaction the tenant is bound in and the rows are read through.
 * @param stackId - The Stack the call named.
 * @returns Its stored findings, or the resolver's refusal sentence.
 */
async function readOneStack(tx: Database, stackId: string): Promise<StackRead> {
  const resolved = await resolveStackAuthority(tx, { stackId });
  if (!resolved.ok) {
    return { refusal: resolved.error.body.detail };
  }
  return { findings: await readContradictionFindings(tx, stackId) };
}

/**
 * List one Stack's stored contradiction findings, as JSON.
 *
 * The refusals come first and come from the shared prologue: {@link stackAuthorityRequest} answers
 * an absent `stackId` with the wording every graph tool uses and a malformed one with the sentence
 * `stackIdProblem` produces, so this tool refuses in the same words as its siblings. Only a
 * well-formed id reaches the database.
 *
 * The answer is the findings array and nothing else — no count, no envelope. Three SHAPES arrive
 * through this one call: an edge-pair finding is `class: "relationship"` under
 * `kg.semantic-contradiction`, a node finding is `class: "entity"` under
 * `kg.semantic-type-mismatch`, and a prose finding is `class: "prose"` under
 * `prose-contradiction` with its optional `prose` object appended last; historical rows may still
 * carry the removed `kg.semantic-node-conflict` (`odd/tasks/node-pass-cull.md` S1). They come from
 * one table and one reader, so there is no second tool for the node or prose half.
 *
 * @param args - The tool arguments; only `stackId` is read.
 * @param dependencies - Where the read goes through; the package's pool when none is injected.
 * @returns The findings as one JSON text block, or a refusal marked `isError`.
 */
export async function listContradictions(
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
  return textResult(JSON.stringify(answer.findings));
}
