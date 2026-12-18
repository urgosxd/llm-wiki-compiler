/**
 * @file packages/llmwiki-kg/ts/src/mcp/override-tools.ts
 * @description The override path over extraction: `retire_relationship`, the narrow MCP mutation
 * tool that retires one live relationship by appending an `EdgeRetired` event.
 *
 * ## Why this is its own slice
 *
 * `tools.ts` is one file under the same size budget as everything else, and the override tool is
 * one registry entry with a contract longer than its schema; declaring it here keeps the registry
 * readable and splices it in registration order. Nothing here composes a payload or touches a
 * database — a description and an input schema are the whole contract a client reads, and the
 * handler lives in `./retire-relationship.ts`.
 *
 * ## Why the description states what it does NOT do
 *
 * It is a narrow override, not a generic graph mutation and not a delete: the row is MARKED and
 * stays, and the only writer of `ontology_relationships` is still the single projector. A client
 * that read retirement as "delete the edge" would believe the graph lost a row it still holds.
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

import { REQUIRED_STACK_DESCRIPTION } from "./tool-description.js";

/** The `retire_relationship` description: one event, one mark, three refusals and no delete. */
const RETIRE_RELATIONSHIP_DESCRIPTION =
  "Retire one LIVE relationship row of an AKS Knowledge Stack by EVENT: it appends ONE" +
  " EdgeRetired event carrying the row's five-part identity (from, to, type, polarity, modality)" +
  " and lets the single projector project retired_at from the fold." +
  " It never writes ontology_relationships itself and never deletes the row: the relationship is" +
  " MARKED, so it stops being served while the row stays." +
  " relationshipId is the id of the live ontology_relationships row in this Stack (the uuid" +
  " list_contradiction_verdicts carries as claimAId or claimBId)." +
  " A Stack no row carries is refused with stack_not_found, an id no relationship row of this" +
  " Stack carries with edge_not_found, and a row that already carries retired_at with" +
  " already_retired; each refusal is a JSON payload with isError unset, and a missing, non-string" +
  " or blank relationshipId is an argument error. No LLM call is made. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The override entry spliced into the registry by `./tools.ts`.
 *
 * Declared here rather than inlined there so the registry file stays inside its size budget; the
 * ORDER inside the array is its registration order.
 */
export const OVERRIDE_TOOLS: readonly Tool[] = [
  {
    name: "retire_relationship",
    description: RETIRE_RELATIONSHIP_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: { type: "string", description: REQUIRED_STACK_DESCRIPTION },
        relationshipId: {
          type: "string",
          description:
            "Required: the id of the live ontology_relationships row in this Stack (the uuid" +
            " list_contradiction_verdicts carries as claimAId or claimBId). The row is marked" +
            " retired by one EdgeRetired event and is never deleted.",
        },
      },
      required: ["stackId", "relationshipId"],
    },
  },
];
