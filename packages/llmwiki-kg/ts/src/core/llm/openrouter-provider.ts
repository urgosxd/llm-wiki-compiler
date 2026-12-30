/**
 * @file packages/llmwiki-kg/ts/src/core/llm/openrouter-provider.ts
 * @description OpenRouter host detection and the configurable `provider` block.
 *
 * ## Why a policy module and not an inline conditional
 *
 * OpenRouter routes a request across providers unless the caller constrains it.
 * Some of those providers ignore `tool_choice: "required"` and answer HTTP 200
 * with no tool call, which is indistinguishable from a model failure. The fix
 * is an OpenRouter-specific `provider` object in the request body, and it must
 * appear ONLY on OpenRouter requests: any other OpenAI-compatible endpoint
 * rejects unknown fields, and Anthropic has no such concept.
 *
 * ## Why nothing is defaulted
 *
 * Existing deployments must keep sending the exact payload they send today, so
 * with no routing variable set the block is `undefined` and the payload builder
 * adds no key at all. The operator opts in per deployment.
 *
 * The host check is the EXACT hostname `openrouter.ai`, not a substring: an
 * OpenAI-compatible gateway on another host must never receive the field.
 */

import { config } from "../../config.js";

/** The `provider` block OpenRouter accepts, carrying only configured keys. */
export interface OpenRouterProviderBlock {
  readonly order?: readonly string[];
  readonly only?: readonly string[];
  readonly allow_fallbacks?: boolean;
  readonly require_parameters?: boolean;
}

/** Routing choices a caller may configure; unset keys are omitted. */
export interface OpenRouterProviderSettings {
  readonly order?: readonly string[] | undefined;
  readonly only?: readonly string[] | undefined;
  readonly allowFallbacks?: boolean | undefined;
  readonly requireParameters?: boolean | undefined;
}

/** The exact hostname whose requests accept the `provider` block. */
const OPENROUTER_HOSTNAME = "openrouter.ai";

/**
 * True when `endpoint` names the exact `openrouter.ai` hostname.
 *
 * Path and port never change the hostname match, subdomains do not match, and
 * an unparseable URL is not an OpenRouter endpoint — this predicate never throws.
 *
 * @param endpoint - The resolved request URL.
 * @returns True only for the exact OpenRouter hostname.
 */
export function isOpenRouterEndpoint(endpoint: string): boolean {
  try {
    return new URL(endpoint).hostname === OPENROUTER_HOSTNAME;
  } catch {
    return false;
  }
}

/**
 * Builds the provider block with only the keys that are set, in stable order.
 *
 * An explicit `false` is a configured value and must be emitted (`allow_fallbacks:
 * false` is how production forbids fallbacks); an unset key is omitted rather
 * than serialized as `undefined`. Empty lists count as unset.
 *
 * @param settings - The routing choices from configuration.
 * @returns The block, or `undefined` when no key is set.
 */
export function buildOpenRouterProviderBlock(
  settings: OpenRouterProviderSettings,
): OpenRouterProviderBlock | undefined {
  const block: {
    order?: readonly string[];
    only?: readonly string[];
    allow_fallbacks?: boolean;
    require_parameters?: boolean;
  } = {};
  if (settings.order !== undefined && settings.order.length > 0) block.order = settings.order;
  if (settings.only !== undefined && settings.only.length > 0) block.only = settings.only;
  if (settings.allowFallbacks !== undefined) block.allow_fallbacks = settings.allowFallbacks;
  if (settings.requireParameters !== undefined) {
    block.require_parameters = settings.requireParameters;
  }
  return Object.keys(block).length > 0 ? block : undefined;
}

/**
 * The provider block for `endpoint` built from explicit routing settings, or `undefined` when the
 * host is not OpenRouter or no routing setting is configured.
 *
 * Pure counterpart to {@link openRouterProviderBlock}: takes the routing choices as an argument so
 * the extraction version identity can derive the exact block a request would carry without reading
 * the process-wide configuration.
 *
 * @param endpoint - The resolved request URL passed to the payload builder.
 * @param settings - The routing choices from configuration.
 * @returns The provider block, or `undefined` when none applies.
 */
export function resolveOpenRouterProviderBlock(
  endpoint: string,
  settings: OpenRouterProviderSettings,
): OpenRouterProviderBlock | undefined {
  if (!isOpenRouterEndpoint(endpoint)) return undefined;
  return buildOpenRouterProviderBlock(settings);
}

/**
 * The configured provider block for `endpoint`, or `undefined` when the host is
 * not OpenRouter or no routing variable is set.
 *
 * @param endpoint - The resolved request URL passed to the payload builder.
 * @returns The provider block to spread into the request body, or `undefined`.
 */
export function openRouterProviderBlock(
  endpoint: string,
): OpenRouterProviderBlock | undefined {
  return resolveOpenRouterProviderBlock(endpoint, {
    order: config.LLMWIKI_OPENROUTER_PROVIDER_ORDER,
    only: config.LLMWIKI_OPENROUTER_ONLY,
    allowFallbacks: config.LLMWIKI_OPENROUTER_ALLOW_FALLBACKS,
    requireParameters: config.LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS,
  });
}
