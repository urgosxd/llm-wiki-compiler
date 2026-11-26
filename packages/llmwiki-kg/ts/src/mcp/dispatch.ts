/**
 * @file packages/llmwiki-kg/ts/src/mcp/dispatch.ts
 * @description Routing a tool call by name, and the error envelopes it returns.
 */

import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

import { acceptFinding } from "./accept-finding.js";
import { listContradictions } from "./contradictions.js";
import { listContradictionVerdicts } from "./contradiction-verdicts.js";
import { resolveContradiction } from "./resolve-contradiction.js";
import { graphHealth } from "./graph-health.js";
import { kgMaintenance } from "./kg-maintenance.js";
import { lintKg } from "./lint-kg.js";
import { listLinkCandidates } from "./link-candidates.js";
import { listFindings } from "./list-findings.js";
import { MCP_TOOLS } from "./tools.js";
import {
  asArguments,
  getEntities,
  listStacks,
  queryStack,
  resolveDependencies,
  textResult,
  traverseStack,
  type McpDependencies,
} from "./handlers.js";

// ============================================================
// Dispatch
// ============================================================

/**
 * Route a tool call to the matching endpoint, mirroring `call_tool`.
 *
 * An unknown name yields the Python's `f"Unknown tool: {name}"` text as a
 * normal (non-error) result, not a protocol error. MCP clients render that as
 * tool output, which is what the reference server does.
 */
export async function callTool(
  name: string,
  rawArguments: Readonly<Record<string, unknown>> | undefined,
  dependencies: McpDependencies = {},
): Promise<CallToolResult> {
  const deps = resolveDependencies(dependencies);
  const args = asArguments(rawArguments);

  switch (name) {
    case "query_stack":
      return queryStack(args, deps);
    case "traverse_stack":
      return traverseStack(args, deps);
    case "get_entities":
      return getEntities(args, deps);
    case "list_stacks":
      return listStacks(args, deps);
    case "lint_kg":
      // The raw dependencies, not the resolved ones: this tool reads stored rows instead of
      // sending a request, so the handle it needs is the one the caller may have injected.
      return lintKg(args, dependencies);
    case "accept_finding":
      // The same reason, and the same raw handle: the writer recomputes the report the way the
      // detector did, so it reads through the handle the caller injected rather than the pool.
      return acceptFinding(args, dependencies);
    case "list_findings":
      // The lint's own findings, serialised as a list; read through the caller's handle for the same
      // reason `lint_kg` is — it answers from stored rows, not from a request.
      return listFindings(args, dependencies);
    case "graph_health":
      // The report the health route serves, composed by the same entry point; reads stored rows.
      return graphHealth(args, dependencies);
    case "kg_maintenance":
      // The one tool that transacts and can call a model: it forwards to the three operations the
      // HTTP routes own, through the dependencies the caller supplied.
      return kgMaintenance(args, dependencies);
    case "list_link_candidates":
      // The route's own detect function, read through the caller's handle for the same reason
      // `lint_kg` is — it answers from stored rows rather than from a request. Nothing is written.
      return listLinkCandidates(args, dependencies);
    case "list_contradictions":
      // The STORED findings, read back through `readContradictionFindings` on the caller's handle.
      // The one production caller the contradiction table has, and the only route to a finding the
      // compile judged after its transaction had already committed.
      return listContradictions(args, dependencies);
    case "list_contradiction_verdicts":
      // What the engine was BILLED for, INCLUDING the candidates the severity gate withheld. A
      // sibling reader and not a field on the one above: a finding is a conclusion, an evaluation is
      // an answer, and folding them together would serve a rejected judgement as a contradiction.
      return listContradictionVerdicts(args, dependencies);
    case "resolve_contradiction":
      // The verdict a human recorded about one of those rows. It writes `status` and `resolved_at`
      // through one store function and touches nothing else — no entity, no relationship, no
      // model — so it takes the caller's handle for the same reason its reader sibling does.
      return resolveContradiction(args, dependencies);
    default:
      return textResult(`Unknown tool: ${name}`);
  }
}

/** The advertised tool list, as `list_tools()` returns it. */
export function listTools(): Tool[] {
  return MCP_TOOLS.map((tool) => tool);
}
