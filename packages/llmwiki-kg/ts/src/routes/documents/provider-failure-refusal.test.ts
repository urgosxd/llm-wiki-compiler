/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/provider-failure-refusal.test.ts
 * @description The pure half of the `503 provider_unavailable` refusal (S1, S2): which provider
 * configuration variable is named as empty, and how one provider failure composes its detail.
 *
 * ## Why these cases are not all routed through the HTTP surface
 *
 * The route suite (`replace-provider-failure.test.ts`) proves the refusal reaches the wire with zero
 * database changes for the failures a stub can produce. These cases pin the composition rules that
 * a route cannot reach at all: the openai/anthropic provider branches, the wiki-credential bridge,
 * a configuration the schema itself rejects, and the exact truncation boundary.
 */
import { expect, it } from "vitest";

import { LlmBudgetExhaustedError, LlmError } from "../../core/llm/errors.js";
import { ProviderUnavailableError } from "../../core/llm/retry.js";
import {
  MAX_PROVIDER_CAUSE_LENGTH,
  missingProviderEnv,
  providerFailureRefusal,
} from "./provider-failure-refusal.js";

/** The endpoint every unit case names, which no refusal may repeat. */
const ENDPOINT = "https://gateway.invalid/v1/embeddings";

/** A complete `gateway` deployment: every variable the provider stage resolves is set. */
const GATEWAY_ENV: Readonly<Record<string, string>> = {
  EMBEDDING_PROVIDER: "gateway",
  EXTRACTION_PROVIDER: "gateway",
  GATEWAY_URL: "https://gateway.invalid/v1",
  GATEWAY_API_KEY: "test-key-not-a-credential",
  EMBEDDING_MODEL: "hf:nomic-ai/nomic-embed-text-v1.5",
  EMBEDDING_DIM: "768",
  EXTRACTION_MODEL: "hf:deepseek-ai/DeepSeek-V4.1-Flash-1017",
};

/** The base environment with the named variables overridden; never the ambient `process.env`. */
function envOf(overrides: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv {
  return { ...GATEWAY_ENV, ...overrides };
}

/**
 * The refusal one `401` provider message composes, asserted to leak nothing and answer exactly.
 *
 * @param message - What the provider wrote after `answered 401: `.
 * @param expected - The exact `detail` the refusal must answer.
 * @param leaked - The fragment of `message` that must NOT survive into the refusal.
 */
function refusalFor401(message: string, expected: string, leaked: string): void {
  const error = new LlmError(`${ENDPOINT} answered 401: ${message}`, ENDPOINT, 401);
  const refusal = providerFailureRefusal(error, envOf({}));
  expect(JSON.stringify(refusal)).not.toContain(leaked);
  expect(refusal?.detail).toBe(expected);
}

it("missingProviderEnv answers null when both provider sides are configured", () => {
  expect(missingProviderEnv(envOf({}))).toBeNull();
});

it("missingProviderEnv names the empty gateway embeddings key", () => {
  const env = envOf({ GATEWAY_EMBEDDINGS_API_KEY: "", GATEWAY_API_KEY: "" });
  expect(missingProviderEnv(env)).toBe("GATEWAY_EMBEDDINGS_API_KEY");
});

it("missingProviderEnv names the empty gateway embeddings base URL", () => {
  const env = envOf({ GATEWAY_EMBEDDINGS_BASE_URL: "", GATEWAY_URL: "" });
  expect(missingProviderEnv(env)).toBe("GATEWAY_EMBEDDINGS_BASE_URL");
});

it("missingProviderEnv names the empty extraction gateway key", () => {
  const env = envOf({ GATEWAY_EMBEDDINGS_API_KEY: "embeddings-key", GATEWAY_API_KEY: "" });
  expect(missingProviderEnv(env)).toBe("GATEWAY_API_KEY");
});

it("missingProviderEnv names OPENAI_API_KEY for the openai provider", () => {
  const env = envOf({
    EMBEDDING_PROVIDER: "openai",
    EXTRACTION_PROVIDER: "openai",
    OPENAI_API_KEY: "",
  });
  expect(missingProviderEnv(env)).toBe("OPENAI_API_KEY");
});

it("missingProviderEnv names ANTHROPIC_API_KEY for the anthropic extraction provider", () => {
  const env = envOf({ EXTRACTION_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "" });
  expect(missingProviderEnv(env)).toBe("ANTHROPIC_API_KEY");
});

it("missingProviderEnv judges the bridged environment the config singleton resolves from", () => {
  const wikiOnly: NodeJS.ProcessEnv = {
    LLMWIKI_PROVIDER: "openai",
    OPENAI_EMBEDDINGS_BASE_URL: "https://wiki.invalid/v1",
    OPENAI_EMBEDDINGS_API_KEY: "wiki-key",
    EXTRACTION_PROVIDER: "openai",
    OPENAI_API_KEY: "",
    EMBEDDING_DIM: "768",
  };
  expect(missingProviderEnv(wikiOnly)).toBe("OPENAI_API_KEY");
  expect(missingProviderEnv({ ...wikiOnly, OPENAI_API_KEY: "extraction-key" })).toBeNull();
});

it("missingProviderEnv answers null for a configuration the schema itself rejects", () => {
  expect(missingProviderEnv(envOf({ EMBEDDING_PROVIDER: "bogus" }))).toBeNull();
});

it("providerFailureRefusal maps a status-less LlmError to 503 provider_unavailable", () => {
  const error = new LlmError(
    `${ENDPOINT} request failed: connect ECONNREFUSED 127.0.0.1:1`,
    ENDPOINT,
  );
  expect(providerFailureRefusal(error, envOf({}))).toEqual({
    status: 503,
    code: "provider_unavailable",
    detail: "The provider call failed: connect ECONNREFUSED 127.0.0.1:1.",
  });
});

it("providerFailureRefusal reports a non-2xx provider status as text, never as the HTTP status", () => {
  const error = new LlmError(`${ENDPOINT} answered 418: teapot`, ENDPOINT, 418);
  const refusal = providerFailureRefusal(error, envOf({}));
  expect(refusal).toEqual({
    status: 503,
    code: "provider_unavailable",
    detail: "The provider answered HTTP 418: teapot.",
  });
  expect(JSON.stringify(refusal)).not.toContain(ENDPOINT);
});

it("providerFailureRefusal scrubs secrets, credential-bearing URLs and the endpoint out of the cause", () => {
  const planted = "sk-test-planted-secret";
  const env = envOf({ GATEWAY_EMBEDDINGS_API_KEY: planted });
  const error = new LlmError(
    `${ENDPOINT} answered 401: rejected key ${planted} ` +
      `(credential https://user:${planted}@api.invalid/v1) for this request`,
    ENDPOINT,
    401,
  );
  const refusal = providerFailureRefusal(error, env);
  expect(refusal).toEqual({
    status: 503,
    code: "provider_unavailable",
    detail: "The provider answered HTTP 401: rejected key [REDACTED] (credential ) for this request.",
  });
  expect(JSON.stringify(refusal)).not.toContain(planted);
  expect(JSON.stringify(refusal)).not.toContain("api.invalid");
});

it("providerFailureRefusal truncates the cause to MAX_PROVIDER_CAUSE_LENGTH characters plus an ellipsis", () => {
  const long = "x".repeat(MAX_PROVIDER_CAUSE_LENGTH + 50);
  const error = new LlmError(`${ENDPOINT} request failed: ${long}`, ENDPOINT);
  const refusal = providerFailureRefusal(error, envOf({}));
  expect(MAX_PROVIDER_CAUSE_LENGTH).toBe(200);
  expect(refusal?.detail).toBe(
    `The provider call failed: ${"x".repeat(MAX_PROVIDER_CAUSE_LENGTH)}…`,
  );
});

it("providerFailureRefusal reads the provider status out of a retry-exhausted failure", () => {
  const leaf = new LlmError(`${ENDPOINT} answered 500: upstream exploded`, ENDPOINT, 500);
  const exhausted = new ProviderUnavailableError("provider unavailable after 3 attempts", [leaf]);
  const outer = new ProviderUnavailableError("extraction failed for all 1 chunk(s)", [exhausted]);
  expect(providerFailureRefusal(outer, envOf({}))).toEqual({
    status: 503,
    code: "provider_unavailable",
    detail: "The provider answered HTTP 500: upstream exploded.",
  });
});

it("providerFailureRefusal leaves LlmBudgetExhaustedError to the terminal error middleware", () => {
  const error = new LlmBudgetExhaustedError(
    "https://gateway.invalid/v1/chat/completions",
    4096,
  );
  expect(providerFailureRefusal(error, envOf({}))).toBeNull();
});

it("providerFailureRefusal never swallows an unrelated error", () => {
  expect(providerFailureRefusal(new TypeError("boom"), envOf({}))).toBeNull();
});

it("providerFailureRefusal names the empty provider variable when configuration is missing", () => {
  const env = envOf({ GATEWAY_EMBEDDINGS_API_KEY: "", GATEWAY_API_KEY: "" });
  const error = new LlmError(`${ENDPOINT} request failed: Failed to parse URL`, ENDPOINT);
  expect(providerFailureRefusal(error, env)).toEqual({
    status: 503,
    code: "provider_unavailable",
    detail: "Provider is not configured: GATEWAY_EMBEDDINGS_API_KEY is empty. Set it and retry.",
  });
});

it("S2 blocker: redacts a token-shaped secret not present in the environment", () => {
  refusalFor401(
    "Incorrect API key provided: sk-proj-UNKNOWN999. Check your key.",
    "The provider answered HTTP 401: Incorrect API key provided: [REDACTED]. Check your key.",
    "sk-proj-UNKNOWN999",
  );
});

it("S2 blocker: redacts a bare token= value outside a URL or header", () => {
  refusalFor401(
    "invalid token=abc123secret",
    "The provider answered HTTP 401: invalid token=[REDACTED].",
    "abc123secret",
  );
});

it("removes a non-HTTP credential-bearing URL from the cause as a whole", () => {
  const error = new LlmError(
    `${ENDPOINT} answered 500: cannot reach postgres://operator:url-pass@db.internal:5432/aks`,
    ENDPOINT,
    500,
  );
  const refusal = providerFailureRefusal(error, envOf({}));
  expect(refusal?.detail).toBe("The provider answered HTTP 500: cannot reach.");
  expect(JSON.stringify(refusal)).not.toContain("db.internal");
});

it("answers a sentence without a dangling period when the provider message is empty", () => {
  const error = new LlmError(`${ENDPOINT} request failed: `, ENDPOINT);
  expect(providerFailureRefusal(error, envOf({}))).toEqual({
    status: 503,
    code: "provider_unavailable",
    detail: "The provider call failed.",
  });
});

it("S2 recheck: redacts an uppercase vendor-token prefix", () => {
  refusalFor401(
    "Incorrect API key: SK-proj-UNKNOWN999",
    "The provider answered HTTP 401: Incorrect API key: [REDACTED].",
    "UNKNOWN999",
  );
});

it("S2 recheck: redacts a vendor token glued to a word character", () => {
  refusalFor401(
    "bad prefix_sk-proj-UNKNOWN999 here",
    "The provider answered HTTP 401: bad prefix_[REDACTED] here.",
    "UNKNOWN999",
  );
});

it("S2 recheck: redacts a JSON credential assignment", () => {
  refusalFor401(
    '{"token":"opaque123secret"}',
    'The provider answered HTTP 401: {"token":"[REDACTED]"}.',
    "opaque123secret",
  );
});

it("S1(i): names the empty variable for every provider arm and never its value", () => {
  const configured: NodeJS.ProcessEnv = { ...GATEWAY_ENV, GATEWAY_EMBEDDINGS_API_KEY: "k" };
  expect(missingProviderEnv(configured)).toBeNull();
  expect(missingProviderEnv({ ...configured, GATEWAY_EMBEDDINGS_API_KEY: "", GATEWAY_API_KEY: "" }))
    .toBe("GATEWAY_EMBEDDINGS_API_KEY");
  expect(missingProviderEnv({ ...configured, GATEWAY_EMBEDDINGS_BASE_URL: "", GATEWAY_URL: "" }))
    .toBe("GATEWAY_EMBEDDINGS_BASE_URL");
  expect(missingProviderEnv({ ...configured, GATEWAY_API_KEY: "" })).toBe("GATEWAY_API_KEY");
});

it("S2: a provider 503 is still answered 503 provider_unavailable, not echoed as a bare status", () => {
  const refusal = providerFailureRefusal(
    new LlmError("https://gw/v1 answered 503: upstream busy", "https://gw/v1", 503),
    envOf({}),
  );
  expect(refusal).toEqual({
    status: 503,
    code: "provider_unavailable",
    detail: "The provider answered HTTP 503: upstream busy.",
  });
});

it("S2: a cause of exactly MAX_PROVIDER_CAUSE_LENGTH is kept whole and one character more is cut", () => {
  const atBound = new LlmError(
    `${ENDPOINT} request failed: ${"x".repeat(MAX_PROVIDER_CAUSE_LENGTH)}`,
    ENDPOINT,
  );
  expect(providerFailureRefusal(atBound, envOf({}))?.detail).toBe(
    `The provider call failed: ${"x".repeat(MAX_PROVIDER_CAUSE_LENGTH)}.`,
  );
  const over = new LlmError(
    `${ENDPOINT} request failed: ${"x".repeat(MAX_PROVIDER_CAUSE_LENGTH + 1)}`,
    ENDPOINT,
  );
  expect(providerFailureRefusal(over, envOf({}))?.detail).toBe(
    `The provider call failed: ${"x".repeat(MAX_PROVIDER_CAUSE_LENGTH)}…`,
  );
});

it("S2: a rate-limited provider is answered 503 provider_unavailable, never 429", () => {
  const refusal = providerFailureRefusal(
    new LlmError("https://gw/v1 answered 429: rate limited", "https://gw/v1", 429),
    envOf({}),
  );
  expect(refusal).toEqual({
    status: 503,
    code: "provider_unavailable",
    detail: "The provider answered HTTP 429: rate limited.",
  });
});

it("S2: an exhausted budget inside a retry wrapper stays the terminal middleware's 502", () => {
  const exhausted = new ProviderUnavailableError("all failed", [
    new LlmBudgetExhaustedError(ENDPOINT, 1024),
  ]);
  expect(providerFailureRefusal(exhausted, envOf({}))).toBeNull();
});
