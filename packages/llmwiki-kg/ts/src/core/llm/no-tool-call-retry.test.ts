/**
 * @file packages/llmwiki-kg/ts/src/core/llm/no-tool-call-retry.test.ts
 * @description Retry policy for no-tool-call responses (S4, S5); fetch stub only.
 *
 * The modules are imported fresh after each env stub so `withProviderRetry`
 * shares the exact error classes the freshly-imported `callTool` throws.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { retriedCall } from "./llm-test-fixtures.js";

const ENDPOINT = "https://chat.invalid/api/v1/chat/completions";
const BASE_MESSAGE = `${ENDPOINT} response contains no tool call`;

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
    const { bodies, sleeps, outcome, retry, errors } = await retriedCall({}, body);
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
    const { bodies, sleeps, outcome, retry, errors } = await retriedCall({}, body);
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
