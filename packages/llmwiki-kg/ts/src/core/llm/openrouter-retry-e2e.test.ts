/**
 * @file packages/llmwiki-kg/ts/src/core/llm/openrouter-retry-e2e.test.ts
 * @description End-to-end probes combining the OpenRouter provider block (S1)
 * with the enriched no-tool-call error (S3) and the retry split (S4).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { TOOL, freshLlmModules, retriedCall, stubJsonFetch } from "./llm-test-fixtures.js";

const OR_GATEWAY = "https://openrouter.ai/api/v1";
const ENDPOINT = `${OR_GATEWAY}/chat/completions`;
const ROUTING_ENV: NodeJS.ProcessEnv = {
  GATEWAY_URL: OR_GATEWAY,
  LLMWIKI_OPENROUTER_ONLY: "deepinfra, cohere",
  LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "false",
  LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "true",
};
const EXPECTED_PROVIDER = {
  only: ["deepinfra", "cohere"],
  allow_fallbacks: false,
  require_parameters: true,
};
const OK_BODY = { choices: [{ message: { tool_calls: [{ function: { arguments: "{}" } }] } }] };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("OpenRouter routing + retry end-to-end (S1, S3, S4)", () => {
  it("non-length stop sends the provider block and retries 3 times with the enriched error", async () => {
    const body = {
      provider: "Acme",
      choices: [{ finish_reason: "stop", message: { tool_calls: [], content: " no tool\nhere " } }],
    };
    const { bodies, sleeps, outcome, retry } = await retriedCall(ROUTING_ENV, body);
    expect(bodies).toHaveLength(3);
    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0] ?? "{}").provider).toEqual(EXPECTED_PROVIDER);
    expect(sleeps).toHaveLength(2);
    if (outcome.ok) throw new Error("expected the retried call to fail");
    const enriched = `${ENDPOINT} response contains no tool call; finish_reason=stop; provider=Acme; content=no tool here`;
    expect(outcome.error).toBeInstanceOf(retry.ProviderUnavailableError);
    expect((outcome.error as Error).message).toContain(enriched);
  });

  it("length with no tool call sends the provider block once and surfaces budget exhaustion", async () => {
    const body = {
      provider: "Acme",
      choices: [{ finish_reason: "length", message: { content: "SECRET" } }],
    };
    const { bodies, sleeps, outcome, retry, errors } = await retriedCall(ROUTING_ENV, body);
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0] ?? "{}").provider).toEqual(EXPECTED_PROVIDER);
    expect(sleeps).toHaveLength(0);
    if (outcome.ok) throw new Error("expected the retried call to fail");
    const error = outcome.error as Error & { status?: number };
    expect(error).toBeInstanceOf(errors.LlmBudgetExhaustedError);
    expect(error).not.toBeInstanceOf(retry.ProviderUnavailableError);
    expect(error.status).toBe(502);
    expect(error.message).toBe(
      `${ENDPOINT} exhausted its output budget before answering (max_tokens=4096, finish_reason: "length")`,
    );
    expect(error.message).not.toContain("SECRET");
  });
});

describe("OpenRouter provider block host boundary (S1)", () => {
  it("non-OR host ignores routing env byte-identically", async () => {
    const nonOr = "https://chat.invalid/api/v1";
    const routed = stubJsonFetch(OK_BODY);
    const first = await freshLlmModules({ ...ROUTING_ENV, GATEWAY_URL: nonOr });
    await first.toolCall.callTool("prompt", TOOL);
    const plain = stubJsonFetch(OK_BODY);
    const second = await freshLlmModules({ GATEWAY_URL: nonOr });
    await second.toolCall.callTool("prompt", TOOL);
    expect(routed.bodies).toHaveLength(1);
    expect(routed.bodies[0]).toBe(plain.bodies[0]);
    expect(routed.bodies[0]).not.toContain("provider");
  });
});
