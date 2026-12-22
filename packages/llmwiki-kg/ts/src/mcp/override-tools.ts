/**
 * @file packages/llmwiki-kg/ts/src/mcp/override-tools.ts
 * @description The override path over extraction: `retire_relationship`, `supersede_relationship`
 * and `supersede_document`, the narrow MCP mutation tools that retire or supersede one live row by
 * appending an `EdgeRetired`, `EdgeSuperseded` or `DocumentSuperseded` event.
 *
 * ## Why this is its own slice
 *
 * `tools.ts` is one file under the same size budget as everything else, and each override tool is
 * one registry entry with a contract longer than its schema; declaring them here keeps the registry
 * readable and splices them in registration order. Nothing here composes a payload or touches a
 * database — a description and an input schema are the whole contract a client reads, and the
 * handlers live in `./retire-relationship.ts`, `./supersede-relationship.ts` and
 * `./supersede-document.ts`.
 *
 * ## Why the descriptions state what they do NOT do
 *
 * All three are narrow overrides, not generic graph mutations and not deletes: the row is MARKED
 * and stays, and the only writer of `ontology_relationships` is still the single projector. A
 * client that read a retirement as "delete the edge" would believe the graph lost a row it still
 * holds, and a client that read a supersession as one would believe the same of a replaced claim —
 * or, on the document axis, of a document row that is still there.
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

import { REQUIRED_STACK_DESCRIPTION } from "./tool-description.js";

/** The `retire_relationship` description: one event, one mark, three refusals and no delete. */
const RETIRE_RELATIONSHIP_DESCRIPTION =
  "Retire one LIVE relationship row of an AKS Knowledge Stack by EVENT: it appends ONE" +
  " EdgeRetired event carrying the row's five-part identity (from, to, type, polarity, modality)" +
  " plus the reason the decision was reached and the actor who states it, and lets the single" +
  " projector project retired_at from the fold." +
  " It never writes ontology_relationships itself and never deletes the row: the relationship is" +
  " MARKED, so it stops being served while the row stays." +
  " relationshipId is the id of the live ontology_relationships row in this Stack (the uuid" +
  " list_contradiction_verdicts carries as claimAId or claimBId)." +
  " A Stack no row carries is refused with stack_not_found, an id no relationship row of this" +
  " Stack carries with edge_not_found, and a row that already carries retired_at with" +
  " already_retired; each refusal is a JSON payload with isError unset, and a missing, non-string" +
  " or blank relationshipId, reason or actor is an argument error." +
  " actor is caller-supplied and recorded as PROVIDED, NOT VERIFIED: the log records who said they" +
  " acted, not who did. No LLM call is made. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The `supersede_relationship` description: ONE event, one mark, four refusals, no delete, and the
 * actor stated as provided rather than verified.
 */
const SUPERSEDE_RELATIONSHIP_DESCRIPTION =
  "Supersede one LIVE relationship row of an AKS Knowledge Stack by EVENT: it appends ONE" +
  " EdgeSuperseded event carrying the row's five-part identity (from, to, type, polarity, modality)" +
  " plus the opaque reference supersededBy naming what replaces it, the reason and the actor, and" +
  " lets the single projector mark the row." +
  " It never writes ontology_relationships itself and never deletes the row: the relationship is" +
  " MARKED as TRUE-and-replaced, so it stops being current while the row stays." +
  " relationshipId is the id of the live ontology_relationships row in this Stack (the uuid" +
  " list_contradiction_verdicts carries as claimAId or claimBId)." +
  " A Stack no row carries is refused with stack_not_found, an id no relationship row of this" +
  " Stack carries with edge_not_found, a row that already carries superseded_at with" +
  " already_superseded, and a row that already carries retired_at with already_retired (a false" +
  " claim is retracted, never superseded); each refusal is a JSON payload with isError unset, and" +
  " a missing, non-string or blank relationshipId, supersededBy, reason or actor is an argument" +
  " error." +
  " actor is caller-supplied and recorded as PROVIDED, NOT VERIFIED: the log records who said they" +
  " acted, not who did. No LLM call is made. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The `supersede_document` description: ONE event, one mark on the document row, reconciliation of
 * the subjects only that document attributed, three refusals, no delete, and the actor stated as
 * provided rather than verified.
 */
const SUPERSEDE_DOCUMENT_DESCRIPTION =
  "Supersede one LIVE document row of an AKS Knowledge Stack by EVENT: it appends ONE" +
  " DocumentSuperseded event carrying the document id plus the opaque reference supersededBy" +
  " naming what replaces it, the reason and the actor, and writes superseded_at and superseded_by" +
  " on that stack_documents row in the SAME transaction from that event's instant." +
  " In that same transaction it reconciles the subjects this document was the only source of: an" +
  " entity or relationship whose only live attribution is this document is retired with the reason" +
  " and the actor, while a subject another document still attributes keeps living and only loses" +
  " this document's attribution — nothing is deleted, no other document's graph is touched, and a" +
  " superseded document stops feeding served edges." +
  " It never deletes the row and never writes superseded_reason." +
  " documentId is the id of the live stack_documents row in this Stack." +
  " A Stack no row carries is refused with stack_not_found, an id no live document row of this" +
  " Stack carries (absent or forgotten) with document_not_found, and a row that already carries" +
  " superseded_at with already_superseded; each refusal is a JSON payload with isError unset, and" +
  " a missing, non-string or blank documentId, supersededBy, reason or actor is an argument error." +
  " actor is caller-supplied and recorded as PROVIDED, NOT VERIFIED: the log records who said they" +
  " acted, not who did. No LLM call is made. " +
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
        reason: {
          type: "string",
          description:
            "Required: why the relationship is retired. Recorded verbatim in the event and in no" +
            " column: the why lives in the log.",
        },
        actor: {
          type: "string",
          description:
            "Required: who says they made this decision. Caller-supplied and recorded as PROVIDED," +
            " NOT VERIFIED.",
        },
      },
      required: ["stackId", "relationshipId", "reason", "actor"],
    },
  },
  {
    name: "supersede_relationship",
    description: SUPERSEDE_RELATIONSHIP_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: { type: "string", description: REQUIRED_STACK_DESCRIPTION },
        relationshipId: {
          type: "string",
          description:
            "Required: the id of the live ontology_relationships row in this Stack (the uuid" +
            " list_contradiction_verdicts carries as claimAId or claimBId). The row is marked" +
            " superseded by one EdgeSuperseded event and is never deleted.",
        },
        supersededBy: {
          type: "string",
          description:
            "Required: the opaque reference naming what supersedes this relationship (deliberately" +
            " not a foreign key). Recorded verbatim on the EdgeSuperseded event.",
        },
        reason: {
          type: "string",
          description:
            "Required: why the relationship is replaced. Recorded verbatim in the event and in no" +
            " column: the why lives in the log.",
        },
        actor: {
          type: "string",
          description:
            "Required: who says they made this decision. Caller-supplied and recorded as PROVIDED," +
            " NOT VERIFIED.",
        },
      },
      required: ["stackId", "relationshipId", "supersededBy", "reason", "actor"],
    },
  },
  {
    name: "supersede_document",
    description: SUPERSEDE_DOCUMENT_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: { type: "string", description: REQUIRED_STACK_DESCRIPTION },
        documentId: {
          type: "string",
          description:
            "Required: the id of the live stack_documents row in this Stack. The row is marked" +
            " superseded by one DocumentSuperseded event in the same transaction, the subjects only" +
            " it attributed are reconciled, and the row is never deleted.",
        },
        supersededBy: {
          type: "string",
          description:
            "Required: the opaque reference naming what supersedes this document (deliberately" +
            " not a foreign key). Recorded verbatim on the DocumentSuperseded event.",
        },
        reason: {
          type: "string",
          description:
            "Required: why the document is replaced. Recorded verbatim in the event and in no" +
            " column: the why lives in the log.",
        },
        actor: {
          type: "string",
          description:
            "Required: who says they made this decision. Caller-supplied and recorded as PROVIDED," +
            " NOT VERIFIED.",
        },
      },
      required: ["stackId", "documentId", "supersededBy", "reason", "actor"],
    },
  },
];
