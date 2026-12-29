/**
 * @file packages/llmwiki-kg/ts/src/core/llm/openrouter-payload.test.ts
 * @description The OpenRouter `provider` block on the wire, through `callTool`.
 *
 * Every request is served by a stubbed `fetch`; the OpenRouter host is named in
 * the stubbed URL only, so no socket is ever opened. All four new env vars are
 * blanked in the baseline so an ambient shell value cannot leak into a case.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  callAndCapture,
  captureRequest,
  configZodError,
  expectZodIssueNames,
} from "./llm-test-fixtures.js";

const OR_GATEWAY = "https://openrouter.ai/api/v1";
const NON_OR_GATEWAY = "https://chat.invalid/api/v1";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("OpenRouter provider block content on openrouter.ai (S1)", () => {
  it("adds the provider block on openrouter.ai with only the configured keys", async () => {
    const { body, calls } = await callAndCapture({
      GATEWAY_URL: OR_GATEWAY,
      LLMWIKI_OPENROUTER_ONLY: " deepinfra , cohere , deepinfra ",
      LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "false",
      LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "yes",
    });
    expect(body["provider"]).toEqual({
      only: ["deepinfra", "cohere"],
      allow_fallbacks: false,
      require_parameters: true,
    });
    expect(Object.keys(body["provider"] as Record<string, unknown>)).toEqual([
      "only",
      "allow_fallbacks",
      "require_parameters",
    ]);
    expect(body["tool_choice"]).toBe("required");
    expect(body["parallel_tool_calls"]).toBe(false);
    expect(calls).toBe(1);
  });

  it("preserves provider order CSV trim, dedupe and empty-drop in provider.order", async () => {
    const { body } = await callAndCapture({
      GATEWAY_URL: OR_GATEWAY,
      LLMWIKI_OPENROUTER_PROVIDER_ORDER: " cohere , deepinfra , cohere, ,",
    });
    expect(body["provider"]).toEqual({ order: ["cohere", "deepinfra"] });
    expect(Object.keys(body["provider"] as Record<string, unknown>)).toEqual(["order"]);
  });
});

describe("OpenRouter routing switches and absent block on the wire (S1)", () => {
  it("emits an explicit false allow_fallbacks rather than dropping the key", async () => {
    const { body } = await callAndCapture({
      GATEWAY_URL: OR_GATEWAY,
      LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "false",
    });
    const provider = body["provider"] as Record<string, unknown>;
    expect(provider).toEqual({ allow_fallbacks: false });
    expect(Object.prototype.hasOwnProperty.call(provider, "allow_fallbacks")).toBe(true);
  });

  it("omits the provider key entirely when env is unset, byte-identical to a non-OR host", async () => {
    const or = await callAndCapture({ GATEWAY_URL: OR_GATEWAY });
    expect(or.body).not.toHaveProperty("provider");
    expect(or.raw).not.toContain('"provider"');
    const nonOr = await callAndCapture({ GATEWAY_URL: NON_OR_GATEWAY });
    expect(or.raw).toBe(nonOr.raw);
  });

  it("never adds provider on a configurable non-OR gateway, even when routing env is set", async () => {
    const capture = await callAndCapture({
      GATEWAY_URL: NON_OR_GATEWAY,
      LLMWIKI_OPENROUTER_ONLY: "deepinfra",
      LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "false",
      LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "true",
    });
    expect(capture.body).not.toHaveProperty("provider");
    const baseline = await callAndCapture({ GATEWAY_URL: NON_OR_GATEWAY });
    expect(capture.raw).toBe(baseline.raw);
  });
});

describe("OpenRouter block stays off OpenAI and Anthropic payloads (S1)", () => {
  it("never adds provider on the fixed OpenAI host, even when routing env is set", async () => {
    const capture = await callAndCapture({
      EXTRACTION_PROVIDER: "openai",
      OPENAI_API_KEY: "test-key",
      LLMWIKI_OPENROUTER_ONLY: "deepinfra",
      LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "true",
    });
    expect(capture.body).not.toHaveProperty("provider");
    expect(capture.raw).not.toContain('"provider"');
  });

  it("never adds provider to the Anthropic payload, even when routing env is set", async () => {
    const capture = await callAndCapture({
      EXTRACTION_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "test-key",
      LLMWIKI_OPENROUTER_ONLY: "deepinfra",
      LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "false",
    });
    expect(capture.body).not.toHaveProperty("provider");
    expect(capture.raw).not.toContain('"provider"');
    expect(capture.raw).toContain('"tool_choice"');
  });
});

describe("OpenRouter routing config errors fail fast before any request (S1)", () => {
  it("rejects only+order together with a ZodError naming both variables and sends nothing", async () => {
    const capture = captureRequest();
    const error = await configZodError({
      GATEWAY_URL: OR_GATEWAY,
      LLMWIKI_OPENROUTER_ONLY: "deepinfra",
      LLMWIKI_OPENROUTER_PROVIDER_ORDER: "cohere",
    });
    const message = error.issues.map((issue) => issue.message).join(" ");
    expect(message).toContain("LLMWIKI_OPENROUTER_ONLY");
    expect(message).toContain("LLMWIKI_OPENROUTER_PROVIDER_ORDER");
    expect(capture.calls()).toBe(0);
  });

  it("rejects an invalid boolean with a ZodError naming the variable and sends nothing", async () => {
    const capture = captureRequest();
    const error = await configZodError({
      GATEWAY_URL: OR_GATEWAY,
      LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "sometimes",
    });
    expectZodIssueNames(error, "LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS");
    expect(capture.calls()).toBe(0);
  });
});
