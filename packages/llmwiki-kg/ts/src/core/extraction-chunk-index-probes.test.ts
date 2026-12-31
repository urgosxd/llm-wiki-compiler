/**
 * @file packages/llmwiki-kg/ts/src/core/extraction-chunk-index-probes.test.ts
 * @description Independent verifier probes for T3 (S2): the exported framing template renders in
 * strict and open prompts at any position without `chunk_index`; `documentCompileVersions` hashes
 * the exported template; and a cached answer reused at another position and document attributes
 * to the current index with zero extra provider calls.
 */
import "./extraction-provider-env.js";

import { describe, expect, it } from "vitest";

import type {
  ChunkExtractionCacheKey,
  ChunkExtractionCachePort,
  ChunkExtractionVersions,
} from "./chunk-extraction-cache.js";
import { defaultOntology } from "./default_ontology.js";
import { chunk, setToolResponse, toolCalls } from "./extraction-harness.js";
import { documentCompileVersions, extractionPromptVersion } from "./extraction-versions.js";
import { extractGraphFromChunks } from "./graph-extraction.js";
import {
  buildExtractionPrompt,
  buildOpenExtractionPrompt,
  DEFAULT_MAX_TRIPLETS_PER_CHUNK,
  EXTRACTION_PROMPT,
  OPEN_EXTRACTION_PROMPT,
  PROMPT_CHUNK_METADATA_TEMPLATE,
} from "./graph-prompt.js";
import { EXTRACTION_TEMPERATURE } from "./llm/constants.js";
import { extractionModelIdentity } from "./llm/endpoints.js";
import { validateOntology } from "./ontology.js";

const CONTENT = "El informe cita la politica de retencion.";
const ONTOLOGY = validateOntology({ entityTypes: ["DOCUMENTO"], relationshipTypes: ["CITA"] });
const GENERATION = {
  maxTokens: 4096,
  temperature: EXTRACTION_TEMPERATURE,
  reasoningEffort: null,
  openRouterProvider: null,
};

/** The ledger/cache version tuple the route derives for the fixture Stack. */
function versions(): ChunkExtractionVersions {
  return documentCompileVersions({
    model: extractionModelIdentity(),
    contract: "strict",
    strictSchema: false,
    maxTripletsPerChunk: DEFAULT_MAX_TRIPLETS_PER_CHUNK,
    stackName: "demo",
    ontology: ONTOLOGY,
    generation: GENERATION,
  });
}

/** An in-memory cache port keyed by the full cache key. */
function memoryPort(): ChunkExtractionCachePort {
  const rows = new Map<string, Record<string, unknown>>();
  const id = (key: ChunkExtractionCacheKey) => JSON.stringify(key);
  return {
    read: async (key) => rows.get(id(key)),
    write: async (key, raw) => {
      rows.set(id(key), raw);
    },
  };
}

/** One strict-contract answer with an entity pair and one edge. */
const ANSWER = {
  triplets: [
    {
      subject: { type: "DOCUMENTO", name: "informe" },
      relation: { type: "CITA" },
      object: { type: "POLITICA", name: "politica de retencion" },
    },
  ],
  entities: [],
};

describe("the exported framing template drives both prompt renders", () => {
  it("renders the template at any index in strict and open prompts without chunk_index", () => {
    const rendered = PROMPT_CHUNK_METADATA_TEMPLATE
      .replace("{stack_name}", "demo")
      .replace("{chunk_content}", CONTENT);
    const strict = buildExtractionPrompt(CONTENT, 0, "demo", defaultOntology());
    const open = buildOpenExtractionPrompt(CONTENT, 9, "demo", defaultOntology());

    expect(strict).toContain(rendered);
    expect(open).toContain(rendered);
    expect(buildExtractionPrompt(CONTENT, 4, "demo", defaultOntology())).toBe(strict);
    expect(buildOpenExtractionPrompt(CONTENT, 4, "demo", defaultOntology())).toBe(open);
    expect(strict).not.toContain("chunk_index");
    expect(open).not.toContain("chunk_index");
  });
});

describe("documentCompileVersions hashes the exported framing template", () => {
  it("matches extractionPromptVersion with the exported template and moves when reframed", () => {
    const bundle = versions();
    const identity = {
      strictTemplate: EXTRACTION_PROMPT,
      openTemplate: OPEN_EXTRACTION_PROMPT,
      chunkMetadataTemplate: PROMPT_CHUNK_METADATA_TEMPLATE,
      contract: "strict" as const,
      strictSchema: false,
      maxTripletsPerChunk: DEFAULT_MAX_TRIPLETS_PER_CHUNK,
      stackName: "demo",
      generation: GENERATION,
    };

    expect(bundle.promptVersion).toBe(extractionPromptVersion(identity));
    expect(bundle.promptVersion).toMatch(/^prompt-v2:/);
    const reframed = extractionPromptVersion({
      ...identity,
      chunkMetadataTemplate: "stack_name: {stack_name}\n---\n{chunk_content}",
    });
    expect(reframed).not.toBe(bundle.promptVersion);
  });
});

describe("a cached answer reused elsewhere attributes to the current index", () => {
  it("reuses the same content in another position and document with zero new provider calls", async () => {
    const cache = { port: memoryPort(), versions: versions() };
    setToolResponse([ANSWER]);
    const first = await extractGraphFromChunks([chunk(0, CONTENT)], "demo", undefined, {
      contract: "strict",
      chunkCache: cache,
    });
    expect(toolCalls()).toBe(1);
    expect(first.relationships[0]?.sourceChunkIndices).toEqual([0]);

    const moved = { ...chunk(3, CONTENT), documentId: "cccccccc-0000-4000-8000-00000000cccc" };
    const second = await extractGraphFromChunks([moved], "demo", undefined, {
      contract: "strict",
      chunkCache: cache,
    });

    expect(toolCalls()).toBe(1);
    expect(second.cache).toEqual({ reusedChunks: 1, extractedChunks: 0 });
    expect(second.entities.map((entity) => entity.sourceChunkIndices)).toEqual([[3], [3]]);
    expect(second.relationships.map((edge) => edge.sourceChunkIndices)).toEqual([[3]]);
  });
});
