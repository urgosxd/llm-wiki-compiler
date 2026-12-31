/**
 * @file packages/llmwiki-kg/ts/src/core/extraction-chunk-header-prompt.test.ts
 * @description T5 (S6.4): the section-aware chunk header reaches the strict and open extraction
 * prompts through the unchanged metadata framing template, without `chunk_index`.
 *
 * ## Why this suite is a sibling of `extraction-chunk-index.test.ts`
 *
 * T2 moved section context into the chunk CONTENT (header prepended before hash/embedding), so
 * the prompt layer needed no template change: `PROMPT_CHUNK_METADATA_TEMPLATE` still renders
 * `stack_name: {stack_name}\n\n{chunk_content}` and `promptVersion` keeps its `prompt-v2:` family.
 * These tests pin those invariants at the provider boundary: a composed prod-like chunk carrying
 * `document:`, `section: … > Épicas > E3 · Horarios` and the `context:` preamble naming the
 * "7 épicas" reaches `lastToolPrompt()` verbatim on both contracts, framed after the Stack name,
 * while the prompt never carries `chunk_index`.
 *
 * The fixture stays free of `$&`/`$$` replacement patterns on purpose: `renderPrompt` still
 * substitutes `{text}` as a replacement string, a caveat this test-only slice does not change.
 */

import "./extraction-provider-env.js";

import { describe, expect, it } from "vitest";

import { defaultOntology } from "./default_ontology.js";
import { PROMPT_IDENTITY } from "./extraction-cache-test-helpers.js";
import {
  chunk,
  lastToolPrompt,
  restoreToolCall,
  stubToolCall,
} from "./extraction-harness.js";
import { extractionPromptVersion } from "./extraction-versions.js";
import { extractGraphFromChunks } from "./extraction.js";
import {
  buildOpenExtractionPrompt,
  PROMPT_CHUNK_METADATA_TEMPLATE,
} from "./graph-prompt.js";
import { composeSectionChunks } from "./section-chunking.js";

/** Document title used by the prod-like fixture. */
const TITLE = "mentra rrhh";

/** Heading path expected on the E3 chunk header. */
const E3_PATH = "mentra rrhh > Épicas > E3 · Horarios";

/** One E3 table row, long enough that 100 rows cross the 1024-token split threshold. */
function horariosRow(index: number): string {
  return `| E3.H${String(index)} | Historia ${String(index)} de horarios con detalle operativo suficiente |`;
}

/** Production-shaped markdown: Épicas intro, oversized E3 table and an E7 section. */
function mentraMarkdown(): string {
  const table = Array.from({ length: 100 }, (_, index) => horariosRow(index)).join("\n");
  return [
    "# mentra rrhh",
    "",
    "## Épicas",
    "",
    "24 historias en 7 épicas.",
    "",
    "### E3 · Horarios",
    "",
    "| id | historia |",
    "| --- | --- |",
    table,
    "",
    "### E7 · Reportes",
    "",
    "La épica E7 cubre reportes operativos.",
  ].join("\n");
}

/** The composed chunks whose `section:` line names the Épicas > E3 path. */
function e3Chunks(): string[] {
  return composeSectionChunks(mentraMarkdown(), { title: TITLE }).filter((entry) =>
    entry.includes(`section: ${E3_PATH}\n`),
  );
}

/** Asserts the prompt carries the exact E3 header lines framed after the Stack name. */
function expectHeaderPrompt(prompt: string, framed: string): void {
  expect(prompt).toContain(framed);
  expect(prompt).toMatch(/^document: mentra rrhh$/m);
  expect(prompt).toMatch(/^section: mentra rrhh > Épicas > E3 · Horarios$/m);
  expect(prompt).toMatch(/^context: [^\n]*7 épicas[^\n]*$/m);
  expect(prompt).not.toContain("chunk_index");
}

describe("the extraction framing template stays literal", () => {
  it("pins the exact metadata template bytes", () => {
    expect(PROMPT_CHUNK_METADATA_TEMPLATE).toBe("stack_name: {stack_name}\n\n{chunk_content}");
  });
});

describe("the header-bearing chunk reaches the strict extraction prompt", () => {
  it("sends the exact header lines framed after stack_name to the provider", async () => {
    const matches = e3Chunks();
    expect(matches.length).toBeGreaterThan(1);
    const e3 = matches[0] ?? "";
    const framed = `stack_name: demo\n\n${e3}`;

    stubToolCall();
    try {
      await extractGraphFromChunks([chunk(0, e3)], "demo", defaultOntology());
      expectHeaderPrompt(lastToolPrompt(), framed);
    } finally {
      restoreToolCall();
    }
  });
});

describe("the header-bearing chunk reaches the open extraction prompt", () => {
  it("sends the same exact header lines under the open contract without chunk_index", async () => {
    const e3 = e3Chunks()[0] ?? "";
    const framed = `stack_name: demo\n\n${e3}`;
    const ontology = defaultOntology();

    expect(buildOpenExtractionPrompt(e3, 0, "demo", ontology)).toContain(framed);

    stubToolCall();
    try {
      await extractGraphFromChunks([chunk(0, e3)], "demo", ontology, { contract: "open" });
      const prompt = lastToolPrompt();

      expect(prompt).toContain("never an admission filter");
      expectHeaderPrompt(prompt, framed);
    } finally {
      restoreToolCall();
    }
  });
});

describe("the prompt version keeps its family with the template hashed", () => {
  it("keeps the prompt-v2 prefix and the literal metadata template as hashed ingredient", () => {
    expect(PROMPT_IDENTITY.chunkMetadataTemplate).toBe(
      "stack_name: {stack_name}\n\n{chunk_content}",
    );
    expect(extractionPromptVersion(PROMPT_IDENTITY)).toMatch(/^prompt-v2:/);
  });
});
