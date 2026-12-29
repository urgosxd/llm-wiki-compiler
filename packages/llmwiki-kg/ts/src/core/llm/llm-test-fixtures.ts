/**
 * @file packages/llmwiki-kg/ts/src/core/llm/llm-test-fixtures.ts
 * @description Env baseline, fetch stubs, fresh-module imports and assertion
 * helpers shared by the tool-call/complete wire suites, so one fixture change
 * is made once and copies cannot drift apart.
 *
 * Test support only: no production module imports this file, and no request
 * leaves the process — every helper stubs `fetch` before a call can run.
 */

import { expect, vi } from "vitest";
import { z } from "zod";

import type { ToolDefinition } from "./tool-call.js";

/** Minimal tool definition used by the wire tests. */
export const TOOL: ToolDefinition = {
  name: "KGSchema",
  description: "Knowledge Graph Schema.",
  parameters: { type: "object", properties: {}, required: [] },
};

/**
 * Env baseline: every relevant variable is pinned so an ambient shell value
 * cannot leak into a case; blank stands for unset in the parsers.
 */
const BASELINE_ENV: NodeJS.ProcessEnv = {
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

/** Stubs every baseline key plus `env` through `vi.stubEnv`. */
export function stubEnvironment(env: NodeJS.ProcessEnv): void {
  for (const [key, value] of Object.entries({ ...BASELINE_ENV, ...env })) {
    vi.stubEnv(key, value ?? "");
  }
}

/** A 200 JSON answer, shaped like what `postJson` reads. */
function okResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as unknown as Response;
}

export interface CapturedRequest {
  body: () => Record<string, unknown> | undefined;
  raw: () => string | undefined;
  calls: () => number;
}

const DUAL_SHAPE_RESPONSE = {
  content: [
    { type: "tool_use", input: { triplets: [] } },
    { type: "text", text: "ok" },
  ],
  choices: [
    { message: { content: "ok", tool_calls: [{ function: { arguments: '{"triplets":[]}' } }] } },
  ],
};

/** Stubs `fetch` recording every request body; answers both provider shapes. */
export function captureRequest(): CapturedRequest {
  let raw: string | undefined;
  let calls = 0;
  vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
    calls += 1;
    raw = typeof init?.body === "string" ? init.body : "{}";
    return okResponse(DUAL_SHAPE_RESPONSE);
  });
  return {
    body: () => (raw === undefined ? undefined : (JSON.parse(raw) as Record<string, unknown>)),
    raw: () => raw,
    calls: () => calls,
  };
}

/** Stubs `fetch` answering `body`; records raw request bodies as strings. */
export function stubJsonFetch(body: unknown): { bodies: string[]; calls: () => number } {
  const bodies: string[] = [];
  vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    return okResponse(body);
  });
  return { bodies, calls: () => bodies.length };
}

/** Resets modules, stubs `env`, and imports fresh llm modules bound to it. */
export async function freshLlmModules(env: NodeJS.ProcessEnv) {
  vi.resetModules();
  stubEnvironment(env);
  const [toolCall, complete, retry, errors] = await Promise.all([
    import("./tool-call.js"),
    import("./complete.js"),
    import("./retry.js"),
    import("./errors.js"),
  ]);
  return { toolCall, complete, retry, errors };
}

export interface CapturedCall {
  body: Record<string, unknown>;
  raw: string | undefined;
  calls: number;
}

async function capturedCall(
  env: NodeJS.ProcessEnv,
  invoke: (modules: Awaited<ReturnType<typeof freshLlmModules>>) => Promise<unknown>,
): Promise<CapturedCall> {
  const capture = captureRequest();
  const modules = await freshLlmModules(env);
  await invoke(modules);
  const body = capture.body();
  if (body === undefined) throw new Error("expected one captured request body");
  return { body, raw: capture.raw(), calls: capture.calls() };
}

/** One completed `callTool` request: parsed body, raw JSON and fetch call count. */
export async function callAndCapture(
  env: NodeJS.ProcessEnv,
  explicitMaxTokens?: number,
): Promise<CapturedCall> {
  return capturedCall(env, async ({ toolCall }) => {
    await toolCall.callTool("prompt", TOOL, explicitMaxTokens);
  });
}

/** One completed `complete` request: parsed body, raw JSON and fetch call count. */
export async function completeAndCapture(
  env: NodeJS.ProcessEnv,
  explicitMaxTokens?: number,
): Promise<CapturedCall> {
  return capturedCall(env, async ({ complete }) => {
    await complete.complete("prompt", explicitMaxTokens);
  });
}

/** Runs `withProviderRetry` over `callTool` for `env` and `body`, recording sleeps. */
export async function retriedCall(
  env: NodeJS.ProcessEnv,
  body: unknown,
  maxTokens?: number,
) {
  const capture = stubJsonFetch(body);
  const { toolCall, retry, errors } = await freshLlmModules(env);
  const sleeps: number[] = [];
  const outcome = await retry
    .withProviderRetry(() => toolCall.callTool("prompt", TOOL, maxTokens), {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    })
    .then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
  return { bodies: capture.bodies, sleeps, outcome, retry, errors };
}

/** Awaits a rejected call and narrows the rejection to a ZodError. */
async function rejection(promise: Promise<unknown>): Promise<z.ZodError> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  if (!(error instanceof z.ZodError)) throw new Error("expected a ZodError");
  return error;
}

/** Fresh modules for `env` whose `callTool` fails config validation with a ZodError. */
export async function configZodError(env: NodeJS.ProcessEnv): Promise<z.ZodError> {
  const { toolCall } = await freshLlmModules(env);
  return rejection(toolCall.callTool("prompt", TOOL));
}

/** Asserts a ZodError names `variable` in both its issue paths and messages. */
export function expectZodIssueNames(error: z.ZodError, variable: string): void {
  expect(error.issues.map((issue) => issue.path.join("."))).toContain(variable);
  expect(error.issues.map((issue) => issue.message).join(" ")).toContain(variable);
}

/** Asserts a payload has no top-level `reasoning_effort` key on the wire. */
export function expectNoReasoningEffort(
  body: Record<string, unknown>,
  raw: string | undefined,
): void {
  expect(Object.prototype.hasOwnProperty.call(body, "reasoning_effort")).toBe(false);
  expect(raw).not.toContain("reasoning_effort");
}

/** Asserts a payload carries neither `reasoning_effort` nor `reasoning`. */
export function expectNoReasoningFields(
  body: Record<string, unknown>,
  raw: string | undefined,
): void {
  expect(body).not.toHaveProperty("reasoning_effort");
  expect(body).not.toHaveProperty("reasoning");
  expect(raw).not.toContain("reasoning_effort");
}

/** Asserts a plain (non-budget) `LlmError` with no status and the exact message. */
export function expectPlainLlmError(
  error: unknown,
  errors: typeof import("./errors.js"),
  message: string,
): void {
  expect(error).toBeInstanceOf(errors.LlmError);
  expect(error).not.toBeInstanceOf(errors.LlmBudgetExhaustedError);
  expect((error as Error & { status?: number }).status).toBeUndefined();
  expect((error as Error).message).toBe(message);
}
