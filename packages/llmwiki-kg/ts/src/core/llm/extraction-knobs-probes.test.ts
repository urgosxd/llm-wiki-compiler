/**
 * @file packages/llmwiki-kg/ts/src/core/llm/extraction-knobs-probes.test.ts
 * @description Independent verifier T2 probes (S2, S5); fetch stub only.
 *
 * Adapted to stub every env key with `vi.stubEnv` and restore it in
 * `afterEach`, so no KG extraction variable leaks into sibling test files.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { EXTRACTION_MAX_TOKENS } from "./constants.js";
import type { ToolDefinition } from "./tool-call.js";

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

const INITIAL_REASONING = process.env.LLMWIKI_KG_EXTRACTION_REASONING_EFFORT;

const TOOL: ToolDefinition = {
  name: "KGSchema",
  description: "Knowledge Graph Schema.",
  parameters: { type: "object", properties: {}, required: [] },
};

const OPENAI_DEFAULT =
  '{"messages":[{"role":"user","content":"prompt"}],"stream":false,"model":"test-model","temperature":0.1,"tools":[{"type":"function","function":{"name":"KGSchema","description":"Knowledge Graph Schema.","parameters":{"type":"object","properties":{},"required":[]}}}],"tool_choice":"required","parallel_tool_calls":false,"max_tokens":4096}';
const ANTHROPIC_DEFAULT =
  '{"model":"test-model","max_tokens":4096,"temperature":0.1,"tools":[{"name":"KGSchema","description":"Knowledge Graph Schema.","input_schema":{"type":"object","properties":{},"required":[]}}],"tool_choice":{"type":"tool","name":"KGSchema"},"messages":[{"role":"user","content":"prompt"}]}';

/** Stubs fetch with a response valid for both OpenAI and Anthropic shapes. */
function stubFetch(): { raw: () => string; calls: () => number } {
  let raw = "";
  let calls = 0;
  vi.stubGlobal("fetch", async (_u: unknown, init?: RequestInit) => {
    calls += 1;
    raw = String(init?.body ?? "");
    const payload = {
      content: [
        { type: "tool_use", input: {} },
        { type: "text", text: "ok" },
      ],
      choices: [
        { message: { content: "ok", tool_calls: [{ function: { arguments: "{}" } }] } },
      ],
    };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    } as unknown as Response;
  });
  return { raw: () => raw, calls: () => calls };
}

/** Stubs every baseline key plus `env`; blank stands for unset in the parsers. */
function setEnv(env: NodeJS.ProcessEnv): void {
  for (const [key, value] of Object.entries({ ...BASE, ...env })) {
    vi.stubEnv(key, value ?? "");
  }
}

/** Fresh `callTool` module bound to the stubbed environment. */
async function importCallTool(env: NodeJS.ProcessEnv) {
  vi.resetModules();
  setEnv(env);
  return import("./tool-call.js");
}

/** Fresh `complete` module bound to the stubbed environment. */
async function importComplete(env: NodeJS.ProcessEnv) {
  vi.resetModules();
  setEnv(env);
  return import("./complete.js");
}

/** Fresh `parseConfig` bound to the stubbed environment. */
async function importParseConfig(env: NodeJS.ProcessEnv) {
  vi.resetModules();
  setEnv(env);
  return (await import("../../config.js")).parseConfig(process.env);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("T2 independent probes: defaults and precedence (S2, S5)", () => {
  it("keeps EXTRACTION_MAX_TOKENS at 4096", () => {
    expect(EXTRACTION_MAX_TOKENS).toBe(4096);
  });

  it("keeps default tool-call payload bytes identical for both schemes", async () => {
    const openai = stubFetch();
    const { callTool } = await importCallTool({});
    await callTool("prompt", TOOL);
    expect(openai.raw()).toBe(OPENAI_DEFAULT);
    const anthropic = stubFetch();
    const mod = await importCallTool({
      EXTRACTION_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "k",
    });
    await mod.callTool("prompt", TOOL);
    expect(anthropic.raw()).toBe(ANTHROPIC_DEFAULT);
  });

  it("lets explicit maxTokens 128 override env 8192", async () => {
    const capture = stubFetch();
    const { callTool } = await importCallTool({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192" });
    await callTool("prompt", TOOL, 128);
    expect((JSON.parse(capture.raw()) as Record<string, unknown>)["max_tokens"]).toBe(128);
  });
});

describe("T2 independent probes: max_tokens fallback parsing (S2, S5)", () => {
  it("falls back to 4096 on plus-prefixed, huge, scientific and non-numeric max_tokens", async () => {
    for (const value of ["+8192", "999999999999999999999", "1e3", "12abc"]) {
      const cfg = await importParseConfig({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: value });
      expect(cfg.LLMWIKI_KG_EXTRACTION_MAX_TOKENS).toBe(value === "+8192" ? 8192 : 4096);
    }
  });
});

describe("T2 independent probes: reasoning fail-fast on complete (S2, S5)", () => {
  it("fails fast with ZodError and 0 fetch for invalid reasoning effort on complete()", async () => {
    const capture = stubFetch();
    const { complete } = await importComplete({
      LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "bogus",
    });
    const error = await complete("prompt").then(() => undefined, (r: unknown) => r);
    expect(error).toBeInstanceOf(z.ZodError);
    expect((error as z.ZodError).issues.map((i) => i.path.join("."))).toContain(
      "LLMWIKI_KG_EXTRACTION_REASONING_EFFORT",
    );
    expect(capture.calls()).toBe(0);
  });

  it("restores the process environment after the invalid reasoning probe", () => {
    expect(process.env.LLMWIKI_KG_EXTRACTION_REASONING_EFFORT).toBe(INITIAL_REASONING);
  });
});
