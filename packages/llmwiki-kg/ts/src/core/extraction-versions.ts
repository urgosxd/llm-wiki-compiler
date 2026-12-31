/**
 * @file packages/llmwiki-kg/ts/src/core/extraction-versions.ts
 * @description The three extraction version identities and the document chunk hash the L1 document
 * compile ledger keys on. Pure: no database, no provider, no environment read — every ingredient
 * arrives as an argument, so the same inputs always derive the same version and a test can move
 * one ingredient and observe the version change.
 *
 * ## What each version covers
 *
 * - `modelVersion` hashes the extraction model identity: the model id and the provider scheme
 *   (`ExtractionModelIdentity`, resolved by `extractionModelIdentity` in `core/llm/endpoints.ts`).
 *   Two deployments billing different models — or the same id through the Anthropic messages body
 *   instead of the OpenAI-compatible chat body — produce different versions.
 * - `promptVersion` hashes what the extraction prompt, tool schema and request body depend on:
 *   both prompt templates (`EXTRACTION_PROMPT`, `OPEN_EXTRACTION_PROMPT`), the chunk metadata
 *   framing template (`PROMPT_CHUNK_METADATA_TEMPLATE` — Stack name line, blank line, chunk body),
 *   the admission contract, the per-chunk triplet budget, the strict-schema flag, the Stack name
 *   and the RESOLVED generation ingredient (`ExtractionGenerationIdentity` — effective max tokens,
 *   sampling temperature, reasoning effort as `string | null`, and the resolved OpenRouter
 *   provider block, `null` off the `openrouter.ai` host). The templates are the module's own
 *   exported constants, never a copy. The prompt carries no chunk position (`chunk_index` was
 *   removed), so the same bytes at any position render one prompt and share one `promptVersion`;
 *   attribution uses the current chunk index when folding or replaying.
 * - `ontologyVersion` hashes the RESOLVED ontology projection — the fields the prompt, the tool
 *   schema and the example-admission check actually read, in a fixed order — and never the raw
 *   `stacks.ontology` column, so two spellings of one declaration that resolve to the same
 *   ontology keep the same version.
 * - `documentChunksHash` hashes the ordered `document_chunks.content_hash` values with a full
 *   SHA-256 hex digest. A legacy chunk whose stored hash is absent falls back to the SHA-256 of
 *   its own body (`effectiveContentHash`), so a row without a hash still has a deterministic
 *   identity instead of colliding with every other absent hash.
 *
 * ## Why the digest form mirrors `derivedVersion`
 *
 * `core/catalog/stack-catalog.ts` derives a content version as `prefix + 12 hex chars` of the
 * SHA-256 over a canonical `JSON.stringify` object. The three version identities use that same
 * idiom (`<family>-v1:<12 hex>` for model and ontology; `prompt-v2:<12 hex>` because folding the
 * generation and chunk-framing ingredients into the prompt identity changed its hashed shape), so
 * a stored version string says which family derived it and a shape change stays distinguishable.
 * The chunk hash is the full 64-character hex digest because it is a content fingerprint compared
 * for equality, not a display version.
 *
 * ## Generation knobs are covered, and what is not
 *
 * Every deployment knob that changes the extraction request body is hashed into `promptVersion`
 * through the resolved generation ingredient, so changing ANY of them invalidates both the L1
 * ledger (`kg_document_compiles`) and the L2 chunk cache (`chunk_extractions`): the effective
 * `LLMWIKI_KG_EXTRACTION_MAX_TOKENS`, `EXTRACTION_TEMPERATURE`, the effective
 * `LLMWIKI_KG_EXTRACTION_REASONING_EFFORT`, and the resolved OpenRouter provider block built from
 * `LLMWIKI_OPENROUTER_ONLY`, `LLMWIKI_OPENROUTER_PROVIDER_ORDER`,
 * `LLMWIKI_OPENROUTER_ALLOW_FALLBACKS` and `LLMWIKI_OPENROUTER_REQUIRE_PARAMETERS` (the block is
 * `null` when the endpoint host is not `openrouter.ai`, so raw values on another host are inert).
 * Effective values are hashed, not raw spellings: unset max tokens and an explicit `4096` resolve
 * to one identity.
 *
 * Deliberately EXCLUDED, because none of them alters a produced extraction:
 *
 * - `TRANSIENT_ATTEMPTS` (`core/llm/retry.ts`): retries send byte-identical payloads; it changes
 *   the attempt count, never what is extracted.
 * - `LLMWIKI_KG_MAX_EXTRACTION_REQUESTS`: a route-level refusal brake checked before requests are
 *   sent; it never alters a produced extraction.
 * - Endpoint URL and credentials: not generation semantics; the host matters only through whether
 *   the OpenRouter provider block applies, which the resolved block captures.
 * - Raw `LLMWIKI_OPENROUTER_*` values on non-OpenRouter hosts: inert, because the resolved block
 *   is `null` there.
 * - Hard-coded request literals (`tool_choice`, `parallel_tool_calls: false`, `stream: false`,
 *   `ANTHROPIC_VERSION`): code constants, not deployment knobs — no config symbol reads them.
 * - `response_format`: absent from the extraction request entirely, so there is nothing to hash.
 */
import { createHash } from "node:crypto";

import type { ExtractionContract } from "./graph-extraction.js";
import {
  EXTRACTION_PROMPT,
  OPEN_EXTRACTION_PROMPT,
  PROMPT_CHUNK_METADATA_TEMPLATE,
} from "./graph-prompt.js";
import type { ExtractionModelIdentity } from "./llm/endpoints.js";
import type { ExtractionGenerationIdentity } from "./llm/extraction-generation.js";
import type { OpenRouterProviderBlock } from "./llm/openrouter-provider.js";
import type { Ontology } from "./ontology.js";

/** Length of the truncated hex digest a derived version carries, as `derivedVersion` does. */
const VERSION_HEX_LENGTH = 12;

/** Prefixes of the three version families. */
const MODEL_VERSION_PREFIX = "model-v1:";
const PROMPT_VERSION_PREFIX = "prompt-v2:";
const ONTOLOGY_VERSION_PREFIX = "ontology-v1:";

/** Everything the extraction prompt, its tool schema and its request body depend on. */
export interface ExtractionPromptIdentity {
  readonly strictTemplate: string;
  readonly openTemplate: string;
  /** The chunk metadata framing template, required so no caller can silently skip the framing. */
  readonly chunkMetadataTemplate: string;
  readonly contract: ExtractionContract;
  readonly strictSchema: boolean;
  readonly maxTripletsPerChunk: number;
  readonly stackName: string;
  readonly generation: ExtractionGenerationIdentity;
}

/** The three version columns of one ledger row. */
export interface DocumentCompileVersions {
  readonly modelVersion: string;
  readonly promptVersion: string;
  readonly ontologyVersion: string;
}

/** What the route holds when it derives a document's compile versions. */
export interface CompileVersionIngredients {
  readonly model: ExtractionModelIdentity;
  readonly contract: ExtractionContract;
  readonly strictSchema: boolean;
  readonly maxTripletsPerChunk: number;
  readonly stackName: string;
  readonly generation: ExtractionGenerationIdentity;
  readonly ontology: Ontology;
}

/**
 * Derives one version string from a canonical object: `prefix + 12 hex chars` of its SHA-256.
 *
 * @param prefix - The version family prefix.
 * @param canonical - A JSON-serialisable value whose key order is fixed by the caller.
 * @returns The derived version string.
 */
function versionDigest(prefix: string, canonical: unknown): string {
  const digest = createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex")
    .slice(0, VERSION_HEX_LENGTH);
  return `${prefix}${digest}`;
}

/**
 * The version identity of one extraction model.
 *
 * @param identity - The model id and the provider scheme.
 * @returns `model-v1:<12 hex>`.
 */
export function extractionModelVersion(identity: ExtractionModelIdentity): string {
  return versionDigest(MODEL_VERSION_PREFIX, {
    model: identity.model,
    anthropicScheme: identity.anthropicScheme,
  });
}

/**
 * One resolved OpenRouter provider block as a fixed-shape canonical object: every field that
 * reaches the request body, with an absent field spelled `null` so the key set never moves.
 *
 * @param block - The resolved block, or `null` off the `openrouter.ai` host.
 * @returns The projection, or `null` when no provider block applies.
 */
function providerBlockProjection(block: OpenRouterProviderBlock | null): {
  readonly order: readonly string[] | null;
  readonly only: readonly string[] | null;
  readonly allow_fallbacks: boolean | null;
  readonly require_parameters: boolean | null;
} | null {
  if (block === null) return null;
  return {
    order: block.order === undefined ? null : [...block.order],
    only: block.only === undefined ? null : [...block.only],
    allow_fallbacks: block.allow_fallbacks ?? null,
    require_parameters: block.require_parameters ?? null,
  };
}

/**
 * The resolved generation ingredient as a fixed-shape canonical object.
 *
 * @param generation - The resolved generation knobs.
 * @returns The fields hashed into the prompt version.
 */
function generationProjection(generation: ExtractionGenerationIdentity): {
  readonly maxTokens: number;
  readonly temperature: number;
  readonly reasoningEffort: string | null;
  readonly openRouterProvider: ReturnType<typeof providerBlockProjection>;
} {
  return {
    maxTokens: generation.maxTokens,
    temperature: generation.temperature,
    reasoningEffort: generation.reasoningEffort,
    openRouterProvider: providerBlockProjection(generation.openRouterProvider),
  };
}

/**
 * The version identity of one extraction prompt/schema/generation configuration.
 *
 * @param identity - Both templates, the chunk metadata framing template, the admission contract,
 *   the remaining prompt ingredients and the resolved generation ingredient.
 * @returns `prompt-v2:<12 hex>`.
 */
export function extractionPromptVersion(identity: ExtractionPromptIdentity): string {
  return versionDigest(PROMPT_VERSION_PREFIX, {
    strictTemplate: identity.strictTemplate,
    openTemplate: identity.openTemplate,
    chunkMetadataTemplate: identity.chunkMetadataTemplate,
    contract: identity.contract,
    strictSchema: identity.strictSchema,
    maxTripletsPerChunk: identity.maxTripletsPerChunk,
    stackName: identity.stackName,
    generation: generationProjection(identity.generation),
  });
}

/**
 * The descriptions of the declared types that carry one, in the declared type order.
 *
 * Declaration order rather than Map insertion order, so a projection of one ontology cannot depend
 * on how its description map was constructed.
 *
 * @param declared - The declared type names, in declaration order.
 * @param descriptions - The description map, or `undefined` when the declaration carried none.
 * @returns `[type, description]` pairs in declared order.
 */
function describedInOrder(
  declared: readonly string[],
  descriptions: ReadonlyMap<string, string> | undefined,
): readonly (readonly [string, string])[] {
  if (descriptions === undefined) return [];
  return declared
    .filter((type) => descriptions.has(type))
    .map((type) => [type, descriptions.get(type) ?? ""] as const);
}

/**
 * The pair constraints of one ontology, in declaration order.
 *
 * @param ontology - The resolved ontology.
 * @returns One entry per relationship constraint.
 */
function constraintProjection(
  ontology: Ontology,
): readonly { readonly type: string; readonly domains: readonly string[]; readonly ranges: readonly string[] }[] {
  return [...ontology.constraintsOf.values()].map((constraint) => ({
    type: constraint.type,
    domains: [...constraint.domains],
    ranges: [...constraint.ranges],
  }));
}

/**
 * The direct-parent index of one ontology, in declared entity-type order.
 *
 * @param ontology - The resolved ontology.
 * @returns `[type, parents]` pairs for every type that carries parents.
 */
function parentProjection(
  ontology: Ontology,
): readonly (readonly [string, readonly string[]])[] {
  return ontology.entityTypes
    .filter((type) => ontology.parentsOf.has(type))
    .map((type) => [type, [...(ontology.parentsOf.get(type) ?? [])]] as const);
}

/**
 * The cardinality requirements of one ontology, in declaration order, with `maxCount: null`
 * spelling an absent ceiling so the canonical object's key set never moves.
 *
 * @param ontology - The resolved ontology.
 * @returns One fixed-shape entry per requirement.
 */
function requirementProjection(ontology: Ontology): readonly {
  readonly entityType: string;
  readonly relationshipType: string;
  readonly minCount: number;
  readonly maxCount: number | null;
}[] {
  return ontology.requirements.map((requirement) => ({
    entityType: requirement.entityType,
    relationshipType: requirement.relationshipType,
    minCount: requirement.minCount,
    maxCount: requirement.maxCount ?? null,
  }));
}

/**
 * The version identity of one RESOLVED ontology, over every resolved field that governs the
 * prompt, the tool schema, admission or lint findings: type lists, subtypes and their parent
 * index, constraints, antisymmetry, the acyclic axiom, cardinality requirements and descriptions.
 *
 * @param ontology - The resolved ontology (default vocabulary applied).
 * @returns `ontology-v1:<12 hex>`.
 */
export function extractionOntologyVersion(ontology: Ontology): string {
  return versionDigest(ONTOLOGY_VERSION_PREFIX, {
    entityTypes: [...ontology.entityTypes],
    relationshipTypes: [...ontology.relationshipTypes],
    subtypes: ontology.subtypes.map((edge) => [edge.child, edge.parent]),
    parentsOf: parentProjection(ontology),
    constraints: constraintProjection(ontology),
    acyclicRelationshipTypes: [...ontology.acyclicRelationshipTypes],
    antisymmetricRelationshipTypes: [...ontology.antisymmetricRelationshipTypes],
    requirements: requirementProjection(ontology),
    entityTypeDescriptions: describedInOrder(
      ontology.entityTypes,
      ontology.entityTypeDescriptions,
    ),
    relationshipTypeDescriptions: describedInOrder(
      ontology.relationshipTypes,
      ontology.relationshipTypeDescriptions,
    ),
  });
}

/**
 * Derives all three version columns for one compile, filling the prompt templates from the
 * module's own exported constants.
 *
 * @param input - The model identity, the prompt ingredients, the Stack name, the resolved
 *   generation ingredient and the resolved ontology.
 * @returns The three version strings.
 */
export function documentCompileVersions(
  input: CompileVersionIngredients,
): DocumentCompileVersions {
  return {
    modelVersion: extractionModelVersion(input.model),
    promptVersion: extractionPromptVersion({
      strictTemplate: EXTRACTION_PROMPT,
      openTemplate: OPEN_EXTRACTION_PROMPT,
      chunkMetadataTemplate: PROMPT_CHUNK_METADATA_TEMPLATE,
      contract: input.contract,
      strictSchema: input.strictSchema,
      maxTripletsPerChunk: input.maxTripletsPerChunk,
      stackName: input.stackName,
      generation: input.generation,
    }),
    ontologyVersion: extractionOntologyVersion(input.ontology),
  };
}

/**
 * The deterministic hash of one document's ordered chunk content hashes.
 *
 * @param orderedContentHashes - The `content_hash` values in `chunk_index` order.
 * @returns The full SHA-256 hex digest of the canonical JSON array.
 */
export function documentChunksHash(orderedContentHashes: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(orderedContentHashes)).digest("hex");
}

/**
 * The content hash a stored chunk contributes to {@link documentChunksHash}.
 *
 * A stored `content_hash` is used verbatim when it is present and non-blank. A legacy row whose
 * hash is absent falls back to the SHA-256 of its own UTF-8 body, so the chunk still carries a
 * deterministic identity and two different bodies never collide as "both missing".
 *
 * @param contentHash - The stored `document_chunks.content_hash`, or null/undefined when absent.
 * @param content - The stored chunk body, used only for the fallback.
 * @returns The effective content hash.
 */
export function effectiveContentHash(
  contentHash: string | null | undefined,
  content: string,
): string {
  const trimmed = contentHash?.trim() ?? "";
  if (trimmed !== "") return trimmed;
  return createHash("sha256").update(content, "utf8").digest("hex");
}
