/**
 * @file packages/llmwiki-kg/ts/src/core/llm/no-tool-call-retry.test.ts
 * @description Retry policy for no-tool-call responses (S4, S5); fetch stub only.
 *
 * The modules are imported fresh after each env stub so `withProviderRetry`
 * shares the exact error classes the freshly-imported `callTool` throws.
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

/** Imports fresh `callTool`, retry and error modules bound to `env`. */
async function freshModules(env: NodeJS.ProcessEnv) {
  vi.resetModules();
  setEnv(env);
  const [{ callTool }, retry, errors] = await Promise.all([
    import("./tool-call.js"),
    import("./retry.js"),
    import("./errors.js"),
  ]);
  return { callTool, retry, errors };
}

/** Runs one retried stubbed call and records request bodies and sleeps. */
async function retried(env: NodeJS.ProcessEnv, body: unknown, maxTokens?: number) {
  const bodies: string[] = [];
  vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    return okResponse(body);
  });
  const { callTool, retry, errors } = await freshModules(env);
  const sleeps: number[] = [];
  const outcome = await retry
    .withProviderRetry(() => callTool("prompt", TOOL, maxTokens), {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    })
    .then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
  return { bodies, sleeps, outcome, retry, errors };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("retry for a non-length no-tool-call (S4, S5)", () => {
  it("makes 3 attempts with an identical payload and reports the enriched error", async () => {
    const enriched = `${BASE_MESSAGE}; finish_reason=stop; provider=Acme; content=no tool here`;
    const body = {
      provider: "Acme",
      choices: [
        { finish_reason: "stop", message: { tool_calls: [], content: "no tool here" } },
      ],
    };
    const { bodies, sleeps, outcome, retry, errors } = await retried({}, body);
    expect(bodies).toHaveLength(retry.TRANSIENT_ATTEMPTS);
    expect(bodies).toHaveLength(3);
    expect(new Set(bodies).size).toBe(1);
    expect(sleeps).toHaveLength(2);
    if (outcome.ok) throw new Error("expected the retried call to fail");
    expect(outcome.error).toBeInstanceOf(retry.ProviderUnavailableError);
    expect(outcome.error).not.toBeInstanceOf(errors.LlmBudgetExhaustedError);
    // Base retry.ts appends failures[0] to a message that already names the
    // last failure, so the enriched reason appears twice; unchanged here.
    expect((outcome.error as Error).message).toBe(
      `provider unavailable after 3 attempts: ${enriched}: ${enriched}`,
    );
  });
});

describe("retry for finish_reason length (S4, S5)", () => {
  it("makes one fetch and surfaces the budget error unwrapped", async () => {
    const body = {
      provider: "Acme",
      choices: [{ finish_reason: "length", message: { content: null } }],
    };
    const { bodies, sleeps, outcome, retry, errors } = await retried({}, body);
    expect(bodies).toHaveLength(1);
    expect(sleeps).toHaveLength(0);
    if (outcome.ok) throw new Error("expected the retried call to fail");
    expect(outcome.error).toBeInstanceOf(errors.LlmBudgetExhaustedError);
    expect(outcome.error).not.toBeInstanceOf(retry.ProviderUnavailableError);
    expect((outcome.error as Error).message).toBe(
      `${ENDPOINT} exhausted its output budget before answering (max_tokens=4096, finish_reason: "length")`,
    );
  });
});
