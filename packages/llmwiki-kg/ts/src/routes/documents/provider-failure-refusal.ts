/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/provider-failure-refusal.ts
 * @description The `503 provider_unavailable` refusal the class-II PUT answers when its provider stage
 * fails or is not configured (S1, S2): one fixed sentence plus a sanitised, truncated cause.
 *
 * ## Why the mapping lives at the route boundary and not in the terminal middleware
 *
 * The provider stage (`extractReplacement`) runs BEFORE the write transaction, with no transaction
 * open (S44). What escapes it today reaches Express's error handler, where a status-less `LlmError`
 * becomes an opaque `500` and an `LlmError` that carries the provider's own status answers the
 * CLIENT that status (`401` for a bad key). Neither names the variable to set nor the condition the
 * provider was in, and the route's own test harness mounts the router without the terminal
 * middleware, so a mapping placed there would be invisible to the route's contract and to its
 * tests. Mapping here answers through the existing `sendReplaceRefusal` envelope, in the vocabulary
 * the PUT already speaks.
 *
 * ## Why the variable NAME and never its value
 *
 * A missing configuration variable is the one condition an operator can fix without reading a
 * provider body, and the sentence has to name it — but a credential VALUE in a response body is a
 * disclosure, so only the name is ever read out of the environment. `missingProviderEnv` resolves
 * the environment through the SAME functions the provider layer uses (`parseConfig` and the
 * `resolveGatewayEmbeddings` fallback, both on the wiki-credential-bridged environment the config
 * singleton resolves from), so this module cannot disagree with the request that was just sent:
 * a blank `GATEWAY_EMBEDDINGS_API_KEY` that inherits `GATEWAY_API_KEY` is configured, and a pair
 * that is blank after the fallback names the specific variable that would satisfy it.
 *
 * ## What the cause may and may not carry
 *
 * Every cause passes through the repository's single scrubber (`redactEnvSecrets`) with the same
 * environment, then loses the endpoint it was built from and any remaining absolute URL, and is
 * truncated to {@link MAX_PROVIDER_CAUSE_LENGTH} characters plus an ellipsis. That is a best-effort
 * shape scrub, and the limitation is stated rather than promised away: a secret that is neither a
 * configured environment value nor a recognised credential shape — header position, `Bearer`, URL
 * userinfo, query parameter, a common vendor token prefix, or a `key=value` / `"key":"value"`
 * assignment — is NOT redacted.
 *
 * `LlmBudgetExhaustedError` is deliberately NOT this refusal: it keeps the terminal error
 * middleware's `502 {"detail": ...}` so the same error has one shape across the KG surface.
 */
import type { Config } from "../../config.js";
import { parseConfig, resolveGatewayEmbeddings } from "../../config.js";
import { LlmBudgetExhaustedError, LlmError } from "../../core/llm/errors.js";
import { ProviderUnavailableError } from "../../core/llm/retry.js";
import { redactEnvSecrets } from "../../core/jev/redact.js";
import { bridgeEnvWithWikiCredentials, isBlank } from "../../wiki-credential-fallback.js";
import type { ReplaceRefusal } from "./replace-error.js";

/**
 * How much of the provider's own message the refusal may carry.
 *
 * The same 200 characters `readJsonBody` already budgets for a non-JSON provider body: enough to
 * identify the condition, short enough that a refusal is never a channel for a provider payload.
 */
export const MAX_PROVIDER_CAUSE_LENGTH = 200;

/** The refusal token every provider-stage failure answers with. */
const CODE = "provider_unavailable";

/** The status a refusal answers: the DEPENDENCY is unavailable, never the provider's own status. */
const STATUS = 503;

/**
 * Any absolute URL left in a provider message, so no endpoint URL reaches the client.
 *
 * Scheme-agnostic on purpose: a provider that quotes back a `postgres://user:pw@host/db`
 * or `redis://…` it failed to reach is removed as a whole, not only an `http(s)://` one.
 */
const URL_TOKEN = /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi;

/** A whitespace run, collapsed so a removed URL cannot leave a gap or a newline in the sentence. */
const WHITESPACE_RUN = /\s+/g;

/**
 * The fixed envelope `postJson` wraps a provider failure in: `<endpoint> answered 401: <body>` or
 * `<endpoint> request failed: <reason>`. The sentence this module composes already says both, so the
 * envelope is stripped once the endpoint it opens with is gone.
 */
const PROVIDER_ENVELOPE = /^(?:answered \d{3}|request failed):\s*/;

/** Punctuation a cause may already end with, so the sentence never doubles or dangles it. */
const TERMINAL_PUNCTUATION = /[.!?…]$/;

/** A provider failure: one concrete provider error, or a retry run that exhausted its budget. */
type ProviderFailure = LlmError | ProviderUnavailableError;

/**
 * The refusal for a provider configuration variable that is empty.
 *
 * @param variable - The NAME of the empty variable; its value is never read here.
 * @returns The `503 provider_unavailable` refusal naming it.
 */
export function providerConfigRefusal(variable: string): ReplaceRefusal {
  return {
    status: STATUS,
    code: CODE,
    detail: `Provider is not configured: ${variable} is empty. Set it and retry.`,
  };
}

/**
 * The NAME of the first required-but-empty provider configuration variable, or `null`.
 *
 * The embeddings half is judged first because `chunkAndEmbed` runs before the extraction call, so
 * that is the first gap a request would hit. A deployment whose variables come from the wiki side
 * is judged after the same bridge the config singleton applies.
 *
 * @param env - The environment to resolve; never modified.
 * @returns The variable name to set, or `null` when both provider sides are configured.
 */
export function missingProviderEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const cfg = bridgedConfig(env);
  if (cfg === null) return null;
  return missingEmbeddingVariable(cfg) ?? missingExtractionVariable(cfg);
}

/**
 * The config the provider stage would resolve from `env`, or `null` when the schema rejects it.
 *
 * A value the schema itself refuses (an unknown provider name, a non-numeric width) fails the
 * process at startup; it is not a provider gap and must never make this helper throw.
 */
function bridgedConfig(env: NodeJS.ProcessEnv): Config | null {
  try {
    return parseConfig(bridgeEnvWithWikiCredentials(env));
  } catch {
    return null;
  }
}

/**
 * The empty variable of the embeddings side, or `null`.
 *
 * The `gateway` arm reads the RESOLVED pair (`resolveGatewayEmbeddings`), so a blank
 * `GATEWAY_EMBEDDINGS_API_KEY` that inherits `GATEWAY_API_KEY` is configured; when neither is set
 * the specific variable is named, because setting it alone satisfies the chain.
 */
function missingEmbeddingVariable(cfg: Config): string | null {
  if (cfg.EMBEDDING_PROVIDER === "openai") {
    return isBlank(cfg.OPENAI_API_KEY) ? "OPENAI_API_KEY" : null;
  }
  const resolved = resolveGatewayEmbeddings(cfg);
  if (isBlank(resolved.baseUrl)) return "GATEWAY_EMBEDDINGS_BASE_URL";
  if (isBlank(resolved.apiKey)) return "GATEWAY_EMBEDDINGS_API_KEY";
  return null;
}

/** The empty variable of the extraction side, or `null`. */
function missingExtractionVariable(cfg: Config): string | null {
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
 * The refusal a provider failure answers with, or `null` when the error is not one to map.
 *
 * @param error - Whatever the provider stage threw.
 * @param env - The environment a missing configuration variable is read from; never modified.
 * @returns The `503 provider_unavailable` refusal, or `null` to keep propagating the error.
 */
export function providerFailureRefusal(
  error: unknown,
  env: NodeJS.ProcessEnv = process.env,
): ReplaceRefusal | null {
  if (error instanceof LlmBudgetExhaustedError) return null;
  if (!isProviderFailure(error)) return null;
  const cause = concreteFailure(error);
  if (cause instanceof LlmBudgetExhaustedError) return null;
  const missing = missingProviderEnv(env);
  if (missing !== null) return providerConfigRefusal(missing);
  return { status: STATUS, code: CODE, detail: failureDetail(cause, env) };
}

/** True for the two failure shapes the provider stage produces; nothing else is ever mapped. */
function isProviderFailure(error: unknown): error is ProviderFailure {
  return error instanceof LlmError || error instanceof ProviderUnavailableError;
}

/**
 * The first concrete provider error inside a retry wrapper, or the failure itself.
 *
 * `ProviderUnavailableError` carries every attempt's failure and repeats the first one in its
 * message; reading the concrete error is what gives the refusal the provider's own status and the
 * sentence the provider actually wrote.
 */
function concreteFailure(error: ProviderFailure): ProviderFailure {
  if (error instanceof LlmError) return error;
  for (const failure of error.failures) {
    if (failure instanceof LlmError || failure instanceof ProviderUnavailableError) {
      return concreteFailure(failure);
    }
  }
  return error;
}

/**
 * The fixed sentence plus the sanitised, truncated cause, or the sentence alone when there is none.
 *
 * A cause that already ends in its own punctuation keeps it and gains no second period: a provider
 * that wrote `Check your key.` or a fragment cut with an ellipsis needs no `..` after it.
 */
function failureDetail(cause: ProviderFailure, env: NodeJS.ProcessEnv): string {
  const status = cause instanceof LlmError ? cause.status : undefined;
  const why = sanitisedCause(cause, env);
  const prefix =
    status === undefined
      ? "The provider call failed"
      : `The provider answered HTTP ${String(status)}`;
  if (why === "") return `${prefix}.`;
  return TERMINAL_PUNCTUATION.test(why) ? `${prefix}: ${why}` : `${prefix}: ${why}.`;
}

/** The provider's message with every secret, endpoint and envelope removed, then truncated. */
function sanitisedCause(cause: ProviderFailure, env: NodeJS.ProcessEnv): string {
  const endpoint = cause instanceof LlmError ? cause.endpoint : "";
  const scrubbed = redactEnvSecrets(cause.message, env);
  const withoutEndpoint = endpoint === "" ? scrubbed : scrubbed.split(endpoint).join("");
  const collapsed = withoutEndpoint.replace(URL_TOKEN, "").replace(WHITESPACE_RUN, " ").trim();
  const withoutEnvelope = collapsed.replace(PROVIDER_ENVELOPE, "").trim();
  return truncatedCause(withoutEnvelope);
}

/** `cause` cut to the refusal's budget, marked with an ellipsis when anything was dropped. */
function truncatedCause(cause: string): string {
  return cause.length <= MAX_PROVIDER_CAUSE_LENGTH
    ? cause
    : `${cause.slice(0, MAX_PROVIDER_CAUSE_LENGTH)}…`;
}

/**
 * The NAME of the first empty GENERATION (extraction) provider variable, or `null`.
 *
 * The compile-only half of {@link missingProviderEnv}: a route that reads stored chunks and only
 * calls the extraction model has no embeddings gap, so it must not name an embeddings variable.
 *
 * @param env - The environment to resolve; never modified.
 * @returns The variable name to set, or `null` when the generation provider is configured.
 */
export function missingGenerationEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const cfg = bridgedConfig(env);
  if (cfg === null) return null;
  return missingExtractionVariable(cfg);
}
