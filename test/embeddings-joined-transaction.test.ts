/**
 * @file test/embeddings-joined-transaction.test.ts
 * @description T5 (S3, S6): the index write joins the CALLER's transaction.
 *
 * ## The property, and why these cases are shaped the way they are
 *
 * S3 says blocks die with their source "in the same transaction as its pages", which
 * is unachievable while the index write opens a transaction of its own: two commits,
 * so one can land and the other fail. The property under test is therefore **the page
 * write and the index write are ONE commit**, and the cases below are the ones that a
 * correct-looking implementation with an inner `db.transaction` cannot pass:
 *
 *  1. A caller that ROLLS BACK after a SUCCESSFUL index write leaves no index rows
 *     behind. An inner transaction commits on another pooled connection, so its rows
 *     survive the caller's rollback; a joined write is undone with the pages. This is
 *     the discriminator — note that a FAILING index write alone is not one, because
 *     the throw rolls the caller's transaction back either way.
 *  2. A failing refresh must PROPAGATE into the caller's transaction instead of being
 *     swallowed to a warning. A swallow leaves the pages committed and the index
 *     missing, which is exactly the hole S3 closes.
 *  3. The write is usable whether or not a transaction is already open, and when one
 *     is open it does not re-enter: a row the caller has already touched, uncommitted,
 *     does not block it.
 *
 * Everything is asserted through the public surface (`writeEmbeddingStoreToDb`,
 * `databaseEmbeddingLocation`, `refreshEmbeddingsDrainingPending`) and read back
 * through the public reader, never by inspecting internal state.
 */

import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createKgPostgresHarness, type KgPostgresHarness } from "./fixtures/kg-postgres.js";
import { provisionStack } from "./fixtures/stack-harness.js";
import { writeEmbeddingStoreToDb } from "../packages/wiki/src/utils/embeddings-database-write.js";
import {
  databaseEmbeddingLocation,
  readEmbeddingStoreFromDb,
} from "../packages/wiki/src/utils/embeddings-database.js";
import { toPage } from "../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { upsertStoredPage } from "../packages/wiki/src/dimensions/wiki/page-store.js";
import { refreshEmbeddingsDrainingPending } from "../packages/wiki/src/utils/embeddings-refresh.js";
import * as embeddings from "../packages/wiki/src/utils/embeddings.js";
import * as output from "../packages/wiki/src/utils/output.js";
import type { DatabaseHandle } from "@repo/foundation";
import type { PageId } from "../packages/wiki/src/utils/page-id.js";
import type {
  ChunkEmbeddingV3,
  EmbeddingStoreV3,
  PageEmbeddingV3,
} from "../packages/wiki/src/utils/embeddings-store.js";

/** Probe the block/index tables T5 writes; a database without them proves nothing here. */
const harnessReachable = await (async (): Promise<boolean> => {
  const probe = await createKgPostgresHarness(`joined-tx-probe-${randomUUID().slice(0, 8)}`);
  /* eslint-disable @typescript-eslint/no-unnecessary-condition -- defensive probe */
  try {
    await probe.db.execute("select 1 from wiki.page_chunk_embeddings limit 1");
    return probe.reachable;
  } catch {
    return false;
  } finally {
    await probe.cleanup();
  }
  /* eslint-enable @typescript-eslint/no-unnecessary-condition */
})();

const ALPHA = "concepts/alpha";
const BETA = "concepts/beta";
/** Sentinel: the caller's transaction aborts on purpose, to observe the rollback. */
const ROLLBACK = new Error("caller rolled back");
/** How long a joined write may take before we call it blocked. Generous: a write is milliseconds. */
const REENTRY_WINDOW_MS = 2_000;
/** The width both vector columns declare. */
const VECTOR_WIDTH = 768;
/** The stamp every record carries; nothing here compares it. */
const RECORD_STAMP = "2026-01-01T00:00:00.000Z";

/** A vector whose only distinguishing component is the first one. */
function seededVector(seed: number): number[] {
  const values = Array.from({ length: VECTOR_WIDTH }, () => 0.01);
  values[0] = seed;
  return values;
}

/** The fields both record kinds carry, so the two cannot drift apart. */
function recordBase(pageId: string, seed: number): { pageId: string; title: string; vector: number[]; updatedAt: string } {
  return { pageId, title: `Title ${pageId}`, vector: seededVector(seed), updatedAt: RECORD_STAMP };
}

function pageRecord(pageId: string, seed: number): PageEmbeddingV3 {
  return { ...recordBase(pageId, seed), summary: `Summary ${pageId}`, embeddingTextHash: `hash-${seed}` };
}

function chunkRecord(pageId: string, chunkIndex: number, seed: number, text: string): ChunkEmbeddingV3 {
  return { ...recordBase(pageId, seed), chunkIndex, contentHash: `chunk-hash-${seed}`, text };
}

function v3Store(pages: PageEmbeddingV3[], chunks: ChunkEmbeddingV3[] = []): EmbeddingStoreV3 {
  return { version: 3, model: "nomic-embed-text-v1.5", dimensions: VECTOR_WIDTH, entries: pages, chunks };
}

/** Rendered markdown for one page, in the shape the compile's row sink receives. */
function rendered(slug: string): string {
  return `---\ntitle: ${slug}\n---\n\nThe ${slug} body.\n`;
}

/** Write one page through the row store, joining the caller's transaction when given. */
async function writePage(harness: KgPostgresHarness, slug: string, callerTx?: DatabaseHandle): Promise<void> {
  await upsertStoredPage(
    harness.db, harness.stackId, toPage({ directory: "concepts", slug, body: rendered(slug) }), callerTx,
  );
}

/** Whether a page row exists, read through a plain statement on the public table. */
async function pageStored(harness: KgPostgresHarness, slug: string): Promise<boolean> {
  const rows = await harness.db.execute<{ present: number }>(
    sql`select count(*)::int as present from wiki.pages
        where stack_id = ${harness.stackId} and slug = ${slug}`,
  );
  return (rows[0]?.present ?? 0) > 0;
}

/** The store's chunk texts by index, or an empty list when there is no store at all. */
async function chunkTexts(harness: KgPostgresHarness): Promise<string[]> {
  const read = await readEmbeddingStoreFromDb(harness.db, harness.stackId);
  return (read?.chunks ?? []).map((chunk) => chunk.text);
}

/** A delay that resolves to `value`, used to time-box the re-entry probe. */
function afterDelay<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(value), ms);
  });
}

/** One isolated Stack plus a temp root, with output silenced (a warning here is expected). */
async function openCase(label: string): Promise<{ harness: KgPostgresHarness; root: string }> {
  const harness = (await provisionStack(label)).harness;
  const root = await mkdtemp(path.join(tmpdir(), `${label}-`));
  vi.spyOn(output, "status").mockImplementation(() => {});
  vi.spyOn(output, "verbose").mockImplementation(() => {});
  return { harness, root };
}

/** Retire the Stack, the temp root and the spies. */
async function closeCase(harness: KgPostgresHarness, root: string): Promise<void> {
  vi.restoreAllMocks();
  await harness.cleanup();
  await rm(root, { recursive: true, force: true });
}

/**
 * The discriminator: a caller rollback removes BOTH halves.
 *
 * BETA is committed first so the index rows have a foreign-key target: the point of this
 * case is the JOIN, and a missing target would fail on either implementation.
 */
async function rollbackCase(harness: KgPostgresHarness): Promise<void> {
  await writePage(harness, "beta");
  const written = v3Store([pageRecord(BETA, 0.4)], [chunkRecord(BETA, 0, 0.41, "chunk text 0.41")]);

  await expect(
    harness.db.transaction(async (tx) => {
      await writePage(harness, "alpha", tx as unknown as DatabaseHandle);
      await writeEmbeddingStoreToDb(harness.db, harness.stackId, written, tx as unknown as DatabaseHandle);
      throw ROLLBACK;
    }),
  ).rejects.toThrow(ROLLBACK);

  // Both halves are gone. An inner `db.transaction` commits the index rows on another
  // pooled connection, so they survive this rollback and both assertions fail.
  expect(await pageStored(harness, "alpha")).toBe(false);
  expect(await readEmbeddingStoreFromDb(harness.db, harness.stackId)).toBeNull();
}

/** The committed half of the same rule: one commit means BOTH halves become visible. */
async function visibleTogetherCase(harness: KgPostgresHarness): Promise<void> {
  await harness.db.transaction(async (tx) => {
    await writePage(harness, "alpha", tx as unknown as DatabaseHandle);
    await writeEmbeddingStoreToDb(
      harness.db,
      harness.stackId,
      v3Store([pageRecord(ALPHA, 0.3)], [chunkRecord(ALPHA, 0, 0.31, "chunk text 0.31")]),
      tx as unknown as DatabaseHandle,
    );
  });

  expect(await pageStored(harness, "alpha")).toBe(true);
  const read = await readEmbeddingStoreFromDb(harness.db, harness.stackId);
  expect(read?.entries.map((entry) => entry.pageId)).toEqual([ALPHA]);
  expect(read?.chunks?.map((chunk) => chunk.text)).toEqual(["chunk text 0.31"]);
}

/** A joined failure propagates, so the caller's transaction rolls the pages back. */
async function propagateCase(harness: KgPostgresHarness, root: string): Promise<void> {
  // The failure is injected at the boundary the refresh owns: a provider failure is the
  // realistic one, and it must not become a warning while the caller's transaction
  // still holds the pages.
  vi.spyOn(embeddings, "updateEmbeddingsLockedCore").mockRejectedValue(new Error("missing API key"));

  await expect(
    harness.db.transaction(async (tx) => {
      await writePage(harness, "alpha", tx as unknown as DatabaseHandle);
      await refreshEmbeddingsDrainingPending(
        root,
        [ALPHA as PageId],
        databaseEmbeddingLocation(harness.db, harness.stackId, tx as unknown as DatabaseHandle),
      );
    }),
  ).rejects.toThrow(/missing API key/);

  expect(await pageStored(harness, "alpha")).toBe(false);
}

/**
 * The re-entry probe.
 *
 * The caller updates a chunk row and holds the lock; a write that opened its own
 * transaction would wait on that lock from another connection (the shape that deadlocks a
 * joined caller), so it is timed out rather than trusted to finish. The caller then rolls
 * back, which releases the lock for the losing branch.
 */
async function reentryCase(harness: KgPostgresHarness): Promise<void> {
  await writePage(harness, "beta");
  await writeEmbeddingStoreToDb(
    harness.db,
    harness.stackId,
    v3Store([pageRecord(BETA, 0.6)], [chunkRecord(BETA, 0, 0.61, "chunk text 0.61")]),
  );

  let joined: Promise<void> | undefined;
  let blocked = false;
  await harness.db
    .transaction(async (tx) => {
      await tx.execute(sql`update wiki.page_chunk_embeddings set text = text where stack_id = ${harness.stackId}`);
      const write = writeEmbeddingStoreToDb(
        harness.db,
        harness.stackId,
        v3Store([pageRecord(BETA, 0.7)], [chunkRecord(BETA, 0, 0.71, "chunk text 0.71")]),
        tx as unknown as DatabaseHandle,
      );
      joined = write;
      const settled = await Promise.race([
        write.then(() => "done" as const),
        afterDelay(REENTRY_WINDOW_MS, "blocked" as const),
      ]);
      blocked = settled === "blocked";
      throw ROLLBACK;
    })
    .catch((err: unknown) => {
      if (err !== ROLLBACK) throw err;
    });
  // Let the losing branch settle now that the caller's lock is gone, so teardown cannot
  // race a statement still waiting on it.
  await joined?.catch(() => undefined);

  expect(blocked).toBe(false);
  expect(await chunkTexts(harness)).toEqual(["chunk text 0.61"]);
}

describe.skipIf(!harnessReachable)("the index write joins the caller's transaction", () => {
  let harness: KgPostgresHarness;
  let root = "";

  beforeEach(async () => {
    ({ harness, root } = await openCase("joined-tx"));
  });

  afterEach(async () => {
    await closeCase(harness, root);
  });

  it("commits the caller's pages and the index rows as ONE unit: a caller rollback leaves neither", async () => {
    await rollbackCase(harness);
  });

  it("leaves the page rows and the index rows visible together once the caller commits", async () => {
    await visibleTogetherCase(harness);
  });

  it("propagates a failed index write out of the refresh, so the caller's transaction rolls the pages back", async () => {
    await propagateCase(harness, root);
  });

  it("does not re-enter when the caller's transaction already holds the very rows it writes", async () => {
    await reentryCase(harness);
  });
});

describe.skipIf(!harnessReachable)("the index write keeps its standalone contract", () => {
  let harness: KgPostgresHarness;
  let root = "";

  beforeEach(async () => {
    ({ harness, root } = await openCase("joined-tx-alone"));
  });

  afterEach(async () => {
    await closeCase(harness, root);
  });

  it("still reduces the failure to a warning when no transaction of the caller's is open", async () => {
    // PRESERVE: embeddings are a non-critical enhancement for a caller that owns no
    // transaction -- there is nothing to roll back, and the durable retry marker already
    // records the failure. This is the contract every existing non-joined caller has.
    vi.spyOn(embeddings, "updateEmbeddingsLockedCore").mockRejectedValue(new Error("missing API key"));

    await expect(refreshEmbeddingsDrainingPending(root, [ALPHA as PageId])).resolves.toBeUndefined();
  });

  it("opens its own transaction when the caller owns none, so the rows are visible immediately", async () => {
    // PRESERVE: the standalone write keeps committing on its own, which is what the
    // ingest and single-write callers depend on.
    await writePage(harness, "beta");

    await writeEmbeddingStoreToDb(harness.db, harness.stackId, v3Store([pageRecord(BETA, 0.5)]));

    const read = await readEmbeddingStoreFromDb(harness.db, harness.stackId);
    expect(read?.entries.map((entry) => entry.pageId)).toEqual([BETA]);
  });
});
