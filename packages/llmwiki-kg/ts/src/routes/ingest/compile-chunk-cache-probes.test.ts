/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-chunk-cache-probes.test.ts
 * @description Verifier probes for T4 (S4): the L2 cache key is tenant-scoped and covers the
 * admission contract (`prompt_version`), and a cold changed-mode compile produces full
 * attribution/evidence/classification rows identical to a mode-all compile.
 */
import "../../core/extraction-provider-env.js";

import { sql } from "drizzle-orm";
import type { Express } from "express";
import { expect, it } from "vitest";

import { toolCalls } from "../../core/extraction-harness.js";
import {
  normalizeRows,
  queueCacheChunkResponders,
} from "../../core/chunk-extraction-cache-test-fixtures.js";
import { database, skipReason, useDomainPrefix } from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  compileKgOk,
  resetStub,
  seededCacheWorld,
  stackCacheRows,
  stackLedgerRows,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";
import { compileDocumentOk } from "./compile-test-helpers.js";

useDomainPrefix("compile-chunk-cache-probes");
const test = it.skipIf(skipReason !== false);

/** The fixture app, adopted from the shared compile-kg lifecycle. */
let app: Express;
useCompileKgSuite((next) => { app = next; });

/** Every normalized row of one tenant-scoped table for one Stack. */
async function tableRows(table: string, stackId: string): Promise<unknown[]> {
  const rows = await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute<{ row: Record<string, unknown> }>(
      sql.raw(`select to_jsonb(t) as row from ${table} t where stack_id = '${stackId}' order by to_jsonb(t)::text`),
    ),
  );
  return normalizeRows(rows.map((r) => r.row));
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
  const a = await seededCacheWorld(app, "a.txt");
  const b = await seededCacheWorld(app, "b.txt");
  resetStub();
  queueCacheChunkResponders(a.chunks);
  await compileKgOk(app, a.stackId, "?mode=changed");
  expect(toolCalls()).toBe(a.chunks);
  expect(await stackCacheRows(b.stackId)).toEqual([]);
  resetStub();
  queueCacheChunkResponders(b.chunks);
  const body = await compileKgOk(app, b.stackId, "?mode=changed");
  expect(body.documents[0]?.status).toBe("compiled");
  expect(toolCalls()).toBe(b.chunks);
});

test("probe: changing the admission contract (prompt_version) invalidates a warm L2 hit", async () => {
  const w = await seededCacheWorld(app, "c.txt");
  resetStub();
  queueCacheChunkResponders(w.chunks);
  await compileDocumentOk(app, w.stackId, w.documentId, "?ontology_contract=persist&mode=changed");
  expect(toolCalls()).toBe(w.chunks);
  resetStub();
  queueCacheChunkResponders(w.chunks);
  const second = await compileDocumentOk(app, w.stackId, w.documentId, "?mode=changed");
  expect(toolCalls()).toBe(w.chunks);
  expect(second.body.entities_extracted).toBeGreaterThan(0);
  const ledger = await stackLedgerRows(w.stackId);
  expect(ledger.length).toBe(2);
  expect(new Set(ledger.map((r) => r.prompt_version)).size).toBe(2);
});

test("probe: full attribution/evidence/classification rows equal all vs changed cold", async () => {
  const a = await seededCacheWorld(app, "d.txt");
  const b = await seededCacheWorld(app, "e.txt");
  resetStub();
  queueCacheChunkResponders(a.chunks);
  await compileKgOk(app, a.stackId, "?mode=all");
  resetStub();
  queueCacheChunkResponders(b.chunks);
  await compileKgOk(app, b.stackId, "?mode=changed");
  await expectTablesEqual(b.stackId, a.stackId);
});
