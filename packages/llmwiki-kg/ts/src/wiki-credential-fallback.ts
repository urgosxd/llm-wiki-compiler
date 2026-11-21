/**
 * @file packages/llmwiki-kg/ts/src/wiki-credential-fallback.ts
 * @description Bridges the wiki dimension's embedding credentials into the KG
 * dimension's own provider namespace, and reports the cases it cannot bridge.
 *
 * ## Why this module exists
 *
 * The vendored core resolves its providers from `EMBEDDING_PROVIDER`,
 * `OPENAI_API_KEY`, `GATEWAY_URL` and `GATEWAY_API_KEY`; the compiler's wiki
 * dimension resolves the same credentials from `LLMWIKI_*` and the loosely
 * named `OPENAI_*` variables. Enabling the `kg` dimension next to `wiki` used
 * to fail against the provider before it reached the database, because the
 * second namespace was empty. One credential source for both dimensions is the
 * whole point: the operator configures the wiki and the graph follows.
 *
 * ## What is bridged, and what deliberately is not
 *
 * Only the five variables above, plus ONE model name. `EMBEDDING_DIM`,
 * `EXTRACTION_PROVIDER` and `AKS_API_KEY` describe storage shape or unrelated
 * credentials and keep their own resolution: deriving them from the wiki side
 * would silently reshape the graph to match the wiki, or send a request to a
 * provider nobody configured.
 *
 * `DATABASE_URL` is not bridged here either, and no longer needs to be: the
 * graph's connection string has ONE resolution
 * (`packages/llmwiki-kg/ts/src/database-url.ts` — `DATABASE_URL` first,
 * `AKS_DATABASE_URL` as its fallback), applied once in `config.ts` before the
 * singleton is first read. Bridging it from the wiki side would put a second
 * precedence on top of that one, which is the split that resolution exists to
 * close.
 *
 * `EXTRACTION_MODEL` is the single `EXTRACTION_*` exception, and it is the
 * credential's counterpart rather than a preference: the wiki's provider
 * configuration already names the chat model this deployment sends to that
 * provider, extraction is a chat call to that same provider, and making the
 * operator spell one model id under a second name is how a request reaches a
 * gateway with a name it rejects. Only the NAME crosses — `EXTRACTION_PROVIDER`
 * and its credential stay the KG side's own — so the bridged model decides what
 * to ask for and never where, or with which credential.
 *
 * ## Why only the extraction model is normalised
 *
 * `EMBEDDING_MODEL` is bridged as a VERBATIM pass-through, and it stays one: it
 * is a provider-resolution contract existing deployments already consume, and
 * normalising it was not asked for. The gateway's `hf:` requirement is therefore
 * applied to the extraction value alone ({@link withHfPrefix}), which is a NEW
 * bridge and breaks nothing by carrying it.
 *
 * ## Why the embedding model is named and never defaulted
 *
 * `EMBEDDING_MODEL` is bridged, but ONLY from a value the operator actually
 * named (`LLMWIKI_EMBEDDING_MODEL`). The wiki's own default table is never
 * mirrored: those defaults are 1536-wide for an OpenAI endpoint, and the kg
 * embedding columns are `vector(768)`, so inheriting a default would inherit an
 * unusable model. No named model means no bridged model, and
 * {@link findEmbeddingModelProblem} refuses the run instead.
 *
 * ## Precedence, which is backward compatibility first
 *
 * An explicitly configured KG-side value ALWAYS wins: a deployment that already
 * sets `EMBEDDING_PROVIDER` or a credential keeps exactly the behaviour it has
 * today. The bridge only fills absences, never overwrites, never merges. Where
 * a value is absent, it is derived from the wiki side per the table documented
 * on {@link bridgeEnvWithWikiCredentials}.
 *
 * ## Why the failure is a message rather than a raw provider error
 *
 * A missing or partial credential has to name the variable the operator must
 * set. A 401 from a remote API, or a stack trace, tells them nothing about
 * which of the two namespaces is empty. {@link findEmbeddingCredentialProblem}
 * answers that question and never includes a credential VALUE.
 */

/** The four KG-side variables that configure the embedding BACKEND itself. */
const KG_PROVIDER = "EMBEDDING_PROVIDER";
const KG_OPENAI_KEY = "OPENAI_API_KEY";
const KG_GATEWAY_URL = "GATEWAY_URL";
const KG_GATEWAY_API_KEY = "GATEWAY_API_KEY";
/** The KG-side variable that names the embedding model to request. */
const KG_MODEL = "EMBEDDING_MODEL";

/**
 * The KG-side variables that configure the embedding backend: provider, gateway
 * endpoint and gateway credential, plus the model the operator chose.
 *
 * EXPORTED because "the operator configured this side itself" is decided by
 * exactly this set, and a second list of the same names would be a second answer
 * to the same question.
 *
 * WHY `OPENAI_API_KEY` IS NOT A MEMBER. That variable is SHARED: the wiki
 * dimension reads it as its own embedding credential and the kg side reads it as
 * the OpenAI provider's key — sharing it is the whole point of this bridge.
 * Setting it therefore says nothing about which backend the kg side should use,
 * so counting it as "the operator configured the kg backend" left the
 * wiki-resolved descriptor uninstalled in every deployment that shares a key.
 * The provider, the gateway endpoint, the gateway key and the model are the kg
 * side's alone, so those keep deciding.
 */
export const KG_BACKEND_VARIABLES = [
  KG_PROVIDER,
  KG_GATEWAY_URL,
  KG_GATEWAY_API_KEY,
  KG_MODEL,
] as const;

/**
 * Every KG-side EMBEDDING variable this module fills, in the order the table
 * documents.
 *
 * EXPORTED AS THE SINGLE SOURCE OF TRUTH for the conformance check against the
 * wiki dimension's own variable tables. The test derives the names the wiki side
 * publishes and asserts this bridge honours exactly those, so a rename or a new
 * override on either side has to fail a test instead of drifting silently.
 *
 * Stated rather than derived from {@link KG_BACKEND_VARIABLES}: `OPENAI_API_KEY`
 * is bridged but is NOT a kg-only backend choice (see that constant), so the two
 * lists answer two different questions.
 *
 * WHY `EXTRACTION_MODEL` IS NOT A MEMBER although this module does fill it: this
 * list IS the embedding conformance contract, asserted as an exact set against
 * the wiki's embedding tables, so a chat variable in it would widen a contract
 * every deployment's tests already pin. The extraction half is stated on its own
 * terms in the table on {@link bridgeEnvWithWikiCredentials}.
 */
export const KG_BRIDGED_VARIABLES = [
  KG_PROVIDER,
  KG_OPENAI_KEY,
  KG_GATEWAY_URL,
  KG_GATEWAY_API_KEY,
  KG_MODEL,
] as const;

/** Wiki-side sources, most- to least-specific. */
const WIKI_EMBEDDING_PROVIDER = "LLMWIKI_EMBEDDING_PROVIDER";
const WIKI_PROVIDER = "LLMWIKI_PROVIDER";
const WIKI_EMBEDDING_KEY = "OPENAI_EMBEDDINGS_API_KEY";
const WIKI_EMBEDDING_ENDPOINT = "OPENAI_EMBEDDINGS_BASE_URL";
const WIKI_SHARED_ENDPOINT = "OPENAI_BASE_URL";
/** The model the operator named for the wiki dimension's embeddings. */
const WIKI_EMBEDDING_MODEL = "LLMWIKI_EMBEDDING_MODEL";
/**
 * The model the operator named for the wiki dimension's CHAT client.
 *
 * EXPORTED because the startup source line prints this NAME, and a second copy
 * of the string in the config module is a second answer to what it is called.
 */
export const WIKI_CHAT_MODEL_VARIABLE = "LLMWIKI_MODEL";
/** The KG-side variable that names the extraction model. */
const KG_EXTRACTION_MODEL = "EXTRACTION_MODEL";
/**
 * The prefix a gateway requires on every model id it is asked for.
 *
 * One constant, because the requirement is one rule: {@link withHfPrefix}
 * applies it and {@link hasHfPrefix} detects it, and a literal spelled at a third
 * site is how the two drift apart.
 */
const HF_PREFIX = "hf:";
/**
 * Width of the kg dimension's `vector(768)` embedding columns (`schema.ts`).
 *
 * Postgres rejects a vector of any other width, and it does so only once the
 * chunk write has begun, so the width is judged before the first request.
 */
const EMBEDDING_COLUMN_WIDTH = 768;

/**
 * The model the KG schema applies when `EMBEDDING_MODEL` is absent.
 *
 * Mirrored here for ONE reason: a blank resolved model still has to be refused
 * by a message that names a real model, and this module cannot import the schema
 * (the schema imports this bridge). `wiki-credential-fallback.test.ts` pins this
 * value against `parseConfig({})`, so a change to either has to fail a test.
 */
const KG_SCHEMA_DEFAULT_MODEL = "text-embedding-3-small";

/** The wiki provider assumed when neither provider variable is set. */
const WIKI_PROVIDER_DEFAULT = "anthropic";
/** The KG provider whose credential is a single API key. */
const OPENAI = "openai";
/** The KG provider whose credential is an endpoint plus a key. */
const GATEWAY = "gateway";

/** The exact fail-closed messages S4 fixes, one per unusable configuration. */
const OPENAI_KEY_PROBLEM =
  `EMBEDDING_PROVIDER=${OPENAI} but no API key is configured. ` +
  `Set ${KG_OPENAI_KEY}, or ${WIKI_EMBEDDING_KEY} to reuse the wiki dimension's credential.`;
const GATEWAY_URL_PROBLEM =
  `EMBEDDING_PROVIDER=${GATEWAY} but ${KG_GATEWAY_URL} is not set. ` +
  `Set ${KG_GATEWAY_URL}, or ${WIKI_EMBEDDING_ENDPOINT} to reuse the wiki dimension's endpoint.`;
const GATEWAY_KEY_PROBLEM =
  `EMBEDDING_PROVIDER=${GATEWAY} but ${KG_GATEWAY_API_KEY} is not set. ` +
  `Set ${KG_GATEWAY_API_KEY}, or ${WIKI_EMBEDDING_KEY} to reuse the wiki dimension's credential.`;

/**
 * The subset of the parsed config the credential check reads.
 *
 * Structural rather than an import of `Config`, so this module stays free of a
 * circular dependency on the config module that calls into it. `DEFAULT`
 * callers pass the parsed singleton, which satisfies it.
 */
export interface EmbeddingCredentialConfig {
  readonly EMBEDDING_PROVIDER: string;
  readonly OPENAI_API_KEY: string;
  readonly GATEWAY_URL: string;
  readonly GATEWAY_API_KEY: string;
}

/**
 * True when `model` already carries the gateway's `hf:` prefix.
 *
 * Exported for the startup source line, which reports whether the prefix was
 * applied or already present: reading the rule from one place keeps the line and
 * the bridge from disagreeing about the same value.
 *
 * @param model - A model id as configured, prefixed or not.
 * @returns True when the trimmed id already starts with the prefix.
 */
export function hasHfPrefix(model: string): boolean {
  return model.trim().startsWith(HF_PREFIX);
}

/**
 * `model` with the gateway's `hf:` prefix, applied at most once.
 *
 * The trimmed value is what gets prefixed, so a padded wiki value cannot bridge
 * a model id with a leading space, and a value that already carries the prefix is
 * returned unchanged rather than doubling it.
 *
 * @param model - The wiki-side model id, which {@link readPresent} found non-blank.
 * @returns The prefixed model id.
 */
function withHfPrefix(model: string): string {
  const trimmed = model.trim();
  return hasHfPrefix(trimmed) ? trimmed : `${HF_PREFIX}${trimmed}`;
}

/**
 * True for a value that is absent, empty, or whitespace-only.
 *
 * Every rule in this module treats those identically: an empty string is not a
 * credential, and a variable holding spaces is not a configured provider.
 *
 * Exported because the injected-backend precedence in `embedding-backend.ts`
 * judges blankness the same way; two definitions of "blank" would be two
 * answers to the same question.
 *
 * @param value - A raw environment or config string.
 * @returns True when the value cannot be used as a setting.
 */
export function isBlank(value: string | undefined): boolean {
  return value === undefined || value.trim() === "";
}

/**
 * The raw value of `name`, or `undefined` when it is blank.
 *
 * Exported for the same reason as {@link isBlank}: the injected-backend
 * precedence has to read the operator's own choices exactly as the bridge does.
 *
 * @param env - Environment to read; never modified.
 * @param name - Variable name.
 * @returns The value as configured, or `undefined` when absent or blank.
 */
export function readPresent(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name];
  return isBlank(value) ? undefined : value;
}

/**
 * The provider name the wiki dimension embeds with.
 *
 * `LLMWIKI_EMBEDDING_PROVIDER` overrides `LLMWIKI_PROVIDER`; with neither set
 * the answer is `anthropic`, which has no kg-dimension equivalent at all.
 *
 * @param env - Environment to read; never modified.
 * @returns The resolved wiki embedding provider, trimmed and lowercased.
 */
export function resolveWikiEmbeddingProvider(env: NodeJS.ProcessEnv): string {
  const configured =
    readPresent(env, WIKI_EMBEDDING_PROVIDER) ?? readPresent(env, WIKI_PROVIDER);
  if (configured === undefined) return WIKI_PROVIDER_DEFAULT;
  return configured.trim().toLowerCase();
}

/**
 * The endpoint the wiki dimension's OpenAI-compatible embeddings use, if any.
 *
 * @param env - Environment to read; never modified.
 * @returns The configured endpoint, or `undefined` when none is set.
 */
export function resolveWikiEmbeddingEndpoint(
  env: NodeJS.ProcessEnv,
): string | undefined {
  return readPresent(env, WIKI_EMBEDDING_ENDPOINT) ?? readPresent(env, WIKI_SHARED_ENDPOINT);
}

/**
 * The key the wiki dimension's embeddings authenticate with, if any.
 *
 * `OPENAI_EMBEDDINGS_API_KEY` is the embeddings-specific override; the shared
 * `OPENAI_API_KEY` is what most installations set, and it is the same variable
 * the KG side reads, so this fallback rarely fires.
 *
 * @param env - Environment to read; never modified.
 * @returns The configured key, or `undefined` when none is set.
 */
export function resolveWikiEmbeddingKey(env: NodeJS.ProcessEnv): string | undefined {
  return readPresent(env, WIKI_EMBEDDING_KEY) ?? readPresent(env, KG_OPENAI_KEY);
}

/**
 * The KG provider the wiki side implies, or `undefined` when it implies none.
 *
 * A wiki `openai` provider becomes `gateway` when the wiki points its
 * embeddings at an explicit endpoint — the same service, reached the way the KG
 * already knows how to reach it — and `openai` otherwise.
 *
 * @param env - Environment to read; never modified.
 * @param wikiProvider - The value {@link resolveWikiEmbeddingProvider} returned.
 * @returns The provider to derive, or `undefined` for a wiki provider with no equivalent.
 */
function deriveKgProvider(
  env: NodeJS.ProcessEnv,
  wikiProvider: string,
): string | undefined {
  if (wikiProvider !== OPENAI) return undefined;
  return resolveWikiEmbeddingEndpoint(env) === undefined ? OPENAI : GATEWAY;
}

/** Fill `name` with `derived` only when the KG side left it blank. */
function fillIfAbsent(
  bridged: NodeJS.ProcessEnv,
  name: string,
  derived: string | undefined,
): void {
  if (derived === undefined || !isBlank(bridged[name])) return;
  bridged[name] = derived;
}

/**
 * A copy of `env` in which the KG dimension can find the wiki dimension's
 * embedding credentials.
 *
 * | KG variable | 1st | 2nd | 3rd | fallback |
 * | --- | --- | --- | --- | --- |
 * | `EMBEDDING_PROVIDER` | itself | `gateway` when the wiki provider is `openai` and it sets an endpoint | `openai` when the wiki provider is `openai` | schema default |
 * | `OPENAI_API_KEY` | itself | the wiki embedding key, when the provider is `openai` | — | `""` |
 * | `GATEWAY_URL` | itself | the wiki endpoint, when the provider is `gateway` | — | `""` |
 * | `GATEWAY_API_KEY` | itself | the wiki embedding key, when the provider is `gateway` | — | `""` |
 * | `EMBEDDING_MODEL` | itself | `LLMWIKI_EMBEDDING_MODEL`, verbatim, and only when that is set | — | schema default, then {@link findEmbeddingModelProblem} |
 * | `EXTRACTION_MODEL` | itself, verbatim | `LLMWIKI_MODEL` trimmed, with `hf:` applied once, and only when that is set | — | schema default |
 *
 * Every other variable is copied through unchanged, and the argument is never
 * mutated: callers rely on `process.env` staying exactly as it was.
 *
 * @param env - Environment to bridge; never modified.
 * @returns A new environment object with the bridged variables filled.
 */
export function bridgeEnvWithWikiCredentials(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const bridged: NodeJS.ProcessEnv = { ...env };
  const derivedProvider = deriveKgProvider(env, resolveWikiEmbeddingProvider(env));
  fillIfAbsent(bridged, KG_PROVIDER, derivedProvider);
  // The model travels on its own: it names what to ask for, not where to ask,
  // so it is derived whichever provider resulted — and only when the operator
  // named one on the wiki side.
  fillIfAbsent(bridged, KG_MODEL, readPresent(env, WIKI_EMBEDDING_MODEL));
  // The extraction model crosses by the same rule — only when the KG side named
  // none — and it is the one value that carries the prefix, because the gateway
  // demands it and this bridge is new. An explicit `EXTRACTION_MODEL` never
  // reaches `withHfPrefix`: it is used byte for byte, as it is today.
  const wikiChatModel = readPresent(env, WIKI_CHAT_MODEL_VARIABLE);
  fillIfAbsent(
    bridged,
    KG_EXTRACTION_MODEL,
    wikiChatModel === undefined ? undefined : withHfPrefix(wikiChatModel),
  );
  // A blank value is not a setting. Leaving `EMBEDDING_MODEL=` in the copy would
  // defeat the schema default and make the width refusal interpolate an empty
  // model name; dropping it lets the schema answer exactly as when it is absent.
  if (isBlank(bridged[KG_MODEL])) delete bridged[KG_MODEL];

  const provider = (readPresent(bridged, KG_PROVIDER) ?? "").trim().toLowerCase();
  const wikiKey = resolveWikiEmbeddingKey(env);
  if (provider === OPENAI) {
    fillIfAbsent(bridged, KG_OPENAI_KEY, wikiKey);
  }
  if (provider === GATEWAY) {
    fillIfAbsent(bridged, KG_GATEWAY_URL, resolveWikiEmbeddingEndpoint(env));
    fillIfAbsent(bridged, KG_GATEWAY_API_KEY, wikiKey);
  }
  return bridged;
}

/**
 * The message explaining why the wiki provider cannot drive the kg dimension.
 *
 * @param wikiProvider - The resolved wiki embedding provider.
 * @returns The fixed S4 message naming that provider, never a credential value.
 */
function noEquivalentProblem(wikiProvider: string): string {
  return (
    `LLMWIKI_EMBEDDING_PROVIDER="${wikiProvider}" has no kg-dimension equivalent. ` +
    `The kg dimension embeds through EMBEDDING_PROVIDER=${OPENAI} or ${GATEWAY}; ` +
    `set one of those with its credential.`
  );
}

/**
 * The reason this configuration cannot embed, or `null` when it can.
 *
 * WHY THE WIKI PROVIDER IS CHECKED FIRST, AND ONLY ON THE DEFAULT. A wiki
 * provider with no kg equivalent (the `anthropic` default, `ollama`, an agent
 * provider) gives the bridge nothing to derive, so the operator has to be told
 * that rather than handed a generic "no key" complaint. That explanation is
 * reported only when the KG side has no provider of its own AND the resulting
 * default (`openai`) has no credential either: a deployment that already sets
 * `OPENAI_API_KEY` and relies on the schema default keeps working untouched,
 * which is the backward compatibility this feature must not trade away.
 *
 * The message never includes a credential VALUE — only variable names.
 *
 * @param cfg - The parsed KG config, read for provider and credentials.
 * @param env - The environment the config was parsed from, read for the
 *   explicitness of `EMBEDDING_PROVIDER` and for the wiki-side provider.
 * @returns The exact message to raise, or `null` when the configuration is usable.
 */
export function findEmbeddingCredentialProblem(
  cfg: EmbeddingCredentialConfig,
  env: NodeJS.ProcessEnv,
): string | null {
  const providerConfigured = readPresent(env, KG_PROVIDER) !== undefined;
  const provider = cfg.EMBEDDING_PROVIDER;
  const wikiProvider = resolveWikiEmbeddingProvider(env);
  if (
    !providerConfigured &&
    provider === OPENAI &&
    wikiProvider !== OPENAI &&
    isBlank(cfg.OPENAI_API_KEY)
  ) {
    return noEquivalentProblem(wikiProvider);
  }
  if (provider === OPENAI && isBlank(cfg.OPENAI_API_KEY)) return OPENAI_KEY_PROBLEM;
  if (provider === GATEWAY && isBlank(cfg.GATEWAY_URL)) return GATEWAY_URL_PROBLEM;
  if (provider === GATEWAY && isBlank(cfg.GATEWAY_API_KEY)) return GATEWAY_KEY_PROBLEM;
  return null;
}

/**
 * The message refusing a model nobody chose, naming the variable that fixes it.
 *
 * @param resolvedModel - The model the configuration resolved to; blank when it
 *   resolved none, in which case the schema default is what it would have sent.
 * @returns The exact 768-width message, never a credential value.
 */
function dimensionProblem(resolvedModel: string): string {
  const named = isBlank(resolvedModel) ? KG_SCHEMA_DEFAULT_MODEL : resolvedModel;
  return (
    `The kg dimension's embedding column is ${EMBEDDING_COLUMN_WIDTH} dimensions wide, ` +
    `but the resolved model "${named}" was not chosen by the operator. ` +
    `Set ${WIKI_EMBEDDING_MODEL} to a model that emits ` +
    `${EMBEDDING_COLUMN_WIDTH}-dimensional vectors.`
  );
}

/**
 * The reason the resolved embedding model cannot be used, or `null` when it can.
 *
 * WHY A MODEL NOBODY CHOSE IS REFUSED. The kg columns are `vector(768)` and the
 * kg dimension performs no dimension reduction, so a provider default — 1536
 * wide for an OpenAI endpoint — fails only inside Postgres, after the expensive
 * chunk write has begun. That default is exactly what an installation which
 * configured the wiki side and nothing else would inherit.
 *
 * WHY THE EXPLICIT CASES ARE ACCEPTED UNCONDITIONALLY. An operator who set
 * `EMBEDDING_PROVIDER` is configuring this side itself, and S3 freezes that
 * behaviour as it is today, unusable width included; naming a model does the
 * same. The refusal therefore applies only to a configuration derived entirely
 * from the wiki side.
 *
 * @param resolvedModel - The model the run would actually ask for.
 * @param env - Environment to read; never modified.
 * @returns The exact message to raise, or `null` when the model may be sent.
 */
export function findEmbeddingModelProblem(
  resolvedModel: string,
  env: NodeJS.ProcessEnv,
): string | null {
  if (readPresent(env, KG_PROVIDER) !== undefined) return null;
  if (readPresent(env, KG_MODEL) !== undefined) return null;
  if (readPresent(env, WIKI_EMBEDDING_MODEL) !== undefined) return null;
  return dimensionProblem(resolvedModel);
}
