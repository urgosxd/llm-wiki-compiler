/**
 * @file test/search-discard-attribution.test.ts
 * @description S2 of `odd/tasks/fenced-block-search.md`, pinned on the value a
 * `pickSearchRefs` caller receives: every discard is counted, the count is split by
 * reason, it is never summed, the field is ALWAYS present, and each count is keyed
 * per `(store, reason)`.
 *
 * ## Why every case compares the WHOLE record
 *
 * "Usually present" and "usually split" is exactly what an aggregate looks like while
 * still satisfying a per-key assertion, so the cases below compare the entire record.
 * A total (`discards: 2`), a store-level count (`page_body: 2`), a sparse map that
 * omits its zero buckets, or a map keyed by reason alone each fail every one of them.
 *
 * ## What the producers are, so a reader can tell a pin from a coincidence
 *
 * A key the selector returned that names no live page is `unknown_key` in the page
 * store; a stored search-index entry whose page is not live is `unknown_key` in the
 * index store; an index entry dropped by the freshness walk is `stale_entry`.
 * `source_retracted` has no producer on this path — a retracted source's pages and
 * their index rows are gone before a search reads them — so it is pinned at ZERO on
 * every case here, which is what "ALWAYS present" means for a bucket nothing wrote.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { stubSelectPages, useFallbackProject } from "./fixtures/fallback-stub.js";
import * as embeddingProvider from "../packages/wiki/src/utils/embedding-provider.js";
import {
  resolveEmbeddingFingerprint,
  resolveEmbeddingModel,
  type ChunkEmbeddingV3,
} from "../packages/wiki/src/utils/embeddings-store.js";
import { pickSearchRefs } from "../packages/wiki/src/search/retrieval.js";
import { NOTHING_DISCARDED } from "./fixtures/search-discard-record.js";

vi.mock("../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));

/** Dimensions of the hand-written store vectors and of the scripted query vector. */
const DIMS = 3;

/** One live concept page and no embedding store, freshly seeded per case. */
const seedProject = useFallbackProject("search-discards", { concept: "alpha", typed: "p-one" });

/** One chunk entry, keyed by the page id it claims and the hash it was built from. */
function chunkEntry(pageId: string, contentHash: string): ChunkEmbeddingV3 {
  return {
    pageId,
    title: "t",
    chunkIndex: 0,
    contentHash,
    text: "x",
    vector: [0.1, 0.2, 0.3],
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

/** Persist a v3 store whose chunk entries are exactly `chunks`, stamped for this build. */
async function writeStore(root: string, chunks: ChunkEmbeddingV3[]): Promise<void> {
  await mkdir(path.join(root, ".llmwiki"), { recursive: true });
  const store = {
    version: 3,
    model: resolveEmbeddingModel(),
    fingerprint: resolveEmbeddingFingerprint(),
    dimensions: DIMS,
    entries: [],
    chunks,
  };
  await writeFile(path.join(root, ".llmwiki", "embeddings.json"), JSON.stringify(store));
}

/** Script the query embedding, so a level that ranks never reaches the network. */
function stubEmbedder(): void {
  vi.spyOn(embeddingProvider, "getEmbeddingProvider").mockReturnValue({
    embed: async () => [0.1, 0.2, 0.3],
  } as unknown as ReturnType<typeof embeddingProvider.getEmbeddingProvider>);
}

afterEach(() => vi.restoreAllMocks());

describe("SearchSelection.discards — presence and the reason split (S2)", () => {
  it("is ALWAYS present: a search that discards nothing carries every bucket at zero", async () => {
    const root = await seedProject();
    await stubSelectPages(["concepts/alpha"]);

    const selection = await pickSearchRefs(root, "what is alpha");

    expect(selection.refs).toHaveLength(1);
    expect(selection.discards).toEqual(NOTHING_DISCARDED);
    expect(Object.keys(selection.discards).sort()).toEqual(["block_chunks", "page_body", "search_index"]);
  });

  it("splits by reason: an unknown selector key counts under unknown_key, source_retracted stays 0", async () => {
    const root = await seedProject();
    await stubSelectPages(["concepts/ghost"]);

    const selection = await pickSearchRefs(root, "what is alpha");

    expect(selection.refs).toEqual([]);
    expect(selection.discards.page_body).toEqual({
      unknown_key: 1,
      source_retracted: 0,
      stale_entry: 0,
      vector_missing: 0,
    });
    expect(selection.discards.search_index).toEqual(NOTHING_DISCARDED.search_index);
    expect(selection.discards.block_chunks).toEqual(NOTHING_DISCARDED.block_chunks);
  });
});

describe("SearchSelection.discards — attributed per (store, reason) (S2)", () => {
  it("is per (store, reason): the same reason under two stores stays two counts", async () => {
    const root = await seedProject();
    // A stored index entry whose page is not live, plus a selector key naming nothing:
    // ONE call, two stores, the SAME reason. Merging on the reason alone shows 2.
    await writeStore(root, [chunkEntry("concepts/ghost", "hash-not-checked")]);
    await stubSelectPages(["concepts/nowhere"]);

    const selection = await pickSearchRefs(root, "what is alpha");

    expect(selection.discards).toEqual({
      page_body: { unknown_key: 1, source_retracted: 0, stale_entry: 0, vector_missing: 0 },
      search_index: { unknown_key: 1, source_retracted: 0, stale_entry: 0, vector_missing: 0 },
      block_chunks: NOTHING_DISCARDED.block_chunks,
    });
  });

  it("is never summed: no key of the record is a bare count", async () => {
    const root = await seedProject();
    await writeStore(root, [chunkEntry("concepts/ghost", "hash-not-checked")]);
    await stubSelectPages(["concepts/nowhere"]);

    const { discards } = await pickSearchRefs(root, "what is alpha");

    for (const [store, reasons] of Object.entries(discards)) {
      expect(reasons, `${store} must hold a reason map, not a count`).toBeTypeOf("object");
      expect(Object.keys(reasons).sort()).toEqual(["source_retracted", "stale_entry", "unknown_key", "vector_missing"]);
    }
  });

  it("counts an index entry the freshness walk dropped as stale_entry, not as a live hit", async () => {
    const root = await seedProject();
    // The page IS live; the stored hash no longer describes its body, so the walk drops it.
    await writeStore(root, [chunkEntry("concepts/alpha", "hash-from-an-older-body")]);
    await stubSelectPages(["concepts/alpha"]);
    stubEmbedder();

    const selection = await pickSearchRefs(root, "what is alpha");

    expect(selection.discards.search_index).toEqual({
      unknown_key: 0,
      source_retracted: 0,
      stale_entry: 1,
      vector_missing: 0,
    });
    expect(selection.discards.page_body).toEqual(NOTHING_DISCARDED.page_body);
  });
});
