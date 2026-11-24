/**
 * @file packages/wiki/src/mcp/resolution-tools.ts
 * @description S1-S4: the two MCP tools that let a human answer a blocked ingest, plus the refusal
 * a BLOCKED ingest answers with instead of an SDK-stringified error.
 *
 * ## Why the decision surfaces live here and the decision itself does not
 *
 * Justifying commits the held artifact and rejecting names what must change; both are
 * `services/resolution/resolution-actions.ts`, and neither is re-stated here. This module is the
 * transport: it parses the tool arguments, runs the action, and renders its outcome or its typed
 * refusal. A second implementation on the MCP side would be free to commit before validating, or to
 * record an acceptance the API path never records.
 *
 * ## Why a refusal is a RESULT and not a thrown error
 *
 * An MCP tool that throws is reported by the SDK as an error whose text is the exception's
 * `toString()`. For a blocked ingest that is exactly the wrong shape: the refusal carries the TOKEN
 * the caller needs to continue, and a stringified exception buries it in prose no client can parse.
 * So a refusal — `ingest_blocked_by_threat` or `resolution_refused` — is returned as an
 * `isError: true` result that ALSO carries `structuredContent`, which keeps the existing refusal
 * idiom (an error result a client can show) while making the reason and the token machine-readable.
 *
 * ## Why `withRequestEnv` wraps every call
 *
 * The Stack is the caller's argument and nothing else (see `tenant-db.ts`). Answering a call that
 * named a Stack this deployment cannot serve with "nothing pending" would be a confident wrong
 * answer, and the justify it wraps commits into the Stack the RECORD names — so the environment
 * that call runs under is the one the caller named, not whichever Stack this process serves.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { IngestBlockedByThreat } from "../dimensions/coordinator.js";
import type { ReviewHoldPending } from "../dimensions/review-hold.js";
import {
  ResolutionRefusedError,
  justifyPendingResolution,
  listPendingResolutionsForStack,
  rejectPendingResolution,
} from "../services/resolution/resolution-actions.js";
import type { JustifyOutcome, RejectOutcome } from "../services/resolution/resolution-actions.js";
import { jsonResult } from "./result.js";
import { STACK_ARG_REQUIRED_NOTE, STACK_ID_SCHEMA } from "./stack-arg.js";
import { isRefusal, refusalResult, withRequestEnv } from "./tenant-db.js";

/**
 * An MCP error result that also carries structure.
 *
 * The inline object literal — not a named interface — is the shape the SDK's `CallToolResult`
 * accepts, exactly as {@link jsonResult} explains for the success case.
 */
function structuredRefusal(payload: unknown, text: string): {
  content: Array<{ type: "text"; text: string }>;
  structuredContent: { result: unknown };
  isError: true;
} {
  return {
    content: [{ type: "text" as const, text }],
    structuredContent: { result: payload },
    isError: true,
  };
}

/**
 * What a BLOCKED ingest answers over MCP: the token, the keys and the per-finding change (S1, S4).
 *
 * `pending` is `null` when the run was refused with no hold configured: the block is real even then,
 * and a client that read a missing field as "approved" would publish nothing while believing it had.
 *
 * @param error - The refusal the ingest raised.
 * @returns A structured refusal naming the token the decision surface accepts.
 */
export function ingestBlockedRefusal(error: IngestBlockedByThreat): {
  content: Array<{ type: "text"; text: string }>;
  structuredContent: { result: unknown };
  isError: true;
} {
  // @cite-anchor: ingest-blocked-refusal
  const pending: ReviewHoldPending | null = error.pending ?? null;
  const payload = { code: "ingest_blocked_by_threat", message: error.message, pending };
  const text = pending === null
    ? `${error.message}. Nothing was held for this block, so correct the document and ingest it again.`
    : `${error.message}. Nothing was published. Call list_pending_resolutions to read it, or ` +
      `resolve_pending_resolution with token '${pending.token}' to justify or reject it.`;
  return structuredRefusal(payload, text);
}

/**
 * What a refused decision answers: the reason, by name, so a caller can branch on it.
 *
 * @param error - The typed refusal the action raised.
 * @returns A structured refusal naming the reason.
 */
function resolutionRefused(error: ResolutionRefusedError): {
  content: Array<{ type: "text"; text: string }>;
  structuredContent: { result: unknown };
  isError: true;
} {
  // @cite-anchor: resolution-refused
  const payload = { code: "resolution_refused", reason: error.reason, message: error.message };
  return structuredRefusal(payload, `resolution refused (${error.reason}): ${error.message}`);
}

/** The decision one call asks for, once the arguments have been read. */
interface DecisionRequest {
  /** The token the blocked ingest returned. */
  readonly token: string;
  /** Which decision: `justify` publishes the held artifact, `reject` publishes nothing. */
  readonly action: "justify" | "reject";
  /** Why the human took it; required, and required to say something (S2, S3). */
  readonly motive: string;
}

/** What taking one decision produces, whichever it was. */
type DecisionOutcome = JustifyOutcome | RejectOutcome;

/**
 * Run the action the request names.
 *
 * @param root - Project root the pending records live under.
 * @param request - The token, the action and the motive.
 * @param env - The environment of the Stack the caller named.
 * @returns The outcome the action produced.
 */
async function runDecision(
  root: string,
  request: DecisionRequest,
  env: NodeJS.ProcessEnv,
): Promise<DecisionOutcome> {
  if (request.action === "justify") {
    return justifyPendingResolution(root, { token: request.token, motive: request.motive, env });
  }
  return rejectPendingResolution(root, { token: request.token, motive: request.motive });
}

/**
 * Answer one decision, translating a refusal into a result instead of a transport error.
 *
 * @param root - Project root the pending records live under.
 * @param stackId - The Stack the caller named.
 * @param request - The token, the action and the motive.
 * @returns The outcome, the Stack refusal, or the typed resolution refusal.
 */
async function decide(root: string, stackId: string, request: DecisionRequest) {
  try {
    const outcome = await withRequestEnv<DecisionOutcome>(stackId, (env) =>
      runDecision(root, request, env),
    );
    if (isRefusal(outcome)) return refusalResult(outcome);
    // The action names itself on the wire so a client reads one shape for both decisions.
    const named = request.action === "justify" ? "justified" : "rejected";
    return jsonResult({ outcome: named, ...outcome });
  } catch (error) {
    if (error instanceof ResolutionRefusedError) return resolutionRefused(error);
    throw error;
  }
}

/** Register the pending-resolution listing tool. */
function registerListTool(server: McpServer, root: string): void {
  // @cite-anchor: register-list-tool
  server.registerTool(
    "list_pending_resolutions",
    {
      title: "List Pending Resolutions",
      description:
        "List the blocked ingests of one Stack that are still waiting on a human decision. " +
        "Each entry names the token, when it stops being answerable, the resolution keys the " +
        "decision is recorded under, and — per finding — what is wrong and what the document " +
        "must change. The held artifact is deliberately not included: " +
        "`resolve_pending_resolution` is what publishes it. " +
        STACK_ARG_REQUIRED_NOTE,
      inputSchema: { stackId: STACK_ID_SCHEMA },
    },
    async ({ stackId }) => {
      const listed = await withRequestEnv(stackId, async () => ({
        pending: await listPendingResolutionsForStack(root, stackId),
      }));
      if (isRefusal(listed)) return refusalResult(listed);
      return jsonResult(listed);
    },
  );
}

/** Register the tool that takes one decision. */
function registerDecisionTool(server: McpServer, root: string): void {
  // @cite-anchor: register-decision-tool
  server.registerTool(
    "resolve_pending_resolution",
    {
      title: "Resolve Pending Resolution",
      description:
        "Answer one blocked ingest. `action: \"justify\"` publishes the artifact that was held " +
        "when the ingest was blocked, exactly as the human saw it, and records the acceptance " +
        "with the motive; the same token is answered exactly once. `action: \"reject\"` publishes " +
        "nothing, records nothing, and returns — per finding — what that document must change to " +
        "pass, plus the step that follows. A refused decision is returned as a result naming its " +
        "reason, never as a transport error. " +
        STACK_ARG_REQUIRED_NOTE,
      inputSchema: {
        stackId: STACK_ID_SCHEMA,
        token: z.string().describe("The token the blocked ingest returned."),
        action: z
          .enum(["justify", "reject"])
          .describe("justify publishes the held artifact; reject publishes nothing and names the change."),
        motive: z
          .string()
          .describe("Why the human took this decision. Required, and a blank motive is refused."),
      },
    },
    async ({ stackId, token, action, motive }) => decide(root, stackId, { token, action, motive }),
  );
}

/**
 * Register the pending-resolution tools on the given MCP server instance.
 *
 * @param server - The server the wiki tools are being registered on.
 * @param root - Project root the pending records live under.
 */
export function registerResolutionTools(server: McpServer, root: string): void {
  registerListTool(server, root);
  registerDecisionTool(server, root);
}
