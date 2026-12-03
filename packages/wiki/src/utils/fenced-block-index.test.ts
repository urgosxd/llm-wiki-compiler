/**
 * @file packages/wiki/src/utils/fenced-block-index.test.ts
 * @description T1 of the block-index feature (S5, S6): the block chunk table, the writer that
 * fills it from capture, and the boundary rule its chunking must obey.
 *
 * ## Why every case reads the TABLE and never the writer's answer
 *
 * The contract is about what a LATER reader finds -- an embedding pass, a search that joins a
 * chunk back to its block -- not about what `captureSourceBlocks` returned. So each case issues
 * its own `select` against `wiki.fenced_block_chunks`, which is also what makes R3 discriminating:
 * a writer that returned early on the second capture and one that upserted look identical from
 * the call site and different from the rows.
 *
 * ## Why the identity cases use TWO sources
 *
 * S5 says identity is `(stack, source, content_hash, occurrence)` and that the page is only an
 * attribute. The cheapest way to falsify that in one case is to store the SAME bytes twice in one
 * Stack: under the stated key those are two rows, and under a page-keyed or content-keyed table
 * (the shape `wiki.page_chunk_embeddings` has) the second write collides with the first. R1 fails
 * on the collision instead of asserting a claim about it.
 *
 * ## Why R2 goes through the DATABASE and not the pure splitter
 *
 * The damage this table exists to avoid happens on the way IN: `splitIntoChunks` trims every
 * paragraph and `hardCut` slices at a fixed width mid-fence (`utils/retrieval.ts:81`, `:123`). A
 * unit test of a new splitter would prove the splitter correct and say nothing about which one
 * capture actually called. So R2 captures a long block with interior blank lines and compares the
 * stored chunks to the stored block byte for byte.
 *
 * ## Why a real database
 *
 * The key is a primary key, the retraction rule is a foreign key, and the vector column is a real
 * `pgvector` type: a stubbed handle would prove only that SQL text was passed somewhere. The
 * harness is the one the neighbouring dimension suites use -- a schema replayed from
 * `scripts/apply-schemas.sh`'s own file list, plus one Stack this file owns.
 */
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { KgPostgresHarness } from "../../../../test/fixtures/kg-postgres.js";
import { provisionStack, wikiReachable } from "../../../../test/fixtures/stack-harness.js";
import { hashSourceContent } from "../dimensions/wiki/source-documents-store.js";
import { CHUNK_MAX_CHARS } from "./constants.js";
import { captureSourceBlocks } from "./fenced-blocks-store.js";

/** The table must exist for these cases to mean anything. */
const harnessReachable = await wikiReachable("block-index");

/** The Stack each case seeds but does not share: `provisionStack` runs per case. */
let harness: KgPostgresHarness;

/** A fence small enough to stay in one chunk, whose sha256 is the literal below. */
const JS_BLOCK = "```js\nconst answer = 42;\n```";

/**
 * sha256 of {@link JS_BLOCK}, written out instead of computed.
 *
 * The identity column is the ONE thing these cases are about, so its expected value is a
 * constant: an expectation that called `hashBlockBytes` would agree with any change to the hasher
 * and stop pinning the value a reader stores.
 */
const JS_HASH = "4d581a7ffc61cbd5142dec98a33090e503ad3ddb6f37c3a3d1b03d9f87aeab78";

/** First source identity. Two identities in one Stack is what R1 needs. */
const SOURCE_A = "https://block-index.test/a";

/** Second source identity, stating the SAME bytes as {@link SOURCE_A}. */
const SOURCE_B = "https://block-index.test/b";

/** A block line reused to build a block past {@link CHUNK_MAX_CHARS}. */
const LONG_LINE = "const value = compute(alpha, beta, gamma);";

/**
 * A block LONGER than the chunk limit with interior blank-line runs.
 *
 * Both properties are load-bearing. The length forces a split, and the `first line`, two blank
 * lines, `second line` sequence is what `splitIntoChunks` collapses to a single blank line -- so a
 * capture that chunked through the page chunker would lose bytes that the join assertion reads
 * back as present.
 */
const LONG_BLOCK = [
  "```ts",
  "first line",
  "",
  "",
  "second line",
  ...Array.from({ length: 40 }, () => LONG_LINE),
  "```",
].join("\n");

/** One stored chunk row, as the table keeps it. */
type ChunkRow = {
  stack_id: string;
  source_identity: string;
  content_hash: string;
  occurrence: number;
  chunk_index: number;
  text: string;
  has_vector: boolean;
};

/** One stored block row, as `wiki.fenced_blocks` keeps it. */
type BlockRow = {
  content_hash: string;
  occurrence: number;
  position: number;
  block: string;
  kind: string;
  lang: string | null;
};

/**
 * Seed the source row the block rows hang off, so the foreign keys hold.
 *
 * @param harness - The provisioned Stack.
 * @param identity - Source identity to seed.
 * @param body - Source body stored verbatim.
 */
async function seedSource(harness: KgPostgresHarness, identity: string, body: string): Promise<void> {
  await harness.db.execute(sql`
    insert into wiki.source_documents
      (stack_id, source_identity, title, filename, content, content_hash, size_bytes)
    values (${harness.stackId}, ${identity}, 'Index', 'index.md', ${body},
            ${hashSourceContent(body)}, ${body.length})
  `);
}

/**
 * Seed one source and capture it, the order ingest uses.
 *
 * @param harness - The provisioned Stack.
 * @param identity - Source identity to seed and capture.
 * @param body - Source body.
 */
async function captureBody(harness: KgPostgresHarness, identity: string, body: string): Promise<void> {
  await seedSource(harness, identity, body);
  await captureSourceBlocks(harness.db, harness.stackId, identity, body);
}

/**
 * Every chunk row this Stack holds, ordered so a comparison is a fact about rows.
 *
 * @param harness - The provisioned Stack.
 * @returns One entry per stored chunk row.
 */
async function chunkRows(harness: KgPostgresHarness): Promise<ChunkRow[]> {
  const rows = await harness.db.execute<ChunkRow>(sql`
    select stack_id::text as stack_id, source_identity, content_hash, occurrence, chunk_index,
           text, vector is not null as has_vector
    from wiki.fenced_block_chunks
    where stack_id = ${harness.stackId}
    order by source_identity asc, content_hash asc, occurrence asc, chunk_index asc
  `);
  return rows.map((row) => ({ ...row }));
}

/**
 * The chunk rows one source holds, ordered by `chunk_index`.
 *
 * @param harness - The provisioned Stack.
 * @param identity - Source identity whose chunks to read.
 * @returns Chunk texts in stored order.
 */
async function chunkTexts(harness: KgPostgresHarness, identity: string): Promise<string[]> {
  const rows = await chunkRows(harness);
  return rows.filter((row) => row.source_identity === identity).map((row) => row.text);
}

/**
 * Every block row this Stack holds, ordered so a comparison is a fact about rows.
 *
 * @param harness - The provisioned Stack.
 * @returns One entry per stored block row.
 */
async function blockRows(harness: KgPostgresHarness): Promise<BlockRow[]> {
  const rows = await harness.db.execute<BlockRow>(sql`
    select content_hash, occurrence, position, block, kind, lang
    from wiki.fenced_blocks
    where stack_id = ${harness.stackId}
    order by source_identity asc, content_hash asc, occurrence asc
  `);
  return rows.map((row) => ({ ...row }));
}

/** R1 -- S5: the identity is `(stack, source, content_hash, occurrence)`, not the page. */
function identityRoundTripCase(): void {
  it("round-trips a block's identity, and keeps the same bytes in two sources as two rows", async () => {
    // Identical bytes, two sources, one Stack: under the stated key these are two rows. A table
    // keyed by content (or by page) collapses them into one and this comparison sees a single row.
    await captureBody(harness, SOURCE_A, JS_BLOCK);
    await captureBody(harness, SOURCE_B, JS_BLOCK);

    const rows = await chunkRows(harness);

    expect(rows).toEqual([
      {
        stack_id: harness.stackId,
        source_identity: SOURCE_A,
        content_hash: JS_HASH,
        occurrence: 1,
        chunk_index: 0,
        text: JS_BLOCK,
        has_vector: false,
      },
      {
        stack_id: harness.stackId,
        source_identity: SOURCE_B,
        content_hash: JS_HASH,
        occurrence: 1,
        chunk_index: 0,
        text: JS_BLOCK,
        has_vector: false,
      },
    ]);
    // The point of the key, stated as a fact about the rows rather than about the tuple above:
    // one content hash, two sources, two rows -- and neither of them collapsed.
    expect(new Set(rows.map((row) => row.content_hash))).toEqual(new Set([JS_HASH]));
    expect(new Set(rows.map((row) => row.source_identity))).toEqual(new Set([SOURCE_A, SOURCE_B]));
  });
}

/** R2 -- S1: a chunk is cut on the block's own line boundaries, so the pieces rejoin byte for byte. */
function lineBoundaryChunkingCase(): void {
  it("chunks a block with blank lines past the limit into pieces that join back byte for byte", async () => {
    await captureBody(harness, SOURCE_A, LONG_BLOCK);
    const pieces = await chunkTexts(harness, SOURCE_A);

    // The block really is over the limit, so a single stored chunk would mean no split happened.
    expect(LONG_BLOCK.length).toBeGreaterThan(CHUNK_MAX_CHARS);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(CHUNK_MAX_CHARS);

    // The pin: a "\n" between pieces is exactly what was removed at each cut, so the join restores
    // the block. `hardCut` would instead concatenate back with NO separator (`join("")`), which is
    // the second assertion below -- the two together are what tell a line-boundary cut from a
    // fixed-width one, since each of them alone is satisfied by one of the two implementations.
    expect(pieces.join("\n")).toBe(LONG_BLOCK);
    expect(pieces.join("")).not.toBe(LONG_BLOCK);

    // And the blank-line run the page chunker's per-paragraph trim collapses survives, because the
    // block was never handed to it.
    expect(pieces.join("\n")).toContain("first line\n\n\nsecond line");
  });
}

/** R3 -- the writer is an upsert: a second capture of the same body adds no row. */
function idempotentCaptureCase(): void {
  it("leaves the chunk row set identical when the same body is captured twice", async () => {
    await seedSource(harness, SOURCE_A, JS_BLOCK);
    await captureSourceBlocks(harness.db, harness.stackId, SOURCE_A, JS_BLOCK);
    const first = await chunkRows(harness);

    await captureSourceBlocks(harness.db, harness.stackId, SOURCE_A, JS_BLOCK);
    const second = await chunkRows(harness);

    expect(first).toHaveLength(1);
    expect(second).toEqual(first);
  });
}

/** R4 -- existing behaviour, pinned because capture now writes a SECOND table as well. */
function blocksUnchangedCase(): void {
  it("writes wiki.fenced_blocks exactly as before: one row, its key, its position, its tag", async () => {
    const body = `intro\n\n${JS_BLOCK}\n\noutro`;

    await captureBody(harness, SOURCE_A, body);

    // The expected row set is written out, not derived: `position` 7 is the character index of
    // the fence in `body` ("intro" plus the blank line), `kind` is the default the table applies,
    // and `lang` is the tag the opening line states. A wrong occurrence, a dropped `lang` or a
    // dropped classification each break this literal comparison.
    expect(await blockRows(harness)).toEqual([
      {
        content_hash: JS_HASH,
        occurrence: 1,
        position: 7,
        block: JS_BLOCK,
        kind: "code",
        lang: "js",
      },
    ]);
  });
}

describe.skipIf(!harnessReachable)("the fenced-block chunk index", () => {
  beforeEach(async () => {
    harness = (await provisionStack("block-index")).harness;
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  identityRoundTripCase();
  lineBoundaryChunkingCase();
  idempotentCaptureCase();
  blocksUnchangedCase();
});
