/**
 * @file packages/llmwiki-kg/ts/src/core/llm/embeddings.test.ts
 * @description The embedding response parser's vector-width rule: a returned vector whose length is
 * not this deployment's embedding dimension is refused as a provider-shape fault, exactly like the
 * other malformed-entry checks beside it.
 *
 * ## Why the width is judged HERE and not by Postgres
 *
 * The `document_chunks.embedding` column is `vector(768)`, so a provider that answers a shorter or
 * longer vector produced a value the write transaction cannot store. Measured before this rule: the
 * 2-dimension vector reached the INSERT, Postgres rejected it inside the write transaction, and the
 * class-II `PUT` answered the client an opaque `500 text/plain` — a provider-shape fault reported as
 * a server fault, with a chunk write already begun. Judged in the parser, it is the SAME status-less
 * `LlmError` the neighbouring shape checks throw, which the route maps to `503 provider_unavailable`
 * before any transaction opens.
 *
 * ## Why the expected width is read from the resolved config
 *
 * The dimension is a deployment fact, not a literal: `config.EMBEDDING_DIM` is the parser's
 * already-resolved source for it (`config.ts`), which is what the schema comment names. The cases
 * below read that same value instead of spelling 768, so they state the RULE rather than a number.
 *
 * NO DATABASE, NO NETWORK: only `fetch` is stubbed, so the parser is the only thing under test.
 *
 * ## Why one case reloads the modules under a different `EMBEDDING_DIM`
 *
 * Every case above reads the width the process already resolved, which cannot tell a width taken
 * from the environment apart from a literal 768 that happens to agree with it. The
 * `EMBEDDING_DIM=5` case reloads `config.js` and `embeddings.js` under a width that is nobody's
 * default and asserts a 5-component vector is accepted while a 4-component one is refused NAMING 5.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { config } from "../../config.js";
import { embeddingEndpoint } from "./endpoints.js";
import { LlmError } from "./errors.js";
import { embedTexts } from "./embeddings.js";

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

/** The error `embedTexts` refused with, or rethrows anything it unexpectedly resolved. */
async function refusalOf(texts: readonly string[]): Promise<LlmError> {
  const thrown = await embedTexts(texts).then(
    (vectors) => {
      throw new Error(`embedTexts resolved with ${String(vectors.length)} vector(s)`);
    },
    (error: unknown) => error,
  );
  expect(thrown).toBeInstanceOf(LlmError);
  return thrown as LlmError;
}

/**
 * Loads `config.js` and `embeddings.js` FRESH with `EMBEDDING_DIM=width`, so the width has to come
 * from the environment rather than from a literal that happens to match the default.
 */
async function loadUnderWidth(width: number): Promise<typeof embedTexts> {
  vi.resetModules();
  process.env["EMBEDDING_DIM"] = String(width);
  process.env["EMBEDDING_PROVIDER"] = "gateway";
  process.env["GATEWAY_EMBEDDINGS_BASE_URL"] = "https://gw.probe.invalid/v1";
  process.env["GATEWAY_EMBEDDINGS_API_KEY"] = "probe-key";
  const { config: fresh } = await import("../../config.js");
  const { embedTexts: freshEmbedTexts } = await import("./embeddings.js");
  expect(fresh.EMBEDDING_DIM).toBe(width);
  return freshEmbedTexts;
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
    const expected = config.EMBEDDING_DIM;
    const short = expected - 1;
    stubEmbeddingBody({ data: [{ index: 0, embedding: vectorOf(short) }] });
    const error = await refusalOf(["one chunk"]);
    expect(error.status).toBeUndefined();
    expect(error.endpoint).toBe(embeddingEndpoint().endpoint);
    expect(error.message).toBe(
      `${error.endpoint} returned a ${String(short)}-dimensional embedding where ${String(expected)} were expected`,
    );
  });

  it("refuses an OVER-LONG vector the same way", async () => {
    const expected = config.EMBEDDING_DIM;
    const long = expected + 1;
    stubEmbeddingBody({ data: [{ index: 0, embedding: vectorOf(long) }] });
    const error = await refusalOf(["one chunk"]);
    expect(error.status).toBeUndefined();
    expect(error.message).toBe(
      `${error.endpoint} returned a ${String(long)}-dimensional embedding where ${String(expected)} were expected`,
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
});

describe("embedTexts: the width comes from the environment, and an empty vector is short", () => {
  it("honours EMBEDDING_DIM=5: accepts 5, refuses 4 naming 5, status-less", async () => {
    const embedWithWidth = await loadUnderWidth(5);
    stubEmbeddingBody({ data: [{ index: 0, embedding: [1, 2, 3, 4, 5] }] });
    await expect(embedWithWidth(["x"])).resolves.toHaveLength(1);
    stubEmbeddingBody({ data: [{ index: 0, embedding: [1, 2, 3, 4] }] });
    const error = await embedWithWidth(["x"]).then(
      () => null,
      (thrown: unknown) => thrown as LlmError,
    );
    expect(error?.name).toBe("LlmError");
    expect(error?.status).toBeUndefined();
    expect(error?.message).toContain("4-dimensional embedding where 5 were expected");
  });

  it("refuses a ZERO-LENGTH vector as a zero-dimensional embedding", async () => {
    const expected = config.EMBEDDING_DIM;
    stubEmbeddingBody({ data: [{ index: 0, embedding: [] }] });
    const error = await refusalOf(["one chunk"]);
    expect(error.status).toBeUndefined();
    expect(error.message).toContain(
      `0-dimensional embedding where ${String(expected)} were expected`,
    );
  });
});
