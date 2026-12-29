/**
 * @file packages/llmwiki-kg/ts/src/mcp/resolve-contradiction.ts
 * @description `resolve_contradiction`: record the verdict a human reached about one STORED
 * contradiction finding, or answer the named refusals and write nothing.
 *
 * ## What it records, and what it applies
 *
 * Six of the seven statuses write one status and one instant, on one row of
 * `kg_contradiction_findings`, and change no graph row: `supersede` and `reject_claim` are names for a
 * decision a human reached, and this surface does not delete, rewrite or re-version a single entity
 * or relationship for them.
 *
 * `refuted` is the one verdict that applies something: the finding is flipped by the same store
 * function and the named relationship edge(s) are retired by APPENDING `EdgeRetired` through the
 * event log, with ONE `ResolutionRecorded` carrying the decision (`rejected`), the reason and the
 * actor (`core/lint/contradiction-refutation.ts`). The edge stays a row and the HIGH block stays
 * open: refuting a claim is not answering a quarantine block.
 *
 * ## Why the body carries `reason`, `actor` and `refutedBy`
 *
 * `reason` and `actor` are required non-blank for `refuted` and optional (and ignored) for the other
 * six, because the log is the only place they live. `refutedBy` names which of the finding's
 * relationship sides to retire: one side defaults to itself, two or more require the caller to name
 * them, and an id that is not one of the affected sides is refused
 * `not_an_affected_relationship`. A finding with no relationship side is refused `no_refutable_claim`.
 *
 * ## Why it does not recompute anything, unlike `accept_finding`
 *
 * `accept_finding` recomputes the lint because its finding is DERIVABLE — the report is a function
 * of stored rows, so the id alone is enough. A contradiction is the answer to a billed call that is
 * never repeated for free, which is why it lives in a table at all: the id names the ROW, and the
 * row is the only source of truth about it. So this surface reads that row, and never a graph.
 *
 * ## Why the refusals are a PAYLOAD and not an error
 *
 * A well-formed request about a finding that does not exist, or one a human already resolved, is a
 * real question with a real answer, so it is a JSON payload with `isError` unset — the idiom
 * `accept_finding` established for a domain outcome. Only argument errors (`stackId` and `status`
 * missing or malformed, a non-string `findingId`) stay `errorResult`, because a call that named no
 * subject was never a question. The HTTP twin maps the payload's `reason` onto the status an HTTP
 * client expects, and the payload itself is the body, so the two transports cannot disagree about
 * the facts.
 *
 * ## Why the status vocabulary is enforced HERE
 *
 * `inputSchema` is advice, and a JSON body is `unknown` whatever TypeScript says: the closed union
 * in `core/lint/contradiction-store.ts` therefore only becomes real at the boundary that parses it,
 * and this is one of the two boundaries that do. `reported` is refused as a target on purpose: it
 * is the state BEFORE a verdict, so "resolve it back to reported" would be a reset dressed as a
 * decision.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { resolveStackAuthority } from "../core/stack-authority.js";
import { isProseFinding, refuteContradictionFinding } from "../core/lint/contradiction-refutation.js";
import {
  resolutionStatusOf,
  resolveContradictionFinding,
  RESOLUTION_STATUSES,
} from "../core/lint/contradiction-store.js";
import type {
  ContradictionResolutionStatus,
  StoredContradictionFinding,
} from "../core/lint/contradiction-store.js";
import { readRelationshipSourceDocumentIds } from "../core/lint/contradiction-verdict-store.js";
import type { Database } from "../db.js";
import type { BuiltRequest } from "./contradiction-block-shared.js";
import { runResolutionTool } from "./contradiction-block-shared.js";
import type { McpDependencies } from "./handlers.js";

/** The token a recorded verdict answers with. */
const RESOLVED = "resolved";

/** The refusal code for an id no row of the Stack carries. */
const FINDING_NOT_FOUND = "finding_not_found";

/** The refusal code for a row a human already resolved. */
const ALREADY_RESOLVED = "already_resolved";

/** The refusal code for a Stack id no row carries. */
const STACK_NOT_FOUND = "stack_not_found";

/** What every graph tool answers when the client names no `findingId`. */
const MISSING_FINDING_ID_ERROR = "Error: 'findingId' must be provided.";

/** What it answers for a `findingId` that is present and not a string. */
const FINDING_ID_TYPE_ERROR = "Error: 'findingId' must be a string.";

/**
 * The one answer shape, for both outcomes.
 *
 * Every key is present on every answer, so a client can read a refusal with the same code it reads
 * a resolution with. `status` and `resolvedAt` describe the ROW: on a refusal they carry what the
 * row holds now (`null` when there is no row), which is what makes "already resolved as X" checked
 * against the table instead of trusted from the request.
 *
 * NOT exported: this is the shape the two builders below serialise, and only they may name it.
 */
interface ResolutionPayload {
  /** `resolved` when a verdict was recorded, `refused` when nothing was written. */
  readonly outcome: "resolved" | "refused";
  /** The id the call carried, echoed so a caller can match the answer to its request. */
  readonly findingId: string;
  /** The row's status after this call, or `null` when no row carries the id. */
  readonly status: string | null;
  /** `resolved`, or one of the three refusal codes. */
  readonly reason: string;
  /** When the row was resolved, or `null` when nothing is recorded on it. */
  readonly resolvedAt: string | null;
  /** One sentence naming what happened, in the caller's own vocabulary. */
  readonly message: string;
  /** The finding's relationship sides currently retired, sorted; `[]` when there is no row. */
  readonly refutedRelationshipIds: readonly string[];
  /**
   * The source documents that backed the refuted claims, sorted and deduplicated; `[]` when none.
   *
   * KG findings answer the open attribution rows of the finding's own `refutedRelationshipIds`
   * (`[]` when there are none); prose findings answer `[prose.documentId]` when non-null and `[]`
   * otherwise. Every refusal builder carries `[]`. `[]` means none, never "not measured".
   */
  readonly refutedSourceDocumentIds: readonly string[];
}

/** What a well-formed call asks for: the values this surface reads, and nothing else. */
interface ResolutionRequest {
  readonly stackId: string;
  readonly findingId: string;
  readonly status: ContradictionResolutionStatus;
  /** Required non-blank when `status` is `refuted`; ignored for every other verdict. */
  readonly reason?: string | undefined;
  /** Required non-blank when `status` is `refuted`; ignored for every other verdict. */
  readonly actor?: string | undefined;
  /** Which relationship sides to retire; ignored for every verdict but `refuted`. */
  readonly refutedBy?: readonly string[] | undefined;
}

/** The payload for a Stack id nothing carries, carrying the resolver's own sentence. */
function stackAbsent(findingId: string, detail: string): ResolutionPayload {
  return {
    outcome: "refused",
    findingId,
    status: null,
    reason: STACK_NOT_FOUND,
    resolvedAt: null,
    message: detail,
    refutedRelationshipIds: [],
    refutedSourceDocumentIds: [],
  };
}

/** The payload for an id no row of the Stack carries. */
function findingAbsent(findingId: string): ResolutionPayload {
  return {
    outcome: "refused",
    findingId,
    status: null,
    reason: FINDING_NOT_FOUND,
    resolvedAt: null,
    message: `Finding '${findingId}' not found`,
    refutedRelationshipIds: [],
    refutedSourceDocumentIds: [],
  };
}

/** The payload for a row a human already resolved, naming the verdict that stands. */
function alreadyResolved(finding: StoredContradictionFinding): ResolutionPayload {
  return {
    outcome: "refused",
    findingId: finding.findingId,
    status: finding.status,
    reason: ALREADY_RESOLVED,
    resolvedAt: finding.resolvedAt,
    message: `Finding '${finding.findingId}' is already resolved as ${finding.status}`,
    refutedRelationshipIds: finding.refutedRelationshipIds ?? [],
    refutedSourceDocumentIds: [],
  };
}

/** The payload for a verdict this call recorded, with the refuted claims' source documents. */
function recorded(
  finding: StoredContradictionFinding,
  refutedSourceDocumentIds: readonly string[],
): ResolutionPayload {
  return {
    outcome: "resolved",
    findingId: finding.findingId,
    status: finding.status,
    reason: RESOLVED,
    resolvedAt: finding.resolvedAt,
    message: `Finding '${finding.findingId}' recorded as ${finding.status}`,
    refutedRelationshipIds: finding.refutedRelationshipIds ?? [],
    refutedSourceDocumentIds,
  };
}

/** The payload for a refutation the domain refused, carrying the row as it stands. */
function refusedRefutation(
  finding: StoredContradictionFinding,
  code: string,
  message: string,
): ResolutionPayload {
  return {
    outcome: "refused",
    findingId: finding.findingId,
    status: finding.status,
    reason: code,
    resolvedAt: finding.resolvedAt,
    message,
    refutedRelationshipIds: finding.refutedRelationshipIds ?? [],
    refutedSourceDocumentIds: [],
  };
}

/**
 * The source document ids a prose finding names: `[prose.documentId]` when non-null, else `[]`.
 *
 * The row's own `documentId` column is deliberately NOT read: `prose.documentId` is the cited source
 * the prose claim was judged against, which is the fact this answer carries.
 *
 * @param finding - The prose finding row the verdict recorded.
 * @returns The cited source document id when resolved, else `[]`.
 */
function proseSourceDocumentIds(finding: StoredContradictionFinding): readonly string[] {
  const documentId = finding.prose?.documentId;
  return typeof documentId === "string" ? [documentId] : [];
}

/**
 * The source documents a recorded verdict names.
 *
 * A prose finding uses `prose.documentId`; a KG finding uses the open attribution rows of its own
 * `refutedRelationshipIds`, never `affectedRelationshipIds`, so an unretired side contributes
 * nothing. A finding that refuted no side answers `[]` and issues no statement.
 *
 * @param tx - The caller's transaction, tenant already bound.
 * @param stackId - The Stack the answer belongs to.
 * @param finding - The finding row the verdict recorded.
 * @returns The source document ids, sorted in code units; `[]` when none.
 */
async function sourceDocumentIdsOf(
  tx: Database,
  stackId: string,
  finding: StoredContradictionFinding,
): Promise<readonly string[]> {
  if (isProseFinding(finding)) return proseSourceDocumentIds(finding);
  return await readRelationshipSourceDocumentIds(
    tx,
    stackId,
    finding.refutedRelationshipIds ?? [],
  );
}

/**
 * Resolve the Stack and record the verdict in ONE transaction, so the tenant binding outlives both.
 *
 * @param tx - The transaction the tenant is bound in and the row is written through.
 * @param request - The validated call.
 * @returns The answer, refusal or resolution, both carrying what the row now holds.
 */
async function resolveInTransaction(
  tx: Database,
  request: ResolutionRequest,
): Promise<ResolutionPayload> {
  const resolved = await resolveStackAuthority(tx, { stackId: request.stackId });
  if (!resolved.ok) return stackAbsent(request.findingId, resolved.error.body.detail);
  if (request.status === "refuted") return await refuteInTransaction(tx, request);

  const outcome = await resolveContradictionFinding(
    tx,
    request.stackId,
    request.findingId,
    request.status,
  );
  switch (outcome.kind) {
    case "resolved":
      return recorded(
        outcome.finding,
        await sourceDocumentIdsOf(tx, request.stackId, outcome.finding),
      );
    case "already_resolved":
      return alreadyResolved(outcome.finding);
    case "absent":
      return findingAbsent(request.findingId);
  }
}

/**
 * Run the `refuted` act in the caller's transaction and map its outcome onto the payload.
 *
 * @param tx - The transaction the act runs in.
 * @param request - The validated refutation call.
 * @returns The recorded/refused payload carrying the row as the act left it.
 */
async function refuteInTransaction(
  tx: Database,
  request: ResolutionRequest,
): Promise<ResolutionPayload> {
  const outcome = await refuteContradictionFinding(tx, request.stackId, {
    findingId: request.findingId,
    reason: request.reason ?? "",
    actor: request.actor ?? "",
    refutedBy: request.refutedBy,
  });
  switch (outcome.kind) {
    case "refuted":
      return recorded(
        outcome.finding,
        await sourceDocumentIdsOf(tx, request.stackId, outcome.finding),
      );
    case "already_resolved":
      return alreadyResolved(outcome.finding);
    case "absent":
      return findingAbsent(request.findingId);
    case "refused":
      return refusedRefutation(outcome.finding, outcome.code, outcome.message);
  }
}

/**
 * The `status` argument, narrowed onto the closed vocabulary, or the argument refusal to answer with.
 *
 * The refusal names every member, so a caller learns the vocabulary from the answer instead of from
 * documentation that can drift from the union. `reported` is absent from that list for the reason
 * the module comment gives.
 *
 * @param args - The tool arguments.
 * @returns The verdict, or the refusal text.
 */
function checkedStatus(
  args: Record<string, unknown>,
): { readonly refusal: string } | { readonly status: ContradictionResolutionStatus } {
  const status = resolutionStatusOf(args["status"]);
  return status === undefined
    ? { refusal: `Error: 'status' must be one of ${RESOLUTION_STATUSES.join(", ")}.` }
    : { status };
}

/**
 * The `findingId` argument, or the refusal to answer with.
 *
 * @param args - The tool arguments.
 * @returns The validated id, or the refusal text.
 */
function checkedFindingId(
  args: Record<string, unknown>,
): { readonly refusal: string } | { readonly findingId: string } {
  if (!("findingId" in args)) return { refusal: MISSING_FINDING_ID_ERROR };
  const value = args["findingId"];
  return typeof value === "string" ? { findingId: value } : { refusal: FINDING_ID_TYPE_ERROR };
}

/**
 * The validated call, or the argument refusal to answer with.
 *
 * Runs AFTER the Stack authority check the runner owns, in the order this tool has always answered
 * its refusals in: the status, then the finding id, then — for `refuted` only — the required ground
 * and the optional `refutedBy`. The other six verdicts keep accepting a body without them.
 *
 * @param args - The tool arguments.
 * @param stackId - The resolved Stack id.
 * @returns The request, or the refusal text.
 */
function resolutionRequest(
  args: Record<string, unknown>,
  stackId: string,
): BuiltRequest<ResolutionRequest> {
  const status = checkedStatus(args);
  if ("refusal" in status) return status;
  const findingId = checkedFindingId(args);
  if ("refusal" in findingId) return findingId;
  if (status.status !== "refuted") {
    return { request: { stackId, findingId: findingId.findingId, status: status.status } };
  }
  const reason = checkedText(args, "reason");
  if ("refusal" in reason) return reason;
  const actor = checkedText(args, "actor");
  if ("refusal" in actor) return actor;
  const refutedBy = checkedRefutedBy(args);
  if ("refusal" in refutedBy) return refutedBy;
  return {
    request: {
      stackId,
      findingId: findingId.findingId,
      status: status.status,
      reason: reason.value,
      actor: actor.value,
      refutedBy: refutedBy.refutedBy,
    },
  };
}

/**
 * One required non-blank text argument, or the refusal to answer with.
 *
 * @param args - The tool arguments.
 * @param field - The argument name.
 * @returns The value, or the refusal text.
 */
function checkedText(
  args: Record<string, unknown>,
  field: "reason" | "actor",
): { readonly value: string } | { readonly refusal: string } {
  if (!Object.hasOwn(args, field)) return { refusal: `Error: '${field}' must be provided.` };
  const value = args[field];
  if (typeof value !== "string") return { refusal: `Error: '${field}' must be a string.` };
  return value.trim() === ""
    ? { refusal: `Error: '${field}' must not be blank.` }
    : { value };
}

/**
 * The optional `refutedBy` argument, or the refusal to answer with.
 *
 * @param args - The tool arguments.
 * @returns The ids as sent (absent stays absent), or the refusal text.
 */
function checkedRefutedBy(
  args: Record<string, unknown>,
): { readonly refutedBy: readonly string[] | undefined } | { readonly refusal: string } {
  if (!Object.hasOwn(args, "refutedBy")) return { refutedBy: undefined };
  const value = args["refutedBy"];
  if (!Array.isArray(value)) return { refusal: "Error: 'refutedBy' must be an array." };
  if (!value.every((entry) => typeof entry === "string")) {
    return { refusal: "Error: 'refutedBy' must contain only strings." };
  }
  return { refutedBy: value as readonly string[] };
}

/**
 * Record one human verdict about one stored contradiction finding.
 *
 * @param args - The tool arguments: `stackId`, `findingId`, `status` and, for `refuted`, `reason`,
 *   `actor` and the optional `refutedBy`.
 * @param dependencies - Where the write goes through; the package's pool when none is injected.
 * @returns The answer as one JSON text block, or an argument refusal marked `isError`.
 */
export async function resolveContradiction(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  return runResolutionTool(
    args,
    dependencies,
    (stackId) => resolutionRequest(args, stackId),
    resolveInTransaction,
  );
}
