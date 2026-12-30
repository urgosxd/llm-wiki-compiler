/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-heal.test.ts
 * @description S3, S8: `POST /stacks/:stackId/compile-kg` heals a live document that holds zero
 * `document_chunks` rows from its live `wiki.source_documents` row — same identity join, same host
 * chunker, no provider cost, idempotent — and skips it with `reason:'no_chunks'` when no source
 * matches.
 *
 * The legacy document is manufactured the way a real one exists: ingest it through the route, then
 * delete its chunk rows. What the heal must recreate is the chunker's literal output over the body
 * the ingest chunked, with `embedding` NULL.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { expect, it } from "vitest";

import { setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import { skipReason, useDomainPrefix } from "../ingest-harness.js";
import {
  LEGACY_HEAL_BODY,
  chunkRowsOf,
  compileKgOk,
  expectedChunkRows,
  healAnswersFor,
  legacyHealDocument,
  resetStub,
  seedMatchingSource,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";

useDomainPrefix("compile-kg-heal");

let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** Each case skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** Asserts a skipped entry names `no_chunks` and wrote nothing. */
async function expectSkippedNoChunks(stackId: string, documentId: string): Promise<void> {
  const body = await compileKgOk(app, stackId);
  const entry = body.documents[0];
  expect(entry?.documentId).toBe(documentId);
  expect(entry?.status).toBe("skipped");
  expect(entry?.reason).toBe("no_chunks");
  expect(entry?.error).toBeUndefined();
  expect(body.totals).toMatchObject({ documents: 1, compiled: 0, skipped: 1, failed: 0 });
  expect(await chunkRowsOf(stackId, documentId)).toEqual([]);
  expect(toolCalls(), "a skipped document costs no extraction").toBe(0);
}

test("compile-kg: recreates the chunk rows from the live corpus row and compiles", async () => {
  const { stackId, documentId, chunks } = await legacyHealDocument(app);
  const ingested = expectedChunkRows(LEGACY_HEAL_BODY);
  expect(chunks).toBe(ingested.length);
  expect(chunks).toBeGreaterThan(1);
  await seedMatchingSource(stackId, documentId);
  setToolResponse(healAnswersFor(chunks));

  const body = await compileKgOk(app, stackId);

  expect(body.documents.map((entry) => entry.status)).toEqual(["compiled"]);
  expect(body.totals).toMatchObject({ documents: 1, compiled: 1, skipped: 0, failed: 0 });
  expect(await chunkRowsOf(stackId, documentId)).toEqual(ingested);
});

test("compile-kg: skips a chunk-less document with no corpus row and writes nothing", async () => {
  const { stackId, documentId } = await legacyHealDocument(app);
  resetStub();

  await expectSkippedNoChunks(stackId, documentId);
});

test("compile-kg: treats a retracted corpus row as no source", async () => {
  const { stackId, documentId } = await legacyHealDocument(app);
  await seedMatchingSource(stackId, documentId, { retracted: true });
  resetStub();

  await expectSkippedNoChunks(stackId, documentId);
});

test("compile-kg: writes nothing and skips when the recovered corpus body is blank", async () => {
  const { stackId, documentId } = await legacyHealDocument(app);
  await seedMatchingSource(stackId, documentId, { body: "   \n\t  " });
  resetStub();

  await expectSkippedNoChunks(stackId, documentId);
});

test("compile-kg: keeps one row set across a second compile of a healed document", async () => {
  const { stackId, documentId, chunks } = await legacyHealDocument(app);
  await seedMatchingSource(stackId, documentId);
  setToolResponse(healAnswersFor(chunks));
  await compileKgOk(app, stackId);
  const healed = await chunkRowsOf(stackId, documentId);
  expect(healed).toEqual(expectedChunkRows(LEGACY_HEAL_BODY));

  setToolResponse(healAnswersFor(chunks));
  const second = await compileKgOk(app, stackId, "?mode=all");

  expect(second.documents.map((entry) => entry.status)).toEqual(["compiled"]);
  expect(await chunkRowsOf(stackId, documentId)).toEqual(healed);
});
