/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/persist-chunks-width.test.ts
 * @description The vector-width rule at the PERSISTING boundary: `persistChunks` is the one funnel
 * every `document_chunks` write passes through, and it refuses a vector whose length is not the
 * column's width before a single row is written.
 *
 * ## Why the rule lives HERE and not in the embeddings parser
 *
 * The `document_chunks.embedding` column is `vector(768)`, so a provider answering another width
 * produced a value no write can store. But not every consumer of a provider vector stores one: the
 * host ingest path (`packages/wiki/src/dimensions/kg`) calls `chunkAndEmbed` only for the chunk
 * TEXTS and never writes a vector row, so a 1536-wide model is a valid configuration there and a
 * check in `embedTexts` aborted a whole ingest job. Judged here, the rule protects exactly the rows
 * it is about — the width is `EMBEDDING_COLUMN_DIMENSIONS`, the constant the column itself is
 * declared with (`schema.ts`), so the two cannot drift.
 *
 * ## Why the transaction is a recorder and not a database
 *
 * `persistChunks` writes through `tx.execute` and nothing else. A recorder that counts those calls
 * proves both halves without a database: a refused vector performs ZERO writes, and an accepted one
 * performs exactly the one upsert its chunk needs.
 */
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { LlmError } from "../../core/llm/errors.js";
import type { ChunkResult } from "../../core/extraction-types.js";
import type { Database } from "../../db.js";
import { EMBEDDING_COLUMN_DIMENSIONS, documentChunks } from "../../schema.js";
import { persistChunks } from "./compile-chunks.js";

/** The width the `document_chunks.embedding` column is declared at. */
const COLUMN_WIDTH = 768;

/** The label the width refusal names the column with. */
const COLUMN_LABEL = "document_chunks.embedding";

/** One chunk whose embedding has `width` components. */
function chunkOfWidth(width: number): ChunkResult {
  return {
    documentId: "11111111-1111-4111-8111-111111111111",
    stackId: "22222222-2222-4222-8222-222222222222",
    chunkIndex: 0,
    content: "one chunk",
    contentHash: "a".repeat(64),
    tokenCount: 2,
    embedding: new Array<number>(width).fill(0.5),
    chunkerStrategy: "sentence",
  };
}

/** A transaction double that records every statement it is handed and writes nothing. */
function recordingTx(): { tx: Database; reads: () => number } {
  let statements = 0;
  const tx = {
    execute: async () => {
      statements += 1;
      return [];
    },
  };
  return { tx: tx as unknown as Database, reads: () => statements };
}

/** The error `persistChunks` refused with, or a failure when it wrote instead of refusing. */
async function refusalForWidth(width: number): Promise<LlmError> {
  const { tx, reads } = recordingTx();
  const thrown = await persistChunks(tx, [chunkOfWidth(width)]).then(
    () => null,
    (error: unknown) => error,
  );
  expect(thrown).toBeInstanceOf(LlmError);
  expect(reads()).toBe(0);
  return thrown as LlmError;
}

describe("persistChunks: the vector width is the storage column's", () => {
  it("declares document_chunks.embedding at the width persistChunks refuses against", () => {
    const column = getTableConfig(documentChunks).columns.find((c) => c.name === "embedding");
    // `PgVector` carries the width as its own `dimensions` property, not under `config`.
    expect((column as unknown as { dimensions?: number } | undefined)?.dimensions).toBe(
      COLUMN_WIDTH,
    );
    expect(EMBEDDING_COLUMN_DIMENSIONS).toBe(COLUMN_WIDTH);
  });

  it("refuses a short vector with a status-less LlmError naming both widths and writes nothing", async () => {
    const error = await refusalForWidth(2);
    expect(error.status).toBeUndefined();
    expect(error.endpoint).toBe(COLUMN_LABEL);
    expect(error.message).toBe(
      `${COLUMN_LABEL} returned a 2-dimensional embedding where ${String(COLUMN_WIDTH)} were expected`,
    );
  });

  it("refuses an over-long vector the same way", async () => {
    const error = await refusalForWidth(COLUMN_WIDTH + 1);
    expect(error.status).toBeUndefined();
    expect(error.message).toContain(
      `${String(COLUMN_WIDTH + 1)}-dimensional embedding where ${String(COLUMN_WIDTH)} were expected`,
    );
  });

  it("refuses a zero-length vector as a zero-dimensional embedding", async () => {
    const error = await refusalForWidth(0);
    expect(error.status).toBeUndefined();
    expect(error.message).toContain(
      `0-dimensional embedding where ${String(COLUMN_WIDTH)} were expected`,
    );
  });

  it("accepts a vector at the column's width and writes its one upsert", async () => {
    const { tx, reads } = recordingTx();
    await persistChunks(tx, [chunkOfWidth(COLUMN_WIDTH)]);
    expect(reads()).toBe(1);
  });
});
