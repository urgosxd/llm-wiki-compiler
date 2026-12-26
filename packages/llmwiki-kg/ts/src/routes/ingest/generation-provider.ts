/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/generation-provider.ts
 * @description Whether the GENERATION (extraction) provider is configured, asked the way a
 * compile-only route must ask it: this route never embeds, so an unset embeddings half is not a
 * provider gap here.
 *
 * The wiki-credential bridge, the provider-variable rules and the one provider-gap sentence are
 * shared with `routes/documents/provider-failure-refusal.ts`; only the scope differs — that module
 * checks the embeddings side first because `chunkAndEmbed` runs first on its routes, while a
 * compile reads stored chunks and only calls the extraction model.
 */
import { missingGenerationEnv, providerConfigRefusal } from "../documents/provider-failure-refusal.js";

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
  const missing = missingGenerationEnv(env);
  return missing === null ? undefined : providerConfigRefusal(missing).detail;
}
