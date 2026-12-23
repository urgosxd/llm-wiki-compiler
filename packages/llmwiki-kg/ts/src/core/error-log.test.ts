/**
 * @file packages/llmwiki-kg/ts/src/core/error-log.test.ts
 * @description The S3 contract: an uncontrolled 5xx answered by the KG terminal error
 * middleware leaves ONE sanitised, bounded JSON line on stderr, and nothing else.
 *
 * WHY THIS FILE EXISTS. The client sees an opaque `500 text/plain Internal Server
 * Error`, so the log line is the ONLY record an operator has of what failed. That
 * makes the line a disclosure surface as much as a diagnostic one: it is built out of
 * an error another layer threw, whose message can quote the gateway's refusal, the
 * configured key, or a credential-bearing URL. Every free-text field therefore passes
 * the repository's single scrubber and is bounded, the route path loses its query
 * string, and neither the request body nor a header is ever read.
 *
 * NO DATABASE, NO HTTP. The sink is injected or spied; `handleError` is driven with a
 * minimal fake request and response recorder.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";

import { handleError } from "../server.js";
import {
  BUDGET_EXHAUSTED_DETAIL,
  BUDGET_EXHAUSTED_STATUS,
  LlmBudgetExhaustedError,
  LlmError,
} from "./llm/errors.js";
import {
  MAX_LOG_MESSAGE_LENGTH,
  MAX_LOG_STACK_LENGTH,
  formatErrorLogLine,
  writeErrorLogLine,
} from "./error-log.js";
import type { ErrorLogInput } from "./error-log.js";

/** A value that cannot appear in a line unless the secret leaked from the environment. */
const PLANTED_SECRET = "planted-env-secret";

/** The environment a case plants the secret in; the formatter never reads `process.env`. */
const PLANTED_ENV: Readonly<Record<string, string | undefined>> = {
  GATEWAY_API_KEY: PLANTED_SECRET,
};

/** The minimal input every formatter case starts from. */
function baseInput(overrides: Partial<ErrorLogInput> = {}): ErrorLogInput {
  return {
    method: "PUT",
    path: "/stacks/s/documents/d",
    status: 500,
    error: new TypeError("boom"),
    env: {},
    ...overrides,
  };
}

/** One line parsed as a JSON object; a non-JSON line throws out of the case. */
function parsed(line: string): Record<string, unknown> {
  return JSON.parse(line) as Record<string, unknown>;
}

/** What the recorder observed on a fake Express response. */
interface ResponseState {
  status: number;
  kind: string;
  body: unknown;
}

/** A minimal Express response recorder, enough for the terminal middleware's calls. */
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

/** A fake request carrying a body, so a body leak would be observable. */
function fakeRequest(method: string, path: string, body: unknown): Request {
  return { method, path, body } as unknown as Request;
}

/** The pass-through `next` the middleware never calls; wired so a call would be visible. */
const NO_NEXT = (() => undefined) as NextFunction;

/** Every line a spied `stderr.write` saw, in call order. */
function stderrLines(calls: readonly unknown[][]): string[] {
  return calls.map((call) => String(call[0]));
}

/** Runs the real terminal middleware against a fake request and reports what it did. */
function driveMiddleware(
  error: unknown,
  body: unknown = undefined,
): { state: ResponseState; lines: string[] } {
  const spy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const { res, state } = responseRecorder();
  const req = fakeRequest("PUT", "/stacks/s/documents/d", body);
  handleError(error, req, res, NO_NEXT);
  return { state, lines: stderrLines(spy.mock.calls) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("formatErrorLogLine: the field contract", () => {
  it("emits ONE JSON line carrying the seven fields in their fixed order", () => {
    const line = formatErrorLogLine(baseInput({ error: new TypeError("boom") }));
    expect(line).not.toContain("\n");
    const record = parsed(line);
    expect(Object.keys(record)).toEqual([
      "event",
      "method",
      "path",
      "status",
      "errorName",
      "message",
      "stack",
    ]);
    expect(record["event"]).toBe("http_error");
    expect(record["method"]).toBe("PUT");
    expect(record["path"]).toBe("/stacks/s/documents/d");
    expect(record["status"]).toBe(500);
    expect(record["errorName"]).toBe("TypeError");
    expect(record["message"]).toBe("boom");
    expect(typeof record["stack"]).toBe("string");
  });

  it("keeps a multi-line message on a single line", () => {
    const line = formatErrorLogLine(baseInput({ error: new Error("first\nsecond") }));
    expect(line).not.toContain("\n");
    expect(parsed(line)["message"]).toContain("second");
  });
});

describe("formatErrorLogLine: sanitisation and bounds", () => {
  it("scrubs a planted environment secret and a vendor token out of the message", () => {
    const error = new Error(
      `gateway refused ${PLANTED_SECRET} with sk-live-abc123def456 and GATEWAY_API_KEY=${PLANTED_SECRET}`,
    );
    const line = formatErrorLogLine(baseInput({ error, env: PLANTED_ENV }));
    expect(line).not.toContain(PLANTED_SECRET);
    expect(line).not.toContain("sk-live-abc123def456");
    expect(parsed(line)["message"]).toContain("[REDACTED]");
  });

  it("bounds message and stack by the exported constants with a trailing ellipsis", () => {
    const error = new Error("x".repeat(5000));
    error.stack = "y".repeat(5000);
    const record = parsed(formatErrorLogLine(baseInput({ error })));
    expect(record["message"]).toBe(`${"x".repeat(MAX_LOG_MESSAGE_LENGTH)}…`);
    expect(record["stack"]).toBe(`${"y".repeat(MAX_LOG_STACK_LENGTH)}…`);
  });
});

describe("formatErrorLogLine: path and error shape", () => {
  it("strips the query string from the path and never carries its value", () => {
    const line = formatErrorLogLine(
      baseInput({ path: "/stacks/s/documents/d?token=abc123" }),
    );
    expect(parsed(line)["path"]).toBe("/stacks/s/documents/d");
    expect(line).not.toContain("abc123");
  });

  it("takes errorName from the constructor and reports a null stack for a non-Error", () => {
    const provider = parsed(
      formatErrorLogLine(baseInput({ error: new LlmError("down", "https://gw/v1") })),
    );
    expect(provider["errorName"]).toBe("LlmError");
    expect(typeof provider["stack"]).toBe("string");
    const thrown = parsed(formatErrorLogLine(baseInput({ error: "plain string thrown" })));
    expect(thrown["errorName"]).toBe("NonError:string");
    expect(thrown["stack"]).toBeNull();
  });
});

describe("writeErrorLogLine", () => {
  it("writes one newline-terminated line through an injected sink", () => {
    const lines: string[] = [];
    writeErrorLogLine(baseInput(), (text) => lines.push(text));
    expect(lines.length).toBe(1);
    expect(lines[0]?.endsWith("\n")).toBe(true);
    expect(parsed(lines[0] ?? "")["event"]).toBe("http_error");
  });

  it("never throws when the sink throws", () => {
    const throwingSink = (): void => {
      throw new Error("sink down");
    };
    expect(() => writeErrorLogLine(baseInput(), throwingSink)).not.toThrow();
  });

  it("still emits one valid JSON line for a non-Error thrown value", () => {
    const lines: string[] = [];
    writeErrorLogLine(baseInput({ error: "plain string thrown" }), (text) => lines.push(text));
    expect(lines.length).toBe(1);
    const record = parsed(lines[0] ?? "");
    expect(record["message"]).toBe("plain string thrown");
    expect(record["stack"]).toBeNull();
  });
});

describe("handleError terminal middleware", () => {
  it("answers a generic error with 500 and logs one line without the request body", () => {
    const { state, lines } = driveMiddleware(new Error("storage fault"), {
      marker: "body-marker-xyz",
    });
    expect(state).toMatchObject({
      status: 500,
      kind: "send:text/plain",
      body: "Internal Server Error",
    });
    expect(lines.length).toBe(1);
    expect(lines[0]).not.toContain("body-marker-xyz");
    expect(parsed(lines[0] ?? "")["errorName"]).toBe("Error");
  });

  it("answers the budget error with 502 and logs one line", () => {
    const { state, lines } = driveMiddleware(new LlmBudgetExhaustedError("https://gw/v1", 1024));
    expect(state).toMatchObject({
      status: BUDGET_EXHAUSTED_STATUS,
      kind: "json",
      body: { detail: BUDGET_EXHAUSTED_DETAIL },
    });
    expect(lines.length).toBe(1);
    expect(parsed(lines[0] ?? "")).toMatchObject({
      status: BUDGET_EXHAUSTED_STATUS,
      errorName: "LlmBudgetExhaustedError",
    });
  });

  it("does not log the sub-500 branch: a provider 401 keeps its JSON refusal", () => {
    const { state, lines } = driveMiddleware(new LlmError("provider said no", "https://gw/v1", 401));
    expect(state).toMatchObject({ status: 401, kind: "json", body: { detail: "provider said no" } });
    expect(lines.length).toBe(0);
  });
});
