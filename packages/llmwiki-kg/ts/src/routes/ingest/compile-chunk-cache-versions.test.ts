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
  cacheAnswerFor,
  corruptCacheRawOn,
  declareOtherCacheOntologyOn,
  queueCacheChunkResponders,
  renameStackOn,
} from "../../core/chunk-extraction-cache-test-fixtures.js";
import { chatResponses, setToolFailure, toolCalls } from "../../core/extraction-harness.js";
import { database, skipReason, useDomainPrefix } from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  chunkRowsOf,
  compileKgOk,
  compileKgUrl,
  resetStub,
  seededCacheWorld,
  stackCacheRows,
  stackLedgerRows,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";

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
  const world = await seededCacheWorld(app, "versions.txt");
  const rows = await chunkRowsOf(world.stackId, world.documentId);
  resetStub();
  queueCacheChunkResponders(rows.length);
  await compileKgOk(app, world.stackId, QUERY);
  expect(toolCalls()).toBe(rows.length);
  resetStub();
  return { ...world, contents: rows.map((row) => row.contentHash) };
}

/** Asserts one version change produced a new ledger row and re-extracted every chunk. */
async function expectVersionMiss(
  world: WarmWorld,
  column: "model_version" | "prompt_version" | "ontology_version",
  change: () => Promise<void>,
): Promise<void> {
  const before = await stackLedgerRows(world.stackId);
  await change();
  resetStub();
  queueCacheChunkResponders(world.chunks);
  const body = await compileKgOk(app, world.stackId, QUERY);
  expect(body.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(world.chunks);
  const after = await stackLedgerRows(world.stackId);
  expect(after).toHaveLength(2);
  expect(new Set(after.map((row) => row[column])).size).toBe(2);
  expect(after.map((row) => row[column])).toContain(before[0]?.[column]);
}

/** Asserts a partial first run cached the good chunks, then a one-chunk retry cleans L1 and L2. */
async function expectPartialThenCleanRetry(stackId: string, chunks: number): Promise<void> {
  expect(await stackCacheRows(stackId)).toHaveLength(chunks - 1);
  expect(await stackLedgerRows(stackId)).toEqual([]);
  resetStub();
  queueCacheChunkResponders(1);
  await compileKgOk(app, stackId, QUERY);
  expect(toolCalls()).toBe(1);
  expect(await stackCacheRows(stackId)).toHaveLength(chunks);
  expect(await stackLedgerRows(stackId)).toHaveLength(1);
}

test("renaming the Stack changes prompt_version and turns a warm hit into a miss", async () => {
  const world = await warmWorld();
  await expectVersionMiss(world, "prompt_version", async () => {
    await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
      renameStackOn(tx, world.stackId, "renamed cache stack"),
    );
  });
  expect(await stackCacheRows(world.stackId)).toHaveLength(world.chunks * 2);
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
  const before = await stackLedgerRows(world.stackId);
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
  const after = await stackLedgerRows(world.stackId);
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
  const { stackId, chunks } = await seededCacheWorld(app, "outage.txt");
  resetStub();
  setToolFailure();
  const failed = await compileKgOk(app, stackId, QUERY);
  expect(failed.documents[0]?.status).toBe("failed");
  expect(await stackCacheRows(stackId)).toEqual([]);
  expect(await stackLedgerRows(stackId)).toEqual([]);
  resetStub();
  queueCacheChunkResponders(chunks);
  const retried = await compileKgOk(app, stackId, QUERY);
  expect(retried.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(chunks);
  expect(await stackCacheRows(stackId)).toHaveLength(chunks);
  expect(await stackLedgerRows(stackId)).toHaveLength(1);
  return { chunks };
}

test("a mangled answer is not cached and blocks the ledger row until a clean retry", async () => {
  const { stackId, chunks } = await seededCacheWorld(app, "mangled.txt");
  resetStub();
  queueCacheChunkResponders(chunks, (index) =>
    index === 0 ? { triplets: "nope" } : cacheAnswerFor(index),
  );

  const first = await compileKgOk(app, stackId, QUERY);

  expect(first.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(chunks);
  await expectPartialThenCleanRetry(stackId, chunks);
});

test("a partially failed extraction caches the good chunks and writes no ledger row", async () => {
  const { stackId, chunks } = await seededCacheWorld(app, "partial.txt");
  resetStub();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    chatResponses.push(() => ({ choices: [] }));
  }
  queueCacheChunkResponders(chunks - 1);

  const first = await compileKgOk(app, stackId, QUERY);

  expect(first.documents[0]?.status).toBe("compiled");
  await expectPartialThenCleanRetry(stackId, chunks);
});

test("a malformed cache row is a miss that re-extracts and upserts the row", async () => {
  const world = await warmWorld();
  const ledgerBefore = await stackLedgerRows(world.stackId);
  await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
    corruptCacheRawOn(tx, world.stackId, world.contents[0] ?? "", { triplets: "nope" }),
  );
  resetStub();
  queueCacheChunkResponders(1, () => cacheAnswerFor(0));

  const body = await compileKgOk(app, world.stackId, QUERY);

  expect(body.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(1);
  const repaired = (await stackCacheRows(world.stackId)).find(
    (row) => row.content_hash === world.contents[0],
  );
  expect(repaired?.raw).toEqual(cacheAnswerFor(0));
  expect(await stackLedgerRows(world.stackId)).toEqual(ledgerBefore);
});

test("mode all bypasses the cache: no reads, no writes, and one extraction per chunk", async () => {
  const cold = await seededCacheWorld(app, "all-cold.txt");
  resetStub();
  queueCacheChunkResponders(cold.chunks);
  await compileKgOk(app, cold.stackId, "?mode=all");
  expect(toolCalls()).toBe(cold.chunks);
  expect(await stackCacheRows(cold.stackId)).toEqual([]);
  expect(await stackLedgerRows(cold.stackId)).toEqual([]);

  const world = await warmWorld();
  await withFixtureTenant(database(), { stackId: world.stackId }, (tx) =>
    corruptCacheRawOn(tx, world.stackId, world.contents[0] ?? "", { triplets: "nope" }),
  );
  const cacheBefore = await stackCacheRows(world.stackId);
  const ledgerBefore = await stackLedgerRows(world.stackId);
  resetStub();
  queueCacheChunkResponders(world.chunks);

  await compileKgOk(app, world.stackId, "?mode=all");

  expect(toolCalls()).toBe(world.chunks);
  expect(await stackCacheRows(world.stackId)).toEqual(cacheBefore);
  expect(await stackLedgerRows(world.stackId)).toEqual(ledgerBefore);
});
