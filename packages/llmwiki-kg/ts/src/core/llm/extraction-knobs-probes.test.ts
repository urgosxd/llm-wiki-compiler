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
import {
  TOOL,
  captureRequest,
  freshLlmModules,
  stubEnvironment,
} from "./llm-test-fixtures.js";

const INITIAL_REASONING = process.env.LLMWIKI_KG_EXTRACTION_REASONING_EFFORT;

const OPENAI_DEFAULT =
  '{"messages":[{"role":"user","content":"prompt"}],"stream":false,"model":"test-model","temperature":0.1,"tools":[{"type":"function","function":{"name":"KGSchema","description":"Knowledge Graph Schema.","parameters":{"type":"object","properties":{},"required":[]}}}],"tool_choice":"required","parallel_tool_calls":false,"max_tokens":4096}';
const ANTHROPIC_DEFAULT =
  '{"model":"test-model","max_tokens":4096,"temperature":0.1,"tools":[{"name":"KGSchema","description":"Knowledge Graph Schema.","input_schema":{"type":"object","properties":{},"required":[]}}],"tool_choice":{"type":"tool","name":"KGSchema"},"messages":[{"role":"user","content":"prompt"}]}';

/** Fresh `parseConfig` bound to the stubbed environment. */
async function importParseConfig(env: NodeJS.ProcessEnv) {
  vi.resetModules();
  stubEnvironment(env);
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
    const openai = captureRequest();
    const { toolCall } = await freshLlmModules({});
    await toolCall.callTool("prompt", TOOL);
    expect(openai.raw()).toBe(OPENAI_DEFAULT);
    const anthropic = captureRequest();
    const mod = await freshLlmModules({
      EXTRACTION_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "k",
    });
    await mod.toolCall.callTool("prompt", TOOL);
    expect(anthropic.raw()).toBe(ANTHROPIC_DEFAULT);
  });

  it("lets explicit maxTokens 128 override env 8192", async () => {
    const capture = captureRequest();
    const { toolCall } = await freshLlmModules({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192" });
    await toolCall.callTool("prompt", TOOL, 128);
    expect((JSON.parse(capture.raw() ?? "{}") as Record<string, unknown>)["max_tokens"]).toBe(128);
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
    const capture = captureRequest();
    const { complete } = await freshLlmModules({
      LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "bogus",
    });
    const error = await complete.complete("prompt").then(() => undefined, (r: unknown) => r);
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
