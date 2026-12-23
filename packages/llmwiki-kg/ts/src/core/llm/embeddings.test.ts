/**
 * @file packages/llmwiki-kg/ts/src/core/llm/embeddings.test.ts
 * @description The embeddings response parser accepts ANY vector width: the width rule belongs to
 * the persisting boundary (`persistChunks` in `routes/ingest/compile-chunks.ts`), not here.
 *
 * ## Why a 1536-wide vector is the regression pin
 *
 * `embedTexts` answers every consumer. The host ingest path (`packages/wiki/src/dimensions/kg`)
 * reads only the chunk TEXTS from it and never stores a vector, and it runs a model whose answers
 * are 1536 wide (the request carries no `dimensions`). A width check here aborted a whole ingest
 * job — measured: `… returned a 1536-dimensional embedding where 768 were expected`. So this file
 * pins that a 1536-wide answer comes back UNCHANGED, and that the parser's own shape checks still
 * refuse a malformed entry.
 *
 * NO DATABASE, NO NETWORK: only `fetch` is stubbed, so the parser is the only thing under test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { embeddingEndpoint } from "./endpoints.js";
import { LlmError } from "./errors.js";
import { embedTexts } from "./embeddings.js";

/** A vector of `width` numeric components. */
function vectorOf(width: number): number[] {
  return new Array<number>(width).fill(0.5);
}

/** Answers the embedding request with one JSON body and HTTP 200, so only the parser runs. */
function stubEmbeddingBody(body: unknown): void {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("embedTexts: a width the provider chose is returned, never judged here", () => {
  it("returns a 1536-wide vector unchanged, as the host ingest path needs", async () => {
    const wide = vectorOf(1536);
    stubEmbeddingBody({ data: [{ index: 0, embedding: wide }] });
    await expect(embedTexts(["x"])).resolves.toEqual([wide]);
  });

  it("returns a 768-wide vector unchanged too", async () => {
    const storable = vectorOf(768);
    stubEmbeddingBody({ data: [{ index: 0, embedding: storable }] });
    await expect(embedTexts(["x"])).resolves.toEqual([storable]);
  });

  it("keeps refusing a non-numeric component exactly as before", async () => {
    stubEmbeddingBody({ data: [{ index: 0, embedding: [0.5, "not-a-number"] }] });
    const error = await embedTexts(["one chunk"]).then(
      () => null,
      (thrown: unknown) => thrown as LlmError,
    );
    expect(error).toBeInstanceOf(LlmError);
    expect(error?.status).toBeUndefined();
    expect(error?.message).toBe(
      `${embeddingEndpoint().endpoint} returned a non-numeric embedding component`,
    );
  });
});
