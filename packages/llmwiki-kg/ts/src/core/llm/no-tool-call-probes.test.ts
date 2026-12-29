/**
 * @file packages/llmwiki-kg/ts/src/core/llm/no-tool-call-probes.test.ts
 * @description Independent probes for S3/S4: enriched no-tool-call error,
 * length->budget mapping and the unchanged retry counts.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolDefinition } from "./tool-call.js";

const ENDPOINT = "https://chat.invalid/api/v1/chat/completions";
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

function okResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as unknown as Response;
}

/** Fresh modules for `env`, one stubbed fetch answering `body`. */
async function fresh(env: NodeJS.ProcessEnv, body: unknown, maxTokens?: number) {
  const bodies: string[] = [];
  vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    return okResponse(body);
  });
  vi.resetModules();
  for (const [k, v] of Object.entries({ ...BASE, ...env })) vi.stubEnv(k, v ?? "");
  const [toolCall, retry, errors, complete] = await Promise.all([
    import("./tool-call.js"),
    import("./retry.js"),
    import("./errors.js"),
    import("./complete.js"),
  ]);
  return { toolCall, retry, errors, complete, bodies, maxTokens };
}

async function rejected(env: NodeJS.ProcessEnv, body: unknown, maxTokens?: number) {
  const mods = await fresh(env, body, maxTokens);
  const error = await mods.toolCall.callTool("prompt", TOOL, maxTokens).then(
    () => undefined,
    (e: unknown) => e,
  );
  if (error === undefined) throw new Error("expected callTool to reject");
  return { error, ...mods };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("no-tool-call message shape (S3)", () => {
  it("keeps the exact base message for a minimal body", async () => {
    for (const body of [{}, { choices: [] }, { choices: [{ message: {} }] }]) {
      const { error, errors } = await rejected({}, body);
      expect(error).toBeInstanceOf(errors.LlmError);
      expect(error).not.toBeInstanceOf(errors.LlmBudgetExhaustedError);
      expect((error as Error & { status?: number }).status).toBeUndefined();
      expect((error as Error).message).toBe(BASE_MESSAGE);
    }
  });

  it("adds provider alone, trimmed, as the only suffix", async () => {
    const { error } = await rejected({}, { provider: "  Acme  ", choices: [] });
    expect((error as Error).message).toBe(`${BASE_MESSAGE}; provider=Acme`);
  });

  it("adds content alone, trimmed and collapsed to one line", async () => {
    const body = { choices: [{ message: { content: "\t some\r\n  multi\tline content  " } }] };
    const { error } = await rejected({}, body);
    expect((error as Error).message).toBe(`${BASE_MESSAGE}; content=some multi line content`);
  });
});

describe("no-tool-call content bounds and suffix order (S3)", () => {
  it("slices a 250-char content to 200 chars", async () => {
    const content = `${"z".repeat(250)}OVERFLOW`;
    const { error } = await rejected({}, { choices: [{ message: { content } }] });
    expect((error as Error).message).toBe(`${BASE_MESSAGE}; content=${"z".repeat(200)}`);
  });

  it("omits whitespace-only content", async () => {
    const body = { choices: [{ message: { content: " \n\t\r " } }] };
    const { error } = await rejected({}, body);
    expect((error as Error).message).toBe(BASE_MESSAGE);
  });

  it("omits array and object content without serializing them", async () => {
    const bodies = [
      { choices: [{ message: { content: [{ type: "text", text: "hi" }] } }] },
      { choices: [{ message: { content: { text: "hi" } } }] },
    ];
    for (const body of bodies) {
      const { error } = await rejected({}, body);
      expect((error as Error).message).toBe(BASE_MESSAGE);
    }
  });

  it("emits finish_reason, provider, content in that exact order", async () => {
    const body = {
      provider: "Acme",
      choices: [{ finish_reason: "stop", message: { content: "boom" } }],
    };
    const { error } = await rejected({}, body);
    expect((error as Error).message).toBe(
      `${BASE_MESSAGE}; finish_reason=stop; provider=Acme; content=boom`,
    );
  });
});

describe("finish_reason length maps to budget exhaustion (S3)", () => {
  it("mirrors complete.ts truncation message for the default budget", async () => {
    const body = { choices: [{ finish_reason: "length", message: { content: null } }] };
    const { error, errors, complete } = await rejected({}, body);
    expect(error).toBeInstanceOf(errors.LlmBudgetExhaustedError);
    expect((error as Error & { status?: number }).status).toBe(502);
    let completeError: unknown;
    try {
      complete.chatMessageContent(body, ENDPOINT, 4096);
    } catch (e) {
      completeError = e;
    }
    expect((error as Error).message).toBe((completeError as Error).message);
    expect((error as Error).message).toContain('finish_reason: "length"');
    expect((error as Error).message).toContain("max_tokens=4096");
  });

  it("uses an explicit maxTokens argument and keeps env precedence", async () => {
    const body = { choices: [{ finish_reason: "length", message: { content: null } }] };
    const argWin = await rejected({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192" }, body, 2048);
    expect((argWin.error as Error).message).toContain("max_tokens=2048");
    const envWin = await rejected({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192" }, body);
    expect((envWin.error as Error).message).toContain("max_tokens=8192");
  });
});

describe("retry counts for length vs non-length (S4)", () => {
  it("length makes one fetch and zero sleeps", async () => {
    const body = { provider: "Acme", choices: [{ finish_reason: "length", message: { content: null } }] };
    const mods = await fresh({}, body);
    const sleeps: number[] = [];
    const error = await mods.retry
      .withProviderRetry(() => mods.toolCall.callTool("prompt", TOOL), {
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      })
      .then(() => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(mods.errors.LlmBudgetExhaustedError);
    expect(mods.bodies).toHaveLength(1);
    expect(sleeps).toHaveLength(0);
  });

  it("non-length no-tool-call makes 3 fetches and 2 sleeps", async () => {
    const body = {
      provider: "Acme",
      choices: [{ finish_reason: "stop", message: { content: "no tool" } }],
    };
    const mods = await fresh({}, body);
    const sleeps: number[] = [];
    const error = await mods.retry
      .withProviderRetry(() => mods.toolCall.callTool("prompt", TOOL), {
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      })
      .then(() => undefined, (e: unknown) => e);
    const enriched = `${BASE_MESSAGE}; finish_reason=stop; provider=Acme; content=no tool`;
    expect(error).toBeInstanceOf(mods.retry.ProviderUnavailableError);
    expect(mods.bodies).toHaveLength(3);
    expect(new Set(mods.bodies).size).toBe(1);
    expect(sleeps).toHaveLength(2);
    expect((error as Error).message).toContain(enriched);
    expect((error as Error).message.startsWith("provider unavailable after 3 attempts: ")).toBe(true);
  });
});

describe("successful tool call with length stays successful (S3)", () => {
  it("returns tool call arguments even when finish_reason is length", async () => {
    const body = {
      choices: [
        { finish_reason: "length", message: { tool_calls: [{ function: { arguments: '{"a":1}' } }] } },
      ],
    };
    const mods = await fresh({}, body);
    const args = await mods.toolCall.callTool("prompt", TOOL);
    expect(args).toBe('{"a":1}');
    expect(mods.bodies).toHaveLength(1);
  });
});

describe("blank finish_reason and 200-char boundary (S3)", () => {
  it("omits blank finish_reason and caps content at exactly 200 chars", async () => {
    const body = {
      provider: "Acme",
      choices: [{ finish_reason: "   ", message: { content: "q".repeat(201) } }],
    };
    const { error } = await rejected({}, body);
    expect((error as Error).message).toBe(
      `${BASE_MESSAGE}; provider=Acme; content=${"q".repeat(200)}`,
    );
  });

  it("omits non-string finish_reason and content", async () => {
    const body = { choices: [{ finish_reason: 42, message: { content: 7 } }] };
    const { error } = await rejected({}, body);
    expect((error as Error).message).toBe(BASE_MESSAGE);
  });
});

describe("length error never leaks provider or content (S3)", () => {
  it("throws the truncation message without provider/content suffixes", async () => {
    const body = {
      provider: "Acme",
      choices: [{ finish_reason: "length", message: { content: "SECRET_TEXT" } }],
    };
    const { error, errors } = await rejected({}, body);
    expect(error).toBeInstanceOf(errors.LlmBudgetExhaustedError);
    expect((error as Error).message).toBe(
      `${ENDPOINT} exhausted its output budget before answering (max_tokens=4096, finish_reason: "length")`,
    );
    expect((error as Error).message).not.toContain("SECRET_TEXT");
    expect((error as Error).message).not.toContain("Acme");
  });
});
