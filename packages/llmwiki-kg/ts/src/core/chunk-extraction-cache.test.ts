/**
 * @file packages/llmwiki-kg/ts/src/core/chunk-extraction-cache.test.ts
 * @description Pure contract of the L2 chunk extraction cache helpers: the cache key covers the
 * Stack, the effective chunk content hash and all three version identities; the raw payload
 * validator accepts only a plain object carrying a usable envelope array; and the read-only
 * preflight counts cache hits versus extractions without writing anything.
 */
import { describe, expect, it } from "vitest";

import {
  chunkCacheKey,
  isUsableChunkExtractionRaw,
  preflightChunkExtractions,
} from "./chunk-extraction-cache.js";
import type { ChunkExtractionVersions } from "./chunk-extraction-cache.js";

/** The version tuple every case starts from. */
const VERSIONS: ChunkExtractionVersions = {
  modelVersion: "model-v1:aaaaaaaaaaaa",
  promptVersion: "prompt-v1:bbbbbbbbbbbb",
  ontologyVersion: "ontology-v1:cccccccccccc",
};

/** One cache candidate chunk. */
const CHUNK = { stackId: "stack-a", content: "El informe cita la politica.", contentHash: "hash-1" };

describe("the chunk extraction cache key", () => {
  it("is deterministic and covers the Stack, hash and every version identity", () => {
    const key = chunkCacheKey(CHUNK, VERSIONS);
    expect(key).toEqual({
      stackId: "stack-a",
      contentHash: "hash-1",
      modelVersion: VERSIONS.modelVersion,
      promptVersion: VERSIONS.promptVersion,
      ontologyVersion: VERSIONS.ontologyVersion,
    });
    expect(chunkCacheKey({ ...CHUNK }, { ...VERSIONS })).toEqual(key);
    const variants = [
      chunkCacheKey({ ...CHUNK, stackId: "stack-b" }, VERSIONS),
      chunkCacheKey({ ...CHUNK, contentHash: "hash-2" }, VERSIONS),
      chunkCacheKey(CHUNK, { ...VERSIONS, modelVersion: "model-v1:dddddddddddd" }),
      chunkCacheKey(CHUNK, { ...VERSIONS, promptVersion: "prompt-v1:eeeeeeeeeeee" }),
      chunkCacheKey(CHUNK, { ...VERSIONS, ontologyVersion: "ontology-v1:ffffffffffff" }),
    ];
    for (const variant of variants) expect(variant).not.toEqual(key);
  });

  it("falls back to the chunk body hash when the stored content hash is blank", () => {
    const fallback = chunkCacheKey({ ...CHUNK, contentHash: "  " }, VERSIONS);
    expect(fallback.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(fallback).toEqual(chunkCacheKey({ ...CHUNK, contentHash: undefined }, VERSIONS));
    expect(fallback).not.toEqual(chunkCacheKey({ ...CHUNK, content: "otro cuerpo" }, VERSIONS));
  });
});

describe("the usable raw answer validator", () => {
  it("accepts a plain object carrying a triplets or entities array", () => {
    expect(isUsableChunkExtractionRaw({ triplets: [], entities: [] })).toBe(true);
    expect(isUsableChunkExtractionRaw({ triplets: [{ subject: {} }] })).toBe(true);
    expect(isUsableChunkExtractionRaw({ entities: [{ name: "x", type: "ROL" }] })).toBe(true);
  });

  it("rejects null, arrays, scalars and payloads without an envelope array", () => {
    for (const bad of [null, undefined, [], ["triplets"], "text", 7, {}, { triplets: "nope" }]) {
      expect(isUsableChunkExtractionRaw(bad)).toBe(false);
    }
  });
});

describe("the read-only preflight", () => {
  it("counts usable hits as reused and missing or malformed rows as extracted", async () => {
    const read = async (key: { readonly contentHash: string }): Promise<unknown> => {
      if (key.contentHash === "hash-1") return { triplets: [], entities: [] };
      if (key.contentHash === "hash-2") return { triplets: "nope" };
      return undefined;
    };
    const report = await preflightChunkExtractions({
      stackId: "stack-a",
      chunks: [
        { content: "uno", contentHash: "hash-1" },
        { content: "dos", contentHash: "hash-2" },
        { content: "tres", contentHash: "hash-3" },
      ],
      versions: VERSIONS,
      read,
    });
    expect(report).toEqual({ reusedChunks: 1, extractedChunks: 2 });
  });
});
