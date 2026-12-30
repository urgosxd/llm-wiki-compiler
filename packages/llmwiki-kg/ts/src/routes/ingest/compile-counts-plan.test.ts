/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-counts-plan.test.ts
 * @description T5 (S6, S2): the additive chunk and unchanged-document counters on both compile
 * routes, and the changed-mode `dry_run` plan and spend brake. Every count is asserted through the
 * public HTTP bodies with deterministic provider counters and exact key-order pins.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import request from "supertest";
import { afterEach, expect, it } from "vitest";

import {
  KG_EXTRACTION_REQUEST_CAP_DEFAULT,
  KG_EXTRACTION_REQUEST_CAP_ENV_VAR,
} from "@repo/foundation/extraction-request-cap";

import {
  CACHE_BODY,
  cacheAnswerFor,
  cacheRowsOn,
  corruptCacheRawOn,
  declareCacheOntologyOn,
  deleteLedgerOn,
  ledgerRowsOn,
  queueCacheChunkResponders,
  rewriteChunkOn,
} from "../../core/chunk-extraction-cache-test-fixtures.js";
import { setToolResponse, toolCalls } from "../../core/extraction-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  COMPILE_RESPONSE_KEYS,
  compileUrl,
  createStack,
  database,
  skipReason,
  stackFingerprint,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
  chunkRowsOf,
  compileKgUrl,
  ingestStored,
  resetStub,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import type { CompileKgBody } from "./compile-kg-fixtures.js";

useDomainPrefix("compile-counts-plan");

/** The `it` every case uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** The whole-stack `totals` keys, in the contract's declared order. */
const TOTALS_KEYS = [
  "documents", "compiled", "skipped", "failed", "findingsCreated", "durationMs",
  "reusedChunks", "extractedChunks", "skippedDocuments",
];

/** The `CompilePlan` keys, in the declared order. */
const PLAN_KEYS = [
  "dry_run", "planned_chunks", "planned_chat_requests", "cap", "would_refuse", "reused_chunks",
];

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

afterEach(() => {
  delete process.env[KG_EXTRACTION_REQUEST_CAP_ENV_VAR];
});

/** One declared Stack holding the multi-chunk cache fixture document. */
interface World {
  readonly stackId: string;
  readonly documentId: string;
  readonly chunks: number;
}

/** Creates a declared Stack and ingests the representative multi-chunk body. */
async function seed(name: string): Promise<World> {
  const stackId = await createStack();
  await withFixtureTenant(database(), { stackId }, (tx) => declareCacheOntologyOn(tx, stackId));
  const documentId = await ingestStored(app, stackId, CACHE_BODY, name);
  const chunks = (await chunkRowsOf(stackId, documentId)).length;
  return { stackId, documentId, chunks };
}

/** Drops `durationMs` after asserting it is a real non-negative integer. */
function withoutDuration(record: Record<string, unknown>): Record<string, unknown> {
  const { durationMs, ...rest } = record;
  expect(Number.isInteger(durationMs)).toBe(true);
  expect(Number(durationMs)).toBeGreaterThanOrEqual(0);
  return rest;
}

/** Asserts a `totals` object's exact key order and every deterministic counter. */
function expectTotals(totals: Record<string, unknown>, expected: Record<string, unknown>): void {
  expect(Object.keys(totals)).toEqual(TOTALS_KEYS);
  expect(withoutDuration(totals)).toEqual(expected);
}

/** Runs one whole-stack compile and returns its parsed body. */
async function compileStack(stackId: string, query: string): Promise<CompileKgBody> {
  const response = await request(app).post(`${compileKgUrl(stackId)}${query}`).expect(200);
  return response.body as CompileKgBody;
}

/** The ledger and cache row counts of one Stack under its tenant binding. */
async function rowsOf(stackId: string): Promise<{ readonly ledger: number; readonly cache: number }> {
  return await withFixtureTenant(database(), { stackId }, async (tx) => ({
    ledger: (await ledgerRowsOn(tx, stackId)).length,
    cache: (await cacheRowsOn(tx, stackId)).length,
  }));
}

/** Queues one cache-shaped extraction answer per chunk of a world. */
function queueAnswers(world: World): void {
  resetStub();
  queueCacheChunkResponders(world.chunks);
}

test("mode all reports zero reused, every chunk extracted and no skipped documents", async () => {
  const world = await seed("all.txt");
  resetStub();
  setToolResponse(Array.from({ length: world.chunks }, (_, index) => cacheAnswerFor(index)));
  const body = await compileStack(world.stackId, "?mode=all");
  expectTotals(body.totals, {
    documents: 1, compiled: 1, skipped: 0, failed: 0, findingsCreated: 0,
    reusedChunks: 0, extractedChunks: world.chunks, skippedDocuments: 0,
  });
  expect(toolCalls()).toBe(world.chunks);

  resetStub();
  setToolResponse(Array.from({ length: world.chunks }, (_, index) => cacheAnswerFor(index)));
  const single = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?mode=all"))
    .expect(200);
  expect(Object.keys(single.body as Record<string, unknown>)).toEqual([...COMPILE_RESPONSE_KEYS]);
  expect(single.body.reused_chunks).toBe(0);
  expect(single.body.extracted_chunks).toBe(single.body.chunks_read);
  expect(single.body.chunks_read).toBe(world.chunks);

  const plan = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?dry_run=true&mode=all"))
    .expect(200);
  expect(Object.keys(plan.body as Record<string, unknown>)).toEqual(PLAN_KEYS);
  expect(plan.body).toEqual({
    dry_run: true, planned_chunks: world.chunks, planned_chat_requests: world.chunks,
    cap: KG_EXTRACTION_REQUEST_CAP_DEFAULT, would_refuse: false, reused_chunks: 0,
  });
});

test("mode changed reports an unchanged document as skipped with its chunks reused", async () => {
  const world = await seed("unchanged.txt");
  queueAnswers(world);
  const first = await compileStack(world.stackId, "?mode=changed");
  expectTotals(first.totals, {
    documents: 1, compiled: 1, skipped: 0, failed: 0, findingsCreated: 0,
    reusedChunks: 0, extractedChunks: world.chunks, skippedDocuments: 0,
  });
  resetStub();

  const second = await compileStack(world.stackId, "?mode=changed");

  expect(second.documents[0]?.status).toBe("skipped");
  expect(second.documents[0]?.reason).toBe("unchanged");
  expectTotals(second.totals, {
    documents: 1, compiled: 0, skipped: 1, failed: 0, findingsCreated: 0,
    reusedChunks: world.chunks, extractedChunks: 0, skippedDocuments: 1,
  });
  expect(toolCalls()).toBe(0);
});

test("mode changed warm L2 rerun without a ledger row reuses every chunk", async () => {
  const world = await seed("warm-l2.txt");
  queueAnswers(world);
  await compileStack(world.stackId, "?mode=changed");
  await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
    deleteLedgerOn(tx, world.stackId, world.documentId),
  );
  resetStub();

  const second = await compileStack(world.stackId, "?mode=changed");

  expect(second.documents[0]?.status).toBe("compiled");
  expectTotals(second.totals, {
    documents: 1, compiled: 1, skipped: 0, failed: 0, findingsCreated: 0,
    reusedChunks: world.chunks, extractedChunks: 0, skippedDocuments: 0,
  });
  expect(toolCalls()).toBe(0);
});

test("mode changed one edited chunk extracts only itself and reuses the rest", async () => {
  const world = await seed("edited.txt");
  queueAnswers(world);
  await compileStack(world.stackId, "?mode=changed");
  const edited = `${CACHE_BODY} El auditor firma el acta final.`;
  await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
    rewriteChunkOn(tx, world.stackId, world.documentId, 1, edited),
  );
  resetStub();
  queueCacheChunkResponders(1, () => cacheAnswerFor(1));

  const second = await compileStack(world.stackId, "?mode=changed");

  expect(second.documents[0]?.status).toBe("compiled");
  expectTotals(second.totals, {
    documents: 1, compiled: 1, skipped: 0, failed: 0, findingsCreated: 0,
    reusedChunks: world.chunks - 1, extractedChunks: 1, skippedDocuments: 0,
  });
  expect(toolCalls()).toBe(1);
});

test("per-document unchanged answers reused_chunks equal to chunks_read and zero extracted", async () => {
  const world = await seed("document.txt");
  queueAnswers(world);
  const first = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?mode=changed"))
    .expect(200);
  resetStub();

  const second = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?mode=changed"))
    .expect(200);

  expect(Object.keys(second.body as Record<string, unknown>)).toEqual([...COMPILE_RESPONSE_KEYS]);
  expect(second.body).toEqual({
    document_id: world.documentId,
    chunks_read: world.chunks,
    entities_extracted: 0,
    entities_in_stack: first.body.entities_in_stack,
    relationships_extracted: 0,
    relationships_written: 0,
    relationships_in_stack: first.body.relationships_in_stack,
    descriptions_synthesized: false,
    extraction_pending: false,
    contradiction_assessment: "not-assessed",
    contradiction_findings: 0,
    contradiction_reason: null,
    contradiction_detail: null,
    reused_chunks: world.chunks,
    extracted_chunks: 0,
  });
  expect(toolCalls()).toBe(0);
});

test("dry_run in changed mode plans every chunk of a cold document and writes nothing", async () => {
  const world = await seed("dry-cold.txt");
  const before = await stackFingerprint(world.stackId);

  const response = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?dry_run=true&mode=changed"))
    .expect(200);

  expect(Object.keys(response.body as Record<string, unknown>)).toEqual(PLAN_KEYS);
  expect(response.body).toEqual({
    dry_run: true, planned_chunks: world.chunks, planned_chat_requests: world.chunks,
    cap: KG_EXTRACTION_REQUEST_CAP_DEFAULT, would_refuse: false, reused_chunks: 0,
  });
  expect(toolCalls()).toBe(0);
  expect(await stackFingerprint(world.stackId)).toEqual(before);
  expect(await rowsOf(world.stackId)).toEqual({ ledger: 0, cache: 0 });
});

test("dry_run in changed mode plans zero requests for a fully warm document", async () => {
  const world = await seed("dry-warm.txt");
  queueAnswers(world);
  await compileStack(world.stackId, "?mode=changed");
  const rowsBefore = await rowsOf(world.stackId);
  const before = await stackFingerprint(world.stackId);
  resetStub();

  const warm = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?dry_run=true&mode=changed"))
    .expect(200);

  expect(warm.body).toEqual({
    dry_run: true, planned_chunks: 0, planned_chat_requests: 0,
    cap: KG_EXTRACTION_REQUEST_CAP_DEFAULT, would_refuse: false, reused_chunks: world.chunks,
  });
  expect(toolCalls()).toBe(0);
  expect(await stackFingerprint(world.stackId)).toEqual(before);
  expect(await rowsOf(world.stackId)).toEqual(rowsBefore);
});

test("dry_run in changed mode plans only the misses and reuses the rest of a partial document", async () => {
  const world = await seed("dry-partial.txt");
  queueAnswers(world);
  await compileStack(world.stackId, "?mode=changed");
  await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
    rewriteChunkOn(tx, world.stackId, world.documentId, 1, `${CACHE_BODY} Cambio parcial.`),
  );
  const rowsBefore = await rowsOf(world.stackId);
  const before = await stackFingerprint(world.stackId);
  resetStub();

  const partial = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?dry_run=true&mode=changed"))
    .expect(200);

  expect(partial.body).toEqual({
    dry_run: true, planned_chunks: 1, planned_chat_requests: 1,
    cap: KG_EXTRACTION_REQUEST_CAP_DEFAULT, would_refuse: false, reused_chunks: world.chunks - 1,
  });
  expect(toolCalls()).toBe(0);
  expect(await stackFingerprint(world.stackId)).toEqual(before);
  expect(await rowsOf(world.stackId)).toEqual(rowsBefore);
});

test("a fully cached document over the cap is not refused in changed mode", async () => {
  const world = await seed("cap-warm.txt");
  queueAnswers(world);
  await compileStack(world.stackId, "?mode=changed");
  await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
    deleteLedgerOn(tx, world.stackId, world.documentId),
  );
  const cap = world.chunks - 1;
  process.env[KG_EXTRACTION_REQUEST_CAP_ENV_VAR] = String(cap);
  resetStub();

  const plan = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?dry_run=true&mode=changed"))
    .expect(200);
  expect(plan.body).toEqual({
    dry_run: true, planned_chunks: 0, planned_chat_requests: 0,
    cap, would_refuse: false, reused_chunks: world.chunks,
  });

  const real = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?mode=changed"))
    .expect(200);

  expect(real.body.reused_chunks).toBe(world.chunks);
  expect(real.body.extracted_chunks).toBe(0);
  expect(toolCalls()).toBe(0);
});

test("dry_run in changed mode plans L2 misses of an L1-unchanged document and the brake bounds them", async () => {
  const world = await seed("dry-unchanged-miss.txt");
  queueAnswers(world);
  await compileStack(world.stackId, "?mode=changed");
  const rows = await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
    cacheRowsOn(tx, world.stackId),
  );
  await withFixtureTenant(database(), { stackId: world.stackId }, async (tx) => {
    for (const row of rows) await corruptCacheRawOn(tx, world.stackId, row.content_hash, { triplets: "nope" });
  });
  const cap = Math.max(1, world.chunks - 1);
  process.env[KG_EXTRACTION_REQUEST_CAP_ENV_VAR] = String(cap);
  resetStub();

  const plan = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?dry_run=true&mode=changed"))
    .expect(200);
  expect(plan.body).toEqual({
    dry_run: true, planned_chunks: world.chunks, planned_chat_requests: world.chunks,
    cap, would_refuse: true, reused_chunks: 0,
  });

  const real = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?mode=changed"))
    .expect(413);
  expect(real.body.detail).toContain(KG_EXTRACTION_REQUEST_CAP_ENV_VAR);
  expect(toolCalls()).toBe(0);
});

test("a cold document over the cap is still refused and planned as over-cap in changed mode", async () => {
  const world = await seed("cap-cold.txt");
  const cap = world.chunks - 1;
  process.env[KG_EXTRACTION_REQUEST_CAP_ENV_VAR] = String(cap);
  const before = await stackFingerprint(world.stackId);

  const plan = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?dry_run=true&mode=changed"))
    .expect(200);
  expect(plan.body).toEqual({
    dry_run: true, planned_chunks: world.chunks, planned_chat_requests: world.chunks,
    cap, would_refuse: true, reused_chunks: 0,
  });

  const real = await request(app)
    .post(compileUrl(world.stackId, world.documentId, "?mode=changed"))
    .expect(413);

  expect(real.body.detail).toContain(KG_EXTRACTION_REQUEST_CAP_ENV_VAR);
  expect(toolCalls()).toBe(0);
  expect(await stackFingerprint(world.stackId)).toEqual(before);
  expect(await rowsOf(world.stackId)).toEqual({ ledger: 0, cache: 0 });
});
