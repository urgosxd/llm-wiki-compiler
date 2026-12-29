/**
 * @file packages/llmwiki-kg/ts/src/core/llm/extraction-knobs-complete.test.ts
 * @description `complete()` carries `reasoning_effort` only on OpenAI when set.
 *
 * Every request is served by a stubbed `fetch`; both KG knob env vars are blanked
 * in the baseline so an ambient shell value cannot leak into a case.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  completeAndCapture,
  expectNoReasoningEffort,
  expectNoReasoningFields,
} from "./llm-test-fixtures.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("complete.ts OpenAI path reasoning_effort knob (S2)", () => {
  it("omits reasoning_effort and keeps the 1024 default when knobs are unset", async () => {
    const { body, raw, calls } = await completeAndCapture({});
    expect(body["max_tokens"]).toBe(1024);
    expectNoReasoningEffort(body, raw);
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
    expectNoReasoningFields(body, raw);
  });

  it("still honors an explicit maxTokens argument on Anthropic", async () => {
    const { body } = await completeAndCapture(
      { EXTRACTION_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test-key" },
      300,
    );
    expect(body["max_tokens"]).toBe(300);
  });
});
