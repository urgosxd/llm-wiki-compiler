/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-chunk-cache-header.test.ts
 * @description Header-driven cache behaviour through the compile routes (S2, S6.3): renaming the
 * document changes every chunk header and content hash, which misses L2 and invalidates the L1
 * ledger while the version columns stay identical (no prompt_version bump, no L2 key shape change);
 * an identical content+header run skips on L1 and still hits L2 without an L1 row; an L1 hit with
 * one unusable L2 raw row compiles instead of skipping unchanged; and `mode:"all"` ignores both
 * cache levels on the stack and document routes.
 */
import "../../core/extraction-provider-env.js";

import { createHash } from "node:crypto";

import type { Express } from "express";
import { expect, it } from "vitest";

import {
  CACHE_BODY,
  cacheAnswerFor,
  corruptCacheRawOn,
  deleteLedgerOn,
  queueCacheChunkResponders,
} from "../../core/chunk-extraction-cache-test-fixtures.js";
import { toolCalls } from "../../core/extraction-harness.js";
import { documentChunksHash } from "../../core/extraction-versions.js";
import { composeSectionChunks } from "../../core/section-chunking.js";
import {
  COMPILE_RESPONSE_KEYS,
  database,
  skipReason,
  stackFingerprint,
  useDomainPrefix,
} from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  chunkRowsOf,
  compileKgOk,
  documentLedgerRows,
  renameDocumentAndReingest,
  resetStub,
  seededCacheWorld,
  stackCacheRows,
  stackLedgerRows,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import type { CacheWorld, CompileKgBody } from "./compile-kg-fixtures.js";
import {
  SKIPPED_ENTRY_KEYS,
  compileDocumentOk,
  expectTotals,
  withoutDuration,
} from "./compile-test-helpers.js";

useDomainPrefix("compile-chunk-cache-header");

/** The `it` every case here uses, skipped only when this process has no database. */
const test = it.skipIf(skipReason !== false);

/** The new document filename every rename case stores, and the title it feeds the chunk header. */
const RENAMED_TITLE = "renamed-cache.txt";

/** The three version columns of a ledger or cache row, as one comparable triple. */
type VersionedRow = {
  readonly model_version: string;
  readonly prompt_version: string;
  readonly ontology_version: string;
};

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

/** Projects the three version columns of one row, tolerating an absent row. */
function versionsOf(row: VersionedRow | undefined): readonly (string | undefined)[] {
  return [row?.model_version, row?.prompt_version, row?.ontology_version];
}

/** The stored content hash contract: SHA-256 hex of the UTF-8 chunk content. */
function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/** Compiles the Stack in changed mode and asserts its first document compiled cleanly. */
async function compileChangedCompiled(stackId: string): Promise<CompileKgBody> {
  const body = await compileKgOk(app, stackId, "?mode=changed");
  expect(body.documents[0]?.status).toBe("compiled");
  expect(body.documents[0]?.reason).toBeUndefined();
  return body;
}

/** Creates a seeded world, cold-compiles it in changed mode, and empties the call recorder. */
async function warmWorld(name = "cache.txt"): Promise<CacheWorld> {
  const world = await seededCacheWorld(app, name);
  resetStub();
  queueCacheChunkResponders(world.chunks);
  await compileKgOk(app, world.stackId, "?mode=changed");
  expect(toolCalls()).toBe(world.chunks);
  resetStub();
  return world;
}

/** Deletes one document's L1 ledger row under its Stack's tenant binding. */
async function dropLedger(stackId: string, documentId: string): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) => deleteLedgerOn(tx, stackId, documentId));
}

/** Corrupts one cached raw payload under its Stack's tenant binding, so a read would repair it. */
async function corruptRaw(stackId: string, contentHash: string): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    corruptCacheRawOn(tx, stackId, contentHash, { triplets: "nope" }),
  );
}

test("renaming the document changes every header and misses L2 while L1 updates in place", async () => {
  const world = await warmWorld("header.txt");
  const oldRows = await chunkRowsOf(world.stackId, world.documentId);
  const before = await documentLedgerRows(world.stackId, world.documentId);
  await renameDocumentAndReingest(app, world.stackId, world.documentId, RENAMED_TITLE);
  const newRows = await chunkRowsOf(world.stackId, world.documentId);
  const expected = composeSectionChunks(CACHE_BODY, { title: RENAMED_TITLE });
  expect(newRows.map((row) => row.content)).toEqual(expected);
  expect(newRows.map((row) => row.contentHash)).toEqual(expected.map(sha256));
  const newHashes = newRows.map((row) => row.contentHash);
  expect(documentChunksHash(newHashes)).not.toBe(before[0]?.chunks_hash);
  resetStub();
  queueCacheChunkResponders(world.chunks);

  const body = await compileChangedCompiled(world.stackId);

  expect(toolCalls()).toBe(world.chunks);
  expectTotals(body.totals, {
    documents: 1, compiled: 1, skipped: 0, failed: 0, findingsCreated: 0,
    reusedChunks: 0, extractedChunks: world.chunks, skippedDocuments: 0,
  });
  const ledger = await stackLedgerRows(world.stackId);
  expect(ledger).toHaveLength(1);
  expect(ledger[0]?.chunks_hash).toBe(documentChunksHash(newHashes));
  expect(versionsOf(ledger[0])).toEqual(versionsOf(before[0]));
  const cache = await stackCacheRows(world.stackId);
  const oldHashes = oldRows.map((row) => row.contentHash);
  expect(cache).toHaveLength(world.chunks * 2);
  expect(cache.map((row) => row.content_hash).sort()).toEqual([...oldHashes, ...newHashes].sort());
  for (const row of cache) expect(versionsOf(row)).toEqual(versionsOf(before[0]));
});

test("the document route reports the renamed world as fully extracted with no reuse", async () => {
  const world = await warmWorld("header-doc.txt");
  await renameDocumentAndReingest(app, world.stackId, world.documentId, RENAMED_TITLE);
  resetStub();
  queueCacheChunkResponders(world.chunks);

  const response = await compileDocumentOk(app, world.stackId, world.documentId, "?mode=changed");

  expect(Object.keys(response.body as Record<string, unknown>)).toEqual([...COMPILE_RESPONSE_KEYS]);
  expect(response.body.chunks_read).toBe(world.chunks);
  expect(response.body.extracted_chunks).toBe(world.chunks);
  expect(response.body.reused_chunks).toBe(0);
  expect(toolCalls()).toBe(world.chunks);
  const rows = await chunkRowsOf(world.stackId, world.documentId);
  const ledger = await documentLedgerRows(world.stackId, world.documentId);
  expect(ledger).toHaveLength(1);
  expect(ledger[0]?.chunks_hash).toBe(documentChunksHash(rows.map((row) => row.contentHash)));
});

test("an identical content+header rerun skips on L1 with zero calls and no writes", async () => {
  const world = await warmWorld("stable.txt");
  const ledgerBefore = await documentLedgerRows(world.stackId, world.documentId);
  const cacheBefore = await stackCacheRows(world.stackId);
  const fingerprint = await stackFingerprint(world.stackId);
  resetStub();

  const body = await compileKgOk(app, world.stackId, "?mode=changed");

  const entry = body.documents[0] ?? {};
  expect(Object.keys(entry)).toEqual(SKIPPED_ENTRY_KEYS);
  expect(withoutDuration(entry)).toEqual({
    documentId: world.documentId,
    filename: "stable.txt",
    status: "skipped",
    reason: "unchanged",
  });
  expect(toolCalls()).toBe(0);
  expectTotals(body.totals, {
    documents: 1, compiled: 0, skipped: 1, failed: 0, findingsCreated: 0,
    reusedChunks: world.chunks, extractedChunks: 0, skippedDocuments: 1,
  });
  expect(await stackFingerprint(world.stackId)).toEqual(fingerprint);
  expect(await documentLedgerRows(world.stackId, world.documentId)).toEqual(ledgerBefore);
  expect(await stackCacheRows(world.stackId)).toEqual(cacheBefore);
});

test("deleting the L1 row separates the L2 hit from the L1 skip on both routes", async () => {
  const world = await warmWorld("l2-hit.txt");
  const before = await documentLedgerRows(world.stackId, world.documentId);
  await dropLedger(world.stackId, world.documentId);
  resetStub();

  const stacked = await compileKgOk(app, world.stackId, "?mode=changed");

  expect(stacked.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(0);
  expectTotals(stacked.totals, {
    documents: 1, compiled: 1, skipped: 0, failed: 0, findingsCreated: 0,
    reusedChunks: world.chunks, extractedChunks: 0, skippedDocuments: 0,
  });
  const rewritten = await documentLedgerRows(world.stackId, world.documentId);
  expect(rewritten).toHaveLength(1);
  expect(rewritten[0]?.chunks_hash).toBe(before[0]?.chunks_hash);
  expect(versionsOf(rewritten[0])).toEqual(versionsOf(before[0]));
  await dropLedger(world.stackId, world.documentId);
  resetStub();

  const single = await compileDocumentOk(app, world.stackId, world.documentId, "?mode=changed");

  expect(single.body.reused_chunks).toBe(world.chunks);
  expect(single.body.extracted_chunks).toBe(0);
  expect(toolCalls()).toBe(0);
  const again = await documentLedgerRows(world.stackId, world.documentId);
  expect(again[0]?.chunks_hash).toBe(before[0]?.chunks_hash);
});

test("an L1 hit with one unusable L2 raw row compiles instead of skipping unchanged", async () => {
  const world = await warmWorld("matiz.txt");
  const rows = await chunkRowsOf(world.stackId, world.documentId);
  await corruptRaw(world.stackId, rows[0]?.contentHash ?? "");
  resetStub();
  queueCacheChunkResponders(1, () => cacheAnswerFor(0));

  const body = await compileChangedCompiled(world.stackId);

  expect(toolCalls()).toBe(1);
  expectTotals(body.totals, {
    documents: 1, compiled: 1, skipped: 0, failed: 0, findingsCreated: 0,
    reusedChunks: world.chunks - 1, extractedChunks: 1, skippedDocuments: 0,
  });
  const repaired = await stackCacheRows(world.stackId);
  const repairedRow = repaired.find((row) => row.content_hash === rows[0]?.contentHash);
  expect(repairedRow?.raw).toEqual(cacheAnswerFor(0));
});

test("mode all ignores both cache levels on the stack and document routes", async () => {
  const world = await warmWorld("mode-all.txt");
  const rows = await chunkRowsOf(world.stackId, world.documentId);
  await corruptRaw(world.stackId, rows[0]?.contentHash ?? "");
  const cacheBefore = await stackCacheRows(world.stackId);
  const corrupted = cacheBefore.find((row) => row.content_hash === rows[0]?.contentHash);
  expect(corrupted?.raw).toEqual({ triplets: "nope" });
  const ledgerBefore = await stackLedgerRows(world.stackId);
  resetStub();
  queueCacheChunkResponders(world.chunks);

  const stacked = await compileKgOk(app, world.stackId, "?mode=all");

  expect(toolCalls()).toBe(world.chunks);
  expectTotals(stacked.totals, {
    documents: 1, compiled: 1, skipped: 0, failed: 0, findingsCreated: 0,
    reusedChunks: 0, extractedChunks: world.chunks, skippedDocuments: 0,
  });
  expect(await stackCacheRows(world.stackId)).toEqual(cacheBefore);
  expect(await stackLedgerRows(world.stackId)).toEqual(ledgerBefore);
  resetStub();
  queueCacheChunkResponders(world.chunks);

  const single = await compileDocumentOk(app, world.stackId, world.documentId, "?mode=all");

  expect(toolCalls()).toBe(world.chunks);
  expect(single.body.chunks_read).toBe(world.chunks);
  expect(single.body.reused_chunks).toBe(0);
  expect(single.body.extracted_chunks).toBe(world.chunks);
  expect(await stackCacheRows(world.stackId)).toEqual(cacheBefore);
  expect(await stackLedgerRows(world.stackId)).toEqual(ledgerBefore);
});
