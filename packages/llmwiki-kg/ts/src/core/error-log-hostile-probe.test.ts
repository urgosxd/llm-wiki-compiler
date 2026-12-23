/**
 * @file packages/llmwiki-kg/ts/src/core/error-log-hostile-probe.test.ts
 * @description S3 hostile-input probes: nothing sensitisable reaches the line.
 *
 * Written by the independent verifier as durable proof that the log line survives
 * adversarial inputs: credentials quoted in header positions, env secrets and URL
 * userinfo in message AND stack, a million-character message, a cause chain and own
 * enumerable properties, non-Error thrown values, a credential-bearing path, a
 * pathological `toString`, a throwing sink, and the real middleware driven with a
 * request that carries a body, credential headers and a query string.
 *
 * Adapted to the module's real signatures only: `ErrorLogInput` is passed as an
 * object rather than through `as never`, the response recorder is typed, and the
 * `describe` blocks were split so every function stays under the repository's
 * 40-line limit. No assertion was weakened.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";

import { handleError } from "../server.js";
import { formatErrorLogLine, writeErrorLogLine } from "./error-log.js";
import type { ErrorLogInput } from "./error-log.js";

/** The planted environment secret; a line containing it is a disclosure. */
const SECRET = "planted-env-secret-9f2";

/** The environment every hostile case reads its secrets from. */
const ENV: Readonly<Record<string, string | undefined>> = {
  GATEWAY_API_KEY: SECRET,
  GATEWAY_EMBEDDINGS_API_KEY: "emb-secret-4a7",
};

/** The minimal input a hostile case perturbs. */
function base(overrides: Partial<ErrorLogInput> = {}): ErrorLogInput {
  return {
    method: "PUT",
    path: "/stacks/s/documents/d",
    status: 500,
    error: new Error("boom"),
    env: ENV,
    ...overrides,
  };
}

/** What the recorder observed on a fake Express response. */
interface ResponseState {
  status: number;
  kind: string;
  body: unknown;
}

/** A minimal Express response recorder, as the terminal middleware drives one. */
function rec(): { res: Response; state: ResponseState } {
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

/** The pass-through `next` the middleware never calls. */
const NO_NEXT = (() => undefined) as NextFunction;

/** Drives the real middleware with a request carrying a body, headers and a query. */
function drive(err: unknown, path: string): { state: ResponseState; lines: string[] } {
  const spy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const { res, state } = rec();
  const req = {
    method: "PUT",
    path,
    body: { marker: "body-marker-xyz" },
    headers: { authorization: "Bearer reqHeaderTok555", "x-api-key": "reqApiKey666" },
    query: { token: "queryTok777" },
  } as unknown as Request;
  handleError(err, req, res, NO_NEXT);
  return { state, lines: spy.mock.calls.map((call) => String(call[0])) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("S3: hostile inputs never reach the log line", () => {
  it("redacts header strings quoted in the error message", () => {
    const e = new Error(
      "upstream said authorization: Bearer tok_LIVE_999 and x-api-key: KEYVAL888 and api_key=QQQ777",
    );
    const line = formatErrorLogLine(base({ error: e }));
    for (const bad of ["tok_LIVE_999", "KEYVAL888", "QQQ777"]) expect(line).not.toContain(bad);
  });

  it("redacts env secrets, userinfo and credential query params in message and stack", () => {
    const e = new Error(
      `key ${SECRET} url https://user:pw999@gw.example/v1?api_key=qup444 and postgres://u:pw888@db/x`,
    );
    e.stack = `Error: boom https://user:pw999@gw/v1?token=tok333 ${SECRET}`;
    const line = formatErrorLogLine(base({ error: e }));
    for (const bad of [SECRET, "emb-secret-4a7", "pw999", "qup444", "pw888", "tok333"]) {
      expect(line).not.toContain(bad);
    }
  });

  it("bounds an enormous message on one line", () => {
    const line = formatErrorLogLine(base({ error: new Error("A".repeat(1_000_000) + "\nsecond") }));
    expect(line).not.toContain("\n");
    const m = JSON.parse(line).message as string;
    expect(m.length).toBe(201);
    expect(m.endsWith("…")).toBe(true);
  });

  it("scrubs a thrown non-Error string and reports a null stack", () => {
    const r = JSON.parse(
      formatErrorLogLine(base({ error: `raw ${SECRET} token=bareSecret sk-proj-UNKNOWN999` })),
    );
    for (const bad of [SECRET, "bareSecret", "UNKNOWN999"]) {
      expect(JSON.stringify(r)).not.toContain(bad);
    }
    expect(r.errorName).toBe("NonError:string");
    expect(r.stack).toBeNull();
  });
});

describe("S3: no cause chain and no own enumerable properties", () => {
  it("does not surface a cause chain or custom own enumerable properties", () => {
    const inner = new Error(`inner ${SECRET} sk-live-abc123def456`);
    const outer = new Error("outer failed", { cause: inner });
    const e = new Error("plain") as Error & Record<string, unknown>;
    e["token"] = "sk-live-zzz999yyy888";
    e["authorization"] = "Bearer hidden999";
    e["body"] = "body-marker-777";
    for (const err of [outer, e]) {
      const line = formatErrorLogLine(base({ error: err }));
      for (const bad of [
        SECRET,
        "sk-live-abc123def456",
        "sk-live-zzz999yyy888",
        "hidden999",
        "body-marker-777",
      ]) {
        expect(line).not.toContain(bad);
      }
    }
  });
});

describe("S3: a credential-bearing path is scrubbed and query-free", () => {
  it("redacts a credential-bearing URL in the path and strips its query", () => {
    const r = JSON.parse(
      formatErrorLogLine(
        base({ path: "/stacks/s/documents/https://user:pathpw555@gw/v1?token=qsecret123" }),
      ),
    );
    expect(r.path).toBe("/stacks/s/documents/https://[REDACTED]@gw/v1");
    const r2 = JSON.parse(formatErrorLogLine(base({ path: "/documents/sk-live-path999888" })));
    expect(r2.path).toBe("/documents/[REDACTED]");
  });
});

describe("S3: pathological values and sinks", () => {
  it("never throws for a pathological thrown value or a throwing sink", () => {
    const evil = {
      toString() {
        throw new Error("nope");
      },
      get message(): string {
        throw new Error("nope");
      },
    };
    const lines: string[] = [];
    expect(() => writeErrorLogLine(base({ error: evil }), (t) => lines.push(t))).not.toThrow();
    expect(lines.length).toBe(0);
    expect(() =>
      writeErrorLogLine(base(), () => {
        throw new Error("sink");
      }),
    ).not.toThrow();
  });
});

describe("S3: middleware wiring never logs request body, headers or query", () => {
  it("logs a 5xx without body, header or query values, response unchanged", () => {
    const { state, lines } = drive(
      new Error("storage fault"),
      "/stacks/s/documents/d?token=queryTok777",
    );
    expect(state).toMatchObject({
      status: 500,
      kind: "send:text/plain",
      body: "Internal Server Error",
    });
    expect(lines.length).toBe(1);
    for (const bad of ["body-marker-xyz", "reqHeaderTok555", "reqApiKey666", "queryTok777"]) {
      expect(lines[0]).not.toContain(bad);
    }
    expect(JSON.parse(lines[0] as string).path).toBe("/stacks/s/documents/d");
  });

  it("logs only status >= 500 responses", () => {
    expect(drive(Object.assign(new Error("bad req"), { status: 400 }), "/p").lines.length).toBe(0);
    expect(drive(Object.assign(new Error("teapot"), { status: 418 }), "/p").lines.length).toBe(0);
    const t = drive(Object.assign(new Error("boom"), { status: 503 }), "/p");
    expect(t.lines.length).toBe(1);
    expect(JSON.parse(t.lines[0] as string).status).toBe(503);
    const u = drive({ some: "object" }, "/p");
    expect(u.state).toMatchObject({ status: 500, body: "Internal Server Error" });
    expect(JSON.parse(u.lines[0] as string).errorName).toBe("NonError:object");
  });
});
