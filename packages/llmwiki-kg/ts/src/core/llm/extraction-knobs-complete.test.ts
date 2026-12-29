/**
 * @file packages/llmwiki-kg/ts/src/core/llm/extraction-knobs-complete.test.ts
 * @description `complete()` carries `reasoning_effort` only on OpenAI when set.
 *
 * Every request is served by a stubbed `fetch`; both KG knob env vars are blanked
 * in the baseline so an ambient shell value cannot leak into a case.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const BASELINE: NodeJS.ProcessEnv = {
  EXTRACTION_PROVIDER: "gateway",
  EXTRACTION_MODEL: "test-model",
  EXTRACTION_STRICT_SCHEMA: "auto",
  EMBEDDING_PROVIDER: "gateway",
  GATEWAY_URL: "https://chat.invalid/api/v1",
  GATEWAY_API_KEY: "test-key",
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

/** A fetch stub that records every request body and succeeds with both shapes. */
function captureRequest(): {
  body: () => Record<string, unknown> | undefined;
  raw: () => string | undefined;
  calls: () => number;
} {
  let raw: string | undefined;
  let calls = 0;
  vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
    calls += 1;
    raw = typeof init?.body === "string" ? init.body : "{}";
    const payload = {
      content: [{ type: "text", text: "ok" }],
      choices: [{ message: { content: "ok" } }],
    };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    } as unknown as Response;
  });
  return {
    body: () => (raw === undefined ? undefined : (JSON.parse(raw) as Record<string, unknown>)),
    raw: () => raw,
    calls: () => calls,
  };
}

/** Imports a fresh `complete` bound to the stubbed environment. */
async function importComplete(
  env: NodeJS.ProcessEnv,
): Promise<typeof import("./complete.js").complete> {
  vi.resetModules();
  for (const [name, value] of Object.entries({ ...BASELINE, ...env })) {
    vi.stubEnv(name, value ?? "");
  }
  const module = await import("./complete.js");
  return module.complete;
}

/** One completed request: parsed body, raw JSON and fetch call count. */
async function completeAndCapture(
  env: NodeJS.ProcessEnv,
  explicitMaxTokens?: number,
): Promise<{ body: Record<string, unknown>; raw: string | undefined; calls: number }> {
  const capture = captureRequest();
  const complete = await importComplete(env);
  await complete("prompt", explicitMaxTokens);
  const body = capture.body();
  if (body === undefined) throw new Error("expected one captured request body");
  return { body, raw: capture.raw(), calls: capture.calls() };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("complete.ts OpenAI path reasoning_effort knob (S2)", () => {
  it("omits reasoning_effort and keeps the 1024 default when knobs are unset", async () => {
    const { body, raw, calls } = await completeAndCapture({});
    expect(body["max_tokens"]).toBe(1024);
    expect(Object.prototype.hasOwnProperty.call(body, "reasoning_effort")).toBe(false);
    expect(raw).not.toContain("reasoning_effort");
    expect(calls).toBe(1);
  });

  it("adds top-level reasoning_effort when set and never takes the KG max_tokens", async () => {
    const { body, raw } = await completeAndCapture({
      LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192",
      LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "medium",
    });
    expect(body["reasoning_effort"]).toBe("medium");
    expect(body).not.toHaveProperty("reasoning");
    expect(body["max_tokens"]).toBe(1024);
    expect(raw).toContain('"reasoning_effort":"medium"');
  });

  it("keeps an explicit maxTokens argument on the OpenAI path", async () => {
    const { body } = await completeAndCapture({}, 300);
    expect(body["max_tokens"]).toBe(300);
  });
});

describe("complete.ts Anthropic path ignores the KG extraction knobs (S2)", () => {
  it("never carries reasoning_effort or the KG env max_tokens on Anthropic", async () => {
    const { body, raw } = await completeAndCapture({
      EXTRACTION_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "test-key",
      LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192",
      LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "high",
    });
    expect(body["max_tokens"]).toBe(1024);
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(body).not.toHaveProperty("reasoning");
    expect(raw).not.toContain("reasoning_effort");
  });

  it("still honors an explicit maxTokens argument on Anthropic", async () => {
    const { body } = await completeAndCapture(
      { EXTRACTION_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test-key" },
      300,
    );
    expect(body["max_tokens"]).toBe(300);
  });
});
