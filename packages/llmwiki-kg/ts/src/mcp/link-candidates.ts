/**
 * @file packages/llmwiki-kg/ts/src/mcp/link-candidates.ts
 * @description `list_link_candidates`: one Stack's proposed page links, as a JSON list.
 *
 * ## Why this tool exists
 *
 * The HTTP twin (`routes/link-candidates/router.ts`) made the generator reachable to a caller that
 * speaks HTTP. An MCP client that can read a Stack but cannot ask what it should link next is
 * missing the one read this dimension produces on top of its stored rows, so the operation was
 * given a tool exactly as `list_findings` was given one beside `lint_kg`'s report.
 *
 * ## Why it composes nothing
 *
 * The answer is `detectLinkCandidates`' own records, serialised: a tool that folded the pairs
 * itself would be the second generator this campaign already removed once, and the two copies would
 * then be free to disagree about how a candidate is scored. The route calls the SAME function
 * (`routes/link-candidates/router.ts:71` answers `res.json(await detectLinkCandidates(...))`), so
 * both transports answer one implementation's output and the ordering rule stays in the module that
 * scores.
 *
 * ## Why a valid id nothing holds answers `[]`, while `list_findings` refuses it
 *
 * The two refusals answer different questions. `list_findings` refuses an unknown Stack because a
 * lint REPORT for a Stack that does not exist reads as a clean Stack, and "clean" is a decision a
 * reader acts on. A candidate list carries no decision: `[]` says the evidence read supports no
 * link, which is the same measurement the HTTP route documents for a well-formed id it holds no
 * rows for, and inventing a second answer here would make the two transports disagree about one
 * read. The ARGUMENT refusals are not affected by this: an absent or malformed `stackId` is refused
 * in the shared wording below, before any statement runs, and no default Stack is ever assumed.
 *
 * ## Why the database handle is a dependency
 *
 * The read is a query over the graph, so the handle arrives through {@link McpDependencies} and a
 * test can point it at its own per-run database. Nothing is written through it (S1): every
 * statement the generator issues is a `select`.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { detectLinkCandidates } from "../core/link-candidates/detect.js";
import { db } from "../db.js";
import type { Database } from "../db.js";
import { checkedStackId, textResult } from "./handlers.js";
import type { McpDependencies } from "./handlers.js";

/**
 * List one Stack's proposed page links, as JSON.
 *
 * The refusals come first and come from the shared prologue: {@link checkedStackId} answers an
 * absent `stackId` with the wording every graph tool uses and a malformed one with the sentence
 * `stackIdProblem` produces, so this tool refuses in the same words as its siblings. Only a
 * well-formed id reaches the database, and there is no fallback: a call that names no Stack is a
 * refusal, never a read of "some" Stack.
 *
 * @param args - The tool arguments; only `stackId` is read.
 * @param dependencies - Where the read goes through; the package's pool when none is injected.
 * @returns The candidates as one JSON text block, or a refusal marked `isError`.
 */
export async function listLinkCandidates(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const checked = checkedStackId(args);
  if (checked.refusal !== undefined) {
    return checked.refusal;
  }
  const database: Database = dependencies.database ?? db;
  return textResult(JSON.stringify(await detectLinkCandidates(database, checked.stackId)));
}
