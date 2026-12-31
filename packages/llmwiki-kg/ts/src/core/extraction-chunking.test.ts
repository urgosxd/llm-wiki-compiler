/**
 * @file packages/llmwiki-kg/ts/src/core/extraction-chunking.test.ts
 * @description `chunkAndEmbed`: split, count and embed one document.
 */

import "../core/extraction-provider-env.js";

import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";

import { chunkAndEmbed } from "./extraction.js";
import { DOCUMENT_ID, EMBEDDING_DIM, STACK_ID, embeddingCalls, restoreEmbeddings, stubEmbeddings } from "./extraction-harness.js";
import { composeSectionChunks } from "./section-chunking.js";
import { countTokens } from "./tokenizer.js";

/** The title every case hands the chunker as its required context. */
const CONTEXT = { title: "Doc" } as const;

beforeEach(() => {
  // The embedding call is faked: `embedTexts` is exercised against a real
  // gateway only in the route suite. Here the point is ordering, hashing and
  // index assignment.
  stubEmbeddings();
});

afterEach(() => {
  restoreEmbeddings();
});

it("returns no chunks for an empty document, without calling the provider", async () => {
  const chunks = await chunkAndEmbed("   \n\n  ", STACK_ID, DOCUMENT_ID, CONTEXT);
  expect(chunks).toEqual([]);
  expect(embeddingCalls()).toBe(0);
});

it("assigns sequential indices, hashes and vectors one batch call", async () => {
  const text = "One sentence here. Another sentence follows. A third one ends it.";
  const chunks = await chunkAndEmbed(text, STACK_ID, DOCUMENT_ID, CONTEXT);

  expect(chunks).toHaveLength(1);
  expect(embeddingCalls()).toBe(1);

  const chunk = chunks[0];
  expect(chunk).toBeDefined();
  if (chunk === undefined) {
    return;
  }
  const expected = composeSectionChunks(text, CONTEXT);
  expect(expected).toHaveLength(1);
  expect(chunk.chunkIndex).toBe(0);
  expect(chunk.content).toBe(expected[0]);
  expect(chunk.content.startsWith("document: Doc\nsection: —\ncontext: ")).toBe(true);
  expect(chunk.stackId).toBe(STACK_ID);
  expect(chunk.documentId).toBe(DOCUMENT_ID);
  expect(chunk.chunkerStrategy).toBe("sentence");
  // sha256 of the composed chunk text (header included), matching
  // `hashlib.sha256(content.encode("utf-8")).hexdigest()`.
  expect(chunk.contentHash).toBe(
    createHash("sha256").update(chunk.content, "utf8").digest("hex"),
  );
  expect(chunk.contentHash).toMatch(/^[0-9a-f]{64}$/);
  expect(chunk.embedding).toHaveLength(EMBEDDING_DIM);
  expect(chunk.tokenCount).toBe(countTokens(chunk.content));
});

it("issues exactly one embedding request for a multi-chunk document", async () => {
  // Cost guard, asserted rather than assumed: a long document must not become
  // one HTTP call per chunk.
  const text = Array.from({ length: 400 }, (_, index) => `Sentence number ${String(index)} is here.`).join(" ");
  const chunks = await chunkAndEmbed(text, STACK_ID, DOCUMENT_ID, CONTEXT);

  expect(chunks.length).toBeGreaterThan(1);
  expect(embeddingCalls()).toBe(1);
  // Indices are contiguous from zero, which is what the unique
  // (document_id, chunk_index) constraint relies on for the upsert.
  expect(chunks.map((chunk) => chunk.chunkIndex)).toEqual(
    chunks.map((_, index) => index),
  );
});

it("embeds the header-bearing chunk content rather than the raw source text", async () => {
  const text = "Alpha sentence. Beta sentence. Gamma sentence.";
  const chunks = await chunkAndEmbed(text, STACK_ID, DOCUMENT_ID, CONTEXT);
  const content = chunks[0]?.content ?? "<missing>";

  expect(content).not.toBe(text);
  expect(content).toContain("\n\nAlpha sentence. Beta sentence. Gamma sentence.");
  expect(chunks.map((chunk) => chunk.content)).toEqual(composeSectionChunks(text, CONTEXT));
});
