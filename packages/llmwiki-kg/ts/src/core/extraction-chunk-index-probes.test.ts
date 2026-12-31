/**
 * @file packages/llmwiki-kg/ts/src/core/extraction-chunk-index-probes.test.ts
 * @description Independent verifier probes for T3 (S2): the exported framing template renders in
 * strict and open prompts at any position without `chunk_index`; `documentCompileVersions` hashes
 * the exported template; and a cached answer reused at another position and document attributes
 * to the current index with zero extra provider calls.
 */
import "./extraction-provider-env.js";

import { describe, expect, it } from "vitest";

import {
  CHUNK_CONTENT,
  PROMPT_IDENTITY,
  expectReusedAt,
  extractWarmAtZero,
  extractWithCache,
  memoryPort,
  movedDocumentChunk,
  versions,
} from "./extraction-cache-test-helpers.js";
import { defaultOntology } from "./default_ontology.js";
import { extractionPromptVersion } from "./extraction-versions.js";
import {
  buildExtractionPrompt,
  buildOpenExtractionPrompt,
  PROMPT_CHUNK_METADATA_TEMPLATE,
} from "./graph-prompt.js";

describe("the exported framing template drives both prompt renders", () => {
  it("renders the template at any index in strict and open prompts without chunk_index", () => {
    const rendered = PROMPT_CHUNK_METADATA_TEMPLATE
      .replace("{stack_name}", "demo")
      .replace("{chunk_content}", CHUNK_CONTENT);
    const strict = buildExtractionPrompt(CHUNK_CONTENT, 0, "demo", defaultOntology());
    const open = buildOpenExtractionPrompt(CHUNK_CONTENT, 9, "demo", defaultOntology());

    expect(strict).toContain(rendered);
    expect(open).toContain(rendered);
    expect(buildExtractionPrompt(CHUNK_CONTENT, 4, "demo", defaultOntology())).toBe(strict);
    expect(buildOpenExtractionPrompt(CHUNK_CONTENT, 4, "demo", defaultOntology())).toBe(open);
    expect(strict).not.toContain("chunk_index");
    expect(open).not.toContain("chunk_index");
  });
});

describe("documentCompileVersions hashes the exported framing template", () => {
  it("matches extractionPromptVersion with the exported template and moves when reframed", () => {
    const bundle = versions();
    expect(bundle.promptVersion).toBe(extractionPromptVersion(PROMPT_IDENTITY));
    expect(bundle.promptVersion).toMatch(/^prompt-v2:/);
    const reframed = extractionPromptVersion({
      ...PROMPT_IDENTITY,
      chunkMetadataTemplate: "stack_name: {stack_name}\n---\n{chunk_content}",
    });
    expect(reframed).not.toBe(bundle.promptVersion);
  });
});

describe("a cached answer reused elsewhere attributes to the current index", () => {
  it("reuses the same content in another position and document with zero new provider calls", async () => {
    const cache = { port: memoryPort(), versions: versions() };
    await extractWarmAtZero(cache);
    const second = await extractWithCache(cache, [movedDocumentChunk(3)]);
    expectReusedAt(second, 3);
  });
});
