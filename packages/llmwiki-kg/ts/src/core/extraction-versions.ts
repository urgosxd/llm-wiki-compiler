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
 * - `promptVersion` hashes what the extraction prompt and tool schema depend on: both prompt
 *   templates (`EXTRACTION_PROMPT`, `OPEN_EXTRACTION_PROMPT`), the admission contract, the
 *   per-chunk triplet budget, the strict-schema flag and the Stack name (the prompt's metadata
 *   line). The templates are the module's own exported constants, never a copy.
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
 * idiom (`<family>-v1:<12 hex>`), so a stored version string says which family derived it and a
 * `v2` shape change stays distinguishable. The chunk hash is the full 64-character hex digest
 * because it is a content fingerprint compared for equality, not a display version.
 *
 * ## Deliberate residual: generation knobs
 *
 * The version identities cover the model id, the provider scheme, the prompt/schema
 * configuration and the whole resolved ontology, but NOT the generation knobs `callTool` sends
 * beside them (`LLMWIKI_KG_EXTRACTION_MAX_TOKENS`, `LLMWIKI_KG_EXTRACTION_REASONING_EFFORT`,
 * `EXTRACTION_TEMPERATURE` and the provider request block). Those are deployment tuning rather
 * than identity: folding them in would invalidate every ledger row whenever an operator changed
 * a token ceiling or temperature, and the ledger key stays the version tuple the contract names.
 * This is a recorded residual, not an oversight.
 */
import { createHash } from "node:crypto";

import type { ExtractionContract } from "./graph-extraction.js";
import { EXTRACTION_PROMPT, OPEN_EXTRACTION_PROMPT } from "./graph-prompt.js";
import type { ExtractionModelIdentity } from "./llm/endpoints.js";
import type { Ontology } from "./ontology.js";

/** Length of the truncated hex digest a derived version carries, as `derivedVersion` does. */
const VERSION_HEX_LENGTH = 12;

/** Prefixes of the three version families. */
const MODEL_VERSION_PREFIX = "model-v1:";
const PROMPT_VERSION_PREFIX = "prompt-v1:";
const ONTOLOGY_VERSION_PREFIX = "ontology-v1:";

/** Everything the extraction prompt and its tool schema depend on, templates included. */
export interface ExtractionPromptIdentity {
  readonly strictTemplate: string;
  readonly openTemplate: string;
  readonly contract: ExtractionContract;
  readonly strictSchema: boolean;
  readonly maxTripletsPerChunk: number;
  readonly stackName: string;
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
 * The version identity of one extraction prompt/schema configuration.
 *
 * @param identity - Both templates, the admission contract and the remaining prompt ingredients.
 * @returns `prompt-v1:<12 hex>`.
 */
export function extractionPromptVersion(identity: ExtractionPromptIdentity): string {
  return versionDigest(PROMPT_VERSION_PREFIX, {
    strictTemplate: identity.strictTemplate,
    openTemplate: identity.openTemplate,
    contract: identity.contract,
    strictSchema: identity.strictSchema,
    maxTripletsPerChunk: identity.maxTripletsPerChunk,
    stackName: identity.stackName,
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
 * @param input - The model identity, the prompt ingredients, the Stack name and the resolved
 *   ontology.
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
      contract: input.contract,
      strictSchema: input.strictSchema,
      maxTripletsPerChunk: input.maxTripletsPerChunk,
      stackName: input.stackName,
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
