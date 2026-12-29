/**
 * @file packages/llmwiki-kg/ts/src/core/llm/openrouter-provider.test.ts
 * @description Pure OpenRouter host detection and provider-block construction.
 *
 * The wire tests live in `openrouter-payload.test.ts`; this file pins the two
 * pure functions the payload builder relies on, without config or fetch.
 */

import { describe, expect, it } from "vitest";

import { buildOpenRouterProviderBlock, isOpenRouterEndpoint } from "./openrouter-provider.js";

describe("isOpenRouterEndpoint", () => {
  it("matches the exact openrouter.ai hostname regardless of path or port", () => {
    expect(isOpenRouterEndpoint("https://openrouter.ai/api/v1/chat/completions")).toBe(true);
    expect(isOpenRouterEndpoint("https://openrouter.ai:443/api/v1/chat/completions")).toBe(true);
    expect(isOpenRouterEndpoint("HTTPS://OPENROUTER.AI/api/v1")).toBe(true);
  });

  it("rejects subdomains, lookalike hosts, other providers and unparseable URLs", () => {
    expect(isOpenRouterEndpoint("https://api.openrouter.ai/api/v1")).toBe(false);
    expect(isOpenRouterEndpoint("https://openrouter.ai.evil.invalid/api/v1")).toBe(false);
    expect(isOpenRouterEndpoint("https://api.openai.com/v1/chat/completions")).toBe(false);
    expect(isOpenRouterEndpoint("https://chat.invalid/api/v1")).toBe(false);
    expect(isOpenRouterEndpoint("not a url")).toBe(false);
    expect(isOpenRouterEndpoint("")).toBe(false);
  });
});

describe("buildOpenRouterProviderBlock", () => {
  it("returns undefined when no routing setting is configured", () => {
    expect(buildOpenRouterProviderBlock({})).toBeUndefined();
    expect(buildOpenRouterProviderBlock({ only: [], order: [] })).toBeUndefined();
  });

  it("emits only the keys that are set, keeping stable key order", () => {
    const block = buildOpenRouterProviderBlock({
      order: ["cohere", "deepinfra"],
      only: undefined,
      allowFallbacks: false,
      requireParameters: true,
    });

    expect(block).toEqual({
      order: ["cohere", "deepinfra"],
      allow_fallbacks: false,
      require_parameters: true,
    });
    expect(Object.keys(block ?? {})).toEqual(["order", "allow_fallbacks", "require_parameters"]);
  });

  it("keeps an explicit false allow_fallbacks instead of dropping it", () => {
    const block = buildOpenRouterProviderBlock({ allowFallbacks: false });

    expect(block).toEqual({ allow_fallbacks: false });
    expect(Object.keys(block ?? {})).toEqual(["allow_fallbacks"]);
  });

  it("emits only or order alone with no undefined values", () => {
    expect(buildOpenRouterProviderBlock({ only: ["deepinfra"] })).toEqual({ only: ["deepinfra"] });
    expect(buildOpenRouterProviderBlock({ order: ["cohere"] })).toEqual({ order: ["cohere"] });
    expect(Object.keys(buildOpenRouterProviderBlock({ only: ["deepinfra"] }) ?? {})).toEqual(["only"]);
  });
});
