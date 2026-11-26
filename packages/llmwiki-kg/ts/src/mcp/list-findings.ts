/**
 * @file packages/llmwiki-kg/ts/src/mcp/list-findings.ts
 * @description `list_findings`: one Stack's current lint findings as a LIST, without the report
 * `lint_kg` assembles around them.
 *
 * ## Why a second findings tool beside `lint_kg`
 *
 * `lint_kg` answers a report: the findings, a verdict and the axis records, with the Stack's
 * acceptances applied and the finding-derived axes re-measured over what survived (see
 * `lint-kg.ts`). That is the right answer for the party DECIDING what to act on, and it is the
 * wrong shape for a client that just wants the list — the flow's `findings_list` operation, which
 * `odd/tasks/flow-surface-parity.md` S1 names and S0 asks for beside its HTTP twin. So this tool
 * exists for reachability of THAT operation, exactly as `lint_kg` exists because an agent that
 * cannot call the lint cannot act on it.
 *
 * ## Why it composes nothing, and why it does not apply the acceptances
 *
 * The findings are the composed report's, serialised: a tool that ran the detectors itself would be
 * the second composer this campaign already removed once, and the two copies would then be free to
 * disagree about which rules a Stack was judged by. The report comes from
 * `lintKgStackWithContradictions`, the sibling entry point that runs the lint and composes the
 * contradictions the engine already persisted (`core/lint/stored-contradictions.ts`) — composed,
 * never judged again, so this listing places no model call.
 *
 * The acceptance filter is deliberately NOT applied here. It is report machinery in the strict
 * sense: `loadAcceptedFindingIds` + `withoutAcceptedFindings` narrow what a REPORTING surface asks
 * a reader to act on, and re-measuring the axes over the narrowed list is what `lint_kg` does with
 * them. A listing that silently dropped findings would answer a different question than the one it
 * says it answers — "what does this Stack's lint report TODAY" — and an acceptance records a
 * DECISION, not a repair: `accept_finding` changes no entity, no relationship and no verified flag
 * (`mcp/tools.ts`, `ACCEPT_FINDING_DESCRIPTION`). A caller that wants the narrowed view calls
 * `lint_kg`; a caller that wants the stored total of decisions reads its `acceptedCount`.
 *
 * ## Why the database handle is a dependency
 *
 * The lint is a query over the graph, so the handle arrives through {@link McpDependencies} and a
 * test can point it at its own per-run database. Nothing is written through it (S1).
 *
 * Read-only and deterministic, like the lint it serves.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { db } from "../db.js";
import type { Database } from "../db.js";
import { lintKgStackWithContradictions } from "../core/lint/stored-contradictions.js";
import { resolveStackAuthority } from "../core/stack-authority.js";
import type { McpDependencies } from "./handlers.js";
import { errorResult, stackAuthorityRequest, textResult } from "./handlers.js";

/**
 * List one Stack's current findings, as JSON.
 *
 * The refusals come first and come from the shared prologue: {@link stackAuthorityRequest} answers an
 * absent `stackId` with the wording every graph tool uses and a malformed one with the sentence
 * `stackIdProblem` produces, so this tool refuses in the same words as its siblings. Only a
 * well-formed id reaches the database.
 *
 * The answer is the findings array and nothing else — no verdict, no axes, no envelope. A Stack
 * with nothing wrong answers `[]`, which is a successful empty answer and not a refusal: the
 * refusal envelope (`isError`) is reserved for the argument errors above.
 *
 * A Stack id that names NO ROW is not one of those empty answers. Resolved first, exactly as
 * `graph_health` resolves and for the same measured reason (S4): answering `[]` for an id nothing
 * holds told a client the Stack has no findings when the Stack does not exist — the same lie
 * `lint_kg` told with a clean report, in the shorter payload this tool serves. The refusal text is
 * that tool's, unchanged.
 *
 * @param args - The tool arguments; only `stackId` is read.
 * @param dependencies - Where the reads go through; the package's pool when none is injected.
 * @returns The findings as one JSON text block, or a refusal marked `isError`.
 */
export async function listFindings(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const checked = stackAuthorityRequest(args);
  if (checked.refusal !== undefined) {
    return checked.refusal;
  }
  const database: Database = dependencies.database ?? db;
  const resolved = await resolveStackAuthority(database, checked.request);
  if (!resolved.ok) {
    return errorResult(`Error: ${resolved.error.body.detail}`);
  }
  const lint = await lintKgStackWithContradictions(database, checked.request.stackId);
  return textResult(JSON.stringify(lint.findings));
}
