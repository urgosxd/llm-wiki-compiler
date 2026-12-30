/**
 * @file packages/llmwiki-kg/ts/src/core/llm/extraction-generation.ts
 * @description The resolved extraction generation ingredient: every deployment knob that reaches
 * the extraction request body and can change what the model returns — effective max tokens,
 * sampling temperature, effective reasoning effort and the resolved OpenRouter provider block.
 *
 * ## Why a resolved ingredient and not the raw environment
 *
 * The extraction version identities hash what the request actually carries, not how the operator
 * spelled the configuration. Two spellings that resolve to the same request — an unset
 * `LLMWIKI_KG_EXTRACTION_MAX_TOKENS` and an explicit `4096`, blank and absent reasoning effort, or
 * `LLMWIKI_OPENROUTER_*` on a host that is not `openrouter.ai` — must keep one identity, and any
 * value that DOES change the request must move it. Resolution happens here, once, at the route
 * boundary, so `core/extraction-versions.ts` stays pure: no configuration or environment read.
 *
 * ## What is deliberately not part of this ingredient
 *
 * - `TRANSIENT_ATTEMPTS` (`core/llm/retry.ts`): retries send byte-identical payloads; it changes
 *   how many attempts are made, never what a successful extraction produces.
 * - `LLMWIKI_KG_MAX_EXTRACTION_REQUESTS`: a route-level refusal brake, checked before a request is
 *   sent; it never alters a produced extraction.
 * - Endpoint URL and credentials: not generation semantics. The host matters only through whether
 *   the OpenRouter provider block applies, which the resolved block already captures.
 * - Raw `LLMWIKI_OPENROUTER_*` values on a non-OpenRouter host: inert, because the resolved block
 *   is `null` there.
 * - Hard-coded request literals (`tool_choice`, `parallel_tool_calls: false`, `stream: false`,
 *   `ANTHROPIC_VERSION`): code constants, not deployment knobs — no config symbol reads them.
 * - `response_format`: absent from the extraction request entirely, so there is nothing to hash.
 */
import { config } from "../../config.js";
import type { ExtractionReasoningEffort } from "../../config.js";
import { EXTRACTION_TEMPERATURE } from "./constants.js";
import { extractionEndpoint } from "./endpoints.js";
import { resolveOpenRouterProviderBlock } from "./openrouter-provider.js";
import type { OpenRouterProviderBlock } from "./openrouter-provider.js";

/** The generation knobs that reach the extraction request body, resolved. */
export interface ExtractionGenerationIdentity {
  /** Effective `max_tokens` sent on the extraction tool call. */
  readonly maxTokens: number;
  /** Sampling temperature sent on the extraction request. */
  readonly temperature: number;
  /** Effective top-level `reasoning_effort`, or `null` when unset and omitted from the request. */
  readonly reasoningEffort: string | null;
  /** Resolved OpenRouter `provider` block, or `null` when the endpoint host is not openrouter.ai. */
  readonly openRouterProvider: OpenRouterProviderBlock | null;
}

/**
 * The generation-related config fields this resolution reads, named exactly as `config.ts` names
 * them so a parsed `Config` satisfies the interface structurally.
 */
export interface ExtractionGenerationEnv {
  readonly LLMWIKI_KG_EXTRACTION_MAX_TOKENS: number;
  readonly LLMWIKI_KG_EXTRACTION_REASONING_EFFORT: ExtractionReasoningEffort | undefined;
  readonly LLMWIKI_OPENROUTER_ONLY: readonly string[] | undefined;
  readonly LLMWIKI_OPENROUTER_PROVIDER_ORDER: readonly string[] | undefined;
  readonly LLMWIKI_OPENROUTER_ALLOW_FALLBACKS: boolean | undefined;
  readonly LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS: boolean | undefined;
}

/**
 * Resolves the generation ingredient from explicit inputs — pure, no environment read.
 *
 * @param env - The parsed generation-related config fields.
 * @param endpoint - The resolved extraction request URL.
 * @param temperature - The sampling temperature sent on the request.
 * @returns The canonical generation ingredient.
 */
export function resolveExtractionGeneration(
  env: ExtractionGenerationEnv,
  endpoint: string,
  temperature: number,
): ExtractionGenerationIdentity {
  const provider = resolveOpenRouterProviderBlock(endpoint, {
    order: env.LLMWIKI_OPENROUTER_PROVIDER_ORDER,
    only: env.LLMWIKI_OPENROUTER_ONLY,
    allowFallbacks: env.LLMWIKI_OPENROUTER_ALLOW_FALLBACKS,
    requireParameters: env.LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS,
  });
  return {
    maxTokens: env.LLMWIKI_KG_EXTRACTION_MAX_TOKENS,
    temperature,
    reasoningEffort: env.LLMWIKI_KG_EXTRACTION_REASONING_EFFORT ?? null,
    openRouterProvider: provider ?? null,
  };
}

/**
 * {@link resolveExtractionGeneration} against the loaded configuration and the extraction endpoint
 * this process resolves, called once at the route boundary.
 *
 * @returns The generation ingredient for this deployment's extraction requests.
 */
export function extractionGenerationIdentity(): ExtractionGenerationIdentity {
  return resolveExtractionGeneration(config, extractionEndpoint().endpoint, EXTRACTION_TEMPERATURE);
}
