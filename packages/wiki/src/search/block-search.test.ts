/**
 * @file packages/wiki/src/search/block-search.test.ts
 * @description T7 of the block-index feature (S2, S4): the block-path exclusion reader.
 *
 * ## What this file pins, and the one implementation it exists to reject
 *
 * The reader decides which block chunks a block search may serve. Its exclusion key is
 * `source_identity` -- the value every block chunk row already carries -- checked against the
 * SOURCE's live/retracted mark. The property under test is therefore not "a retracted source's
 * blocks are gone"; it is the sharper one: **excluding one source cannot hide a live source that
 * shares its `content_hash`**.
 *
 * The rejection is concrete. `content_hash` is the hash of the block BYTES, so two sources that
 * quote the same snippet share it. A reader keyed on `content_hash` (or on the
 * `wiki.removed_fenced_blocks` tombstone, which a retraction never writes) answers the happy path
 * and fails `collidingContentHashCase` below -- which measures the collision BEFORE retracting,
 * so the premise is observed rather than assumed.
 *
 * ## Why every case reads through the reader and never the table
 *
 * The contract is about what a search may serve, so each case calls the exported reader and
 * compares ITS answer. A `select` in this file would prove the rows exist and say nothing about
 * which of them the reader withheld.
 *
 * ## Why the write side is the public ingest path
 *
 * Sources are seeded with `saveSourceDocument`, which is the production write path: it stores the
 * row and captures the blocks and chunks inside one transaction. Seeding by hand would let this
 * file's idea of a captured source drift from the capture that actually runs.
 *
 * ## A note for the retraction-lifecycle task
 *
 * Today a retraction is the `retracted_at` mark, so a retracted source's block rows SURVIVE it and
 * this reader is the only thing keeping them out of a result. A later task that deletes the block
 * rows inside the retraction transaction does not make this reader wrong -- it becomes the
 * second line of defence -- but it does make the excluded count honestly zero, because a row that
 * is already gone is not a row this read discarded. The count assertions below are pins on the
 * MARK path, which is the path that exists on this branch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { KgPostgresHarness } from "../../../../test/fixtures/kg-postgres.js";
import { provisionStack, wikiReachable } from "../../../../test/fixtures/stack-harness.js";
import { fillBlockVectors, ingestBlockSource } from "../../../../test/fixtures/block-search-corpus.js";
import { vector } from "../../../../test/fixtures/search-embedding-corpus.js";
import { markSourceRetracted, saveSourceDocument } from "../dimensions/wiki/source-documents-store.js";
import { hashBlockBytes } from "../utils/fenced-blocks.js";
import { emptySearchDiscards, type SearchDiscardCounts } from "../utils/search-discards.js";
import {
  createBlockSearchSource,
  readServableBlockChunks,
  type BlockSearchResult,
  type ServableBlockChunk,
} from "./block-search.js";

/** The block chunk table, the source mark and the reader must all exist for these cases to mean anything. */
const harnessReachable = await wikiReachable("block-search");

/** The Stack each case seeds but does not share: `provisionStack` runs per case. */
let harness: KgPostgresHarness;

/** A block small enough to stay one chunk, quoted by two sources in the collision case. */
const SHARED_BLOCK = "```js\nconst answer = 42;\n```";

/** A second block, so one source can hold two block rows and the row count is not 1 by accident. */
const SECOND_BLOCK = "```ts\nconst other = 7;\n```";

/** Source that will be retracted; one of the two sources quoting {@link SHARED_BLOCK}. */
const RETRACTED_SOURCE = "https://block-search.test/a-retracted";

/** Live source quoting the SAME bytes as {@link RETRACTED_SOURCE}. */
const LIVE_SOURCE = "https://block-search.test/b-live";

/** Two more live sources, so the untouched case is measured against more than one source. */
const OTHER_LIVE_SOURCE = "https://block-search.test/c-other";

/** Fourth source, holding two block rows. */
const TWO_BLOCK_SOURCE = "https://block-search.test/d-two-blocks";

/**
 * Ingest one source through the production write path, capturing its blocks and chunks.
 *
 * @param identity - Source identity to ingest.
 * @param body - The source body, fences included.
 */
async function ingest(identity: string, body: string): Promise<void> {
  await saveSourceDocument(harness.db, harness.stackId, { title: "Block search", document: body, source: identity });
}

/**
 * The full bucket record for one `block_chunks` reason, every other bucket at zero.
 *
 * The bucket is the BLOCK store's, not the embedding store's: these rows are block-index rows,
 * so `search_index` would report a drop from a store this read never touches.
 *
 * Written as a builder rather than a literal so a case names only the ONE number it is about,
 * while the comparison still pins the whole record: a sparse map, an omitted store or a summed
 * total all fail `toEqual` against it.
 *
 * @param reason - The `block_chunks` reason the read attributed.
 * @param count - How many rows landed in it.
 * @returns The full record the reader must answer with.
 */
function blockChunksOnly(reason: "source_retracted" | "unknown_key", count: number): SearchDiscardCounts {
  const counts = emptySearchDiscards();
  counts.block_chunks[reason] = count;
  return counts;
}

/** Every reason a bucket exists for, sorted: four of them, and never a total beside them. */
const REASONS = ["source_retracted", "stale_entry", "unknown_key", "vector_missing"];

/** One expected servable chunk row, built from the block it came from. */
function servedFrom(identity: string, block: string): ServableBlockChunk {
  return { sourceIdentity: identity, contentHash: hashBlockBytes(block), occurrence: 1, chunkIndex: 0, text: block };
}

/**
 * T7's pin -- S5/S4: exclusion is by `source_identity`, so a shared `content_hash` cannot hide a
 * live source.
 */
function collidingContentHashCase(): void {
  it("excludes a retracted source and still serves a live source that quotes the SAME block", async () => {
    await ingest(RETRACTED_SOURCE, SHARED_BLOCK);
    await ingest(LIVE_SOURCE, SHARED_BLOCK);

    // The premise, MEASURED before anything is retracted: two servable rows, one content hash,
    // two different sources. A reader keyed on the hash cannot tell these rows apart later.
    const before = await readServableBlockChunks(harness.db, harness.stackId);
    expect(before.chunks).toEqual([servedFrom(RETRACTED_SOURCE, SHARED_BLOCK), servedFrom(LIVE_SOURCE, SHARED_BLOCK)]);
    expect(new Set(before.chunks.map((chunk) => chunk.contentHash))).toEqual(new Set([hashBlockBytes(SHARED_BLOCK)]));
    expect(before.discards).toEqual(emptySearchDiscards());

    expect(await markSourceRetracted(harness.db, harness.stackId, RETRACTED_SOURCE)).toBe(1);

    const after = await readServableBlockChunks(harness.db, harness.stackId);
    // The live source's byte-identical block survives, because the key names the source too.
    expect(after.chunks).toEqual([servedFrom(LIVE_SOURCE, SHARED_BLOCK)]);
    // And the withheld row is attributed, under the store it was addressed to.
    expect(after.discards).toEqual(blockChunksOnly("source_retracted", 1));
  });
}

/** T7 -- S2: a retracted source with no live twin loses its rows, and every row is counted. */
function retractedSourceCase(): void {
  it("serves nothing from a retracted source and counts EVERY excluded row, not one per source", async () => {
    await ingest(RETRACTED_SOURCE, `${SHARED_BLOCK}\n\n${SECOND_BLOCK}`);
    expect(await markSourceRetracted(harness.db, harness.stackId, RETRACTED_SOURCE)).toBe(1);

    const read = await readServableBlockChunks(harness.db, harness.stackId);

    expect(read.chunks).toEqual([]);
    // Two block rows, one retracted source: a source-counting reader reports 1 and the
    // per-row contract `stale_entry` already follows reports 2.
    expect(read.discards).toEqual(blockChunksOnly("source_retracted", 2));
  });
}

/** T7 -- S4: exclusion must not over-reach; a live source's own blocks are untouched. */
function liveSourcesUntouchedCase(): void {
  it("serves every row of live sources unchanged, and attributes nothing", async () => {
    await ingest(OTHER_LIVE_SOURCE, SHARED_BLOCK);
    await ingest(TWO_BLOCK_SOURCE, `${SECOND_BLOCK}\n\n${SHARED_BLOCK}`);

    const read = await readServableBlockChunks(harness.db, harness.stackId);

    expect(read.chunks).toEqual([
      servedFrom(OTHER_LIVE_SOURCE, SHARED_BLOCK),
      servedFrom(TWO_BLOCK_SOURCE, SECOND_BLOCK),
      servedFrom(TWO_BLOCK_SOURCE, SHARED_BLOCK),
    ]);
    expect(read.discards).toEqual(emptySearchDiscards());
  });
}

/** T7 -- the exclusion follows the SOURCE's current mark, not a snapshot of the index. */
function reingestRestoresCase(): void {
  it("serves a retracted source's blocks again once the source is ingested anew", async () => {
    await ingest(RETRACTED_SOURCE, SHARED_BLOCK);
    expect(await markSourceRetracted(harness.db, harness.stackId, RETRACTED_SOURCE)).toBe(1);
    expect((await readServableBlockChunks(harness.db, harness.stackId)).chunks).toEqual([]);

    // The production write path clears the mark: re-ingesting a source makes it a source again.
    await ingest(RETRACTED_SOURCE, SHARED_BLOCK);

    const read = await readServableBlockChunks(harness.db, harness.stackId);
    expect(read.chunks).toEqual([servedFrom(RETRACTED_SOURCE, SHARED_BLOCK)]);
    expect(read.discards).toEqual(emptySearchDiscards());
  });
}

/** The query embedding every population case ranks against: any width-768 vector will do. */
const QUERY_VECTOR = vector(0.95);

/**
 * Run the ranking read a search calls, against one handle and this case's Stack.
 *
 * @param db - The handle the read issues its two statements on.
 * @param limit - The caller's hit limit, which truncates `blocks` and nothing else.
 * @returns The ranked hits, the full discard record, and the rows the store held.
 */
async function searchBlocks(db: KgPostgresHarness["db"], limit = 5): Promise<BlockSearchResult> {
  return await createBlockSearchSource(db, harness.stackId).search({
    resolveQueryVector: async () => QUERY_VECTOR,
    limit,
  });
}

/**
 * A handle that answers the two reads one block search issues, and no others.
 *
 * The FIRST transaction is the candidate read (whose `set_config` is its first statement)
 * and the SECOND is the similarity read, which is the order `searchBlockChunks` issues them
 * in. A real Stack cannot hold an `unknown_key` row -- the chunk table's foreign keys make a
 * source-less chunk unreachable -- so that term of the partition is observable ONLY through
 * a scripted handle like this one, which is the state the module counts defensively.
 *
 * @param candidates - Rows the candidate read returns.
 * @param similarities - Rows the similarity read returns.
 * @returns A handle-shaped object, narrowed at the call site.
 */
function scriptedHandle(candidates: readonly object[], similarities: readonly object[]): unknown {
  let reads = 0;
  return {
    transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const answer = reads++ === 0 ? candidates : similarities;
      let statement = 0;
      return await run({ execute: async () => (statement++ === 0 ? [] : answer) });
    },
  };
}

/**
 * One candidate as the join answers it: a distinct key, carrying the state under test.
 *
 * @param key - Source identity, also used to derive the block's content hash.
 * @param sourceLive - `true` live, `false` retracted, `null` no source row (unknown key).
 * @param hasVector - Whether this chunk carries a vector the similarity read could rank.
 * @returns The candidate row.
 */
function candidateRow(key: string, sourceLive: boolean | null, hasVector: boolean): Record<string, unknown> {
  return {
    source_identity: key,
    content_hash: `${key}-hash`,
    occurrence: 1,
    chunk_index: 0,
    text: key,
    kind: "code",
    lang: "ts",
    has_vector: hasVector,
    source_live: sourceLive,
  };
}

/** The one servable candidate; its block key matches the similarity row below. */
const SERVED_CANDIDATE = candidateRow("served", true, true);

/** The similarity the servable candidate is ranked at, keyed exactly as the join returned it. */
const SERVED_SIMILARITY = {
  source_identity: "served",
  content_hash: "served-hash",
  occurrence: 1,
  chunk_index: 0,
  similarity: 0.9,
};

/**
 * S2 -- the population arithmetic, over one stack holding a row of EVERY attributable kind.
 *
 * `considered - returned` must equal the three reasons that explain it. A reader that
 * reported a total, an "other" bucket, or a population with no denied rows would fail here,
 * and so would one whose `returned` counted hits instead of servable rows.
 */
function partitionCase(): void {
  it("partitions considered - returned across the three reasons exactly, with no other bucket", async () => {
    const handle = scriptedHandle(
      [
        candidateRow("retracted", false, true),
        candidateRow("unknown", null, true),
        candidateRow("unembedded", true, false),
        SERVED_CANDIDATE,
      ],
      [SERVED_SIMILARITY],
    );

    const result = await createBlockSearchSource(handle as never, "stack-1")
      .search({ resolveQueryVector: async () => QUERY_VECTOR, limit: 5 });

    expect(result.blocks).toHaveLength(1);
    expect(result.population).toEqual({ considered: 4, returned: 1 });
    const reasons = result.discards.block_chunks;
    expect(reasons).toEqual({ unknown_key: 1, source_retracted: 1, stale_entry: 0, vector_missing: 1 });
    // The partition itself: every denied row is explained by a named reason, and there is
    // no fourth key for the rows a reader could not account for.
    expect(reasons.unknown_key + reasons.source_retracted + reasons.vector_missing)
      .toBe((result.population.considered ?? -1) - (result.population.returned ?? -1));
    expect(Object.keys(reasons).sort()).toEqual(REASONS);
  });
}

/**
 * The documented meaning of `returned`, pinned against the state that could quietly redefine it.
 *
 * A rankable row the similarity read does not answer is dropped by the RANKING, not by a store
 * rule, so it gets no bucket -- and it must not lower `returned` either: `returned` counts rows
 * ADMITTED TO RANKING. A pin written as "returned is 1" would assert a fantasy and force the
 * next writer to attribute a concurrent write to a discard reason.
 */
function servableRowAbsentFromSimilarityReadCase(): void {
  it("keeps returned counting admitted rows when the similarity read omits one", async () => {
    const handle = scriptedHandle([SERVED_CANDIDATE, candidateRow("ghost", true, true)], [SERVED_SIMILARITY]);

    const result = await createBlockSearchSource(handle as never, "stack-1")
      .search({ resolveQueryVector: async () => QUERY_VECTOR, limit: 5 });

    expect(result.blocks.map((hit) => hit.sourceIdentity)).toEqual(["served"]);
    expect(result.population).toEqual({ considered: 2, returned: 2 });
    const reasons = result.discards.block_chunks;
    // The partition still closes, and no bucket absorbed the row the ranking never saw.
    expect(reasons.unknown_key + reasons.source_retracted + reasons.vector_missing)
      .toBe((result.population.considered ?? -1) - (result.population.returned ?? -1));
    expect(Object.values(reasons).every((count) => count === 0)).toBe(true);
  });
}

/** S1(i) -- a store that WAS read and holds nothing: a measured zero, not an unknown. */
function measuredZeroRowsCase(): void {
  it("reports a measured zero for a Stack that holds no block chunk", async () => {
    const result = await searchBlocks(harness.db);

    expect(result.population).toEqual({ considered: 0, returned: 0 });
    expect(result.blocks).toEqual([]);
    expect(result.discards).toEqual(emptySearchDiscards());
  });
}

/** S1(ii) -- a store that WAS read and lost every row: the same empty `blocks`, not the same payload. */
function allAttributedAwayCase(): void {
  it("reports rows it read and attributed away, which differs from a zero-row store", async () => {
    await ingest(RETRACTED_SOURCE, SHARED_BLOCK);
    expect(await markSourceRetracted(harness.db, harness.stackId, RETRACTED_SOURCE)).toBe(1);

    const result = await searchBlocks(harness.db);

    expect(result.blocks).toEqual([]);
    expect(result.population).toEqual({ considered: 1, returned: 0 });
    expect(result.discards).toEqual(blockChunksOnly("source_retracted", 1));
  });
}

/**
 * S2 on a real corpus -- `considered` counts ROWS, and `returned` is not `blocks.length`.
 *
 * `blocks` is truncated by the CALLER's limit, which is ranking policy and not a store
 * discard, so a reader that used `blocks.length` as `returned` would report a partition
 * that closes only at limit 5 and breaks at limit 0.
 */
function limitIsNotADiscardCase(): void {
  it("counts returned as servable rows, so a caller's limit cannot break the partition", async () => {
    await ingestBlockSource(harness, RETRACTED_SOURCE, SHARED_BLOCK);
    await ingestBlockSource(harness, LIVE_SOURCE, SECOND_BLOCK);
    await fillBlockVectors(harness);
    // Captured AFTER the pass, so this row is servable and unembedded: `vector_missing`.
    await ingestBlockSource(harness, OTHER_LIVE_SOURCE, SHARED_BLOCK);
    expect(await markSourceRetracted(harness.db, harness.stackId, RETRACTED_SOURCE)).toBe(1);

    const ranked = await searchBlocks(harness.db);
    expect(ranked.population).toEqual({ considered: 3, returned: 1 });
    expect(ranked.blocks).toHaveLength(1);
    expect(ranked.discards.block_chunks).toEqual({
      unknown_key: 0,
      source_retracted: 1,
      stale_entry: 0,
      vector_missing: 1,
    });

    // The same store and the same population, with the ranking truncated to nothing.
    const truncated = await searchBlocks(harness.db, 0);
    expect(truncated.blocks).toEqual([]);
    expect(truncated.population).toEqual(ranked.population);
  });
}

describe("the block read's population (S1, S2)", () => {
  partitionCase();
  servableRowAbsentFromSimilarityReadCase();
});

describe.skipIf(!harnessReachable)("the block-path exclusion reader", () => {
  beforeEach(async () => {
    harness = (await provisionStack("block-search")).harness;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.cleanup();
  });

  collidingContentHashCase();
  retractedSourceCase();
  liveSourcesUntouchedCase();
  reingestRestoresCase();
  measuredZeroRowsCase();
  allAttributedAwayCase();
  limitIsNotADiscardCase();
});
