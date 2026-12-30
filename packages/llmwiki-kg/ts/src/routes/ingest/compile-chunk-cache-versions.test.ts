/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-chunk-cache-versions.test.ts
 * @description Version invalidation and cache-write discipline of the L2 chunk extraction cache:
 * changing the prompt, ontology or model version turns a warm hit into a miss; an all-failed,
 * partially failed or mangled extraction writes no unusable cache row and no ledger row; a
 * malformed cache row is treated as a miss and upserted; and `mode:"all"` bypasses the cache
 * entirely (no reads, no writes).
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import { withChatBackend } from "../../chat-backend.js";
import {
  CACHE_BODY,
  cacheAnswerFor,
  cacheRowsOn,
  corruptCacheRawOn,
  declareCacheOntologyOn,
  declareOtherCacheOntologyOn,
  ledgerRowsOn,
  queueCacheChunkResponders,
  renameStackOn,
} from "../../core/chunk-extraction-cache-test-fixtures.js";
import { chatResponses, setToolFailure, toolCalls } from "../../core/extraction-harness.js";
import { createStack, database, skipReason, useDomainPrefix } from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  chunkRowsOf,
  compileKgUrl,
  ingestStored,
  resetStub,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import type { CompileKgBody } from "./compile-kg-fixtures.js";

useDomainPrefix("compile-chunk-cache-versions");

/** The `it` every case here uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** The stack-route changed-mode query all version cases share. */
const QUERY = "?mode=changed";

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** One warmed Stack: a cold changed-mode compile already populated L1 and L2. */
interface WarmWorld {
  readonly stackId: string;
  readonly documentId: string;
  readonly chunks: number;
  readonly contents: readonly string[];
}

/** Creates, ingests and cold-compiles one fixture Stack, then empties the call recorder. */
async function warmWorld(): Promise<WarmWorld> {
  const stackId = await createStack();
  await withFixtureTenant(database(), { stackId }, (tx) => declareCacheOntologyOn(tx, stackId));
  const documentId = await ingestStored(app, stackId, CACHE_BODY, "versions.txt");
  const rows = await chunkRowsOf(stackId, documentId);
  resetStub();
  queueCacheChunkResponders(rows.length);
  await compileStack(stackId, QUERY);
  expect(toolCalls()).toBe(rows.length);
  resetStub();
  return { stackId, documentId, chunks: rows.length, contents: rows.map((row) => row.contentHash) };
}

/** Runs one whole-stack compile and returns its parsed body. */
async function compileStack(stackId: string, query: string): Promise<CompileKgBody> {
  const response = await request(app).post(`${compileKgUrl(stackId)}${query}`).expect(200);
  return response.body as CompileKgBody;
}

/** Reads one Stack's ledger rows under its tenant binding. */
async function ledgerOf(stackId: string) {
  return await withFixtureTenant(database(), { stackId }, (tx) => ledgerRowsOn(tx, stackId));
}

/** Reads one Stack's cache rows under its tenant binding. */
async function cacheOf(stackId: string) {
  return await withFixtureTenant(database(), { stackId }, (tx) => cacheRowsOn(tx, stackId));
}

/** Asserts one version change produced a new ledger row and re-extracted every chunk. */
async function expectVersionMiss(
  world: WarmWorld,
  column: "model_version" | "prompt_version" | "ontology_version",
  change: () => Promise<void>,
): Promise<void> {
  const before = await ledgerOf(world.stackId);
  await change();
  resetStub();
  queueCacheChunkResponders(world.chunks);
  const body = await compileStack(world.stackId, QUERY);
  expect(body.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(world.chunks);
  const after = await ledgerOf(world.stackId);
  expect(after).toHaveLength(2);
  expect(new Set(after.map((row) => row[column])).size).toBe(2);
  expect(after.map((row) => row[column])).toContain(before[0]?.[column]);
}

test("renaming the Stack changes prompt_version and turns a warm hit into a miss", async () => {
  const world = await warmWorld();
  await expectVersionMiss(world, "prompt_version", async () => {
    await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
      renameStackOn(tx, world.stackId, "renamed cache stack"),
    );
  });
  expect(await cacheOf(world.stackId)).toHaveLength(world.chunks * 2);
});

test("changing the ontology declaration changes ontology_version and misses the cache", async () => {
  const world = await warmWorld();
  await expectVersionMiss(world, "ontology_version", async () => {
    await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
      declareOtherCacheOntologyOn(tx, world.stackId),
    );
  });
});

test("changing the extraction model changes model_version and misses the cache", async () => {
  const world = await warmWorld();
  const before = await ledgerOf(world.stackId);
  resetStub();
  queueCacheChunkResponders(world.chunks);
  const previous = process.env["EXTRACTION_MODEL"];
  delete process.env["EXTRACTION_MODEL"];
  try {
    const response = await withChatBackend(
      { baseURL: "https://other-model.invalid/v1", apiKey: "test-key", model: "other-model" },
      async () => await request(app).post(`${compileKgUrl(world.stackId)}${QUERY}`).expect(200),
    );
    expect(response.status).toBe(200);
  } finally {
    if (previous !== undefined) process.env["EXTRACTION_MODEL"] = previous;
  }
  expect(toolCalls()).toBe(world.chunks);
  const after = await ledgerOf(world.stackId);
  expect(after).toHaveLength(2);
  expect(new Set(after.map((row) => row.model_version)).size).toBe(2);
  expect(after.map((row) => row.model_version)).toContain(before[0]?.model_version);
});

test("a provider outage is never cached and the next run retries every chunk", async () => {
  const world = await warmWorldAfterOutage();
  expect(world.chunks).toBeGreaterThan(0);
});

/** A Stack whose first changed-mode compile fails completely, then retries cleanly. */
async function warmWorldAfterOutage(): Promise<{ readonly chunks: number }> {
  const stackId = await createStack();
  await withFixtureTenant(database(), { stackId }, (tx) => declareCacheOntologyOn(tx, stackId));
  const documentId = await ingestStored(app, stackId, CACHE_BODY, "outage.txt");
  const chunks = (await chunkRowsOf(stackId, documentId)).length;
  resetStub();
  setToolFailure();
  const failed = await compileStack(stackId, QUERY);
  expect(failed.documents[0]?.status).toBe("failed");
  expect(await cacheOf(stackId)).toEqual([]);
  expect(await ledgerOf(stackId)).toEqual([]);
  resetStub();
  queueCacheChunkResponders(chunks);
  const retried = await compileStack(stackId, QUERY);
  expect(retried.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(chunks);
  expect(await cacheOf(stackId)).toHaveLength(chunks);
  expect(await ledgerOf(stackId)).toHaveLength(1);
  return { chunks };
}

test("a mangled answer is not cached and blocks the ledger row until a clean retry", async () => {
  const stackId = await createStack();
  await withFixtureTenant(database(), { stackId }, (tx) => declareCacheOntologyOn(tx, stackId));
  const documentId = await ingestStored(app, stackId, CACHE_BODY, "mangled.txt");
  const chunks = (await chunkRowsOf(stackId, documentId)).length;
  resetStub();
  queueCacheChunkResponders(chunks, (index) =>
    index === 0 ? { triplets: "nope" } : cacheAnswerFor(index),
  );

  const first = await compileStack(stackId, QUERY);

  expect(first.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(chunks);
  expect(await cacheOf(stackId)).toHaveLength(chunks - 1);
  expect(await ledgerOf(stackId)).toEqual([]);
  resetStub();
  queueCacheChunkResponders(1);
  await compileStack(stackId, QUERY);
  expect(toolCalls()).toBe(1);
  expect(await cacheOf(stackId)).toHaveLength(chunks);
  expect(await ledgerOf(stackId)).toHaveLength(1);
});

test("a partially failed extraction caches the good chunks and writes no ledger row", async () => {
  const stackId = await createStack();
  await withFixtureTenant(database(), { stackId }, (tx) => declareCacheOntologyOn(tx, stackId));
  const documentId = await ingestStored(app, stackId, CACHE_BODY, "partial.txt");
  const chunks = (await chunkRowsOf(stackId, documentId)).length;
  resetStub();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    chatResponses.push(() => ({ choices: [] }));
  }
  queueCacheChunkResponders(chunks - 1);

  const first = await compileStack(stackId, QUERY);

  expect(first.documents[0]?.status).toBe("compiled");
  expect(await cacheOf(stackId)).toHaveLength(chunks - 1);
  expect(await ledgerOf(stackId)).toEqual([]);
  resetStub();
  queueCacheChunkResponders(1);
  await compileStack(stackId, QUERY);
  expect(toolCalls()).toBe(1);
  expect(await cacheOf(stackId)).toHaveLength(chunks);
  expect(await ledgerOf(stackId)).toHaveLength(1);
});

test("a malformed cache row is a miss that re-extracts and upserts the row", async () => {
  const world = await warmWorld();
  const ledgerBefore = await ledgerOf(world.stackId);
  await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
    corruptCacheRawOn(tx, world.stackId, world.contents[0] ?? "", { triplets: "nope" }),
  );
  resetStub();
  queueCacheChunkResponders(1, () => cacheAnswerFor(0));

  const body = await compileStack(world.stackId, QUERY);

  expect(body.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(1);
  const repaired = (await cacheOf(world.stackId)).find(
    (row) => row.content_hash === world.contents[0],
  );
  expect(repaired?.raw).toEqual(cacheAnswerFor(0));
  expect(await ledgerOf(world.stackId)).toEqual(ledgerBefore);
});

test("mode all bypasses the cache: no reads, no writes, and one extraction per chunk", async () => {
  const coldStack = await createStack();
  await withFixtureTenant(database(), { stackId: coldStack }, (tx) =>
    declareCacheOntologyOn(tx, coldStack),
  );
  const coldDoc = await ingestStored(app, coldStack, CACHE_BODY, "all-cold.txt");
  const coldChunks = (await chunkRowsOf(coldStack, coldDoc)).length;
  resetStub();
  queueCacheChunkResponders(coldChunks);
  await compileStack(coldStack, "?mode=all");
  expect(toolCalls()).toBe(coldChunks);
  expect(await cacheOf(coldStack)).toEqual([]);
  expect(await ledgerOf(coldStack)).toEqual([]);

  const world = await warmWorld();
  await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
    corruptCacheRawOn(tx, world.stackId, world.contents[0] ?? "", { triplets: "nope" }),
  );
  const cacheBefore = await cacheOf(world.stackId);
  const ledgerBefore = await ledgerOf(world.stackId);
  resetStub();
  queueCacheChunkResponders(world.chunks);

  await compileStack(world.stackId, "?mode=all");

  expect(toolCalls()).toBe(world.chunks);
  expect(await cacheOf(world.stackId)).toEqual(cacheBefore);
  expect(await ledgerOf(world.stackId)).toEqual(ledgerBefore);
});
