/**
 * @file packages/api/src/host/chunk-heal.test.ts
 * @description S3, S8 over the REAL host wire: a legacy document — a live `stack_documents` row
 * with zero `document_chunks` rows and its live `wiki.source_documents` corpus row — is healed by
 * whichever compile route runs first, from the same identity join, with the same host chunker, no
 * provider cost and idempotently.
 *
 * ## Why the parity is pinned against the ingest-written rows
 *
 * The rows this suite deletes were written by the real ingest (Option B). A heal that recreates
 * them must produce the same `(chunk_index, content, content_hash, token_count, chunker_strategy,
 * embedding)` set — so the expectation is literally those rows, never a second re-derivation the
 * test could get wrong in the same way the heal did.
 *
 * ## Why the no-source case also asks the document route
 *
 * With no live corpus row there is nothing to heal from, and BOTH routes must say so in their own
 * unchanged language: `compile-kg` skips with `reason:'no_chunks'`, and the document compile keeps
 * its 409 prose `detail` body.
 *
 * ## Why the second compile is a default-changed one
 *
 * The KG compile default `mode` is `changed`: a second `compile-kg` of the healed document skips it
 * as `unchanged` with zero extraction calls, and the per-document compile answers the zero-counter
 * unchanged body — both leaving the single healed chunk row set intact.
 */
import "../../../../test/dimensions/kg-runtime-provider-env.js";

// BEFORE the suite's other imports: it installs the environment they parse once, at load.
import {
  LEDGER_API_KEY,
  NOTE_ANSWER,
  NOTE_BODY,
  NOTE_REPEATS,
  armExtraction,
  bootIngestedWorld,
  bootLedgerWorld,
  cleanupLedgerWorlds,
  createLedgerWire,
  declareWorldOntology,
  insertSourcelessDocument,
  liveDocumentIds,
  persistedChunksOf,
  removeChunkRows,
} from "./chunk-ledger-fixtures.js";
import { sql } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { composeSectionChunks } from "@repo/kg";
import { noStoredChunksDetail } from "../../../llmwiki-kg/ts/src/routes/ingest/compile.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import { withDatabase } from "./retraction-harness.js";

// One Stack per case, installed in `process.env` and restored afterwards.
useStackEnv("chunk-heal");

/** This suite's listener, through the doors' shared request shapes. */
const wire = createLedgerWire();

afterEach(cleanupLedgerWorlds);

/** One recovery answer queued per chunk the next compile will read. */
function answersFor(chunks: number): unknown[] {
  return Array.from({ length: chunks }, () => NOTE_ANSWER);
}

/** The one live document id a single-file world holds. */
async function theDocumentId(stackId: string): Promise<string> {
  const ids = await liveDocumentIds(stackId);
  expect(ids).toHaveLength(1);
  return ids[0] ?? "";
}

/** The `documents` entries of one compile-kg answer. */
function entriesOf(answer: {
  readonly body: Record<string, unknown>;
}): readonly Record<string, unknown>[] {
  return answer.body["documents"] as readonly Record<string, unknown>[];
}

/** Boots a world that has ingested the note and returns its document id and chunk rows. */
async function ingestedNote(prefix: string): Promise<{
  world: Awaited<ReturnType<typeof bootIngestedWorld>>["world"];
  documentId: string;
  ingested: Awaited<ReturnType<typeof persistedChunksOf>>;
}> {
  const { world } = await bootIngestedWorld(
    prefix,
    { "note.md": NOTE_BODY },
    NOTE_ANSWER,
    NOTE_REPEATS,
  );
  const documentId = await theDocumentId(world.stackId);
  return { world, documentId, ingested: await persistedChunksOf(world.stackId, documentId) };
}

it("chunk-heal: recreates the ingest-written rows byte for byte and compiles", async () => {
  const { world, documentId, ingested } = await ingestedNote("chunk-heal-legacy-");
  const expected = composeSectionChunks(NOTE_BODY, { title: "note" });
  expect(ingested.map((row) => row.content)).toEqual(expected);
  expect(ingested[0]?.content.startsWith("document: note\nsection: —\ncontext: ")).toBe(true);
  expect(ingested.every((row) => row.embedding === null)).toBe(true);
  await declareWorldOntology(world.stackId, "cita");
  await removeChunkRows(world.stackId, documentId);
  await armExtraction(answersFor(ingested.length));

  const answer = await wire.compileKg(world, LEDGER_API_KEY);

  expect(answer.status).toBe(200);
  expect(entriesOf(answer).map((entry) => entry["status"])).toEqual(["compiled"]);
  expect(await persistedChunksOf(world.stackId, documentId)).toEqual(ingested);
}, 180_000);

it("chunk-heal: heals on the document-compile route and answers 200", async () => {
  const { world, documentId, ingested } = await ingestedNote("chunk-heal-document-");
  await declareWorldOntology(world.stackId, "cita");
  await removeChunkRows(world.stackId, documentId);
  await armExtraction(answersFor(ingested.length));

  const answer = await wire.compileDocument(world, documentId, LEDGER_API_KEY);

  expect(answer.status).toBe(200);
  expect(answer.body["chunks_read"]).toBe(ingested.length);
  expect(answer.body["relationships_written"]).toBeGreaterThanOrEqual(1);
  expect(await persistedChunksOf(world.stackId, documentId)).toEqual(ingested);
}, 180_000);

it("chunk-heal: skips a sourceless document and keeps the unchanged 409 prose", async () => {
  const world = await bootLedgerWorld(
    "chunk-heal-orphan-",
    { "note.md": NOTE_BODY },
    NOTE_ANSWER,
    NOTE_REPEATS,
  );
  const orphanId = await insertSourcelessDocument(world.stackId);

  const compiled = await wire.compileKg(world, LEDGER_API_KEY);

  expect(compiled.status).toBe(200);
  expect(entriesOf(compiled).map((entry) => [entry["status"], entry["reason"]])).toEqual([
    ["skipped", "no_chunks"],
  ]);
  const refused = await wire.compileDocument(world, orphanId, LEDGER_API_KEY);
  expect(refused).toEqual({
    status: 409,
    body: { detail: noStoredChunksDetail(world.stackId, orphanId) },
  });
  expect(await persistedChunksOf(world.stackId, orphanId)).toEqual([]);
}, 180_000);

it("chunk-heal: answers an empty list and zero totals with no document rows", async () => {
  const world = await bootLedgerWorld("chunk-heal-empty-", {}, NOTE_ANSWER, 0);

  const answer = await wire.compileKg(world, LEDGER_API_KEY);

  expect(answer).toEqual({
    status: 200,
    body: {
      stackId: world.stackId,
      documents: [],
      totals: {
        documents: 0,
        compiled: 0,
        skipped: 0,
        failed: 0,
        findingsCreated: 0,
        durationMs: expect.any(Number),
        reusedChunks: 0,
        extractedChunks: 0,
        skippedDocuments: 0,
      },
    },
  });
}, 60_000);

/** The stored document filename joined to its live wiki corpus title, read through SQL. */
async function storedTitlePair(
  stackId: string,
  documentId: string,
): Promise<{ filename: string; title: string } | undefined> {
  return await withDatabase(async (db) => {
    const rows = await db.execute<{ filename: string; title: string }>(sql`
      select d.filename as filename, w.title as title
      from stack_documents d
      join wiki.source_documents w
        on w.stack_id = d.stack_id and w.source_identity = d.storage_path
      where d.stack_id = ${stackId} and d.id = ${documentId}::uuid
    `);
    const row = rows[0];
    return row === undefined ? undefined : { filename: row.filename, title: row.title };
  });
}

it("chunk-heal: pins document filename, corpus title and chunk header to one title", async () => {
  const { world, documentId, ingested } = await ingestedNote("chunk-heal-title-");
  const titles = await storedTitlePair(world.stackId, documentId);
  const header = ingested[0]?.content.split("\n").find((line) => line.startsWith("document: "));

  expect(titles).toEqual({ filename: "note", title: "note" });
  expect(header).toBe("document: note");
  expect(
    ingested.every((row) => row.content.startsWith("document: note\nsection: ")),
  ).toBe(true);
}, 180_000);

it("chunk-heal: keeps one row set across a second compile-kg and doc compile", async () => {
  const { world, documentId, ingested } = await ingestedNote("chunk-heal-twice-");
  await declareWorldOntology(world.stackId, "cita");
  await removeChunkRows(world.stackId, documentId);
  await armExtraction(answersFor(ingested.length * 4));

  await wire.compileKg(world, LEDGER_API_KEY);
  const healed = await persistedChunksOf(world.stackId, documentId);
  expect(healed).toEqual(ingested);

  const second = await wire.compileKg(world, LEDGER_API_KEY);
  expect(second.status).toBe(200);
  expect(entriesOf(second).map((entry) => [entry["status"], entry["reason"]])).toEqual([
    ["skipped", "unchanged"],
  ]);
  expect(second.body["totals"]).toMatchObject({
    reusedChunks: ingested.length,
    extractedChunks: 0,
    skippedDocuments: 1,
  });
  expect(await persistedChunksOf(world.stackId, documentId)).toEqual(healed);

  const single = await wire.compileDocument(world, documentId, LEDGER_API_KEY);
  expect(single.status).toBe(200);
  expect(single.body).toMatchObject({
    chunks_read: ingested.length,
    reused_chunks: ingested.length,
    extracted_chunks: 0,
  });
  expect(await persistedChunksOf(world.stackId, documentId)).toEqual(healed);
}, 180_000);
