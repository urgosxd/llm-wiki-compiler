/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-heal-probes.test.ts
 * @description The verifier's durable probes for T3 (S3, S8), plus the refusal probes of the heal
 * ordering: a request refused with `409 busy` or `413` over the extraction budget leaves zero
 * `document_chunks` rows behind.
 *
 * ## What each probe fixes
 *
 * 1. A live corpus row in ANOTHER Stack carrying the same `source_identity` is not a source: the
 *    join is scoped by `stack_id`, so the document stays skipped and nothing is written.
 * 2. The single-document route keeps the exact base `409` prose `detail` for a retracted corpus
 *    row, writes no chunk row and calls no provider.
 * 3. A hand-written corpus row with no frontmatter is healed with its content unchanged: the
 *    frontmatter strip returns a document without a block as it stands.
 * 4. A held document compile lock answers `409 busy` before the read, so no row is healed.
 * 5. An over-cap request answers `413` before the heal writes, so no row is healed either.
 */
import "../../core/extraction-provider-env.js";

import { KG_EXTRACTION_REQUEST_CAP_ENV_VAR } from "@repo/foundation/extraction-request-cap";
import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import { createCompileLock, documentCompileLockKey } from "../../core/compile-lock.js";
import { setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import {
  TEST_DATABASE_URL,
  compileUrl,
  createStack,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";
import { noStoredChunksDetail } from "./compile.js";
import {
  chunkRowsOf,
  compileKgOk,
  expectedChunkRows,
  healAnswersFor,
  legacyHealDocument,
  resetStub,
  seedCrossStackSource,
  seedMatchingSource,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";

useDomainPrefix("compile-heal-probes");

/** A short corpus body written by hand, with no frontmatter block at all. */
const HAND_WRITTEN = "Un apunte escrito a mano, sin frontmatter, que cabe en un solo trozo.";

let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** Each case skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** Asserts a compile-kg document entry is skipped with `no_chunks` and nothing was written. */
function expectSkippedEntry(body: {
  readonly documents: readonly Record<string, unknown>[];
}): void {
  const entry = body.documents[0];
  expect(entry?.status).toBe("skipped");
  expect(entry?.reason).toBe("no_chunks");
  expect(entry?.error).toBeUndefined();
}

test("heal: a cross-stack corpus row with the same source_identity is not used", async () => {
  const { stackId, documentId } = await legacyHealDocument(app);
  const foreignStack = await createStack();
  await seedCrossStackSource(foreignStack, stackId, documentId);
  resetStub();

  const body = await compileKgOk(app, stackId);

  expectSkippedEntry(body);
  expect(body.totals).toMatchObject({ documents: 1, compiled: 0, skipped: 1, failed: 0 });
  expect(await chunkRowsOf(stackId, documentId)).toEqual([]);
  expect(toolCalls()).toBe(0);
});

test("compile: a retracted corpus row keeps the exact base 409 prose and writes nothing", async () => {
  const { stackId, documentId } = await legacyHealDocument(app);
  await seedMatchingSource(stackId, documentId, { retracted: true });
  resetStub();
  const expectedSentence = noStoredChunksDetail(stackId, documentId);

  const refusal = await request(app).post(compileUrl(stackId, documentId)).expect(409);

  expect(refusal.body).toEqual({ detail: expectedSentence });
  expect(String(refusal.body.detail).startsWith("Document ")).toBe(true);
  expect(await chunkRowsOf(stackId, documentId)).toHaveLength(0);
  expect(toolCalls()).toBe(0);
});

test("heal: a hand-written corpus row with no frontmatter heals its content unchanged", async () => {
  const { stackId, documentId } = await legacyHealDocument(app);
  await seedMatchingSource(stackId, documentId, { rawContent: HAND_WRITTEN });
  const expected = expectedChunkRows(HAND_WRITTEN);
  setToolResponse(healAnswersFor(expected.length));

  const body = await compileKgOk(app, stackId);

  expect(body.documents[0]?.status).toBe("compiled");
  expect(body.totals).toMatchObject({ compiled: 1, skipped: 0, failed: 0 });
  expect(await chunkRowsOf(stackId, documentId)).toEqual(expected);
});

test("compile: a 409 busy refusal on a legacy document heals and writes nothing", async () => {
  const { stackId, documentId } = await legacyHealDocument(app);
  await seedMatchingSource(stackId, documentId);
  resetStub();
  const held = await createCompileLock(TEST_DATABASE_URL).tryAcquire([
    documentCompileLockKey(documentId),
  ]);
  if (held === undefined) throw new Error("fixture lock was unexpectedly busy");
  try {
    const response = await request(app).post(compileUrl(stackId, documentId)).expect(409);

    expect(response.body).toEqual({
      error: { code: "busy", message: "another compile is in progress" },
    });
  } finally {
    await held.release();
  }

  expect(await chunkRowsOf(stackId, documentId)).toEqual([]);
  expect(toolCalls()).toBe(0);
});

test("compile: a 413 budget refusal on a legacy document heals and writes nothing", async () => {
  const { stackId, documentId, chunks } = await legacyHealDocument(app);
  expect(chunks).toBeGreaterThan(1);
  await seedMatchingSource(stackId, documentId);
  resetStub();
  process.env[KG_EXTRACTION_REQUEST_CAP_ENV_VAR] = "1";
  try {
    const response = await request(app).post(compileUrl(stackId, documentId)).expect(413);

    expect(String(response.body.detail)).toContain("cap");
  } finally {
    delete process.env[KG_EXTRACTION_REQUEST_CAP_ENV_VAR];
  }

  expect(await chunkRowsOf(stackId, documentId)).toEqual([]);
  expect(toolCalls()).toBe(0);
});
