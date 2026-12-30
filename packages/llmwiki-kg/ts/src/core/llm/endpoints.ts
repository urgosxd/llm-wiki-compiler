/**
 * @file packages/llmwiki-kg/ts/src/core/llm/endpoints.ts
 * @description Resolving the provider endpoint, credential and model from config.
 *
 * Split out of `core/llm_clients.ts` as its own unit because provider selection
 * is a config concern, divorced from what the request body looks like — and the
 * Anthropic/OpenAI split it encodes is the same one the request builders branch
 * on.
 *
 * ## Two overrides, two sides, never crossed
 *
 * A host that already resolved a backend can hand it over for the ONE call it
 * belongs to: `chat-backend.ts` for extraction, `embedding-backend.ts` for
 * vectors. Each reader consults its own override and nothing else, so an
 * embedding descriptor can never decide an extraction request (or the reverse)
 * even in a deployment whose two services live on different hosts.
 */

import { config, resolveGatewayEmbeddings } from "../../config.js";
import { injectedEmbeddingEndpoint } from "../../embedding-backend.js";
import { injectedChatEndpoint, injectedChatModel, isChatBackendInjected } from "../../chat-backend.js";
import { ANTHROPIC_BASE_URL, OPENAI_BASE_URL } from "./constants.js";

// ---------------------------------------------------------------------------
// Endpoint and credential resolution
// ---------------------------------------------------------------------------

/**
 * OpenAI-compatible chat-completions endpoint for the configured extraction
 * provider, with the credentials that endpoint expects.
 *
 * `gateway` and `openai` differ only in base URL and key, which is the whole
 * reason the Python module could treat them as one code path.
 */
export interface ExtractionEndpoint {
  readonly endpoint: string;
  readonly apiKey: string;
}

/**
 * The endpoint and credential of the extraction request.
 *
 * An injected CHAT backend wins when one is installed for this call: a host that
 * already resolved an OpenAI-compatible endpoint hands over the endpoint and
 * credential it will actually use, so the kg dimension reaches the same service
 * the wiki dimension talks to instead of a second, separately-derived one. The
 * embedding override is deliberately not consulted here.
 *
 * @returns The URL to POST and the credential to send.
 */
export function extractionEndpoint(): ExtractionEndpoint {
  const injected = injectedChatEndpoint();
  if (injected !== undefined) return injected;
  switch (config.EXTRACTION_PROVIDER) {
    case "gateway":
      return {
        endpoint: `${config.GATEWAY_URL}/chat/completions`,
        apiKey: config.GATEWAY_API_KEY,
      };
    case "openai":
      return {
        endpoint: `${OPENAI_BASE_URL}/chat/completions`,
        apiKey: config.OPENAI_API_KEY,
      };
    case "anthropic":
      // Anthropic is not OpenAI-compatible; the endpoint is resolved separately
      // because both the path and the body shape differ.
      return { endpoint: `${ANTHROPIC_BASE_URL}/v1/messages`, apiKey: config.ANTHROPIC_API_KEY };
  }
}

/**
 * The model the extraction request asks for.
 *
 * An injected chat backend supplies the model the wiki dimension's chat client
 * was configured with, unless the operator named `EXTRACTION_MODEL` themselves.
 *
 * @returns The model id to put in the request body.
 */
export function extractionModel(): string {
  return injectedChatModel() ?? config.EXTRACTION_MODEL;
}

/**
 * The identity of the extraction model a run bills: the model id and the provider scheme.
 *
 * The scheme travels beside the id because the same model string reaches two different request
 * shapes (the Anthropic messages body and the OpenAI-compatible chat body), so a version derived
 * from the id alone would treat two different providers as one identity.
 */
export interface ExtractionModelIdentity {
  readonly model: string;
  readonly anthropicScheme: boolean;
}

/**
 * Resolves the extraction model identity this deployment would bill.
 *
 * Reads the same helpers the extraction request itself reads ({@link extractionModel} and
 * {@link extractionUsesAnthropicScheme}), so a version derived from it moves with whatever the
 * request actually asks for -- the injected chat backend included.
 *
 * @returns The model id and whether the request uses the Anthropic scheme.
 */
export function extractionModelIdentity(): ExtractionModelIdentity {
  return { model: extractionModel(), anthropicScheme: extractionUsesAnthropicScheme() };
}

/**
 * Whether the extraction request must use the Anthropic body and headers.
 *
 * A descriptor is an OpenAI-compatible backend by construction, so its presence
 * settles the question: whatever `EXTRACTION_PROVIDER` says, an injected backend
 * is never called with an Anthropic payload.
 *
 * @returns True only for the env-derived `anthropic` provider.
 */
export function extractionUsesAnthropicScheme(): boolean {
  if (isChatBackendInjected()) return false;
  return config.EXTRACTION_PROVIDER === "anthropic";
}

/**
 * Embeddings endpoint for the configured embedding provider, plus its key.
 *
 * An injected backend wins when one is installed for this call: a host that
 * already resolved an OpenAI-compatible endpoint hands over the endpoint and
 * credential it will actually use, so the kg dimension reaches the same service
 * instead of a second, separately-derived one.
 *
 * The `gateway` arm reads the EMBEDDINGS variables, not the chat ones: the two
 * services may live on different hosts with different credentials, and a request
 * built from `GATEWAY_URL` here is a request sent to the chat host. Blank new
 * variables inherit the old pair (see `resolveGatewayEmbeddings`), so the
 * single-variable deployment this replaces resolves byte-identically.
 */
export function embeddingEndpoint(): ExtractionEndpoint {
  const injected = injectedEmbeddingEndpoint();
  if (injected !== undefined) return injected;
  switch (config.EMBEDDING_PROVIDER) {
    case "gateway": {
      const { baseUrl, apiKey } = resolveGatewayEmbeddings(config);
      return { endpoint: `${baseUrl}/embeddings`, apiKey };
    }
    case "openai":
      return { endpoint: `${OPENAI_BASE_URL}/embeddings`, apiKey: config.OPENAI_API_KEY };
  }
}
