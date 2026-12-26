/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/generation-provider.ts
 * @description Whether the GENERATION (extraction) provider is configured, asked the way a
 * compile-only route must ask it: this route never embeds, so an unset embeddings half is not a
 * provider gap here.
 *
 * The wiki-credential bridge and the one provider-gap sentence are shared with
 * `routes/documents/provider-failure-refusal.ts`; only the scope differs — that helper checks the
 * embeddings side first because `chunkAndEmbed` runs first on its routes, while a compile reads
 * stored chunks and only calls the extraction model.
 */
import type { Config } from "../../config.js";
import { parseConfig } from "../../config.js";
import { bridgeEnvWithWikiCredentials, isBlank } from "../../wiki-credential-fallback.js";
import { providerConfigRefusal } from "../documents/provider-failure-refusal.js";

/**
 * The config the provider layer would resolve, or `null` when the schema rejects it.
 *
 * A value the schema itself refuses fails the process at startup; it is not a provider gap and
 * must never make this helper throw.
 */
function readConfig(env: NodeJS.ProcessEnv): Config | null {
  try {
    return parseConfig(bridgeEnvWithWikiCredentials(env));
  } catch {
    return null;
  }
}

/** The empty generation-provider variable for this config, or `null`. */
function missingGenerationVariable(cfg: Config): string | null {
  switch (cfg.EXTRACTION_PROVIDER) {
    case "anthropic":
      return isBlank(cfg.ANTHROPIC_API_KEY) ? "ANTHROPIC_API_KEY" : null;
    case "openai":
      return isBlank(cfg.OPENAI_API_KEY) ? "OPENAI_API_KEY" : null;
    case "gateway":
      if (isBlank(cfg.GATEWAY_URL)) return "GATEWAY_URL";
      return isBlank(cfg.GATEWAY_API_KEY) ? "GATEWAY_API_KEY" : null;
  }
}

/**
 * The `503 provider_unavailable` sentence when the generation provider is missing, else
 * `undefined`.
 *
 * @param env - The environment to resolve; never modified. Defaults to `process.env`.
 * @returns The refusal sentence, or `undefined` when the generation provider is configured.
 */
export function generationProviderRefusal(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const cfg = readConfig(env);
  if (cfg === null) return undefined;
  const missing = missingGenerationVariable(cfg);
  return missing === null ? undefined : providerConfigRefusal(missing).detail;
}
