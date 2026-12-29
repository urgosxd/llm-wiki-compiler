/**
 * @file packages/llmwiki-kg/ts/src/core/llm/complete.ts
 * @description Single-prompt text completion, with provider differences hidden.
 *
 * Split out of `core/llm_clients.ts` as its own unit because it is the only path
 * that returns free text rather than structured data, and it carries the two
 * response readers (`choices[0].message.content`, Anthropic `text` blocks) that
 * nothing else needs.
 */

import { config } from "../../config.js";
import {
  ANTHROPIC_VERSION,
  DEFAULT_MAX_TOKENS,
} from "./constants.js";
import {
  extractionEndpoint,
  extractionModel,
  extractionUsesAnthropicScheme,
} from "./endpoints.js";
import { LlmBudgetExhaustedError, LlmError } from "./errors.js";
import { asArray, asRecord, asString, postJson } from "./json.js";

/**
 * `finish_reason` a provider sets when `max_tokens` ran out mid-answer.
 *
 * The same reason a model that never reached its answer reports, which is why the
 * budget and not the length is what a 200 with no `content` is blamed on.
 */
const TRUNCATION_FINISH_REASON = "length";

// ---------------------------------------------------------------------------
// Plain text completion
// ---------------------------------------------------------------------------

/**
 * Single-prompt text completion, provider differences hidden from callers.
 *
 * Returns the model's answer as a plain string, trimmed — Python does the same
 * (`.strip()`) so a description written straight to the database has no
 * incidental leading or trailing whitespace.
 *
 * Used by {@link synthesizeEntityDescriptions} in `extraction.ts`, and by the
 * `/context`, page-generation and synthesis endpoints of later slices, exactly
 * as `complete()` is used in Python.
 *
 * @param prompt the complete prompt; there is no separate system message,
 *   matching the Python callers, which all pass a single user message.
 * @param maxTokens response budget. `300` for description synthesis.
 */
export async function complete(
  prompt: string,
  maxTokens: number = DEFAULT_MAX_TOKENS,
): Promise<string> {
  const { endpoint, apiKey } = extractionEndpoint();

  // The WIRE SHAPE is decided the same way `tool-call.ts` decides it: an
  // injected chat backend is OpenAI-compatible by construction, so reading
  // `config.EXTRACTION_PROVIDER` here would post an Anthropic body and
  // `x-api-key` header to the descriptor's OpenAI-compatible endpoint.
  if (extractionUsesAnthropicScheme()) {
    const { body } = await postJson(
      endpoint,
      { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
      {
        model: extractionModel(),
        max_tokens: maxTokens,
        messages: [{ role: "user", content: prompt }],
      },
    );
    return anthropicText(body, endpoint).trim();
  }

  const reasoningEffort = config.LLMWIKI_KG_EXTRACTION_REASONING_EFFORT;
  const { body } = await postJson(
    endpoint,
    { authorization: `Bearer ${apiKey}` },
    {
      model: extractionModel(),
      max_tokens: maxTokens,
      messages: [{ role: "user", content: prompt }],
      ...(reasoningEffort !== undefined ? { reasoning_effort: reasoningEffort } : {}),
    },
  );
  return chatMessageContent(body, endpoint, maxTokens).trim();
}

/**
 * `response.choices[0].message.content` from an OpenAI-compatible body.
 *
 * Python reads the same path and would raise `IndexError`/`AttributeError` on a
 * missing one; here it is a typed error the route layer renders. A body the
 * provider truncated on `max_tokens` is the one case that is not an unknown
 * failure: it is a budget that was too small, and it says so with its own status
 * (see {@link LlmBudgetExhaustedError}) instead of the opaque 500 a status-less
 * error used to become.
 *
 * @param body the provider payload, still untyped.
 * @param endpoint the URL these bytes came from, for the log.
 * @param maxTokens the budget the request asked for, when the caller knows it.
 */
export function chatMessageContent(
  body: unknown,
  endpoint: string,
  maxTokens?: number,
): string {
  const choices = asArray(asRecord(body)?.["choices"]);
  const choice = asRecord(choices?.[0]);
  const message = asRecord(choice?.["message"]);
  const content = asString(message?.["content"]);
  if (content === undefined) {
    if (asString(choice?.["finish_reason"]) === TRUNCATION_FINISH_REASON) {
      throw new LlmBudgetExhaustedError(endpoint, maxTokens);
    }
    throw new LlmError(
      `${endpoint} response has no choices[0].message.content`,
      endpoint,
    );
  }
  return content;
}

/** Joins the `text` blocks of an Anthropic message response. */
export function anthropicText(body: unknown, endpoint: string): string {
  const content = asArray(asRecord(body)?.["content"]);
  if (content === undefined) {
    throw new LlmError(`${endpoint} response has no content array`, endpoint);
  }
  const parts: string[] = [];
  for (const block of content) {
    const text = asString(asRecord(block)?.["text"]);
    if (text !== undefined) {
      parts.push(text);
    }
  }
  return parts.join("");
}
