/**
 * @file packages/llmwiki-kg/ts/src/core/extraction-versions.test.ts
 * @description Determinism and ingredient sensitivity of the three extraction version identities and
 * the document chunk hash the L1 ledger keys on.
 *
 * Every rule is observed through the pure public helpers: a version string is stable across calls
 * over the same ingredients, and changing ANY ingredient the extraction depends on changes the
 * derived version — the prompt templates, the chunk metadata framing template, the admission
 * contract, the per-chunk budget, the strict schema flag, the Stack name, the resolved generation
 * ingredient (max tokens, temperature,
 * reasoning effort, OpenRouter provider block), the model identity, or the resolved ontology
 * projection. The chunk hash is a full SHA-256 hex of the ordered content hashes, so order and
 * content both matter.
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_MAX_TRIPLETS_PER_CHUNK,
  EXTRACTION_PROMPT,
  OPEN_EXTRACTION_PROMPT,
  PROMPT_CHUNK_METADATA_TEMPLATE,
} from "./graph-prompt.js";
import {
  documentChunksHash,
  documentCompileVersions,
  effectiveContentHash,
  extractionModelVersion,
  extractionOntologyVersion,
  extractionPromptVersion,
} from "./extraction-versions.js";
import { validateOntology } from "./ontology.js";
import type { Ontology } from "./ontology.js";
import type { ExtractionModelIdentity } from "./llm/endpoints.js";

/** The model identity every case starts from. */
const MODEL: ExtractionModelIdentity = {
  model: "hf:deepseek-ai/DeepSeek-V4.1-Flash-1017",
  anthropicScheme: false,
};

/** The resolved generation ingredient every prompt case starts from. */
const GENERATION = {
  maxTokens: 4096,
  temperature: 0.1,
  reasoningEffort: null,
  openRouterProvider: null,
};

/** The prompt identity every case starts from, built from the module templates. */
const PROMPT = {
  strictTemplate: EXTRACTION_PROMPT,
  openTemplate: OPEN_EXTRACTION_PROMPT,
  chunkMetadataTemplate: PROMPT_CHUNK_METADATA_TEMPLATE,
  contract: "open" as const,
  strictSchema: false,
  maxTripletsPerChunk: DEFAULT_MAX_TRIPLETS_PER_CHUNK,
  stackName: "demo",
  generation: GENERATION,
};

/** One resolved ontology, used as the base projection every ontology case mutates. */
function baseOntology(declaration: Record<string, unknown> = {}): Ontology {
  return validateOntology({
    entityTypes: ["PERSON", "COMPANY"],
    relationshipTypes: ["EMPLOYS", "OWNS"],
    ...declaration,
  });
}

describe("the extraction model version", () => {
  it("is deterministic for one identity and changes with the model or scheme", () => {
    const version = extractionModelVersion(MODEL);
    expect(version).toBe(extractionModelVersion({ ...MODEL }));
    expect(version).not.toBe(extractionModelVersion({ ...MODEL, model: "other-model" }));
    expect(version).not.toBe(extractionModelVersion({ ...MODEL, anthropicScheme: true }));
  });
});

describe("the extraction prompt version", () => {
  it("is deterministic and changes with every prompt ingredient", () => {
    const version = extractionPromptVersion(PROMPT);
    const variants = [
      { ...PROMPT, strictTemplate: `${EXTRACTION_PROMPT} extra` },
      { ...PROMPT, openTemplate: `${OPEN_EXTRACTION_PROMPT} extra` },
      { ...PROMPT, chunkMetadataTemplate: "stack_name: {stack_name}\n\nchunk:\n{chunk_content}" },
      { ...PROMPT, contract: "strict" as const },
      { ...PROMPT, maxTripletsPerChunk: PROMPT.maxTripletsPerChunk + 1 },
      { ...PROMPT, strictSchema: true },
      { ...PROMPT, stackName: "other-stack" },
      { ...PROMPT, generation: { ...GENERATION, maxTokens: GENERATION.maxTokens * 2 } },
      { ...PROMPT, generation: { ...GENERATION, temperature: GENERATION.temperature + 0.2 } },
      { ...PROMPT, generation: { ...GENERATION, reasoningEffort: "high" } },
      {
        ...PROMPT,
        generation: {
          ...GENERATION,
          openRouterProvider: { only: ["deepinfra"], allow_fallbacks: false },
        },
      },
    ];
    expect(version).toBe(extractionPromptVersion({ ...PROMPT }));
    for (const variant of variants) {
      expect(extractionPromptVersion(variant)).not.toBe(version);
    }
  });
});

describe("the extraction ontology version", () => {
  it("is deterministic for one resolved ontology and changes with any prompt-read field", () => {
    const version = extractionOntologyVersion(baseOntology());
    expect(version).toBe(extractionOntologyVersion(baseOntology()));
    expect(extractionOntologyVersion(baseOntology({ entityTypes: ["PERSON", "COMPANY", "ROLE"] }))).not.toBe(version);
    expect(extractionOntologyVersion(baseOntology({ relationshipTypes: ["EMPLOYS", "OWNS", "BUYS"] }))).not.toBe(version);
  });

  it("changes with descriptions, subtype hierarchy, constraints and antisymmetry", () => {
    const version = extractionOntologyVersion(baseOntology());
    const variants = [
      baseOntology({ entityTypeDescriptions: { PERSON: "a human" } }),
      baseOntology({ relationshipTypeDescriptions: { EMPLOYS: "works for" } }),
      baseOntology({
        entityTypes: ["PERSON", "COMPANY", "EMPLOYEE"],
        subtypes: [{ child: "EMPLOYEE", parent: "PERSON" }],
      }),
      baseOntology({
        relationships: [{ type: "EMPLOYS", domains: ["COMPANY"], ranges: ["PERSON"] }],
      }),
      baseOntology({ antisymmetricRelationshipTypes: ["OWNS"] }),
    ];
    for (const variant of variants) {
      expect(extractionOntologyVersion(variant)).not.toBe(version);
    }
  });

});

describe("the extraction ontology version covers lint-governing fields", () => {
  it("changes with requirements and the acyclic axiom", () => {
    const version = extractionOntologyVersion(baseOntology());
    const withRequirements = baseOntology({
      requirements: [{ entityType: "COMPANY", relationshipType: "EMPLOYS", minCount: 1 }],
    });
    const withMaxRequirement = baseOntology({
      requirements: [
        { entityType: "COMPANY", relationshipType: "EMPLOYS", minCount: 1, maxCount: 2 },
      ],
    });
    const withAcyclic = baseOntology({ acyclicRelationshipTypes: ["EMPLOYS"] });
    expect(extractionOntologyVersion(withRequirements)).not.toBe(version);
    expect(extractionOntologyVersion(withMaxRequirement)).not.toBe(
      extractionOntologyVersion(withRequirements),
    );
    expect(extractionOntologyVersion(withAcyclic)).not.toBe(version);
  });
});

describe("the document compile versions bundle", () => {
  it("fills the module prompt templates and matches the three individual helpers", () => {
    const ontology = baseOntology();
    const versions = documentCompileVersions({
      model: MODEL,
      contract: PROMPT.contract,
      strictSchema: PROMPT.strictSchema,
      maxTripletsPerChunk: PROMPT.maxTripletsPerChunk,
      stackName: PROMPT.stackName,
      generation: GENERATION,
      ontology,
    });
    expect(versions).toEqual({
      modelVersion: extractionModelVersion(MODEL),
      promptVersion: extractionPromptVersion(PROMPT),
      ontologyVersion: extractionOntologyVersion(ontology),
    });
  });
});

describe("the document chunk hash", () => {
  it("is a deterministic full sha256 hex of the ordered content hashes", () => {
    const hash = documentChunksHash(["a".repeat(64), "b".repeat(64)]);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(documentChunksHash(["a".repeat(64), "b".repeat(64)]));
    expect(hash).not.toBe(documentChunksHash(["b".repeat(64), "a".repeat(64)]));
    expect(hash).not.toBe(documentChunksHash(["a".repeat(64), "c".repeat(64)]));
    expect(hash).not.toBe(documentChunksHash(["a".repeat(64)]));
  });

  it("falls back to the chunk body hash when a legacy content_hash is absent", () => {
    const bodyHash = documentChunksHash([effectiveContentHash(null, "legacy body")]);
    expect(effectiveContentHash("stored-hash", "legacy body")).toBe("stored-hash");
    expect(effectiveContentHash("   ", "legacy body")).toBe(effectiveContentHash(null, "legacy body"));
    expect(bodyHash).not.toBe(documentChunksHash([effectiveContentHash(null, "other body")]));
  });
});
