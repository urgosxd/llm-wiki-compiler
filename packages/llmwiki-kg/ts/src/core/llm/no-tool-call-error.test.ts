/**
 * @file packages/llmwiki-kg/ts/src/core/llm/no-tool-call-error.test.ts
 * @description Enriched no-tool-call error and finish_reason=length mapping (S3, S5).
 *
 * Every request is served by a stubbed `fetch`; the baseline blanks every
 * relevant env var so no ambient value leaks into a case.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolDefinition } from "./tool-call.js";

const ENDPOINT = "https://chat.invalid/api/v1/chat/completions";
const ANTHROPIC_ENDPOINT = "https://api.anthropic.com/v1/messages";
const BASE_MESSAGE = `${ENDPOINT} response contains no tool call`;

const BASE: NodeJS.ProcessEnv = {
  EXTRACTION_PROVIDER: "gateway",
  EXTRACTION_MODEL: "test-model",
  EXTRACTION_STRICT_SCHEMA: "auto",
  EMBEDDING_PROVIDER: "gateway",
  GATEWAY_URL: "https://chat.invalid/api/v1",
  GATEWAY_API_KEY: "k",
  OPENAI_API_KEY: "",
  ANTHROPIC_API_KEY: "",
  GATEWAY_EMBEDDINGS_BASE_URL: "",
  GATEWAY_EMBEDDINGS_API_KEY: "",
  OPENAI_BASE_URL: "",
  OPENAI_EMBEDDINGS_BASE_URL: "",
  OPENAI_EMBEDDINGS_API_KEY: "",
  LLMWIKI_PROVIDER: "",
  LLMWIKI_EMBEDDING_PROVIDER: "",
  LLMWIKI_MODEL: "",
  LLMWIKI_EMBEDDING_MODEL: "",
  LLMWIKI_OPENROUTER_ONLY: "",
  LLMWIKI_OPENROUTER_PROVIDER_ORDER: "",
  LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "",
  LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "",
  LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "",
  LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "",
};

const TOOL: ToolDefinition = {
  name: "KGSchema",
  description: "Knowledge Graph Schema.",
  parameters: { type: "object", properties: {}, required: [] },
};

/** A 200 JSON answer, shaped like what `postJson` reads. */
function okResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as unknown as Response;
}

/** Stubs every baseline key plus `env`; blank stands for unset in the parsers. */
function setEnv(env: NodeJS.ProcessEnv): void {
  for (const [key, value] of Object.entries({ ...BASE, ...env })) {
    vi.stubEnv(key, value ?? "");
  }
}

/** Stubs one response body and imports a fresh module graph for `env`. */
async function callWithBody(
  env: NodeJS.ProcessEnv,
  body: unknown,
  maxTokens?: number,
): Promise<{
  outcome: { ok: true; value: string } | { ok: false; error: unknown };
  calls: number;
  errors: typeof import("./errors.js");
}> {
  let calls = 0;
  vi.stubGlobal("fetch", async () => {
    calls += 1;
    return okResponse(body);
  });
  vi.resetModules();
  setEnv(env);
  const [{ callTool }, errors] = await Promise.all([
    import("./tool-call.js"),
    import("./errors.js"),
  ]);
  const outcome = await callTool("prompt", TOOL, maxTokens).then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  return { outcome, calls, errors };
}

/** Runs one stubbed `callTool` and returns the error it threw. */
async function rejection(
  env: NodeJS.ProcessEnv,
  body: unknown,
  maxTokens?: number,
): Promise<{ error: unknown; calls: number; errors: typeof import("./errors.js") }> {
  const result = await callWithBody(env, body, maxTokens);
  if (result.outcome.ok) throw new Error("expected the call to throw");
  return { error: result.outcome.error, calls: result.calls, errors: result.errors };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("enriched no-tool-call error (S3)", () => {
  it("appends finish_reason, provider and normalized content in order", async () => {
    const body = {
      id: "chatcmpl-SECRET-ID",
      provider: "Acme",
      choices: [
        {
          finish_reason: "stop",
          message: { content: "  first line\n\n\tsecond   line  " },
        },
      ],
      usage: { total_tokens: 999 },
      leak_marker: "LEAK_MARKER",
    };
    const { error, errors } = await rejection({}, body);
    const thrown = error as Error & { status?: number };
    expect(error).toBeInstanceOf(errors.LlmError);
    expect(error).not.toBeInstanceOf(errors.LlmBudgetExhaustedError);
    expect(thrown.status).toBeUndefined();
    expect(thrown.message).toBe(
      `${BASE_MESSAGE}; finish_reason=stop; provider=Acme; content=first line second line`,
    );
    expect(thrown.message).not.toContain("\n");
    expect(thrown.message).not.toContain("LEAK_MARKER");
    expect(thrown.message).not.toContain("chatcmpl-SECRET-ID");
    expect(thrown.message).not.toContain("total_tokens");
  });
});

describe("minimal no-tool-call bodies (S3)", () => {
  it("emits exactly the base message with no suffix", async () => {
    const bodies = [
      {},
      { choices: [] },
      { choices: [{ message: { content: null } }] },
    ];
    for (const body of bodies) {
      const { error, errors } = await rejection({}, body);
      expect(error).toBeInstanceOf(errors.LlmError);
      expect((error as Error).message).toBe(BASE_MESSAGE);
    }
  });
});

describe("optional suffix presence and order (S3)", () => {
  it("adds provider alone, trimmed, with no other suffix", async () => {
    const body = { provider: " Acme ", choices: [{ message: {} }] };
    const { error } = await rejection({}, body);
    expect((error as Error).message).toBe(`${BASE_MESSAGE}; provider=Acme`);
  });

  it("adds content alone when it is the only datum", async () => {
    const body = { choices: [{ message: { content: "  model said boom  " } }] };
    const { error } = await rejection({}, body);
    expect((error as Error).message).toBe(`${BASE_MESSAGE}; content=model said boom`);
  });

  it("adds finish_reason alone when it is the only datum", async () => {
    const body = { choices: [{ finish_reason: "stop", message: { tool_calls: [] } }] };
    const { error } = await rejection({}, body);
    expect((error as Error).message).toBe(`${BASE_MESSAGE}; finish_reason=stop`);
  });
});

describe("content excerpt bounds and types (S3)", () => {
  it("truncates the single-line excerpt to 200 characters", async () => {
    const content = `${"x".repeat(220)}TAIL_MARKER`;
    const body = { choices: [{ message: { content } }] };
    const { error } = await rejection({}, body);
    expect((error as Error).message).toBe(`${BASE_MESSAGE}; content=${"x".repeat(200)}`);
    expect((error as Error).message).not.toContain("TAIL_MARKER");
  });

  it("omits whitespace-only content and non-string content", async () => {
    const bodies = [
      { choices: [{ message: { content: " \n\t " } }] },
      { choices: [{ message: { content: [{ type: "text", text: "hi" }] } }] },
      { choices: [{ message: { content: { text: "hi" } } }] },
      { choices: [{ message: { content: 42 } }] },
    ];
    for (const body of bodies) {
      const { error } = await rejection({}, body);
      expect((error as Error).message).toBe(BASE_MESSAGE);
    }
  });

  it("omits whitespace-only or non-string provider values", async () => {
    const bodies = [
      { provider: "   ", choices: [] },
      { provider: 42, choices: [] },
      { provider: null, choices: [] },
    ];
    for (const body of bodies) {
      const { error } = await rejection({}, body);
      expect((error as Error).message).toBe(BASE_MESSAGE);
    }
  });
});

describe("finish_reason length maps to budget exhaustion (S3, S5)", () => {
  it("throws LlmBudgetExhaustedError naming the resolved default budget", async () => {
    const body = { choices: [{ finish_reason: "length", message: { content: null } }] };
    const { error, errors } = await rejection({}, body);
    expect(error).toBeInstanceOf(errors.LlmBudgetExhaustedError);
    expect(error).toBeInstanceOf(errors.LlmError);
    expect((error as Error & { status?: number }).status).toBe(502);
    expect((error as Error).message).toBe(
      `${ENDPOINT} exhausted its output budget before answering (max_tokens=4096, finish_reason: "length")`,
    );
  });

  it("uses the resolved maxTokens budget when the caller passes one", async () => {
    const body = { choices: [{ finish_reason: "length", message: { content: null } }] };
    const { error } = await rejection({}, body, 1024);
    expect((error as Error).message).toContain("max_tokens=1024");
  });
});

describe("tool call present with finish_reason length (S3)", () => {
  it("returns the parsed arguments as before", async () => {
    const body = {
      choices: [
        {
          finish_reason: "length",
          message: { tool_calls: [{ function: { arguments: '{"triplets":[1]}' } }] },
        },
      ],
    };
    const { outcome, calls } = await callWithBody({}, body);
    expect(calls).toBe(1);
    expect(outcome).toEqual({ ok: true, value: '{"triplets":[1]}' });
  });
});

describe("Anthropic no-tool-call path stays unchanged (S3, S5)", () => {
  it("raises the plain tool_use error without OpenAI suffixes", async () => {
    const body = {
      content: [{ type: "text", text: "ok" }],
      finish_reason: "stop",
      provider: "Acme",
    };
    const { error, errors } = await rejection(
      { EXTRACTION_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k" },
      body,
    );
    expect(error).toBeInstanceOf(errors.LlmError);
    expect(error).not.toBeInstanceOf(errors.LlmBudgetExhaustedError);
    expect((error as Error & { status?: number }).status).toBeUndefined();
    expect((error as Error).message).toBe(`${ANTHROPIC_ENDPOINT} response has no tool_use block`);
  });
});
