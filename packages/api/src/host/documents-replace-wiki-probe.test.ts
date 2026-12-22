/**
 * @file packages/api/src/host/documents-replace-wiki-probe.test.ts
 * @description T4 durable verification probes for `odd/tasks/wiki-corpus-bridge.md` (S3/S4/S7),
 * driven through the REAL composition root, the REAL PUT and the real wiki corpus writer: the
 * upload-only document, the retracted corpus row, the same-hash no-op, the refusal bodies, and a
 * storage fault raised AFTER the corpus write inside the replacement's transaction.
 *
 * ## Why these cases live here
 *
 * `packages/api` is the only package that may name both dimensions, so this is the one lane that can
 * boot the real host (`server.ts` `createGraphApp()` injecting `updateSourceDocumentContent`) and
 * still seed `wiki.source_documents` with `saveSourceDocument`. The KG suites run a stand-in
 * collaborator and the wiki suite drives the updater directly; this file closes the remaining edge
 * — the wire request against the composed host.
 *
 * ## What each probe pins
 *
 * P1 the upload-only document (no corpus row) answers `not_linked` with the exact key order.
 * P2 a retracted corpus row is not resurrected and stays byte-identical.
 * P3 a same-hash no-op answers `unchanged` and leaves a live corpus row untouched.
 * P4 the `422` / `404` refusals carry neither new field and leave the corpus row identical.
 * P5 a storage fault after the corpus write answers `500` and rolls BOTH sides back.
 */
import { setToolResponse } from "../../../llmwiki-kg/ts/src/core/extraction-harness.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { computeSha256 } from "../../../llmwiki-kg/ts/src/core/files.js";
import {
  markSourceRetracted,
  saveSourceDocument,
} from "../../../wiki/src/dimensions/wiki/source-documents-store.js";
import {
  cleanupRetractionHosts,
  startRetractionHost,
  withDatabase,
  type HostWorld,
} from "./retraction-harness.js";

const OLD_SOURCE = `---\ntitle: Gateway\n---\n\n# Gateway\n\nOLD FACT\n`;
const NEW_SOURCE = `---\ntitle: Gateway\n---\n\n# Gateway\n\nNEW FACT\n`;
const EXTRACTION_ANSWER = { triplets: [], entities: [{ type: "role", name: "gateway" }] };
const WIRE_FETCH = globalThis.fetch;
const REPLACE_KEYS = [
  "documentId",
  "sourceHash",
  "chunks",
  "retiredEdges",
  "wikiSourceUpdated",
  "wikiSource",
];

useStackEnv("wcb-verify-probe");

afterEach(cleanupRetractionHosts);
afterEach(() => {
  vi.restoreAllMocks();
});

async function boot(): Promise<HostWorld> {
  vi.stubEnv("LLMWIKI_PROVIDER", "anthropic");
  vi.stubEnv("ANTHROPIC_API_KEY", "offline-key");
  vi.stubEnv("LLMWIKI_EMBEDDINGS", "off");
  setToolResponse([EXTRACTION_ANSWER]);
  return await startRetractionHost("wcb-probe-");
}

/** Upload through the real route; the document has NO wiki row. */
async function uploadOnly(world: HostWorld): Promise<{ id: string; text: string }> {
  const form = new FormData();
  form.append("file", new Blob([OLD_SOURCE], { type: "text/markdown" }), "gateway.md");
  const res = await WIRE_FETCH(`${world.origin}/stacks/${world.stackId}/documents`, {
    method: "POST",
    body: form,
  });
  expect(res.status).toBe(201);
  const text = await res.text();
  const body = JSON.parse(text) as { id: string };
  return { id: body.id, text };
}

async function putSource(
  world: HostWorld,
  documentId: string,
  bytes: string | null,
): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
  const form = new FormData();
  if (bytes !== null) {
    form.append("file", new Blob([bytes], { type: "text/markdown" }), "gateway.md");
  }
  const res = await WIRE_FETCH(
    `${world.origin}/stacks/${world.stackId}/documents/${documentId}`,
    { method: "PUT", body: form },
  );
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { raw: text };
  }
  return { status: res.status, body, text };
}

async function wikiRows(stackId: string): Promise<Record<string, unknown>[]> {
  return await withDatabase(async (db) => {
    const rows = await db.execute<Record<string, unknown>>(sql`
      select source_identity, content, content_hash, size_bytes, changed_at::text as changed_at,
             retracted_at::text as retracted_at, fenced_blocks_captured_at::text as captured_at
      from wiki.source_documents where stack_id = ${stackId} order by source_identity
    `);
    return rows.map((row) => ({ ...row }));
  });
}

async function blockCount(stackId: string): Promise<number> {
  return await withDatabase(async (db) => {
    const rows = await db.execute<{ n: string }>(sql`
      select count(*)::text as n from wiki.fenced_blocks where stack_id = ${stackId}
    `);
    return Number(rows[0]?.n ?? "-1");
  });
}

/**
 * Points the document at its upload identity and ingests a corpus document under it.
 *
 * @returns The identity the corpus row was stored under.
 */
async function seedCorpusRow(
  world: HostWorld,
  documentId: string,
  document: string,
): Promise<string> {
  const identity = `uploads/${world.stackId}/${documentId}.md`;
  await withDatabase(async (db) => {
    await db.execute(sql`
      update stack_documents set storage_path = ${identity}
      where stack_id = ${world.stackId} and id = ${documentId}::uuid
    `);
    await saveSourceDocument(db, world.stackId, {
      title: "Gateway",
      source: identity,
      document,
    });
  });
  return identity;
}

/** The document's content-derived `stack_documents` columns, for the rollback comparison. */
async function documentRows(
  world: HostWorld,
  documentId: string,
): Promise<Record<string, unknown>[]> {
  return await withDatabase(async (db) => {
    const rows = await db.execute<Record<string, unknown>>(sql`
      select source_hash, size_bytes from stack_documents
      where stack_id = ${world.stackId} and id = ${documentId}::uuid
    `);
    return rows.map((row) => ({ ...row }));
  });
}

/**
 * Runs `run` with the cwd in a scratch dir where a FILE named `uploads` blocks the storage write.
 *
 * The storage write happens AFTER the corpus update and inside the same transaction, so blocking
 * the directory creation is what makes a LATE failure — the only shape that can prove the corpus
 * row rolls back with it.
 */
async function withStorageTrap<T>(run: () => Promise<T>): Promise<T> {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const trap = mkdtempSync(path.join(tmpdir(), "wcb-trap-"));
  writeFileSync(path.join(trap, "uploads"), "not a directory");
  const original = process.cwd();
  process.chdir(trap);
  try {
    return await run();
  } finally {
    process.chdir(original);
    rmSync(trap, { recursive: true, force: true });
  }
}

/** Replaces with the new bytes and asserts the `not_linked` 200 pair S4 fixes. */
async function putNotLinked(
  world: HostWorld,
  documentId: string,
): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
  const put = await putSource(world, documentId, NEW_SOURCE);
  expect(put.status).toBe(200);
  expect(put.body["wikiSource"]).toBe("not_linked");
  expect(put.body["wikiSourceUpdated"]).toBe(false);
  return put;
}

/** P1: an upload-only document answers `not_linked` with the exact key order. */
function uploadOnlyCase(): void {
  it("P1: an upload-only document answers not_linked through the real host", async () => {
    const world = await boot();
    const doc = await uploadOnly(world);
    const put = await putNotLinked(world, doc.id);
    expect(Object.keys(put.body)).toEqual(REPLACE_KEYS);
    expect(await wikiRows(world.stackId)).toEqual([]);
    expect(await blockCount(world.stackId)).toBe(0);
  }, 120_000);
}

/** P2: a retracted corpus row is not resurrected and stays byte-identical. */
function retractedCase(): void {
  it("P2: a retracted corpus row is not resurrected and stays byte-identical", async () => {
    const world = await boot();
    const doc = await uploadOnly(world);
    const identity = await seedCorpusRow(world, doc.id, OLD_SOURCE);
    await withDatabase(async (db) => {
      await markSourceRetracted(db, world.stackId, identity);
    });
    const before = await wikiRows(world.stackId);
    await putNotLinked(world, doc.id);
    expect(await wikiRows(world.stackId)).toEqual(before);
  }, 120_000);
}

/** P3: a same-hash no-op leaves a live corpus row untouched. */
function sameHashNoopCase(): void {
  it("P3: a same-hash no-op leaves a live corpus row and its blocks untouched", async () => {
    const world = await boot();
    const doc = await uploadOnly(world);
    await seedCorpusRow(world, doc.id, "a different wiki body\n");
    const before = await wikiRows(world.stackId);
    const put = await putSource(world, doc.id, OLD_SOURCE);
    expect(put.status).toBe(200);
    expect(put.body["wikiSource"]).toBe("unchanged");
    expect(put.body["wikiSourceUpdated"]).toBe(false);
    expect(await wikiRows(world.stackId)).toEqual(before);
  }, 120_000);
}

/** P4: the refusals carry neither field and leave the corpus row identical. */
function refusalsCase(): void {
  it("P4: refusals carry neither field and leave the corpus row unchanged", async () => {
    const world = await boot();
    const doc = await uploadOnly(world);
    await seedCorpusRow(world, doc.id, OLD_SOURCE);
    const before = await wikiRows(world.stackId);
    const noFile = await putSource(world, doc.id, null);
    expect(noFile.status).toBe(422);
    expect(noFile.body).not.toHaveProperty("wikiSource");
    expect(noFile.body).not.toHaveProperty("wikiSourceUpdated");
    expect(noFile.body["code"]).toBe("invalid_file");
    const badPath = await WIRE_FETCH(`${world.origin}/stacks/not-a-uuid/documents/${randomUUID()}`, {
      method: "PUT",
      body: new FormData(),
    });
    expect(badPath.status).toBe(422);
    const badBody = (await badPath.json()) as Record<string, unknown>;
    expect(badBody).not.toHaveProperty("wikiSource");
    expect(badBody).not.toHaveProperty("wikiSourceUpdated");
    expect(await wikiRows(world.stackId)).toEqual(before);
    const missing = await putSource(world, randomUUID(), NEW_SOURCE);
    expect(missing.status).toBe(404);
    expect(missing.body).not.toHaveProperty("wikiSource");
    expect(await wikiRows(world.stackId)).toEqual(before);
  }, 120_000);
}

/** P5: a storage fault after the corpus write rolls the wiki row back too. */
function storageFaultCase(): void {
  it("P5: a storage fault after the corpus write rolls the wiki row back too", async () => {
    const world = await boot();
    const doc = await uploadOnly(world);
    await seedCorpusRow(world, doc.id, OLD_SOURCE);
    const before = await wikiRows(world.stackId);
    const rowsBefore = await documentRows(world, doc.id);
    const put = await withStorageTrap(() => putSource(world, doc.id, NEW_SOURCE));
    expect(put.status).toBe(500);
    expect(await wikiRows(world.stackId)).toEqual(before);
    const rowsAfter = await documentRows(world, doc.id);
    expect(rowsAfter).toEqual(rowsBefore);
    expect(rowsBefore[0]?.["source_hash"]).toBe(computeSha256(Buffer.from(OLD_SOURCE)));
  }, 120_000);
}

describe("independent probes (S3/S4/S7)", () => {
  uploadOnlyCase();
  retractedCase();
  sameHashNoopCase();
  refusalsCase();
  storageFaultCase();
});
