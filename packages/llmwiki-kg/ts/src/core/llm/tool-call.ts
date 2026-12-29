/**
 * @file packages/llmwiki-kg/ts/src/core/llm/tool-call.ts
 * @description Structured extraction: forcing a required tool call per provider.
 *
 * Split out of `core/llm_clients.ts` as its own unit because the two provider
 * bodies here are the most measurement-sensitive payloads in the port — every
 * field is LlamaIndex's default for the call `SchemaLLMPathExtractor` makes, and
 * changing any of them changes what the model returns.
 */

import { config } from "../../config.js";
import {
  ANTHROPIC_VERSION,
  EXTRACTION_TEMPERATURE,
  TRUNCATION_FINISH_REASON,
} from "./constants.js";
import { extractionEndpoint, extractionModel, extractionUsesAnthropicScheme } from "./endpoints.js";
import { LlmBudgetExhaustedError, LlmError } from "./errors.js";
import { asArray, asRecord, asString, postJson } from "./json.js";
import { openRouterProviderBlock } from "./openrouter-provider.js";
import { strictSchemaEnabled } from "./strict-policy.js";

/** A tool the model is required to call. */
export interface ToolDefinition {
  /** Function name, e.g. `KGSchema`. */
  readonly name: string;
  /** Function description. */
  readonly description: string;
  /** JSON Schema for the arguments. */
  readonly parameters: Record<string, unknown>;
}

/** The Anthropic request body: `input_schema`, not `parameters`. */
function anthropicToolPayload(prompt: string, tool: ToolDefinition, maxTokens: number): unknown {
  return {
    model: extractionModel(),
    max_tokens: maxTokens,
    temperature: EXTRACTION_TEMPERATURE,
    tools: [{ name: tool.name, description: tool.description, input_schema: tool.parameters }],
    tool_choice: { type: "tool", name: tool.name },
    messages: [{ role: "user", content: prompt }],
  };
}

/**
 * The OpenAI-compatible request body: `tool_choice: "required"`, no streaming.
 *
 * ## Why `strict` comes from a policy
 *
 * `strict: true` is what makes the schema binding rather than advisory. It cannot
 * be decided from the provider name alone, because `gateway` covers every
 * OpenAI-compatible endpoint and they disagree about the flag. The decision lives
 * in `strict-policy.ts`, and `EXTRACTION_STRICT_SCHEMA` lets the operator declare
 * that their gateway does support it.
 */
/**
 * `endpoint` is the already-resolved URL from {@link callTool}: the provider
 * block is added only when that host is OpenRouter and routing is configured,
 * so every other backend gets the exact same bytes as before.
 */
function openAiToolPayload(
  prompt: string,
  tool: ToolDefinition,
  maxTokens: number,
  endpoint: string,
): unknown {
  const strictSchema = strictSchemaEnabled();
  const provider = openRouterProviderBlock(endpoint);
  const reasoningEffort = config.LLMWIKI_KG_EXTRACTION_REASONING_EFFORT;
  return {
    messages: [{ role: "user", content: prompt }],
    stream: false,
    model: extractionModel(),
    temperature: EXTRACTION_TEMPERATURE,
    tools: [
      {
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
          ...(strictSchema ? { strict: true } : {}),
        },
      },
    ],
    tool_choice: "required",
    parallel_tool_calls: false,
    max_tokens: maxTokens,
    ...(reasoningEffort !== undefined ? { reasoning_effort: reasoningEffort } : {}),
    ...(provider ? { provider } : {}),
  };
}

/** Finds the `tool_use` block's `input` in an Anthropic message response. */
function anthropicToolArguments(body: unknown, endpoint: string): string {
  const content = asArray(asRecord(body)?.["content"]);
  for (const block of content ?? []) {
    const record = asRecord(block);
    if (record?.["type"] === "tool_use") {
      return JSON.stringify(record["input"] ?? {});
    }
  }
  throw new LlmError(`${endpoint} response has no tool_use block`, endpoint);
}

/** Longest `message.content` excerpt quoted in a no-tool-call error. */
const CONTENT_EXCERPT_LIMIT = 200;

/** Trimmed non-empty string, or `undefined` when absent, blank or not a string. */
function nonEmptyTrimmed(value: unknown): string | undefined {
  const text = asString(value)?.trim();
  return text === undefined || text === "" ? undefined : text;
}

/** Single-line, bounded excerpt of a string `message.content`. */
function contentExcerpt(value: unknown): string | undefined {
  const content = asString(value);
  if (content === undefined) return undefined;
  const singleLine = content.trim().replace(/\s+/g, " ");
  return singleLine === "" ? undefined : singleLine.slice(0, CONTENT_EXCERPT_LIMIT);
}

/**
 * The no-tool-call message: base text plus structured suffixes in fixed order
 * (`finish_reason`, `provider`, `content`), each only when that datum exists.
 * Never the whole body, usage, headers or request payload.
 */
function noToolCallMessage(
  record: Record<string, unknown> | undefined,
  choice: Record<string, unknown> | undefined,
  message: Record<string, unknown> | undefined,
  endpoint: string,
): string {
  const suffixes: string[] = [];
  const finishReason = nonEmptyTrimmed(choice?.["finish_reason"]);
  if (finishReason !== undefined) suffixes.push(`finish_reason=${finishReason}`);
  const provider = nonEmptyTrimmed(record?.["provider"]);
  if (provider !== undefined) suffixes.push(`provider=${provider}`);
  const excerpt = contentExcerpt(message?.["content"]);
  if (excerpt !== undefined) suffixes.push(`content=${excerpt}`);
  const base = `${endpoint} response contains no tool call`;
  return suffixes.length === 0 ? base : `${base}; ${suffixes.join("; ")}`;
}

/** First entry of `choices`, as a record, when present. */
function firstChoice(
  record: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  return asRecord(asArray(record?.["choices"])?.[0]);
}

/** First tool-call record of `message`, when present. */
function firstToolCall(
  message: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const toolCalls = asArray(message?.["tool_calls"]);
  return asRecord(toolCalls?.[0]);
}

/** Raw `function.arguments` string of a tool call, when present. */
function toolArguments(call: Record<string, unknown> | undefined): string | undefined {
  return asString(asRecord(call?.["function"])?.["arguments"]);
}

/** True when the choice ended because the output budget ran out. */
function endedByLength(choice: Record<string, unknown> | undefined): boolean {
  return asString(choice?.["finish_reason"]) === TRUNCATION_FINISH_REASON;
}

/**
 * Reads `choices[0].message.tool_calls[0].function.arguments`.
 *
 * Absent arguments with `finish_reason: "length"` mean the budget ran out
 * before the call was written, so it raises {@link LlmBudgetExhaustedError}
 * (not retried), mirroring `complete.ts`. A present tool call always wins.
 */
function openAiToolArguments(body: unknown, endpoint: string, maxTokens?: number): string {
  const record = asRecord(body);
  const choice = firstChoice(record);
  const message = asRecord(choice?.["message"]);
  const args = toolArguments(firstToolCall(message));
  if (args !== undefined) return args;
  // `error_on_no_tool_call=True` in Python. The extractor treats this as an
  // empty extraction for the chunk rather than failing the document; a
  // `length` finish is a budget defect instead, so it is not retried.
  if (endedByLength(choice)) {
    throw new LlmBudgetExhaustedError(endpoint, maxTokens);
  }
  throw new LlmError(noToolCallMessage(record, choice, message, endpoint), endpoint);
}

/**
 * Forces the model to answer by calling `tool`, and returns the raw
 * `function.arguments` string.
 *
 * This reproduces the exact request `SchemaLLMPathExtractor` makes through
 * LlamaIndex's `FunctionCallingProgram`: one user message, one tool,
 * `tool_choice: "required"`, `parallel_tool_calls: false`, `temperature: 0.1`,
 * `max_tokens: 4096` (or the opt-in env value), `stream: false`.
 *
 * ## Why the arguments come back as a string
 *
 * OpenAI-compatible providers send `arguments` as a JSON *string*, and some send
 * it truncated or with a wrapper sentence. Parsing is the extractor's job, in
 * `extraction.ts`, because a parse failure there is recoverable per chunk (the
 * oracle treats it as "no triplets for this chunk"), while a parse failure here
 * would take down the whole document.
 *
 * @returns the JSON text the model put in the tool call.
 * @throws {LlmError} when the model answered without a tool call. Python's
 *   `error_on_no_tool_call=True` raises the same condition; the extractor
 *   catches it and yields an empty result for that chunk.
 */
export async function callTool(
  prompt: string,
  tool: ToolDefinition,
  maxTokens?: number,
): Promise<string> {
  const { endpoint, apiKey } = extractionEndpoint();
  const resolvedMaxTokens = maxTokens ?? config.LLMWIKI_KG_EXTRACTION_MAX_TOKENS;

  if (extractionUsesAnthropicScheme()) {
    const { body } = await postJson(
      endpoint,
      { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
      anthropicToolPayload(prompt, tool, resolvedMaxTokens),
    );
    return anthropicToolArguments(body, endpoint);
  }

  const { body } = await postJson(
    endpoint,
    { authorization: `Bearer ${apiKey}` },
    openAiToolPayload(prompt, tool, resolvedMaxTokens, endpoint),
  );
  return openAiToolArguments(body, endpoint, resolvedMaxTokens);
}
