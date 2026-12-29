/**
 * @file packages/llmwiki-kg/ts/src/core/llm/openrouter-provider-edges.test.ts
 * @description OpenRouter routing boundaries: blank CSV, booleans, injected backend, bad hosts.
 *
 * Promoted from the independent verifier's probes. Every request uses a stubbed
 * `fetch`, so no socket is opened; the shared env baseline pins every variable.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { parseConfig } from "../../config.js";
import type { ChatBackendDescriptor } from "../../chat-backend.js";
import {
  TOOL,
  captureRequest,
  configZodError,
  freshLlmModules,
} from "./llm-test-fixtures.js";

/** Extra baseline keys these edges pin beyond the shared env baseline. */
const EDGE_ENV: NodeJS.ProcessEnv = {
  OPENAI_API_KEY: "o-key",
  ANTHROPIC_API_KEY: "a-key",
};

/** Runs `parse` and returns the ZodError it throws. */
function errorFrom(parse: () => void): z.ZodError {
  try {
    parse();
  } catch (error) {
    if (error instanceof z.ZodError) return error;
    throw error;
  }
  throw new Error("expected a ZodError");
}

/** Captures the request body of one call, with an optional injected backend. */
async function capture(
  env: NodeJS.ProcessEnv,
  injected?: ChatBackendDescriptor,
): Promise<{ raw: string; calls: number }> {
  const request = captureRequest();
  const { toolCall } = await freshLlmModules({ ...EDGE_ENV, ...env });
  const { withChatBackend } = await import("../../chat-backend.js");
  await withChatBackend(injected, () => toolCall.callTool("prompt", TOOL));
  return { raw: request.raw() ?? "", calls: request.calls() };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("OpenRouter CSV/boolean boundaries (S1)", () => {
  it("treats empty, whitespace and comma-only lists as unset, so no false conflict", () => {
    for (const blank of ["", "   ", ",", " , , "]) {
      const a = parseConfig({
        LLMWIKI_OPENROUTER_ONLY: blank,
        LLMWIKI_OPENROUTER_PROVIDER_ORDER: "cohere",
      });
      expect(a.LLMWIKI_OPENROUTER_ONLY).toBeUndefined();
      expect(a.LLMWIKI_OPENROUTER_PROVIDER_ORDER).toEqual(["cohere"]);
      const b = parseConfig({
        LLMWIKI_OPENROUTER_ONLY: "deepinfra",
        LLMWIKI_OPENROUTER_PROVIDER_ORDER: blank,
      });
      expect(b.LLMWIKI_OPENROUTER_ONLY).toEqual(["deepinfra"]);
      expect(b.LLMWIKI_OPENROUTER_PROVIDER_ORDER).toBeUndefined();
    }
  });

  it("trims case-insensitive booleans and rejects unknown spellings naming the variable", () => {
    const parse = parseConfig;
    expect(parse({ LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: " no " }).LLMWIKI_OPENROUTER_ALLOW_FALLBACKS).toBe(false);
    expect(parse({ LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: "\tTRUE\n" }).LLMWIKI_OPENROUTER_ALLOW_FALLBACKS).toBe(true);
    expect(parse({ LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: " On " }).LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS).toBe(true);
    for (const bad of ["2", "truthy", "y", "n"]) {
      const error = errorFrom(() => parse({ LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: bad }));
      const named = error.issues.some(
        (issue) =>
          issue.path.join(".") === "LLMWIKI_OPENROUTER_ALLOW_FALLBACKS" &&
          issue.message.includes("LLMWIKI_OPENROUTER_ALLOW_FALLBACKS"),
      );
      expect(named).toBe(true);
    }
  });
});

describe("OpenRouter fail-fast on the anthropic path (S1)", () => {
  it("rejects only+order on the anthropic path before any request", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      throw new Error("fetch must not run");
    });
    const error = await configZodError({
      ...EDGE_ENV,
      EXTRACTION_PROVIDER: "anthropic",
      LLMWIKI_OPENROUTER_ONLY: "a",
      LLMWIKI_OPENROUTER_PROVIDER_ORDER: "b",
    });
    expect(error).toBeInstanceOf(z.ZodError);
    expect(calls).toBe(0);
  });
});

describe("OpenRouter injected backend and host edges (S1)", () => {
  it("applies provider only to an injected openrouter.ai backend", async () => {
    const env = {
      GATEWAY_URL: "",
      GATEWAY_API_KEY: "",
      LLMWIKI_OPENROUTER_ONLY: "deepinfra",
      LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "true",
    };
    const backend = { apiKey: "k", model: "m" };
    const or = await capture(env, { ...backend, baseURL: "https://openrouter.ai/api/v1" });
    expect(JSON.parse(or.raw)["provider"]).toEqual({
      only: ["deepinfra"],
      require_parameters: true,
    });
    const non = await capture(env, { ...backend, baseURL: "https://chat.invalid/api/v1" });
    expect(non.raw).not.toContain('"provider"');
  });

  it("omits provider for lookalike and unparseable URLs even with routing env set", async () => {
    const lookalike = await capture({
      GATEWAY_URL: "https://openrouter.ai.evil.invalid/api/v1",
      LLMWIKI_OPENROUTER_ONLY: "x",
    });
    const unparseable = await capture({ GATEWAY_URL: "not a url", LLMWIKI_OPENROUTER_ONLY: "x" });
    expect(lookalike.raw).not.toContain('"provider"');
    expect(unparseable.raw).not.toContain('"provider"');
  });
});
