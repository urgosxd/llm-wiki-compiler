/**
 * @file packages/llmwiki-kg/ts/src/core/llm/openrouter-payload.test.ts
 * @description The OpenRouter `provider` block on the wire, through `callTool`.
 *
 * Every request is served by a stubbed `fetch`; the OpenRouter host is named in
 * the stubbed URL only, so no socket is ever opened. All four new env vars are
 * blanked in the baseline so an ambient shell value cannot leak into a case.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { ToolDefinition } from "./tool-call.js";

const TOOL: ToolDefinition = {
  name: "KGSchema",
  description: "Knowledge Graph Schema.",
  parameters: { type: "object", properties: {}, required: [] },
};

const OR_GATEWAY = "https://openrouter.ai/api/v1";
const NON_OR_GATEWAY = "https://chat.invalid/api/v1";

const BASELINE: NodeJS.ProcessEnv = {
  EXTRACTION_PROVIDER: "gateway",
  EXTRACTION_MODEL: "test-model",
  EXTRACTION_STRICT_SCHEMA: "auto",
  EMBEDDING_PROVIDER: "gateway",
  GATEWAY_URL: NON_OR_GATEWAY,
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
      content: [{ type: "tool_use", input: { triplets: [] } }],
      choices: [{ message: { tool_calls: [{ function: { arguments: '{"triplets":[]}' } }] } }],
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
async function importCallTool(env: NodeJS.ProcessEnv): Promise<typeof import("./tool-call.js").callTool> {
  vi.resetModules();
  for (const [name, value] of Object.entries({ ...BASELINE, ...env })) {
    vi.stubEnv(name, value ?? "");
  }
  const module = await import("./tool-call.js");
  return module.callTool;
}

/** One completed call: parsed body, raw JSON and fetch call count. */
async function callAndCapture(
  env: NodeJS.ProcessEnv,
): Promise<{ body: Record<string, unknown>; raw: string | undefined; calls: number }> {
  const capture = captureRequest();
  const callTool = await importCallTool(env);
  await callTool("prompt", TOOL);
  const body = capture.body();
  if (body === undefined) throw new Error("expected one captured request body");
  return { body, raw: capture.raw(), calls: capture.calls() };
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
    const callTool = await importCallTool({
      GATEWAY_URL: OR_GATEWAY,
      LLMWIKI_OPENROUTER_ONLY: "deepinfra",
      LLMWIKI_OPENROUTER_PROVIDER_ORDER: "cohere",
    });
    const error = await rejection(callTool("prompt", TOOL));
    const message = error.issues.map((issue) => issue.message).join(" ");
    expect(message).toContain("LLMWIKI_OPENROUTER_ONLY");
    expect(message).toContain("LLMWIKI_OPENROUTER_PROVIDER_ORDER");
    expect(capture.calls()).toBe(0);
  });

  it("rejects an invalid boolean with a ZodError naming the variable and sends nothing", async () => {
    const capture = captureRequest();
    const callTool = await importCallTool({
      GATEWAY_URL: OR_GATEWAY,
      LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: "sometimes",
    });
    const error = await rejection(callTool("prompt", TOOL));
    expect(error.issues.map((issue) => issue.path.join("."))).toContain(
      "LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS",
    );
    expect(error.issues.map((issue) => issue.message).join(" ")).toContain(
      "LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS",
    );
    expect(capture.calls()).toBe(0);
  });
});
