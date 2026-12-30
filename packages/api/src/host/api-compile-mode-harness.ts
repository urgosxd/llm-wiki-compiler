/**
 * @file packages/api/src/host/api-compile-mode-harness.ts
 * @description Shared constants and dispatcher seam for the POST /api/compile `mode`
 * test files: the pinned refusal envelopes and one way to drive the route through its
 * dispatcher without a listener.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleApiRequest } from "./api.js";

/** A valid Stack id; file mode accepts the shape without looking a row up. */
export const MODE_STACK_ID = "11111111-1111-4111-8111-111111111111";

/** The exact 400 envelope an invalid `mode` answers with. */
export const MODE_REFUSAL = {
  error: {
    code: "invalid_request",
    message:
      "`mode` must be one of changed, all; any other value names no compile mode, so nothing was compiled.",
  },
};

/** The exact 400 envelope a malformed `stackId` answers with. */
export const BAD_STACK_REFUSAL = {
  error: {
    code: "invalid_request",
    message:
      "'not-a-stack' is not a Stack id. Stack ids are UUIDs — call list_stacks to see the ones this endpoint can reach.",
  },
};

/** The exact 409 envelope a configured database answers an unnamed Stack with. */
export const STACK_UNNAMED_REFUSAL = {
  error: {
    code: "stack_unnamed",
    message: "This request named no Stack, and a database is configured: name one with ?stackId=.",
  },
};

/** What one dispatcher call answered: status, decoded body, and whether the route owned it. */
interface CompileModeAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly handled: boolean;
}

/**
 * Drive one body-less `POST /api/compile` through the dispatcher and decode its answer.
 *
 * @param root - Project root the route would mutate.
 * @param url - Request URL including the query string.
 * @returns The status written, the decoded body, and whether this mount handled the request.
 */
export async function postCompileMode(root: string, url: string): Promise<CompileModeAnswer> {
  let payload = "";
  const res = {
    statusCode: 0,
    setHeader: () => res,
    end: (chunk?: unknown) => {
      if (typeof chunk === "string") payload += chunk;
    },
  };
  const request = { url, method: "POST" } as unknown as IncomingMessage;
  const handled = await handleApiRequest(root, request, res as unknown as ServerResponse);
  return { status: res.statusCode, body: JSON.parse(payload) as Record<string, unknown>, handled };
}
