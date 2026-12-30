/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-mode-default-probes.test.ts
 * @description Independent T1 probes (S2/S6): rejected mode requests leave stored data
 * byte-identical (400 stack, 422 document, 422 after dry_run), the default dry run plans only
 * L2 misses of an L1-unchanged document, MCP compile_kg defaults to changed on both branches
 * with exact guard sentences, and explicit mode=all re-extracts every chunk on every run.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import request from "supertest";
import { expect, it } from "vitest";

import { setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import { callCompileKg } from "../../mcp/compile-kg-test-helpers.js";
import { compileUrl, database, skipReason, stackSnapshot, useDomainPrefix } from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  COMPILE_FIXTURE_ANSWER as ANSWER,
  COMPILE_FIXTURE_BODY as BODY,
  chunkRowsOf,
  compileKgOk,
  compileKgUrl,
  resetStub,
  seededCompileDocument,
  stackCacheRows,
  stackLedgerRows,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import { errorDetailEntries, expectLiteralError } from "./compile-test-helpers.js";

useDomainPrefix("compile-mode-default-probes");

const test = it.skipIf(skipReason !== false);
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

const MODE_REFUSAL =
  "`mode` must be one of all, changed; any other value names no compile mode, so nothing was read.";

function answers(count: number): unknown[] {
  return Array.from({ length: count }, () => ANSWER);
}

async function dataHash(stackId: string): Promise<string> {
  const payload = {
    snapshot: await stackSnapshot(stackId),
    ledger: await stackLedgerRows(stackId),
    cache: await stackCacheRows(stackId),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

async function warm(stackId: string, documentId: string): Promise<number> {
  const chunks = (await chunkRowsOf(stackId, documentId)).length;
  setToolResponse(answers(chunks));
  const response = await request(app)
    .post(compileUrl(stackId, documentId, "?mode=changed"))
    .expect(200);
  expect(response.body["extracted_chunks"]).toBe(chunks);
  resetStub();
  return chunks;
}

test("S2: rejected mode requests leave stored data byte-identical", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  await warm(stackId, documentId);
  const before = await dataHash(stackId);
  const stackBad = await request(app).post(`${compileKgUrl(stackId)}?mode=bogus`).expect(400);
  expect(stackBad.body).toEqual({ error: { code: "invalid_request", message: MODE_REFUSAL } });
  const docBad = await request(app).post(compileUrl(stackId, documentId, "?mode=bogus")).expect(422);
  expectLiteralError(docBad, { loc: ["query", "mode"], input: "bogus", expected: "'all' or 'changed'" });
  const dryBad = await request(app)
    .post(compileUrl(stackId, documentId, "?dry_run=maybe&mode=bogus"))
    .expect(422);
  const detail = errorDetailEntries<{ type: string; loc: string[] }>(dryBad);
  expect(detail.map((entry) => [entry.type, entry.loc])).toEqual([
    ["bool_parsing", ["query", "dry_run"]],
    ["literal_error", ["query", "mode"]],
  ]);
  expect(toolCalls()).toBe(0);
  expect(await dataHash(stackId)).toBe(before);
});

test("S2/S6: default dry_run plans only L2 misses of an L1-unchanged document", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  const chunks = await warm(stackId, documentId);
  const plan = async (query: string): Promise<Record<string, unknown>> => {
    const response = await request(app).post(compileUrl(stackId, documentId, query)).expect(200);
    return response.body as Record<string, unknown>;
  };
  expect(await plan("?dry_run=true")).toMatchObject({ planned_chunks: 0, reused_chunks: chunks });
  const [first] = await stackCacheRows(stackId);
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(
      sql`delete from chunk_extractions where stack_id = ${stackId} and content_hash = ${first!.content_hash}`,
    ),
  );
  expect(await plan("?dry_run=true")).toMatchObject({
    planned_chunks: 1,
    reused_chunks: chunks - 1,
  });
  expect(await plan("?dry_run=true&mode=all")).toMatchObject({
    planned_chunks: chunks,
    reused_chunks: 0,
  });
  expect(toolCalls()).toBe(0);
});

test("S2/S6: MCP compile_kg defaults changed on both branches and refuses unknown mode exactly", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  const chunks = await warm(stackId, documentId);
  const stack = await callCompileKg({ stackId });
  expect(stack.isError).toBe(false);
  expect(toolCalls()).toBe(0);
  const stackBody = JSON.parse(stack.text) as Record<string, unknown>;
  expect(stackBody).not.toHaveProperty("mode");
  expect(stackBody).toMatchObject({
    documents: [{ status: "skipped", reason: "unchanged" }],
    totals: { reusedChunks: chunks, extractedChunks: 0, skippedDocuments: 1 },
  });
  const doc = await callCompileKg({ stackId, documentId });
  expect(toolCalls()).toBe(0);
  expect(JSON.parse(doc.text)).toMatchObject({ extracted_chunks: 0, reused_chunks: chunks });
  resetStub();
  setToolResponse(answers(chunks));
  const all = await callCompileKg({ stackId, documentId, mode: "all" });
  expect(toolCalls()).toBe(chunks);
  expect(JSON.parse(all.text)).toMatchObject({ extracted_chunks: chunks, reused_chunks: 0 });
  const bogus = await callCompileKg({ stackId, mode: "bogus" });
  expect([bogus.isError, bogus.text]).toEqual([true, "Error: 'mode' must be one of all, changed."]);
  const nonString = await callCompileKg({ stackId, documentId, mode: 7 });
  expect([nonString.isError, nonString.text]).toEqual([true, "Error: 'mode' must be a string."]);
});

test("S2/S6: explicit mode=all re-extracts every chunk on every stack and document run", async () => {
  const { stackId, documentId } = await seededCompileDocument(app, BODY);
  const chunks = await warm(stackId, documentId);
  for (const round of [1, 2]) {
    resetStub();
    setToolResponse(answers(chunks));
    const body = await compileKgOk(app, stackId, "?mode=all");
    expect(toolCalls(), `stack round ${round}`).toBe(chunks);
    expect(body.documents.map((entry) => entry["status"])).toEqual(["compiled"]);
    expect(body.totals).toMatchObject({
      reusedChunks: 0,
      extractedChunks: chunks,
      skippedDocuments: 0,
    });
    resetStub();
    setToolResponse(answers(chunks));
    const doc = await request(app).post(compileUrl(stackId, documentId, "?mode=all")).expect(200);
    expect(toolCalls(), `doc round ${round}`).toBe(chunks);
    expect(doc.body).toMatchObject({
      chunks_read: chunks,
      extracted_chunks: chunks,
      reused_chunks: 0,
    });
  }
});
