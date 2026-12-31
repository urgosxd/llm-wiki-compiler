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

import {
  CHUNK_CONTENT,
  OTHER_METADATA_TEMPLATE,
  PROMPT_IDENTITY,
  expectReusedAt,
  extractAt,
  extractWarmAtZero,
  extractWithCache,
  memoryPort,
  movedDocumentChunk,
  versions,
} from "./extraction-cache-test-helpers.js";
import { defaultOntology } from "./default_ontology.js";
import { chunk, toolCalls } from "./extraction-harness.js";
import { extractionPromptVersion } from "./extraction-versions.js";
import {
  buildExtractionPrompt,
  buildOpenExtractionPrompt,
  PROMPT_CHUNK_METADATA_TEMPLATE,
} from "./graph-prompt.js";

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

describe("the extraction prompt framing is position-neutral and literal", () => {
  it("renders byte-identical strict and open prompts at indices 0, 1, 5 and 99", () => {
    const ontology = defaultOntology();
    const indices = [0, 1, 5, 99];
    const strict = indices.map((index) => buildExtractionPrompt(CHUNK_CONTENT, index, "demo", ontology));
    const open = indices.map((index) => buildOpenExtractionPrompt(CHUNK_CONTENT, index, "demo", ontology));
    const framed = `stack_name: demo\n\n${CHUNK_CONTENT}`;
    for (const prompt of [...strict, ...open]) {
      expect(prompt).toContain(framed);
      expect(prompt).not.toContain("chunk_index");
    }
    expect(new Set(strict).size).toBe(1);
    expect(new Set(open).size).toBe(1);
  });

  it("keeps placeholder-like chunk bodies literal and reuses them at another index", async () => {
    const body = "literal {stack_name} and {chunk_content}";
    const ontology = defaultOntology();
    const framed = `stack_name: demo\n\n${body}`;
    for (const prompt of [
      buildExtractionPrompt(body, 0, "demo", ontology),
      buildOpenExtractionPrompt(body, 0, "demo", ontology),
    ]) {
      expect(prompt).toContain(framed);
      expect(prompt).not.toContain("literal demo");
    }
    const port = memoryPort();
    const cache = versions();
    expect((await extractAt(port, cache, 0, "demo", body)).reused).toBe(false);
    expect(toolCalls()).toBe(1);
    expect((await extractAt(port, cache, 7, "demo", body)).reused).toBe(true);
    expect(toolCalls()).toBe(1);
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
    const cache = { port: memoryPort(), versions: versions() };
    await extractWarmAtZero(cache);
    const second = await extractWithCache(cache, [chunk(5, CHUNK_CONTENT)]);
    expectReusedAt(second, 5);
    const third = await extractWithCache(cache, [movedDocumentChunk(3)]);
    expectReusedAt(third, 3);
  });
});
