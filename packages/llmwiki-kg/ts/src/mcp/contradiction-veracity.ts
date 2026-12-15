/**
 * @file packages/llmwiki-kg/ts/src/mcp/contradiction-veracity.ts
 * @description `contradiction_veracity`: one Stack's derived VERACITY VIEW — the population of
 * contradiction verdict rows it was formed over, and how that population divides by classification,
 * by severity band and by rule.
 *
 * ## Why this is a view and not a fourth reader
 *
 * `list_contradictions` serves the conclusions and `list_contradiction_verdicts` serves the
 * evaluations; both are LISTS, and neither answers "how is this Stack doing" without a client
 * summing them. This tool is the aggregate over the same rows, so a reader learns the shape of the
 * Stack's judgements without paging every one of them — and it is derived on every call, never
 * stored, because a stored total is a second source of truth about rows that already exist.
 *
 * ## Why it REFUSES a Stack with no verdict row
 *
 * `Zero rows read is not zero contradictions.` A document of zeros cannot distinguish a Stack that
 * was read and holds nothing from a Stack nothing was read for, so this tool answers an `isError`
 * carrying the named sentence `readContradictionVeracity` composes, and never a zeroed breakdown. An
 * ABSENT Stack is a different answer and keeps the resolver's own sentence: the two must stay
 * distinguishable, because "there is no such Stack" and "there is nothing to count yet" are not the
 * same fact.
 *
 * ## Why no scalar confidence appears anywhere in the payload
 *
 * One number cannot tell "a model that was unsure" from "a deterministic rule that was wrong"
 * (`core/semantic/types.ts` makes the same argument for force), so this surface reports the
 * distribution over the existing `classification` instead and serves neither `confidence` nor
 * `sufficiency`, not even averaged.
 *
 * Read-only and deterministic: no LLM call, nothing written.
 */
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

import { createTransactionRunner, db } from "../db.js";
import type { Database } from "../db.js";
import { readContradictionVeracity } from "../core/lint/contradiction-veracity.js";
import type { VeracityReading } from "../core/lint/contradiction-veracity.js";
import { resolveStackAuthority } from "../core/stack-authority.js";
import type { McpDependencies } from "./handlers.js";
import { errorResult, stackAuthorityRequest, textResult } from "./handlers.js";
import { REQUIRED_STACK_DESCRIPTION } from "./tool-description.js";

/**
 * The `contradiction_veracity` description: the population, the three distributions, and the two
 * answers a client must not confuse.
 *
 * The field list is spelled out because it is the whole contract: a client that expected a score
 * would otherwise read `byClassification` as one, and the refusal sentence is named because a
 * caller that read an empty document as a clean Stack is the defect the refusal exists to prevent.
 */
const CONTRADICTION_VERACITY_DESCRIPTION =
  "Serve the derived veracity view of one AKS Knowledge Stack: a JSON document of stackId, population" +
  " (the table read, the number of verdict rows the answer was formed over, and what that number" +
  " counted in words), byClassification, bySeverityBand and byRule - each verdict row counted under" +
  " the classification, the severity band and the rule the model answered, with a NULL answer" +
  " counted under unanswered rather than dropped - and anchors, which states how many rows carry a" +
  " recorded claim pair, how many carry no anchor at all, and how many are anchorless BY DESIGN" +
  " because a node pass has no claim to name." +
  " There is no confidence score here and no average of one: a single number cannot tell an unsure" +
  " model from a wrong deterministic rule, so the distribution is served instead." +
  " A Stack whose population is empty is REFUSED with a named sentence rather than answered a table" +
  " of zeros: zero rows read is not zero contradictions, so an empty view would be a measurement" +
  " nobody took. Nothing is stored and nothing is re-judged: the view is derived on every call from" +
  " the verdict rows the engine already wrote. No LLM call, and nothing is written. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The registry entries this slice contributes, spliced into `MCP_TOOLS` by `./tools.ts`.
 *
 * An ARRAY rather than a single tool, because a registry element that is a bare identifier is not a
 * shape the union walk reads (`test/mcp/union-inventory-matches-registries.test.ts` resolves an
 * OBJECT LITERAL or a SPREAD, and nothing else): the same form `CONTRADICTION_TOOLS` uses, so the
 * register and the inventory that checks it never have to know about one another's internals.
 *
 * Declared beside the handler it names so the tool, its schema and its sentence live in one module,
 * the way every row reader of this dimension is declared.
 */
export const CONTRADICTION_VERACITY_TOOLS: readonly Tool[] = [
  {
    name: "contradiction_veracity",
    description: CONTRADICTION_VERACITY_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: { stackId: { type: "string", description: REQUIRED_STACK_DESCRIPTION } },
      required: ["stackId"],
    },
  },
];

/**
 * Resolve the Stack and measure its view in ONE transaction, so the tenant binding outlives both.
 *
 * @param tx - The transaction the tenant is bound in and the rows are read through.
 * @param stackId - The Stack the call named.
 * @returns The resolver's refusal sentence, or the reading the aggregate answered.
 */
async function readOneStack(
  tx: Database,
  stackId: string,
): Promise<{ readonly refusal: string } | { readonly reading: VeracityReading }> {
  const resolved = await resolveStackAuthority(tx, { stackId });
  if (!resolved.ok) {
    return { refusal: resolved.error.body.detail };
  }
  return { reading: await readContradictionVeracity(tx, stackId) };
}

/**
 * Serve one Stack's derived veracity view, as JSON.
 *
 * @param args - The tool arguments; only `stackId` is read.
 * @param dependencies - Where the read goes through; the package's pool when none is injected.
 * @returns The view as one JSON text block, or a refusal marked `isError`.
 */
export async function contradictionVeracity(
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
  if (!answer.reading.ok) {
    return errorResult(`Error: ${answer.reading.refusal}`);
  }
  return textResult(JSON.stringify(answer.reading.view));
}
