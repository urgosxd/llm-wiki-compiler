/**
 * @file packages/llmwiki-kg/ts/src/core/llm/extraction-knobs.test.ts
 * @description Opt-in extraction knobs: env parsing, tool-call payload and precedence.
 *
 * Every request is served by a stubbed `fetch`; both KG knob env vars are blanked
 * in the baseline so an ambient shell value cannot leak into a case.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { parseConfig } from "../../config.js";
import type { ToolDefinition } from "./tool-call.js";

const TOOL: ToolDefinition = {
  name: "KGSchema",
  description: "Knowledge Graph Schema.",
  parameters: { type: "object", properties: {}, required: [] },
};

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

const ANTHROPIC_ENV: NodeJS.ProcessEnv = {
  EXTRACTION_PROVIDER: "anthropic",
  ANTHROPIC_API_KEY: "test-key",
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
      content: [
        { type: "tool_use", input: { triplets: [] } },
        { type: "text", text: "ok" },
      ],
      choices: [
        { message: { content: "ok", tool_calls: [{ function: { arguments: '{"triplets":[]}' } }] } },
      ],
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

/** Imports a fresh `callTool` bound to the stubbed environment. */
async function importCallTool(
  env: NodeJS.ProcessEnv,
): Promise<typeof import("./tool-call.js").callTool> {
  vi.resetModules();
  for (const [name, value] of Object.entries({ ...BASELINE, ...env })) {
    vi.stubEnv(name, value);
  }
  const module = await import("./tool-call.js");
  return module.callTool;
}

/** One completed call: parsed body, raw JSON and fetch call count. */
async function callAndCapture(
  env: NodeJS.ProcessEnv,
  explicitMaxTokens?: number,
): Promise<{ body: Record<string, unknown>; raw: string | undefined; calls: number }> {
  const capture = captureRequest();
  const callTool = await importCallTool(env);
  await callTool("prompt", TOOL, explicitMaxTokens);
  const body = capture.body();
  if (body === undefined) throw new Error("expected one captured request body");
  return { body, raw: capture.raw(), calls: capture.calls() };
}

/** Runs `parseConfig` and returns the ZodError it throws. */
function parseError(env: NodeJS.ProcessEnv): z.ZodError {
  try {
    parseConfig(env);
  } catch (error) {
    if (error instanceof z.ZodError) return error;
    throw error;
  }
  throw new Error("expected a ZodError");
}

/** Awaits a rejected call and narrows the rejection to a ZodError. */
async function rejection(promise: Promise<unknown>): Promise<z.ZodError> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  if (!(error instanceof z.ZodError)) throw new Error("expected a ZodError");
  return error;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("KG extraction knob env parsing (S2)", () => {
  it("parses max_tokens as a positive integer and falls back to 4096", () => {
    expect(typeof parseConfig({}).LLMWIKI_KG_EXTRACTION_MAX_TOKENS).toBe("number");
    expect(parseConfig({}).LLMWIKI_KG_EXTRACTION_MAX_TOKENS).toBe(4096);
    const withValue = (value: string) =>
      parseConfig({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: value }).LLMWIKI_KG_EXTRACTION_MAX_TOKENS;
    expect(withValue(" 8192 ")).toBe(8192);
    for (const invalid of ["", "   ", "0", "-5", "1.5", "abc"]) expect(withValue(invalid)).toBe(4096);
  });

  it("normalizes reasoning effort and leaves it undefined when unset", () => {
    const withValue = (value?: string) =>
      parseConfig({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: value })
        .LLMWIKI_KG_EXTRACTION_REASONING_EFFORT;
    expect(withValue()).toBeUndefined();
    expect(withValue("")).toBeUndefined();
    expect(withValue("   ")).toBeUndefined();
    for (const value of ["none", "minimal", "low", "medium", "high", "xhigh"]) {
      expect(withValue(` ${value.toUpperCase()} `)).toBe(value);
    }
  });

  it("rejects an invalid reasoning effort with a ZodError naming the variable", () => {
    const error = parseError({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "extreme" });
    const paths = error.issues.map((issue) => issue.path.join("."));
    const message = error.issues.map((issue) => issue.message).join(" ");
    expect(paths).toContain("LLMWIKI_KG_EXTRACTION_REASONING_EFFORT");
    expect(message).toContain("LLMWIKI_KG_EXTRACTION_REASONING_EFFORT");
  });
});

describe("KG extraction tool-call payload (S2)", () => {
  it("pins max_tokens=4096 and omits reasoning_effort when both knobs are unset", async () => {
    const { body, raw, calls } = await callAndCapture({});
    expect(body["max_tokens"]).toBe(4096);
    expect(Object.prototype.hasOwnProperty.call(body, "reasoning_effort")).toBe(false);
    expect(raw).not.toContain("reasoning_effort");
    expect(calls).toBe(1);
  });

  it("emits the env max_tokens and top-level reasoning_effort when set", async () => {
    const { body, raw } = await callAndCapture({
      LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192",
      LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: " HIGH ",
    });
    expect(body["max_tokens"]).toBe(8192);
    expect(body["reasoning_effort"]).toBe("high");
    expect(body).not.toHaveProperty("reasoning");
    expect(raw).toContain('"reasoning_effort":"high"');
  });

  it("gives an explicit callTool maxTokens argument precedence over the env value", async () => {
    const { body, calls } = await callAndCapture(
      { LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192" },
      2048,
    );
    expect(body["max_tokens"]).toBe(2048);
    expect(calls).toBe(1);
  });

  it("keeps an explicit callTool maxTokens argument working when env is unset", async () => {
    const { body } = await callAndCapture({}, 2048);
    expect(body["max_tokens"]).toBe(2048);
  });
});

describe("KG extraction knob fail-fast before any request (S2)", () => {
  it("rejects an invalid reasoning effort before sending and never calls fetch", async () => {
    const capture = captureRequest();
    const callTool = await importCallTool({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "turbo" });
    const error = await rejection(callTool("prompt", TOOL));
    expect(error.issues.map((issue) => issue.path.join("."))).toContain(
      "LLMWIKI_KG_EXTRACTION_REASONING_EFFORT",
    );
    expect(error.issues.map((issue) => issue.message).join(" ")).toContain(
      "LLMWIKI_KG_EXTRACTION_REASONING_EFFORT",
    );
    expect(capture.calls()).toBe(0);
  });
});

describe("Anthropic tool-call takes the KG max_tokens env but never reasoning_effort (S2)", () => {
  it("applies the KG env max_tokens on Anthropic and never emits reasoning_effort", async () => {
    const { body, raw } = await callAndCapture({
      ...ANTHROPIC_ENV,
      LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192",
      LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "high",
    });
    expect(body["max_tokens"]).toBe(8192);
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(body).not.toHaveProperty("reasoning");
    expect(raw).not.toContain("reasoning_effort");
  });

  it("lets an explicit maxTokens argument override the KG env on Anthropic", async () => {
    const { body } = await callAndCapture(
      { ...ANTHROPIC_ENV, LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192" },
      2048,
    );
    expect(body["max_tokens"]).toBe(2048);
  });

  it("keeps 4096 and a byte-identical payload when the env is unset or blank", async () => {
    const unset = await callAndCapture({
      ...ANTHROPIC_ENV,
      LLMWIKI_KG_EXTRACTION_MAX_TOKENS: undefined,
    });
    const blank = await callAndCapture(ANTHROPIC_ENV);
    expect(blank.body["max_tokens"]).toBe(4096);
    expect(blank.raw).toBe(unset.raw);
    expect(unset.raw).not.toContain("reasoning_effort");
  });
});
