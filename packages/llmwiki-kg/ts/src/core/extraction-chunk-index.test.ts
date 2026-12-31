/**
 * @file packages/llmwiki-kg/ts/src/core/extraction-chunk-index.test.ts
 * @description T3 (S2): the extraction prompt is position-neutral, the prompt framing template is
 * part of the hashed `prompt_version`, and a cached raw extraction reused at another position is
 * re-folded with the new position's `chunkIndex`.
 *
 * Every rule is observed through the deterministic in-memory cache port and the provider-call
 * counter: identical bytes at two positions render byte-identical strict and open prompts, a
 * different framing or Stack name moves `promptVersion` and misses the cache, and a warm raw
 * answer reused at another position costs zero provider calls while attributing the folded rows
 * to the new index.
 */
import "./extraction-provider-env.js";

import { describe, expect, it } from "vitest";

import type {
  ChunkExtractionCacheKey,
  ChunkExtractionCachePort,
  ChunkExtractionVersions,
} from "./chunk-extraction-cache.js";
import { chunkOutputWithCache } from "./chunk-extraction-cache-replay.js";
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

const CHUNK_CONTENT = "El informe cita la politica de retencion.";
const OTHER_METADATA_TEMPLATE = "stack_name: {stack_name}\n\nchunk:\n{chunk_content}";

const ONTOLOGY = validateOntology({ entityTypes: ["DOCUMENTO"], relationshipTypes: ["CITA"] });

const GENERATION = {
  maxTokens: 4096,
  temperature: EXTRACTION_TEMPERATURE,
  reasoningEffort: null,
  openRouterProvider: null,
};

const PROMPT_IDENTITY = {
  strictTemplate: EXTRACTION_PROMPT,
  openTemplate: OPEN_EXTRACTION_PROMPT,
  chunkMetadataTemplate: PROMPT_CHUNK_METADATA_TEMPLATE,
  contract: "strict" as const,
  strictSchema: false,
  maxTripletsPerChunk: DEFAULT_MAX_TRIPLETS_PER_CHUNK,
  stackName: "demo",
  generation: GENERATION,
};

/** The documentCompileVersions bundle, with an optional custom prompt framing for reframe cases. */
function versions(stackName = "demo", chunkMetadataTemplate?: string): ChunkExtractionVersions {
  const bundle = documentCompileVersions({
    model: extractionModelIdentity(),
    contract: "strict",
    strictSchema: false,
    maxTripletsPerChunk: DEFAULT_MAX_TRIPLETS_PER_CHUNK,
    stackName,
    ontology: ONTOLOGY,
    generation: GENERATION,
  });
  if (chunkMetadataTemplate === undefined) return bundle;
  return {
    ...bundle,
    promptVersion: extractionPromptVersion({
      ...PROMPT_IDENTITY,
      stackName,
      chunkMetadataTemplate,
    }),
  };
}

/** An in-memory cache port keyed by the full cache key, deterministic and call-counted. */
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

/** Extracts one fixture chunk through the cache port and reports reuse. */
async function extractAt(
  port: ChunkExtractionCachePort,
  cacheVersions: ChunkExtractionVersions,
  index: number,
  stackName = "demo",
): Promise<{ readonly reused: boolean }> {
  const { reused } = await chunkOutputWithCache(chunk(index, CHUNK_CONTENT), stackName, ONTOLOGY, {
    contract: "strict",
    chunkCache: { port, versions: cacheVersions },
  });
  return { reused };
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

describe("the extraction prompt does not depend on chunk position", () => {
  it("renders one strict and one open prompt for the same chunk bytes at any index", () => {
    const ontology = defaultOntology();
    const strictAt0 = buildExtractionPrompt(CHUNK_CONTENT, 0, "demo", ontology);
    const strictAt7 = buildExtractionPrompt(CHUNK_CONTENT, 7, "demo", ontology);
    const openAt0 = buildOpenExtractionPrompt(CHUNK_CONTENT, 0, "demo", ontology);
    const openAt7 = buildOpenExtractionPrompt(CHUNK_CONTENT, 7, "demo", ontology);

    const rendered = PROMPT_CHUNK_METADATA_TEMPLATE
      .replace("{stack_name}", "demo")
      .replace("{chunk_content}", CHUNK_CONTENT);

    expect(strictAt0).toBe(strictAt7);
    expect(openAt0).toBe(openAt7);
    expect(strictAt0).toContain(rendered);
    expect(openAt0).toContain(rendered);
    expect(strictAt0).not.toContain("chunk_index");
    expect(openAt0).not.toContain("chunk_index");
    expect(versions().promptVersion).toBe(extractionPromptVersion(PROMPT_IDENTITY));
    expect(versions().promptVersion).toMatch(/^prompt-v2:/);
  });
});

describe("a cached extraction is never reused for a different prompt", () => {
  it("hashes the metadata framing template so changing it moves promptVersion", () => {
    const base = versions();
    const reframed = versions("demo", OTHER_METADATA_TEMPLATE);

    expect(reframed.promptVersion).not.toBe(base.promptVersion);
    expect(reframed.modelVersion).toBe(base.modelVersion);
    expect(reframed.ontologyVersion).toBe(base.ontologyVersion);
  });

  it("misses the cache and calls the provider when the framing template changes", async () => {
    const port = memoryPort();
    const warm = versions();
    const reframed = versions("demo", OTHER_METADATA_TEMPLATE);

    expect((await extractAt(port, warm, 0)).reused).toBe(false);
    expect(toolCalls()).toBe(1);
    expect((await extractAt(port, warm, 0)).reused).toBe(true);
    expect(toolCalls()).toBe(1);

    const miss = await extractAt(port, reframed, 0);

    expect(miss.reused).toBe(false);
    expect(toolCalls()).toBe(2);
  });

  it("misses the cache when the Stack name in the prompt changes", async () => {
    const port = memoryPort();
    const warm = versions("demo");
    const renamed = versions("other-stack");

    await extractAt(port, warm, 0, "demo");
    const miss = await extractAt(port, renamed, 0, "other-stack");

    expect(miss.reused).toBe(false);
    expect(toolCalls()).toBe(2);
  });
});

describe("reusing a cached extraction at another position is safe", () => {
  it("makes no new provider call and attributes the fold to the new position", async () => {
    const port = memoryPort();
    const cache = { port, versions: versions() };
    setToolResponse([ANSWER]);
    const first = await extractGraphFromChunks([chunk(0, CHUNK_CONTENT)], "demo", undefined, {
      contract: "strict",
      chunkCache: cache,
    });
    expect(toolCalls()).toBe(1);
    expect(first.relationships[0]?.sourceChunkIndices).toEqual([0]);

    const second = await extractGraphFromChunks([chunk(5, CHUNK_CONTENT)], "demo", undefined, {
      contract: "strict",
      chunkCache: cache,
    });

    expect(toolCalls()).toBe(1);
    expect(second.cache).toEqual({ reusedChunks: 1, extractedChunks: 0 });
    expect(second.entities.map((entity) => entity.sourceChunkIndices)).toEqual([[5], [5]]);
    expect(second.relationships.map((edge) => edge.sourceChunkIndices)).toEqual([[5]]);
  });
});
