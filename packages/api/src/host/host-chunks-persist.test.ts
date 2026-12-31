/**
 * @file packages/api/src/host/host-chunks-persist.test.ts
 * @description Option B (S1): the host kg dimension persists the chunks it already computed into
 * `public.document_chunks`, inside the same transaction as `registerDocumentRow`, using the
 * authoritative host chunker, idempotently by `(document_id, chunk_index)`.
 *
 * ## Why the parity is literal and not a re-chunk through another path
 *
 * The vendored HTTP route's rows are allowed to carry embeddings; the host writes `embedding` NULL
 * by decision (no embedding-space change). So parity is pinned on the columns the host does write —
 * `(chunk_index, content, content_hash, token_count, chunker_strategy)` — against the SAME composer
 * the host extraction uses: `composeSectionChunks` over the ingested body with the document title
 * (`titleFromFilename`), `countTokens` per chunk, a SHA-256 hex of the UTF-8 chunk text and strategy
 * `"sentence"`. A different algorithm would fail it.
 *
 * ## Why the real host wire and not a unit double
 *
 * The write happens inside the kg dimension's compile transaction, reached only through the real
 * composition root. A unit test over the dimension would prove the statement runs, not that the
 * document row exists first (the foreign key) and that the tenant was bound (row-level security).
 * `chunk-ledger-fixtures` boots the host with `LLMWIKI_DIMENSIONS=wiki,kg` and the provider seams
 * doubled, so `POST /api/ingest` is the only door a case needs.
 */
import "../../../../test/dimensions/kg-runtime-provider-env.js";

// BEFORE the suite's other imports: it installs the environment they parse once, at load.
import {
  LEDGER_API_KEY,
  NOTE_ANSWER,
  NOTE_REPEATS,
  bootIngestedWorld,
  cleanupLedgerWorlds,
  createLedgerWire,
  type LedgerWorld,
} from "./chunk-ledger-fixtures.js";
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { composeSectionChunks } from "@repo/kg";
import { countTokens } from "../../../llmwiki-kg/ts/src/core/tokenizer.js";
import { withDatabase } from "./retraction-harness.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";

// One Stack per case, installed in `process.env` and restored afterwards.
useStackEnv("host-chunks-persist");

/** This suite's listener, through the doors' shared request shapes. */
const wire = createLedgerWire();

afterEach(cleanupLedgerWorlds);

/** The sentence each fixture repeats; long enough that `splitText` produces several chunks. */
const SENTENCE = "El informe cita la norma anterior y el auditor revisa el informe. ";

/** The ingested body: ~3240 tokens, so the chunker yields more than one row. */
const LONG_BODY = SENTENCE.repeat(180);

/** A body that the host chunker splits into exactly one chunk. */
const SINGLE_BODY = "Hola mundo.";

/**
 * The replacement body an edited re-ingest writes to the same source path.
 *
 * 200 repeats matches {@link LONG_BODY}'s four-chunk count (180 repeats would yield three and leave
 * a stale higher-index row behind, which S1 does not scope — see feature doc L5 decision B).
 */
const EDITED_BODY =
  "El comite aprueba la politica nueva y el auditor firma el acta. ".repeat(200);

/** One persisted chunk row, in the shape this suite asserts. */
interface ChunkRow {
  readonly id: string;
  readonly documentId: string;
  readonly stackId: string;
  readonly chunkIndex: number;
  readonly content: string;
  readonly contentHash: string;
  readonly tokenCount: number | null;
  readonly embedding: string | null;
  readonly chunkerStrategy: string;
}

/** Read every chunk row of a Stack, ordered by the key the upsert addresses. */
async function chunkRowsOf(stackId: string): Promise<ChunkRow[]> {
  return await withDatabase(async (db) => {
    const rows = await db.execute<Record<string, unknown>>(sql`
      select id, document_id, stack_id, chunk_index, content, content_hash,
             token_count, embedding::text as embedding, chunker_strategy
      from document_chunks
      where stack_id = ${stackId}
      order by chunk_index, id
    `);
    return rows.map((row) => ({
      id: String(row["id"]),
      documentId: String(row["document_id"]),
      stackId: String(row["stack_id"]),
      chunkIndex: Number(row["chunk_index"]),
      content: String(row["content"]),
      contentHash: String(row["content_hash"]),
      tokenCount: row["token_count"] === null ? null : Number(row["token_count"]),
      embedding: row["embedding"] === null ? null : String(row["embedding"]),
      chunkerStrategy: String(row["chunker_strategy"]),
    }));
  });
}

/** One wire answer, as this suite's re-ingest helpers read it. */
interface IngestAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** Re-POST one already-ingested source, returning its answer without judging it. */
async function reingest(world: LedgerWorld): Promise<IngestAnswer> {
  const request = { source: world.source };
  const answer = await wire.postIngest(world, request);
  return { status: answer.status, body: answer.body };
}

/** Assert a re-ingest answered a clean `200` with no `error` member. */
function expectCleanReingest(answer: IngestAnswer): void {
  expect(answer.body["error"]).toBeUndefined();
  expect(answer.status).toBe(200);
}

/** The public id of the one document row a compiled ingest registered. */
async function onlyDocumentId(world: LedgerWorld): Promise<string> {
  const rows = await wire.documentsOf(world, LEDGER_API_KEY);
  expect(rows).toHaveLength(1);
  return String(rows[0]?.["id"]);
}

/** Boot a world that has ingested {@link LONG_BODY} through the real host wire. */
async function bootLongBodyWorld(prefix: string): Promise<LedgerWorld> {
  const { world } = await bootIngestedWorld(
    prefix,
    { "long.md": LONG_BODY },
    NOTE_ANSWER,
    NOTE_REPEATS,
  );
  return world;
}

/** Assert the persisted rows equal the host chunker's literal output for {@link LONG_BODY}. */
async function assertLongBodyParity(): Promise<void> {
  const world = await bootLongBodyWorld("host-chunks-parity-");
  const documentId = await onlyDocumentId(world);
  const rows = await chunkRowsOf(world.stackId);
  const expected = composeSectionChunks(LONG_BODY, { title: "long" });
  expect(expected.length).toBeGreaterThan(1);
  expect(rows.map((row) => ({
    documentId: row.documentId,
    stackId: row.stackId,
    chunkIndex: row.chunkIndex,
    content: row.content,
    contentHash: row.contentHash,
    tokenCount: row.tokenCount,
    chunkerStrategy: row.chunkerStrategy,
  }))).toEqual(expected.map((content, chunkIndex) => ({
    documentId,
    stackId: world.stackId,
    chunkIndex,
    content,
    contentHash: createHash("sha256").update(content, "utf8").digest("hex"),
    tokenCount: countTokens(content),
    chunkerStrategy: "sentence",
  })));
  expect(rows.every((row) => row.embedding === null)).toBe(true);
}

/** Assert a same-content re-ingest rewrites the same row set with no duplicates. */
async function assertReingestIdempotent(): Promise<void> {
  const world = await bootLongBodyWorld("host-chunks-idempotent-");
  const before = await chunkRowsOf(world.stackId);
  expect(before.length).toBeGreaterThan(1);
  expectCleanReingest(await reingest(world));
  expect(await chunkRowsOf(world.stackId)).toEqual(before);
}

/** Assert a one-chunk body persists exactly one row with the host chunker's values. */
async function assertSingleChunkRow(): Promise<void> {
  const { world } = await bootIngestedWorld(
    "host-chunks-single-",
    { "hello.md": SINGLE_BODY },
    NOTE_ANSWER,
    NOTE_REPEATS,
  );
  const documentId = await onlyDocumentId(world);
  const rows = await chunkRowsOf(world.stackId);
  const expected = composeSectionChunks(SINGLE_BODY, { title: "hello" });
  expect(expected).toHaveLength(1);
  const content = expected[0] ?? "";
  expect(documentId).toMatch(/^[0-9a-f-]{36}$/);
  expect(rows).toEqual([{
    id: rows[0]?.id ?? "",
    documentId,
    stackId: world.stackId,
    chunkIndex: 0,
    content,
    contentHash: createHash("sha256").update(content, "utf8").digest("hex"),
    tokenCount: countTokens(content),
    embedding: null,
    chunkerStrategy: "sentence",
  }]);
}

/** Assert an edited re-ingest rewrites the same row ids with the new chunks. */
async function assertEditedReingest(): Promise<void> {
  const world = await bootLongBodyWorld("host-chunks-edited-");
  const before = await chunkRowsOf(world.stackId);
  await writeFile(world.source, EDITED_BODY, "utf-8");
  expectCleanReingest(await reingest(world));
  const after = await chunkRowsOf(world.stackId);
  const expected = composeSectionChunks(EDITED_BODY, { title: "long" });
  expect(expected.length).toBe(composeSectionChunks(LONG_BODY, { title: "long" }).length);
  expect(after.map((row) => row.id)).toEqual(before.map((row) => row.id));
  expect(after.map((row) => row.content)).toEqual(expected);
  expect(after.map((row) => row.contentHash)).toEqual(
    expected.map((content) => createHash("sha256").update(content, "utf8").digest("hex")),
  );
  expect(after.every((row) => row.embedding === null)).toBe(true);
}

describe("the host ingest persists the chunks it computed", () => {
  it("writes the host chunker's rows in the registerDocumentRow transaction", assertLongBodyParity, 180_000);
  it("re-ingesting the same document keeps the same rows and writes no duplicate", assertReingestIdempotent, 180_000);
  it("writes one chunk row for a single-chunk body", assertSingleChunkRow, 180_000);
  it("rewrites the same rows with the new chunks when an edited body is re-ingested", assertEditedReingest, 180_000);
});
