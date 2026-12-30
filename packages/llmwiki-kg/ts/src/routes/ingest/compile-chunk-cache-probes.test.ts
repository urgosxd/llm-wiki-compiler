/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-chunk-cache-probes.test.ts
 * @description Verifier probes for T4 (S4): the L2 cache key is tenant-scoped and covers the
 * admission contract (`prompt_version`), and a cold changed-mode compile produces full
 * attribution/evidence/classification rows identical to a mode-all compile.
 */
import "../../core/extraction-provider-env.js";

import { sql } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import { toolCalls } from "../../core/extraction-harness.js";
import {
  CACHE_BODY,
  cacheRowsOn,
  declareCacheOntologyOn,
  queueCacheChunkResponders,
} from "../../core/chunk-extraction-cache-test-fixtures.js";
import { compileUrl, createStack, database, skipReason, useDomainPrefix } from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import { chunkRowsOf, compileKgUrl, ingestStored, resetStub, useCompileKgSuite } from "./compile-kg-fixtures.js";

useDomainPrefix("compile-chunk-cache-probes");
const test = it.skipIf(skipReason !== false);

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => { app = next; });

/** Creates a declared Stack, ingests the representative body and reports its chunk count. */
async function world(name: string): Promise<{ stackId: string; documentId: string; chunks: number }> {
  const stackId = await createStack();
  await withFixtureTenant(database(), { stackId }, (tx) => declareCacheOntologyOn(tx, stackId));
  const documentId = await ingestStored(app, stackId, CACHE_BODY, name);
  const chunks = (await chunkRowsOf(stackId, documentId)).length;
  return { stackId, documentId, chunks };
}

/** Normalizes row ids and clocks, then sorts so two Stacks' rows compare semantically. */
function normRows(rows: readonly Record<string, unknown>[]): unknown[] {
  const text = JSON.stringify(rows);
  const parsed: unknown = JSON.parse(
    text
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
      .replace(/"[0-9]{4}-[0-9]{2}-[0-9]{2}T[^"]*"/g, '"<ts>"'),
  );
  return (parsed as unknown[]).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
}

/** Every normalized row of one tenant-scoped table for one Stack. */
async function tableRows(table: string, stackId: string): Promise<unknown[]> {
  const rows = await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute<{ row: Record<string, unknown> }>(
      sql.raw(`select to_jsonb(t) as row from ${table} t where stack_id = '${stackId}' order by to_jsonb(t)::text`),
    ),
  );
  return normRows(rows.map((r) => r.row));
}

/** The five tables the full-row differential compares. */
const PROBE_TABLES = [
  "kg_evidence",
  "entity_source_documents",
  "kg_classification_log",
  "ontology_entities",
  "ontology_relationships",
] as const;

/** Asserts every probed table holds identical normalized rows on both Stacks. */
async function expectTablesEqual(leftStackId: string, rightStackId: string): Promise<void> {
  for (const table of PROBE_TABLES) {
    expect(await tableRows(table, leftStackId), table).toEqual(await tableRows(table, rightStackId));
  }
}

test("probe: cache rows are tenant-scoped; an identical body on a second Stack misses L2", async () => {
  const a = await world("a.txt");
  const b = await world("b.txt");
  resetStub();
  queueCacheChunkResponders(a.chunks);
  await request(app).post(`${compileKgUrl(a.stackId)}?mode=changed`).expect(200);
  expect(toolCalls()).toBe(a.chunks);
  expect(await withFixtureTenant(database(), { stackId: b.stackId }, (tx) => cacheRowsOn(tx, b.stackId))).toEqual([]);
  resetStub();
  queueCacheChunkResponders(b.chunks);
  const body = await request(app).post(`${compileKgUrl(b.stackId)}?mode=changed`).expect(200);
  expect(body.body.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(b.chunks);
});

test("probe: changing the admission contract (prompt_version) invalidates a warm L2 hit", async () => {
  const w = await world("c.txt");
  resetStub();
  queueCacheChunkResponders(w.chunks);
  await request(app).post(compileUrl(w.stackId, w.documentId, "?ontology_contract=persist&mode=changed")).expect(200);
  expect(toolCalls()).toBe(w.chunks);
  resetStub();
  queueCacheChunkResponders(w.chunks);
  const second = await request(app).post(compileUrl(w.stackId, w.documentId, "?mode=changed")).expect(200);
  expect(toolCalls()).toBe(w.chunks);
  expect(second.body.entities_extracted).toBeGreaterThan(0);
  const ledger = await withFixtureTenant(database(), { stackId: w.stackId }, (tx) =>
    tx.execute<{ prompt_version: string }>(sql`select prompt_version from kg_document_compiles`),
  );
  expect(ledger.length).toBe(2);
  expect(new Set(ledger.map((r) => r.prompt_version)).size).toBe(2);
});

test("probe: full attribution/evidence/classification rows equal all vs changed cold", async () => {
  const a = await world("d.txt");
  const b = await world("e.txt");
  resetStub();
  queueCacheChunkResponders(a.chunks);
  await request(app).post(`${compileKgUrl(a.stackId)}?mode=all`).expect(200);
  resetStub();
  queueCacheChunkResponders(b.chunks);
  await request(app).post(`${compileKgUrl(b.stackId)}?mode=changed`).expect(200);
  await expectTablesEqual(b.stackId, a.stackId);
});
