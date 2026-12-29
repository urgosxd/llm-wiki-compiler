/**
 * @file packages/llmwiki-kg/ts/src/core/llm/no-tool-call-probes.test.ts
 * @description Independent probes for S3/S4: enriched no-tool-call error,
 * length->budget mapping and the unchanged retry counts.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TOOL,
  expectPlainLlmError,
  freshLlmModules,
  retriedCall,
  stubJsonFetch,
} from "./llm-test-fixtures.js";

const ENDPOINT = "https://chat.invalid/api/v1/chat/completions";
const BASE_MESSAGE = `${ENDPOINT} response contains no tool call`;

/** Fresh modules for `env`, one stubbed fetch answering `body`. */
async function fresh(env: NodeJS.ProcessEnv, body: unknown) {
  const capture = stubJsonFetch(body);
  const modules = await freshLlmModules(env);
  return { ...modules, bodies: capture.bodies };
}

async function rejected(env: NodeJS.ProcessEnv, body: unknown, maxTokens?: number) {
  const mods = await fresh(env, body);
  const error = await mods.toolCall.callTool("prompt", TOOL, maxTokens).then(
    () => undefined,
    (e: unknown) => e,
  );
  if (error === undefined) throw new Error("expected callTool to reject");
  return { error, ...mods };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("no-tool-call message shape (S3)", () => {
  it("keeps the exact base message for a minimal body", async () => {
    for (const body of [{}, { choices: [] }, { choices: [{ message: {} }] }]) {
      const { error, errors } = await rejected({}, body);
      expectPlainLlmError(error, errors, BASE_MESSAGE);
    }
  });

  it("adds provider alone, trimmed, as the only suffix", async () => {
    const { error } = await rejected({}, { provider: "  Acme  ", choices: [] });
    expect((error as Error).message).toBe(`${BASE_MESSAGE}; provider=Acme`);
  });

  it("adds content alone, trimmed and collapsed to one line", async () => {
    const body = { choices: [{ message: { content: "\t some\r\n  multi\tline content  " } }] };
    const { error } = await rejected({}, body);
    expect((error as Error).message).toBe(`${BASE_MESSAGE}; content=some multi line content`);
  });
});

describe("no-tool-call content bounds and suffix order (S3)", () => {
  it("slices a 250-char content to 200 chars", async () => {
    const content = `${"z".repeat(250)}OVERFLOW`;
    const { error } = await rejected({}, { choices: [{ message: { content } }] });
    expect((error as Error).message).toBe(`${BASE_MESSAGE}; content=${"z".repeat(200)}`);
  });

  it("omits whitespace-only content", async () => {
    const body = { choices: [{ message: { content: " \n\t\r " } }] };
    const { error } = await rejected({}, body);
    expect((error as Error).message).toBe(BASE_MESSAGE);
  });

  it("omits array and object content without serializing them", async () => {
    const bodies = [
      { choices: [{ message: { content: [{ type: "text", text: "hi" }] } }] },
      { choices: [{ message: { content: { text: "hi" } } }] },
    ];
    for (const body of bodies) {
      const { error } = await rejected({}, body);
      expect((error as Error).message).toBe(BASE_MESSAGE);
    }
  });

  it("emits finish_reason, provider, content in that exact order", async () => {
    const body = {
      provider: "Acme",
      choices: [{ finish_reason: "stop", message: { content: "boom" } }],
    };
    const { error } = await rejected({}, body);
    expect((error as Error).message).toBe(
      `${BASE_MESSAGE}; finish_reason=stop; provider=Acme; content=boom`,
    );
  });
});

describe("finish_reason length maps to budget exhaustion (S3)", () => {
  it("mirrors complete.ts truncation message for the default budget", async () => {
    const body = { choices: [{ finish_reason: "length", message: { content: null } }] };
    const { error, errors, complete } = await rejected({}, body);
    expect(error).toBeInstanceOf(errors.LlmBudgetExhaustedError);
    expect((error as Error & { status?: number }).status).toBe(502);
    let completeError: unknown;
    try {
      complete.chatMessageContent(body, ENDPOINT, 4096);
    } catch (e) {
      completeError = e;
    }
    expect((error as Error).message).toBe((completeError as Error).message);
    expect((error as Error).message).toContain('finish_reason: "length"');
    expect((error as Error).message).toContain("max_tokens=4096");
  });

  it("uses an explicit maxTokens argument and keeps env precedence", async () => {
    const body = { choices: [{ finish_reason: "length", message: { content: null } }] };
    const argWin = await rejected({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192" }, body, 2048);
    expect((argWin.error as Error).message).toContain("max_tokens=2048");
    const envWin = await rejected({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192" }, body);
    expect((envWin.error as Error).message).toContain("max_tokens=8192");
  });
});

describe("retry counts for length vs non-length (S4)", () => {
  it("length makes one fetch and zero sleeps", async () => {
    const body = { provider: "Acme", choices: [{ finish_reason: "length", message: { content: null } }] };
    const { outcome, bodies, sleeps, errors } = await retriedCall({}, body);
    if (outcome.ok) throw new Error("expected the retried call to fail");
    expect(outcome.error).toBeInstanceOf(errors.LlmBudgetExhaustedError);
    expect(bodies).toHaveLength(1);
    expect(sleeps).toHaveLength(0);
  });

  it("non-length no-tool-call makes 3 fetches and 2 sleeps", async () => {
    const body = {
      provider: "Acme",
      choices: [{ finish_reason: "stop", message: { content: "no tool" } }],
    };
    const { outcome, bodies, sleeps, retry } = await retriedCall({}, body);
    if (outcome.ok) throw new Error("expected the retried call to fail");
    const enriched = `${BASE_MESSAGE}; finish_reason=stop; provider=Acme; content=no tool`;
    expect(outcome.error).toBeInstanceOf(retry.ProviderUnavailableError);
    expect(bodies).toHaveLength(3);
    expect(new Set(bodies).size).toBe(1);
    expect(sleeps).toHaveLength(2);
    expect((outcome.error as Error).message).toContain(enriched);
    expect((outcome.error as Error).message.startsWith("provider unavailable after 3 attempts: ")).toBe(true);
  });
});

describe("successful tool call with length stays successful (S3)", () => {
  it("returns tool call arguments even when finish_reason is length", async () => {
    const body = {
      choices: [
        { finish_reason: "length", message: { tool_calls: [{ function: { arguments: '{"a":1}' } }] } },
      ],
    };
    const mods = await fresh({}, body);
    const args = await mods.toolCall.callTool("prompt", TOOL);
    expect(args).toBe('{"a":1}');
    expect(mods.bodies).toHaveLength(1);
  });
});

describe("blank finish_reason and 200-char boundary (S3)", () => {
  it("omits blank finish_reason and caps content at exactly 200 chars", async () => {
    const body = {
      provider: "Acme",
      choices: [{ finish_reason: "   ", message: { content: "q".repeat(201) } }],
    };
    const { error } = await rejected({}, body);
    expect((error as Error).message).toBe(
      `${BASE_MESSAGE}; provider=Acme; content=${"q".repeat(200)}`,
    );
  });

  it("omits non-string finish_reason and content", async () => {
    const body = { choices: [{ finish_reason: 42, message: { content: 7 } }] };
    const { error } = await rejected({}, body);
    expect((error as Error).message).toBe(BASE_MESSAGE);
  });
});

describe("length error never leaks provider or content (S3)", () => {
  it("throws the truncation message without provider/content suffixes", async () => {
    const body = {
      provider: "Acme",
      choices: [{ finish_reason: "length", message: { content: "SECRET_TEXT" } }],
    };
    const { error, errors } = await rejected({}, body);
    expect(error).toBeInstanceOf(errors.LlmBudgetExhaustedError);
    expect((error as Error).message).toBe(
      `${ENDPOINT} exhausted its output budget before answering (max_tokens=4096, finish_reason: "length")`,
    );
    expect((error as Error).message).not.toContain("SECRET_TEXT");
    expect((error as Error).message).not.toContain("Acme");
  });
});
