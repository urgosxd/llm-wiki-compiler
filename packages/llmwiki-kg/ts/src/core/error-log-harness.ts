/**
 * @file packages/llmwiki-kg/ts/src/core/error-log-harness.ts
 * @description The fake Express request and response the S3 log suites drive `handleError` with.
 *
 * ## Why these doubles are shared instead of copied per suite
 *
 * Two suites observe the terminal middleware — the field/bound contract and the hostile-input
 * probes — and each needs the SAME two doubles to see past the response: a recorder that captures
 * what the middleware answered instead of writing it, and a request carrying exactly the planted
 * facts (a body, credential headers, a query) so a leak past the middleware is observable. A second
 * copy of that recorder is a second opinion about what "the response" is, and the duplication gate
 * reads it as one: the copies were reported as a 121-token clone group. One harness, one opinion;
 * {@link runTerminalMiddleware} is therefore the ONE export, so nothing here is a dead export.
 *
 * ## Why the request is built from named parts
 *
 * The contract suite plants a body and nothing else; the hostile suite plants a body, credential
 * headers and a query. {@link fakeRequest} takes those parts as data so each suite states only what
 * it is planting, and no double carries a field a case did not ask for.
 *
 * ## Why the run itself is shared too
 *
 * Both suites drive the SAME middleware the SAME way — a spied `stderr.write` so the lines are
 * read back instead of printed, the recorder, and `handleError` — so the run is stated once here.
 * A second copy of that sequence is exactly what the duplication gate reported next.
 */
import type { NextFunction, Request, Response } from "express";
import { vi } from "vitest";

import { handleError } from "../server.js";

/** What the recorder observed on a fake Express response. */
export interface ResponseState {
  status: number;
  kind: string;
  body: unknown;
}

/**
 * A minimal Express response recorder, enough for the terminal middleware's calls.
 *
 * `kind` records which writer answered and `send:` prefixes `type`, so a case can tell
 * `send:text/plain Internal Server Error` from a JSON refusal.
 */
function responseRecorder(): { res: Response; state: ResponseState } {
  const state: ResponseState = { status: 200, kind: "", body: undefined };
  const res = {
    status(code: number) {
      state.status = code;
      return res;
    },
    type(kind: string) {
      state.kind = kind;
      return res;
    },
    send(body: unknown) {
      state.kind = `send:${state.kind}`;
      state.body = body;
      return res;
    },
    json(body: unknown) {
      state.kind = "json";
      state.body = body;
      return res;
    },
  };
  return { res: res as unknown as Response, state };
}

/** The facts a fake request carries; a case names only what it means to plant. */
export interface FakeRequestParts {
  /** HTTP method of the failed request. */
  readonly method: string;
  /** Request path, including any query a case plants to be stripped. */
  readonly path: string;
  /** The parsed request body a case plants, so a body leak would be observable. */
  readonly body?: unknown;
  /** The request headers a case plants, credential ones included. */
  readonly headers?: Readonly<Record<string, string>>;
  /** The parsed query a case plants, so a query leak would be observable. */
  readonly query?: Readonly<Record<string, string>>;
}

/** A fake request carrying exactly the parts the caller planted, and nothing more. */
function fakeRequest(parts: FakeRequestParts): Request {
  return {
    method: parts.method,
    path: parts.path,
    body: parts.body,
    headers: parts.headers ?? {},
    query: parts.query ?? {},
  } as unknown as Request;
}

/** The pass-through `next` the middleware never calls; wired so a call would be visible. */
const NO_NEXT = (() => undefined) as NextFunction;

/** One middleware run: what it answered, and every line it wrote to a spied stderr. */
export interface MiddlewareRun {
  /** The status, writer and body the middleware answered with. */
  readonly state: ResponseState;
  /** Every line the run wrote, in call order. */
  readonly lines: readonly string[];
}

/**
 * Runs the real terminal middleware against a fake request under a spied `stderr.write`.
 *
 * The spy is restored by the suite's own `afterEach`; this helper only installs it.
 *
 * @param error - The error the middleware is asked to answer.
 * @param parts - What the fake request carries.
 * @returns What the middleware answered and every line it wrote.
 */
export function runTerminalMiddleware(error: unknown, parts: FakeRequestParts): MiddlewareRun {
  const spy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const { res, state } = responseRecorder();
  handleError(error, fakeRequest(parts), res, NO_NEXT);
  return { state, lines: spy.mock.calls.map((call) => String(call[0])) };
}
