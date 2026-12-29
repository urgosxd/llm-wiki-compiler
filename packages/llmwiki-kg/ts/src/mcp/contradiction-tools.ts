/**
 * @file packages/llmwiki-kg/ts/src/mcp/contradiction-tools.ts
 * @description The contradiction pair of the registry: `list_contradictions` reads the stored rows
 * and `resolve_contradiction` records a human's verdict about one of them.
 *
 * ## Why these two are one slice and not two entries in `tools.ts`
 *
 * They are one population read and written, and the registry file had no room left for a twelfth
 * entry: `tools.ts` is one file under the same size budget as everything else, so the slice that
 * was about to double in size moved out whole rather than having its prose squeezed. Nothing here
 * composes a payload or touches a database — a description and an input schema are the whole
 * contract a client reads, and the handlers live in `./contradictions.ts` and
 * `./resolve-contradiction.ts`.
 *
 * ## Why the two descriptions say what they are NOT
 *
 * `list_contradictions` must not be mistaken for `list_findings` (derived, re-computable lint
 * findings) and `resolve_contradiction` must not be mistaken for `accept_finding` (a decision about
 * a finding the lint derives). Six of the seven verdicts record a status and an instant and change
 * nothing about the graph; `refuted` is the one that applies something — it retires the named
 * relationship side(s) through the event log and leaves an open HIGH block open. The field list and
 * the sentences about which verdict applies what are the contract, in the description, before the
 * first call.
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

import { RESOLUTION_STATUSES } from "../core/lint/contradiction-store.js";
import {
  BLOCK_RESOLUTIONS,
  BLOCK_STATUSES,
} from "../core/lint/contradiction-quarantine-store.js";
import { REQUIRED_STACK_DESCRIPTION } from "./tool-description.js";

/**
 * The `list_contradictions` description: the STORED contradictions, in three shapes, and nothing new.
 *
 * The field list is spelled out because it is the whole reason the tool exists: the table was
 * write-only, so a client could not name a single one of these columns. "Three shapes" is stated
 * because the rules write the same table — an edge pair as `relationship`, a node as `entity` and a
 * wiki-page claim as `prose` under `prose-contradiction` — and a client that expected one tool per
 * shape would look for a transport that does not exist. The `prose` object is named as appended
 * last and present only on a prose finding, matching `docs/kg-mcp.md` §`list_contradictions`. The
 * last sentence separates the empty answer from a refusal, as `list_findings` does.
 */
const LIST_CONTRADICTIONS_DESCRIPTION =
  "List the contradiction findings one AKS Knowledge Stack has STORED, as a JSON array of rows: findingId, rule, threat, tier, class, subject, message, evidenceFingerprint, status, resolvedAt, runs, firstSeenAt, lastSeenAt, documentId, affectedRelationshipIds, refutedRelationshipIds and, on a prose finding only, prose appended LAST." +
  " affectedRelationshipIds are all the finding's affected relationship ids, and refutedRelationshipIds the subset currently retired (retired_at set); both are empty arrays when none, and documentId is null when the assessment carried no document." +
  " A prose finding (rule prose-contradiction, class prose) carries an optional prose object of six optional fields - documentId, page, line, claim, citation and fragment - present only when the stored value is non-null; every KG finding omits the key." +
  " Three shapes come from one table - an edge pair as class relationship, a node as class entity, and a wiki-page claim as class prose - and nothing is re-judged: no LLM call is made and nothing is written." +
  " An empty array means no assessment stored a contradiction for this Stack, which is a successful answer. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The `resolve_contradiction` description: a recorded verdict, the three refusals, and no repair.
 *
 * The statuses are listed because they are the argument's whole vocabulary and the union that holds
 * them lives in a source file a client cannot read. `reported` is absent from that list for the
 * reason the resolver's own module comment gives: it is the state before a verdict, not one.
 *
 * The last two sentences are the ones a client must read before it calls: this records and does not
 * apply, and it never overwrites a verdict a human already reached.
 */
const RESOLVE_CONTRADICTION_DESCRIPTION =
  "Record a human's verdict about one contradiction finding a Stack has STORED: status is one of " +
  RESOLUTION_STATUSES.join(", ") +
  "." +
  " Six of those verdicts write only that status and the instant they were recorded, and they record a decision rather than" +
  " applying one: no entity, no relationship and no version is deleted, rewritten or re-versioned," +
  " so supersede and reject_claim name what a human decided and change nothing by themselves." +
  " The seventh, refuted, APPLIES the refutation: reason and actor are then required non-blank, and" +
  " the named relationship side(s) are retired by appending EdgeRetired to the event log with ONE" +
  " ResolutionRecorded carrying decision rejected, the reason and the actor. refutedBy is an optional" +
  " array of relationship ids naming which of the finding's affected sides to retire: one affected" +
  " side defaults to itself, two or more require refutedBy (refuted_by_required), an id that is not" +
  " an affected side is refused (not_an_affected_relationship), and a finding whose affected rows" +
  " name no relationship side is refused (no_refutable_claim). An edge already retired is left" +
  " alone while the finding and the resolution are still recorded, and an open HIGH contradiction" +
  " block is NOT closed by a refutation. The answer carries the finding's status," +
  " refutedRelationshipIds and, appended LAST, refutedSourceDocumentIds - the source documents" +
  " that backed the refuted claims (the open attribution rows of the retired KG sides, sorted and" +
  " deduplicated; prose.documentId when non-null), always present and empty when none or on a" +
  " refusal." +
  " A finding that no row of the Stack carries is refused, and so is one a human already resolved" +
  " - the first verdict stands, because a recorded decision is not overwritten by a later call." +
  " No LLM call is made. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The `list_contradiction_verdicts` description: what the engine was BILLED for, refusals included.
 *
 * The field list is spelled out because it is the whole reason the tool exists: `withheld` and
 * `suppressed` said how many candidates the severity gate dropped and never which pair, with what
 * judgement. `becameFinding` and `findingId` are named because they are the one thing that
 * separates a rejected judgement from a confirmed contradiction — and the sentence that an
 * unjudged candidate is ABSENT, because a heuristic can settle a pair before any request and
 * "never asked" must not be read as "asked and cleared".
 */
const LIST_CONTRADICTION_VERDICTS_DESCRIPTION =
  "List the contradiction evaluations one AKS Knowledge Stack has STORED, as a JSON array of rows: candidateKey, kind, rule, classification, severityBand, confidence, sufficiency, explanation, becameFinding, findingId, runs, firstSeenAt and lastSeenAt." +
  " One row per evaluation the semantic engine was BILLED for, whether or not it became a finding: a candidate the confidence gate withheld is here with becameFinding false and its judgement intact, which is the audit trail the assessment's counters could not give." +
  " Only what was PAID for appears: a candidate a heuristic or a pair ceiling removed before the request is absent, because no model ever judged it." +
  " An empty array means this Stack's compiles billed nothing, which is a successful answer. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The `list_contradiction_blocks` description: the QUARANTINE queue, and what it is not.
 *
 * The distinction from `list_contradictions` is the whole contract, so it is stated first: a finding
 * says what the graph disagrees about, a block says that acting on it was suspended until a human
 * answers. `status` is named as the argument it is, because a client that expected one unfiltered
 * list would read the closed queue as "no blocks" and never find the decision that closed one.
 */
const LIST_CONTRADICTION_BLOCKS_DESCRIPTION =
  "List the contradiction quarantine blocks one AKS Knowledge Stack holds, as a JSON array of rows:" +
  " stackId, token, findingId, status, note, createdAt and resolvedAt." +
  " A block is opened by a grave (HIGH) semantic judgement and means the write it judged is held" +
  " pending a human answer; it is NOT the finding itself, which list_contradictions serves." +
  " status takes open, justified or rejected and defaults to open, so the default answer is the" +
  " queue still waiting for someone; a block that disappears from it is still readable by asking" +
  " for the state it became." +
  " An empty array means this Stack has no block in that state, which is a successful answer." +
  " No LLM call, and nothing is written. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The `resolve_contradiction_block` description: one transition, two verdicts, and the refusal.
 *
 * The one-way rule and the four parts a resolution records are what a client must read before
 * calling, and the last sentences say the things it would otherwise assume the other way: only an
 * open block may be answered, a second answer is refused rather than applied, the answer IS a
 * `ResolutionRecorded` event with the reason and the actor (log-only, the actor provided and not
 * verified), and no graph row changes.
 */
const RESOLVE_CONTRADICTION_BLOCK_DESCRIPTION =
  "Record a human's answer to one open contradiction quarantine block: resolution is " +
  BLOCK_RESOLUTIONS.join(", ") +
  ", with a required non-blank reason and a required non-blank actor." +
  " justified records that both claims stand; rejected records that the pair is a real conflict." +
  " The answer IS a ResolutionRecorded event appended to the log, carrying the finding's pair," +
  " the decision, the reason, the time it was recorded and the caller-supplied actor (provided," +
  " not verified); the block's status and resolvedAt are derived from that event, and the reason" +
  " and actor live in the log only." +
  " It changes nothing about the graph: no entity, no relationship and no finding status is touched." +
  " Only an OPEN block may be answered. A second resolution of the same token is refused with" +
  " already_resolved and the first verdict survives, appending no second event; a token no block" +
  " of the Stack carries is refused with block_not_found, and a block whose finding names no row" +
  " or more than two is refused with unanswerable. Both answers carry the row's own status, note" +
  " and resolvedAt, so a client reads what the table holds rather than what it asked for." +
  " No LLM call is made. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The two contradiction entries, spliced into the registry by `./tools.ts`.
 *
 * Declared here rather than inlined there so the pair stays readable and the registry file stays
 * inside its own size budget; the ORDER inside the array is their registration order.
 */
export const CONTRADICTION_TOOLS: readonly Tool[] = [
  {
    name: "list_contradictions",
    description: LIST_CONTRADICTIONS_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: { stackId: { type: "string", description: REQUIRED_STACK_DESCRIPTION } },
      required: ["stackId"],
    },
  },
  {
    name: "list_contradiction_verdicts",
    description: LIST_CONTRADICTION_VERDICTS_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: { stackId: { type: "string", description: REQUIRED_STACK_DESCRIPTION } },
      required: ["stackId"],
    },
  },
  {
    name: "resolve_contradiction",
    description: RESOLVE_CONTRADICTION_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: {
          type: "string",
          description: REQUIRED_STACK_DESCRIPTION,
        },
        findingId: {
          type: "string",
          description:
            "The `kgf:` id one `list_contradictions` row carried. Required: it names the STORED" +
            " row, which is the only source of truth about that contradiction.",
        },
        status: {
          type: "string",
          description: `The verdict to record. One of ${RESOLUTION_STATUSES.join(", ")}.`,
          enum: [...RESOLUTION_STATUSES],
        },
        reason: {
          type: "string",
          description:
            "Required, non-blank when status is refuted: WHY the claim was refuted. Ignored for the" +
            " other six verdicts. Appended with the log events and kept in the log only.",
        },
        actor: {
          type: "string",
          description:
            "Required, non-blank when status is refuted: WHO supplied the refutation, as you state" +
            " it (provided, not verified). Ignored for the other six verdicts; log only.",
        },
        refutedBy: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional when status is refuted: the relationship ids (ontology_relationships.id) to" +
            " retire, a subset of the finding's affected relationship sides. Defaults to the single" +
            " side when exactly one is affected; required when two or more are.",
        },
      },
      required: ["stackId", "findingId", "status"],
    },
  },
  {
    name: "list_contradiction_blocks",
    description: LIST_CONTRADICTION_BLOCKS_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: { type: "string", description: REQUIRED_STACK_DESCRIPTION },
        status: {
          type: "string",
          description:
            `The one state to list. One of ${BLOCK_STATUSES.join(", ")}, and open when` +
            " omitted: the default answer is the queue still waiting for an answer.",
          enum: [...BLOCK_STATUSES],
        },
      },
      required: ["stackId"],
    },
  },
  {
    name: "resolve_contradiction_block",
    description: RESOLVE_CONTRADICTION_BLOCK_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: { type: "string", description: REQUIRED_STACK_DESCRIPTION },
        token: {
          type: "string",
          description:
            "The `res_` token one `list_contradiction_blocks` row carried. Required: it names" +
            " the STORED block, and only an open one may be answered.",
        },
        resolution: {
          type: "string",
          description: `The verdict to record. One of ${BLOCK_RESOLUTIONS.join(", ")}.`,
          enum: [...BLOCK_RESOLUTIONS],
        },
        reason: {
          type: "string",
          description:
            "Required, non-blank: WHY this verdict was reached. Appended with the resolution event" +
            " and kept in the log only, never in a column.",
        },
        actor: {
          type: "string",
          description:
            "Required, non-blank: WHO supplied this verdict, as you state it. Recorded as provided" +
            " and NOT verified (no transport authenticates an actor), and kept in the log only.",
        },
      },
      required: ["stackId", "token", "resolution", "reason", "actor"],
    },
  },
];
