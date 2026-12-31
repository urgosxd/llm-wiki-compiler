/**
 * @file test/dimensions/chunk-section-context-reuse.test.ts
 * @description T4 / S3, S6.2 at reuse level: renaming ONE section heading changes the hashes
 * of that section's chunks only, so a re-ingest re-extracts exactly those chunks, reuses the
 * rest, and adds only their hashes to the chunk-hash ledger.
 *
 * ## Why the dimension is driven directly, with the shipped ledger reader
 *
 * The source identity is stated explicitly so the renamed document lands on the SAME ledger
 * key; a digest-derived source would name a different source and nothing could be reused.
 * The dimension itself is the shipped one, with the shipped ledger statements injected
 * through `createLedgerReader` over this suite's database -- no KG symbol is imported,
 * because `test/**` may not reach `@repo/kg`.
 *
 * ## Why both the summary and the ledger are read
 *
 * The summary is the only per-document signal a caller sees; the ledger is the durable
 * record the skip reads. Asserting both is what proves the reuse split is the real one:
 * the renamed section's hashes are the only new ledger rows, and every unaffected stored
 * chunk stays byte-identical.
 *
 * ## Why the real database
 *
 * The ledger lives in Postgres, so a mocked store would prove only that the mock skips.
 * The suite is guarded by the house database-skip pattern and never sets
 * `LLMWIKI_TEST_ALLOW_NO_DATABASE`.
 */

import "./kg-runtime-provider-env.js";

import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { createLedgerReader } from "../../packages/wiki/src/dimensions/kg/chunk-reuse.js";
import { createKgDimension } from "../../packages/wiki/src/dimensions/kg/index.js";
import { compileWith } from "../fixtures/kg-compile-document.js";
import type { Dimension, DimensionInput } from "../../packages/wiki/src/dimensions/types.js";
import {
  chatRequestCount,
  clearCapturedRequests,
  installKgProviderStub,
  uninstallKgProviderStub,
} from "../fixtures/kg-provider-fetch.js";
import { DATABASE_URL, createKgPostgresHarness } from "../fixtures/kg-postgres.js";

const harness = await createKgPostgresHarness("chunk-section-context-reuse");
const { db, stackId, reachable } = harness;

afterAll(async () => {
  await harness.cleanup();
});

beforeEach(() => {
  clearCapturedRequests();
  installKgProviderStub();
});

afterEach(() => uninstallKgProviderStub());

/** Long enough for two real compiles over the provider double. */
const TEST_TIMEOUT_MS = 180_000;

/** The source identity every run is keyed by, shared across the rename. */
const SOURCE = "https://example.test/chunk-section-context-reuse";

/** The document title the chunk headers carry; unchanged by the heading rename. */
const TITLE = "Manual de operaciones";

/** The shipped ledger reader over this suite's database, used for both the run and reads. */
const readLedger = createLedgerReader(async (_databaseUrl, work) => await db.transaction(work));

/** One `document_chunks` row as the rename comparison reads it. */
interface ChunkRow {
  readonly chunkIndex: number;
  readonly content: string;
  readonly contentHash: string;
}

/** What one dimension run cost and reported. */
interface Run {
  readonly chunkCount: number;
  readonly chatRequests: number;
  readonly summary: string;
}

/** Everything the rename comparison reads, taken once in order. */
interface Sequence {
  readonly fresh: Run;
  readonly renamed: Run;
  readonly ledgerBefore: ReadonlySet<string>;
  readonly ledgerAfter: ReadonlySet<string>;
  readonly chunksBefore: readonly ChunkRow[];
  readonly chunksAfter: readonly ChunkRow[];
}

/** Hex SHA-256 of one stored chunk's exact bytes. */
function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The value of a header line `prefix:` in `content`, or the empty string when absent. */
function headerValue(content: string, prefix: "document" | "section"): string {
  const line = content.split("\n").find((candidate) => candidate.startsWith(`${prefix}: `));
  return line?.slice(`${prefix}: `.length) ?? "";
}

/** The stored rows whose `section:` header names `path` exactly. */
function sectionRows(rows: readonly ChunkRow[], path: string): ChunkRow[] {
  return rows.filter((row) => headerValue(row.content, "section") === path);
}

/** Indices of the stored rows whose `section:` header names `path` exactly. */
function indicesWithPath(rows: readonly ChunkRow[], path: string): number[] {
  return rows.flatMap((row, index) =>
    headerValue(row.content, "section") === path ? [index] : [],
  );
}

/** A repeated sentence block: enough prose to cross one 1024-token chunk. */
function block(word: string, count: number): string {
  return Array.from(
    { length: count },
    (_, index) => `${word} ${String(index)} del equipo operativo.`,
  ).join(" ");
}

/** Multi-section markdown whose affected heading has a same-token-cost rename. */
function manualDocument(affectedHeading = "Horarios"): string {
  return [
    "# Manual",
    "",
    "Resumen operativo del manual.",
    "",
    `## ${affectedHeading}`,
    "",
    block("Horario", 120),
    "",
    block("Turno", 100),
    "",
    "## Equipos",
    "",
    block("Equipo", 60),
    "",
    "## Cierre",
    "",
    block("Cierre", 60),
  ].join("\n");
}

/** The document one run is asked to ingest. */
function dimensionInput(body: string): DimensionInput {
  return { source: SOURCE, title: TITLE, document: `# ${TITLE}\n\n${body}\n`, body };
}

/** The kg dimension as a deployment builds it, with the shipped ledger reader injected. */
function kgDimension(): Dimension {
  return createKgDimension({
    stackId,
    stackName: "section context reuse",
    databaseUrl: DATABASE_URL,
    loadOntology: async () => undefined,
    readExtractedChunkHashes: readLedger,
  });
}

/** How many chunks a prepared handle carries, through the port's opaque token. */
function chunkCountOf(handle: unknown): number {
  const chunks = (handle as { chunks?: unknown } | null | undefined)?.chunks;
  return Array.isArray(chunks) ? chunks.length : 0;
}

/** Persist and compile one body through the shipped dimension. */
async function runDimension(body: string): Promise<Run> {
  clearCapturedRequests();
  const dimension = kgDimension();
  const prepared = await dimension.prepare(dimensionInput(body));
  const compiled = await compileWith(dimension, prepared);
  return {
    chunkCount: chunkCountOf(prepared.handle),
    chatRequests: chatRequestCount(),
    summary: compiled.summary,
  };
}

/** Every stored chunk row of this suite's document, in chunk-index order. */
async function storedChunks(): Promise<ChunkRow[]> {
  const rows = await db.execute<Record<string, unknown>>(sql`
    select chunk_index, content, content_hash
    from document_chunks
    where stack_id = ${stackId}
      and document_id = (
        select id from stack_documents where stack_id = ${stackId} and storage_path = ${SOURCE}
      )
    order by chunk_index
  `);
  return rows.map((row) => ({
    chunkIndex: Number(row["chunk_index"]),
    content: String(row["content"]),
    contentHash: String(row["content_hash"]),
  }));
}

/** The fresh run and the renamed run, with ledger and row snapshots between them. */
async function buildSequence(): Promise<Sequence> {
  const fresh = await runDimension(manualDocument());
  const ledgerBefore = await readLedger(stackId, SOURCE);
  const chunksBefore = await storedChunks();
  const renamed = await runDimension(manualDocument("Jornadas"));
  const ledgerAfter = await readLedger(stackId, SOURCE);
  const chunksAfter = await storedChunks();
  return { fresh, renamed, ledgerBefore, ledgerAfter, chunksBefore, chunksAfter };
}

/** The sequence, taken once for the whole file. */
let cachedSequence: Promise<Sequence> | undefined;

/**
 * The sequenced snapshots, memoized.
 *
 * @returns The fresh run, the renamed run and both ledger/row states.
 */
function sequence(): Promise<Sequence> {
  cachedSequence ??= buildSequence();
  return cachedSequence;
}

describe.skipIf(!reachable)("the reuse ledger across a section heading rename", () => {
  it("extracts and records every chunk on the fresh run", async () => {
    const run = await sequence();
    const count = run.fresh.chunkCount;

    expect(count).toBeGreaterThan(2);
    expect(run.fresh.chatRequests).toBe(count);
    expect(run.fresh.summary).toBe(`kg:${String(count)} chunks, 3 entities`);
    expect(run.chunksBefore).toHaveLength(count);
    expect(run.chunksBefore.map((row) => row.chunkIndex)).toEqual(
      run.chunksBefore.map((_, index) => index),
    );
    expect(new Set(run.chunksBefore.map((row) => row.contentHash))).toEqual(
      new Set(run.ledgerBefore),
    );
    expect(sectionRows(run.chunksBefore, "Manual > Horarios")).toHaveLength(2);
  }, TEST_TIMEOUT_MS);

  it("re-extracts exactly the renamed section's chunks and reuses the rest", async () => {
    const run = await sequence();
    const count = run.fresh.chunkCount;

    expect(run.renamed.chunkCount).toBe(count);
    expect(run.renamed.chatRequests).toBe(2);
    expect(run.renamed.summary).toBe(
      `kg:${String(count)} chunks, 3 entities, ${String(count - 2)} chunks reused, 2 chunks extracted`,
    );
  }, TEST_TIMEOUT_MS);
});

describe.skipIf(!reachable)("the ledger and stored rows across a heading rename", () => {
  it("adds exactly the renamed section chunk hashes to the ledger", async () => {
    const run = await sequence();
    const added = [...run.ledgerAfter].filter((hash) => !run.ledgerBefore.has(hash));
    const renamedRows = sectionRows(run.chunksAfter, "Manual > Jornadas");

    expect(renamedRows).toHaveLength(2);
    expect(added).toHaveLength(2);
    expect(new Set(added)).toEqual(new Set(renamedRows.map((row) => row.contentHash)));
    expect(run.ledgerAfter.size).toBe(run.ledgerBefore.size + 2);
    for (const row of run.chunksAfter) {
      expect(row.contentHash).toBe(sha256(row.content));
    }
  }, TEST_TIMEOUT_MS);

  it("keeps every unaffected stored chunk byte-identical across the rename", async () => {
    const run = await sequence();
    const affected = indicesWithPath(run.chunksBefore, "Manual > Horarios");
    const untouched = run.chunksBefore.filter((_, index) => !affected.includes(index));

    expect(run.chunksAfter).toHaveLength(run.chunksBefore.length);
    expect(untouched.length).toBeGreaterThan(1);
    for (const row of untouched) {
      const index = run.chunksBefore.indexOf(row);
      expect(run.chunksAfter[index]).toEqual(row);
      expect(headerValue(row.content, "document")).toBe(TITLE);
    }
  }, TEST_TIMEOUT_MS);
});

describe.skipIf(!reachable)("the affected stored rows across a heading rename", () => {
  it("rewrites the affected section path and hash for those chunks", async () => {
    const run = await sequence();
    const beforeRows = sectionRows(run.chunksBefore, "Manual > Horarios");
    const afterRows = sectionRows(run.chunksAfter, "Manual > Jornadas");
    const beforeHashes = beforeRows.map((row) => row.contentHash);

    expect(run.chunksAfter).toHaveLength(run.chunksBefore.length);
    expect(beforeRows).toHaveLength(2);
    expect(afterRows).toHaveLength(2);
    expect(sectionRows(run.chunksAfter, "Manual > Horarios")).toHaveLength(0);
    for (const row of afterRows) {
      expect(headerValue(row.content, "document")).toBe(TITLE);
      expect(row.contentHash).toBe(sha256(row.content));
      expect(beforeHashes).not.toContain(row.contentHash);
    }
  }, TEST_TIMEOUT_MS);
});