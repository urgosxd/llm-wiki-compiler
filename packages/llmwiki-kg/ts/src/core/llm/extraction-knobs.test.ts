/**
 * @file packages/llmwiki-kg/ts/src/core/llm/extraction-knobs.test.ts
 * @description Opt-in extraction knobs: env parsing, tool-call payload and precedence.
 *
 * Every request is served by a stubbed `fetch`; both KG knob env vars are blanked
 * in the baseline so an ambient shell value cannot leak into a case.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { parseConfig } from "../../config.js";
import {
  callAndCapture,
  captureRequest,
  configZodError,
  expectNoReasoningEffort,
  expectNoReasoningFields,
  expectZodIssueNames,
} from "./llm-test-fixtures.js";

const ANTHROPIC_ENV: NodeJS.ProcessEnv = {
  EXTRACTION_PROVIDER: "anthropic",
  ANTHROPIC_API_KEY: "test-key",
};

/** Runs `parseConfig` and returns the ZodError it throws. */
function parseError(env: NodeJS.ProcessEnv): z.ZodError {
  try {
    parseConfig(env);
  } catch (error) {
    if (error instanceof z.ZodError) return error;
    throw error;
  }
  throw new Error("expected a ZodError");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("KG extraction knob env parsing (S2)", () => {
  it("parses max_tokens as a positive integer and falls back to 4096", () => {
    expect(typeof parseConfig({}).LLMWIKI_KG_EXTRACTION_MAX_TOKENS).toBe("number");
    expect(parseConfig({}).LLMWIKI_KG_EXTRACTION_MAX_TOKENS).toBe(4096);
    const withValue = (value: string) =>
      parseConfig({ LLMWIKI_KG_EXTRACTION_MAX_TOKENS: value }).LLMWIKI_KG_EXTRACTION_MAX_TOKENS;
    expect(withValue(" 8192 ")).toBe(8192);
    for (const invalid of ["", "   ", "0", "-5", "1.5", "abc"]) expect(withValue(invalid)).toBe(4096);
  });

  it("normalizes reasoning effort and leaves it undefined when unset", () => {
    const withValue = (value?: string) =>
      parseConfig({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: value })
        .LLMWIKI_KG_EXTRACTION_REASONING_EFFORT;
    expect(withValue()).toBeUndefined();
    expect(withValue("")).toBeUndefined();
    expect(withValue("   ")).toBeUndefined();
    for (const value of ["none", "minimal", "low", "medium", "high", "xhigh"]) {
      expect(withValue(` ${value.toUpperCase()} `)).toBe(value);
    }
  });

  it("rejects an invalid reasoning effort with a ZodError naming the variable", () => {
    const error = parseError({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "extreme" });
    const paths = error.issues.map((issue) => issue.path.join("."));
    const message = error.issues.map((issue) => issue.message).join(" ");
    expect(paths).toContain("LLMWIKI_KG_EXTRACTION_REASONING_EFFORT");
    expect(message).toContain("LLMWIKI_KG_EXTRACTION_REASONING_EFFORT");
  });
});

describe("KG extraction tool-call payload (S2)", () => {
  it("pins max_tokens=4096 and omits reasoning_effort when both knobs are unset", async () => {
    const { body, raw, calls } = await callAndCapture({});
    expect(body["max_tokens"]).toBe(4096);
    expectNoReasoningEffort(body, raw);
    expect(calls).toBe(1);
  });

  it("emits the env max_tokens and top-level reasoning_effort when set", async () => {
    const { body, raw } = await callAndCapture({
      LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192",
      LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: " HIGH ",
    });
    expect(body["max_tokens"]).toBe(8192);
    expect(body["reasoning_effort"]).toBe("high");
    expect(body).not.toHaveProperty("reasoning");
    expect(raw).toContain('"reasoning_effort":"high"');
  });

  it("gives an explicit callTool maxTokens argument precedence over the env value", async () => {
    const { body, calls } = await callAndCapture(
      { LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192" },
      2048,
    );
    expect(body["max_tokens"]).toBe(2048);
    expect(calls).toBe(1);
  });

  it("keeps an explicit callTool maxTokens argument working when env is unset", async () => {
    const { body } = await callAndCapture({}, 2048);
    expect(body["max_tokens"]).toBe(2048);
  });
});

describe("KG extraction knob fail-fast before any request (S2)", () => {
  it("rejects an invalid reasoning effort before sending and never calls fetch", async () => {
    const capture = captureRequest();
    const error = await configZodError({ LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "turbo" });
    expectZodIssueNames(error, "LLMWIKI_KG_EXTRACTION_REASONING_EFFORT");
    expect(capture.calls()).toBe(0);
  });
});

describe("Anthropic tool-call takes the KG max_tokens env but never reasoning_effort (S2)", () => {
  it("applies the KG env max_tokens on Anthropic and never emits reasoning_effort", async () => {
    const { body, raw } = await callAndCapture({
      ...ANTHROPIC_ENV,
      LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192",
      LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: "high",
    });
    expect(body["max_tokens"]).toBe(8192);
    expectNoReasoningFields(body, raw);
  });

  it("lets an explicit maxTokens argument override the KG env on Anthropic", async () => {
    const { body } = await callAndCapture(
      { ...ANTHROPIC_ENV, LLMWIKI_KG_EXTRACTION_MAX_TOKENS: "8192" },
      2048,
    );
    expect(body["max_tokens"]).toBe(2048);
  });

  it("keeps 4096 and a byte-identical payload when the env is unset or blank", async () => {
    const unset = await callAndCapture({
      ...ANTHROPIC_ENV,
      LLMWIKI_KG_EXTRACTION_MAX_TOKENS: undefined,
    });
    const blank = await callAndCapture(ANTHROPIC_ENV);
    expect(blank.body["max_tokens"]).toBe(4096);
    expect(blank.raw).toBe(unset.raw);
    expect(unset.raw).not.toContain("reasoning_effort");
  });
});
