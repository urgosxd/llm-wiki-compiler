/**
 * @file packages/llmwiki-kg/ts/src/mcp/graph-health.ts
 * @description `graph_health`: the report `GET /domain/kg/stacks/:stackId/graph/health` serves,
 * reachable over MCP.
 *
 * ## Why this tool exists rather than a declared twin of `lint_kg`
 *
 * The parity declaration owes an MCP transport for the `graph_health` operation, and the cheaper
 * answer was to declare `lint_kg` as its twin. It is not one, and the measurement is the reason:
 *
 * - `GET /domain/kg/stacks/:stackId/graph/health` answers {@link measureStackHealth}
 *   (`core/health/report.ts`), which is SIXTEEN records — the seven attribution, staleness,
 *   endpoint and class-composition axes, then the nine the lint composes — behind a
 *   `scope.statement` S6 requires, and NO findings at all.
 * - `lint_kg` answers `{findings, verdict, axes}` (`mcp/lint-kg.ts`), where `axes` is the lint's
 *   NINE records only: the seven attribution/staleness/endpoint/composition axes are absent from
 *   it, and `findings`/`verdict` are absent from the health report.
 *
 * So the two are different payload FAMILIES over different axis SETS, and declaring one as the
 * other's twin would state a sameness that a client would discover is false on its first call.
 * This tool closes the gap on the side that owns both: it serves exactly what the route serves.
 *
 * ## Why it composes nothing
 *
 * `measureStackHealth` is imported and serialised, never rebuilt. A tool that assembled its own
 * axis list would be the second composer the health report's header records removing once already,
 * and an axis quietly missing from one of the two would look exactly like a healthy Stack.
 *
 * ## Why the Stack is resolved before it is measured
 *
 * The HTTP route resolves the id first and answers 404 for one nothing holds
 * (`routes/stack_graph.ts`, `getStackGraphHealth`). Measuring first and answering a report for an
 * unknown id would tell a client the Stack is healthy AND empty — a different statement from "that
 * Stack does not exist" — so this tool resolves through the same `resolveStackAuthority` and refuses
 * with the route's own sentence. Every graph tool that reads rows now resolves the same way and
 * refuses in the same words: `lint_kg` and `list_findings` were the two that measured before they
 * resolved, and a clean report for a Stack that does not exist is the one answer a client cannot
 * tell from a healthy graph.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { measureStackHealth } from "../core/health/report.js";
import { resolveStackAuthority } from "../core/stack-authority.js";
import { db } from "../db.js";
import type { Database } from "../db.js";
import type { McpDependencies } from "./handlers.js";
import { errorResult, stackAuthorityRequest, textResult } from "./handlers.js";

/**
 * Serve one Stack's graph health report, as JSON.
 *
 * @param args - The tool arguments; only `stackId` is read.
 * @param dependencies - Where the reads go through; the package's pool when none is injected.
 * @returns The report (`scope` + every axis) as one JSON text block, or a refusal marked `isError`.
 */
export async function graphHealth(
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
  return textResult(JSON.stringify(await measureStackHealth(database, resolved.stack.id)));
}
