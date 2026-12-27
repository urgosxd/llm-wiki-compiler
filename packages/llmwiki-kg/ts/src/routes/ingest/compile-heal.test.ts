/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-heal.test.ts
 * @description S3, S8: `POST /stacks/:stackId/documents/:doc_id/compile` heals a legacy document
 * (zero `document_chunks` rows, live corpus row present) and compiles it in the same run; when no
 * live corpus row matches it keeps the EXISTING 409 prose body unchanged.
 *
 * `?dry_run=true` stays a plan and writes nothing, so a legacy document it cannot plan without
 * writing keeps the refusal it always had.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import { setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import { compileUrl, skipReason, useDomainPrefix } from "../ingest-harness.js";
import { noStoredChunksDetail } from "./compile.js";
import {
  LEGACY_HEAL_BODY,
  chunkRowsOf,
  expectedChunkRows,
  healAnswersFor,
  legacyHealDocument,
  resetStub,
  seedMatchingSource,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";

useDomainPrefix("compile-heal");

/** The `open` contract query, since the fixture Stack declares no ontology. */
const OPEN = "?ontology_contract=open";

let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** Asserts the unchanged 409 detail body and that the refusal wrote nothing. */
async function expectNoChunksRefusal(
  stackId: string,
  documentId: string,
  query = "",
): Promise<void> {
  const response = await request(app).post(compileUrl(stackId, documentId, query)).expect(409);
  expect(response.body).toEqual({ detail: noStoredChunksDetail(stackId, documentId) });
  expect(await chunkRowsOf(stackId, documentId)).toEqual([]);
  expect(toolCalls()).toBe(0);
}

/** Each case skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

test("compile: recreates the chunk rows and compiles the document with a 200", async () => {
  const { stackId, documentId, chunks } = await legacyHealDocument(app);
  await seedMatchingSource(stackId, documentId);
  setToolResponse(healAnswersFor(chunks));

  const response = await request(app).post(compileUrl(stackId, documentId, OPEN)).expect(200);

  expect(response.body).toMatchObject({
    document_id: documentId,
    chunks_read: chunks,
    relationships_written: 1,
  });
  expect(response.body.entities_extracted).toBeGreaterThan(0);
  expect(await chunkRowsOf(stackId, documentId)).toEqual(expectedChunkRows(LEGACY_HEAL_BODY));
});

test("compile: keeps the unchanged 409 prose body and writes nothing with no corpus row", async () => {
  const { stackId, documentId } = await legacyHealDocument(app);
  resetStub();

  await expectNoChunksRefusal(stackId, documentId);
});

test("compile: keeps one row set across a second compile of the healed document", async () => {
  const { stackId, documentId, chunks } = await legacyHealDocument(app);
  await seedMatchingSource(stackId, documentId);
  setToolResponse(healAnswersFor(chunks));
  await request(app).post(compileUrl(stackId, documentId, OPEN)).expect(200);
  const healed = await chunkRowsOf(stackId, documentId);

  setToolResponse(healAnswersFor(chunks));
  const second = await request(app).post(compileUrl(stackId, documentId, OPEN)).expect(200);

  expect(second.body.chunks_read).toBe(chunks);
  expect(await chunkRowsOf(stackId, documentId)).toEqual(healed);
});

test("compile: writes nothing on a dry run over a legacy document, keeping the 409", async () => {
  const { stackId, documentId } = await legacyHealDocument(app);
  await seedMatchingSource(stackId, documentId);
  resetStub();

  await expectNoChunksRefusal(stackId, documentId, "?dry_run=true");
});
