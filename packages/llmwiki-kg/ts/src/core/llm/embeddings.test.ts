/**
 * @file packages/llmwiki-kg/ts/src/core/llm/embeddings.test.ts
 * @description The embedding response parser's vector-width rule: a returned vector whose length is
 * not this deployment's embedding dimension is refused as a provider-shape fault, exactly like the
 * other malformed-entry checks beside it.
 *
 * ## Why the width is the STORAGE COLUMN'S width and not `EMBEDDING_DIM`
 *
 * The width the parser refuses against is the one `schema.ts` gives the
 * `document_chunks.embedding` column, because that is the width Postgres enforces on the INSERT. It
 * is NOT `config.EMBEDDING_DIM`: that variable's config default is 1536, which does not move the
 * column, so a check reading it would accept a 1536-wide vector Postgres then rejects — the very
 * failure the check exists to prevent — while refusing a valid 768-wide one. The default-environment
 * case below proves the mismatch is real and that the check ignores it; every other case states its
 * width as {@link COLUMN_WIDTH}, which the schema constant must equal.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";

import { embeddingEndpoint } from "./endpoints.js";
import { LlmError } from "./errors.js";
import { embedTexts } from "./embeddings.js";
import { EMBEDDING_COLUMN_DIMENSIONS, documentChunks } from "../../schema.js";

/**
 * The width the `document_chunks.embedding` column is declared at (`schema.ts`).
 *
 * Spelled here on purpose: the cases have to fail if the column's width ever moves, and a constant
 * imported from the module under test would move with it.
 */
const COLUMN_WIDTH = 768;

/** The provider variables the reload case installs, so the parser has an endpoint to fail against. */
const RELOAD_VARIABLES = [
  "EMBEDDING_DIM",
  "EMBEDDING_PROVIDER",
  "GATEWAY_EMBEDDINGS_BASE_URL",
  "GATEWAY_EMBEDDINGS_API_KEY",
] as const;

/** The values those variables held when this file loaded, restored after every case. */
const ORIGINAL_ENV = new Map<string, string | undefined>(
  RELOAD_VARIABLES.map((name) => [name, process.env[name]]),
);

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

/** A vector of `width` numeric components. */
function vectorOf(width: number): number[] {
  return new Array<number>(width).fill(0.5);
}

/** The error `embed` refused with, or rethrows anything it unexpectedly resolved. */
async function refusalFrom(
  embed: typeof embedTexts,
  texts: readonly string[],
): Promise<LlmError> {
  const thrown = await embed(texts).then(
    (vectors) => {
      throw new Error(`embedTexts resolved with ${String(vectors.length)} vector(s)`);
    },
    (error: unknown) => error,
  );
  expect(thrown).toBeInstanceOf(LlmError);
  return thrown as LlmError;
}

/** The error the file's own `embedTexts` module refused with. */
async function refusalOf(texts: readonly string[]): Promise<LlmError> {
  return await refusalFrom(embedTexts, texts);
}

/**
 * Loads `config.js` and `embeddings.js` FRESH under the DEFAULT environment
 * (`EMBEDDING_DIM` deleted), so the config's own default is what the parser would see.
 */
async function loadUnderDefaultEnv(): Promise<{
  configWidth: number;
  embedTexts: typeof embedTexts;
}> {
  vi.resetModules();
  delete process.env["EMBEDDING_DIM"];
  process.env["EMBEDDING_PROVIDER"] = "gateway";
  process.env["GATEWAY_EMBEDDINGS_BASE_URL"] = "https://gw.example/v1";
  process.env["GATEWAY_EMBEDDINGS_API_KEY"] = "probe-key";
  const { config: fresh } = await import("../../config.js");
  const { embedTexts: freshEmbedTexts } = await import("./embeddings.js");
  return { configWidth: fresh.EMBEDDING_DIM, embedTexts: freshEmbedTexts };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  for (const [name, value] of ORIGINAL_ENV) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("embedTexts: the vector width", () => {
  it("refuses a SHORT vector with a status-less LlmError naming both widths", async () => {
    const short = COLUMN_WIDTH - 1;
    stubEmbeddingBody({ data: [{ index: 0, embedding: vectorOf(short) }] });
    const error = await refusalOf(["one chunk"]);
    expect(error.status).toBeUndefined();
    expect(error.endpoint).toBe(embeddingEndpoint().endpoint);
    expect(error.message).toBe(
      `${error.endpoint} returned a ${String(short)}-dimensional embedding where ${String(COLUMN_WIDTH)} were expected`,
    );
  });

  it("refuses an OVER-LONG vector the same way", async () => {
    const long = COLUMN_WIDTH + 1;
    stubEmbeddingBody({ data: [{ index: 0, embedding: vectorOf(long) }] });
    const error = await refusalOf(["one chunk"]);
    expect(error.status).toBeUndefined();
    expect(error.message).toBe(
      `${error.endpoint} returned a ${String(long)}-dimensional embedding where ${String(COLUMN_WIDTH)} were expected`,
    );
  });

  it("keeps refusing a non-numeric component exactly as before", async () => {
    stubEmbeddingBody({ data: [{ index: 0, embedding: [0.5, "not-a-number"] }] });
    const error = await refusalOf(["one chunk"]);
    expect(error.status).toBeUndefined();
    expect(error.message).toBe(
      `${error.endpoint} returned a non-numeric embedding component`,
    );
  });

  it("refuses a ZERO-LENGTH vector as a zero-dimensional embedding", async () => {
    stubEmbeddingBody({ data: [{ index: 0, embedding: [] }] });
    const error = await refusalOf(["one chunk"]);
    expect(error.status).toBeUndefined();
    expect(error.message).toContain(
      `0-dimensional embedding where ${String(COLUMN_WIDTH)} were expected`,
    );
  });
});

describe("embedTexts: the expected width is the storage column's width", () => {
  it("declares document_chunks.embedding at the width the parser refuses against", () => {
    const column = getTableConfig(documentChunks).columns.find((c) => c.name === "embedding");
    // `PgVector` carries the width as its own `dimensions` property, not under `config`.
    expect((column as unknown as { dimensions?: number } | undefined)?.dimensions).toBe(
      COLUMN_WIDTH,
    );
    expect(EMBEDDING_COLUMN_DIMENSIONS).toBe(COLUMN_WIDTH);
  });

  it("accepts a 768-wide vector under the DEFAULT environment and refuses a 2-wide one naming 768", async () => {
    const { configWidth, embedTexts: fresh } = await loadUnderDefaultEnv();
    // The config default is NOT the column: a check reading it would refuse a storable vector.
    expect(configWidth).toBe(1536);
    stubEmbeddingBody({ data: [{ index: 0, embedding: vectorOf(COLUMN_WIDTH) }] });
    await expect(fresh(["x"])).resolves.toHaveLength(1);
    stubEmbeddingBody({ data: [{ index: 0, embedding: vectorOf(2) }] });
    // Shape assertions, not `instanceof`: the reloaded module carries its own class object.
    const error = await fresh(["x"]).then(
      () => null,
      (thrown: unknown) => thrown as { name?: string; status?: unknown; message?: string },
    );
    expect(error?.name).toBe("LlmError");
    expect(error?.status).toBeUndefined();
    expect(error?.message).toContain(
      `2-dimensional embedding where ${String(COLUMN_WIDTH)} were expected`,
    );
  });
});
