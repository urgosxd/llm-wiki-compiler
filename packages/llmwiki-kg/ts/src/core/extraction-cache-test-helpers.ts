/**
 * @file packages/llmwiki-kg/ts/src/core/extraction-cache-test-helpers.ts
 * @description Shared fixtures, cache port and reuse assertions for the extraction chunk-index
 * suites, so the T3 tests and the independent verifier probes observe the same version tuple,
 * cache key and fold attribution without duplicating the harness.
 */
import "./extraction-provider-env.js";

import { expect } from "vitest";

import type {
  ChunkExtractionCacheKey,
  ChunkExtractionCachePort,
  ChunkExtractionVersions,
} from "./chunk-extraction-cache.js";
import { chunkOutputWithCache } from "./chunk-extraction-cache-replay.js";
import type { ChunkResult } from "./extraction.js";
import { chunk, setToolResponse, toolCalls } from "./extraction-harness.js";
import { documentCompileVersions, extractionPromptVersion } from "./extraction-versions.js";
import { extractGraphFromChunks } from "./graph-extraction.js";
import {
  DEFAULT_MAX_TRIPLETS_PER_CHUNK,
  EXTRACTION_PROMPT,
  OPEN_EXTRACTION_PROMPT,
  PROMPT_CHUNK_METADATA_TEMPLATE,
} from "./graph-prompt.js";
import { EXTRACTION_TEMPERATURE } from "./llm/constants.js";
import { extractionModelIdentity } from "./llm/endpoints.js";
import { validateOntology } from "./ontology.js";

/** The chunk body every chunk-index fixture extracts. */
export const CHUNK_CONTENT = "El informe cita la politica de retencion.";
/** A second framing template that must move `promptVersion`. */
export const OTHER_METADATA_TEMPLATE = "stack_name: {stack_name}\n\nchunk:\n{chunk_content}";
const ONTOLOGY = validateOntology({ entityTypes: ["DOCUMENTO"], relationshipTypes: ["CITA"] });
const GENERATION = {
  maxTokens: 4096,
  temperature: EXTRACTION_TEMPERATURE,
  reasoningEffort: null,
  openRouterProvider: null,
};

/** The prompt ingredients the route derives for the fixture Stack. */
export const PROMPT_IDENTITY = {
  strictTemplate: EXTRACTION_PROMPT,
  openTemplate: OPEN_EXTRACTION_PROMPT,
  chunkMetadataTemplate: PROMPT_CHUNK_METADATA_TEMPLATE,
  contract: "strict" as const,
  strictSchema: false,
  maxTripletsPerChunk: DEFAULT_MAX_TRIPLETS_PER_CHUNK,
  stackName: "demo",
  generation: GENERATION,
};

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

/** The documentCompileVersions bundle, with an optional custom prompt framing for reframe cases. */
export function versions(stackName = "demo", chunkMetadataTemplate?: string): ChunkExtractionVersions {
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
    promptVersion: extractionPromptVersion({ ...PROMPT_IDENTITY, stackName, chunkMetadataTemplate }),
  };
}

/** An in-memory cache port keyed by the full cache key, deterministic and call-counted. */
export function memoryPort(): ChunkExtractionCachePort {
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
export async function extractAt(
  port: ChunkExtractionCachePort,
  cacheVersions: ChunkExtractionVersions,
  index: number,
  stackName = "demo",
  content = CHUNK_CONTENT,
): Promise<{ readonly reused: boolean }> {
  const { reused } = await chunkOutputWithCache(chunk(index, content), stackName, ONTOLOGY, {
    contract: "strict",
    chunkCache: { port, versions: cacheVersions },
  });
  return { reused };
}

type ChunkCache = {
  readonly port: ChunkExtractionCachePort;
  readonly versions: ChunkExtractionVersions;
};

/** Extracts fixture chunks through the strict contract with an injected cache. */
export function extractWithCache(cache: ChunkCache, chunksToExtract: readonly ChunkResult[]) {
  return extractGraphFromChunks(chunksToExtract, "demo", undefined, {
    contract: "strict",
    chunkCache: cache,
  });
}

/** Runs the warm extraction at position 0 and asserts one provider call attributed to it. */
export async function extractWarmAtZero(cache: ChunkCache) {
  setToolResponse([ANSWER]);
  const first = await extractWithCache(cache, [chunk(0, CHUNK_CONTENT)]);
  expect(toolCalls()).toBe(1);
  expect(first.relationships[0]?.sourceChunkIndices).toEqual([0]);
  return first;
}

/** A fixture chunk carrying the shared content but attributed to another document. */
export function movedDocumentChunk(index: number): ChunkResult {
  return { ...chunk(index, CHUNK_CONTENT), documentId: "cccccccc-0000-4000-8000-00000000cccc" };
}

/** Asserts a warm cached answer reused at `index` cost no call and folded to the current index. */
export function expectReusedAt(
  result: Awaited<ReturnType<typeof extractGraphFromChunks>>,
  index: number,
): void {
  expect(toolCalls()).toBe(1);
  expect(result.cache).toEqual({ reusedChunks: 1, extractedChunks: 0 });
  expect(result.entities.map((entity) => entity.sourceChunkIndices)).toEqual([[index], [index]]);
  expect(result.relationships.map((edge) => edge.sourceChunkIndices)).toEqual([[index]]);
}
