/**
 * @file packages/llmwiki-kg/ts/src/mcp/dispatch.ts
 * @description Routing a tool call by name, and the error envelopes it returns.
 */

import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

import { acceptFinding } from "./accept-finding.js";
import { compileKgTool } from "./compile-kg.js";
import { listContradictions } from "./contradictions.js";
import {
  listContradictionBlocks,
  resolveContradictionBlockTool,
} from "./contradiction-blocks.js";
import { listContradictionVerdicts } from "./contradiction-verdicts.js";
import { contradictionVeracity } from "./contradiction-veracity.js";
import { resolveContradiction } from "./resolve-contradiction.js";
import { graphHealth } from "./graph-health.js";
import { kgMaintenance } from "./kg-maintenance.js";
import { lintKg } from "./lint-kg.js";
import { listLinkCandidates } from "./link-candidates.js";
import { listFindings } from "./list-findings.js";
import { retireRelationshipTool } from "./retire-relationship.js";
import { replaceDocumentTool } from "./replace-document.js";
import { supersedeDocumentTool } from "./supersede-document.js";
import { supersedeRelationshipTool } from "./supersede-relationship.js";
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
  // The contradiction population is routed by its own function: five names, one population, and a
  // switch long enough that adding them here would put this one over the size the house rule allows.
  const contradiction = contradictionTool(name, args, dependencies);
  if (contradiction !== undefined) return contradiction;
  // The override acts are routed the same way, for the same reason: they all write through the
  // caller's own handle and none of them sends a request.
  const override = overrideTool(name, args, dependencies);
  if (override !== undefined) return override;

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
    case "replace_document":
      // The PUT's own shared replacement core, through the caller's handle and wiki-corpus ports.
      return replaceDocumentTool(args, dependencies);
    // One line on purpose: this switch sits at the function-size ceiling (max-lines-per-function).
    case "compile_kg": return compileKgTool(args, dependencies);
    default:
      return textResult(`Unknown tool: ${name}`);
  }
}

/**
 * The three override acts, routed by name, or `undefined` for a call none of them serves.
 *
 * They are together because they are one kind of act at three grains: a retirement of a claim, a
 * supersession of a claim, and a supersession of a document. All three take the RAW dependencies
 * rather than the resolved ones — they write stored rows through the caller's own handle instead
 * of sending a request — which is the one thing every arm here shares.
 *
 * @param name - The tool name the call carried.
 * @param args - The arguments, already normalised.
 * @param dependencies - The caller's handle, unresolved on purpose.
 * @returns The tool's answer, or `undefined` when the name is not one of the three.
 */
function overrideTool(
  name: string,
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> | undefined {
  switch (name) {
    case "retire_relationship":
      // The override path: appends one `EdgeRetired` event and lets the single projector write the
      // mark, through the caller's own handle like the other row-writing tools.
      return retireRelationshipTool(args, dependencies);
    case "supersede_relationship":
      // The supersession act: appends one `EdgeSuperseded` event and lets the single projector mark
      // the row replaced, through the caller's own handle like the other row-writing tools.
      return supersedeRelationshipTool(args, dependencies);
    case "supersede_document":
      // The document axis of the same act: appends one `DocumentSuperseded` event and marks the
      // `stack_documents` row in the same transaction, through the caller's own handle.
      return supersedeDocumentTool(args, dependencies);
    default:
      return undefined;
  }
}

/**
 * The six contradiction tools, routed by name, or `undefined` for a call this population does not
 * serve.
 *
 * They are together because they are one population read and written: the stored findings, the
 * evaluations they were concluded from, the verdict about one finding, the quarantine block a
 * grave judgement opened plus the one-way transition that closes it, and the DERIVED VIEW over
 * those evaluations — which counts the rows the verdict reader serves rather than a second
 * population. All six take the RAW dependencies rather than the resolved ones — they read and write
 * stored rows through the caller's own handle instead of sending a request — which is the one thing
 * every arm here shares and the reason a single router cannot drift from itself.
 *
 * @param name - The tool name the call carried.
 * @param args - The arguments, already normalised.
 * @param dependencies - The caller's handle, unresolved on purpose.
 * @returns The tool's answer, or `undefined` when the name is not one of the six.
 */
function contradictionTool(
  name: string,
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> | undefined {
  switch (name) {
    case "list_contradictions":
      return listContradictions(args, dependencies);
    case "list_contradiction_verdicts":
      return listContradictionVerdicts(args, dependencies);
    case "resolve_contradiction":
      return resolveContradiction(args, dependencies);
    case "list_contradiction_blocks":
      return listContradictionBlocks(args, dependencies);
    case "resolve_contradiction_block":
      return resolveContradictionBlockTool(args, dependencies);
    case "contradiction_veracity":
      return contradictionVeracity(args, dependencies);
    default:
      return undefined;
  }
}

/** The advertised tool list, as `list_tools()` returns it. */
export function listTools(): Tool[] {
  return MCP_TOOLS.map((tool) => tool);
}
