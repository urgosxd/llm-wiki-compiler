/**
 * @file packages/wiki/src/utils/fenced-blocks-store.test.ts
 * @description T4 of `odd/tasks/block-capture.md` (S3, S9): the store's rows, read back
 * from the database instead of from the store's own answer.
 *
 * ## Why every case queries the table
 *
 * The store's contract is about what a LATER reader finds, not about what this call
 * returned, and the two can disagree in exactly the ways that matter here: a write that
 * lands under a different occurrence, a removal that renumbers its neighbour, a marker
 * only set in a return value. So each case issues its own `select` against
 * `wiki.fenced_blocks` (and against `wiki.source_documents` for the marker) and asserts
 * the rows a reader would see.
 *
 * ## Why the source row is seeded directly
 *
 * The block rows hang off `(stack_id, source_identity)` by foreign key, and this suite is
 * about the store, not about ingest: seeding the source lets every case call the capture
 * step any number of times without a second copy of ingest's rules in the way. The
 * wiring is covered by the existing source-ingest suites, which this task must leave
 * unchanged.
 *
 * ## Why a real database
 *
 * Occurrence assignment is only promised under a row lock, the key is enforced by a
 * unique constraint, and the marker is a real column: a stubbed handle would prove that
 * arguments reached a function. The harness is the one the neighbouring dimension suites
 * use (a migrated per-run database plus one Stack this file owns).
 */
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import { provisionStack, wikiReachable } from "../../../../test/fixtures/stack-harness.js";
import type { KgPostgresHarness } from "../../../../test/fixtures/kg-postgres.js";
import { hashSourceContent, saveSourceDocument } from "../dimensions/wiki/source-documents-store.js";
import { parseFrontmatterStatus } from "./markdown.js";
import { hashBlockBytes } from "./fenced-blocks.js";
import { captureSourceBlocks } from "./fenced-blocks-store.js";

/** The block table must exist for these cases to mean anything. */
const harnessReachable = await wikiReachable("fenced-store");

/** The source identity every case starts from. */
const SOURCE = "https://fenced.test/1";

/** A fence whose bytes must survive storage unchanged. */
const JS_BLOCK = "```js\nconst answer = 42;\n```";

/** A second, different fence, for cases that need two keys. */
const SH_BLOCK = "```sh\npnpm test\n```";

/** Three identical fences split by TWO distinguishable gaps, so a deletion names one block. */
const THREE_COPIES = `${JS_BLOCK}\n\nfirst gap\n\n${JS_BLOCK}\n\nsecond gap\n\n${JS_BLOCK}`;

/** The same body with its LAST block removed: occurrence 3 goes away, leaving a trailing hole. */
const LAST_REMOVED = `${JS_BLOCK}\n\nfirst gap\n\n${JS_BLOCK}\n\nsecond gap`;

/** `LAST_REMOVED` plus one NEW identical block: the reissue a recorded removal alone prevents. */
const REAPPENDED = `${LAST_REMOVED}\n\nthird gap\n\n${JS_BLOCK}`;

/**
 * One row as the table keeps it.
 *
 * A type alias rather than an interface on purpose: the driver's `execute` demands
 * `Record<string, unknown>`, and only an alias of an object type gets the implicit index
 * signature that satisfies it. An interface would need a hand-written index signature that
 * then also admits keys this table does not have.
 */
type StoredBlock = {
  content_hash: string;
  occurrence: number;
  position: number;
  block: string;
};

/** Write the source row the block rows hang off, so the foreign key holds. */
async function seedSource(harness: KgPostgresHarness, body: string): Promise<void> {
  await harness.db.execute(sql`
    insert into wiki.source_documents
      (stack_id, source_identity, title, filename, content, content_hash, size_bytes)
    values (${harness.stackId}, ${SOURCE}, 'Fenced', 'fenced.md', ${body}, ${hashSourceContent(body)}, ${body.length})
  `);
}

/** Every block row this source holds, ordered so a comparison is a fact about the rows. */
async function storedBlocks(harness: KgPostgresHarness): Promise<StoredBlock[]> {
  const rows = await harness.db.execute<StoredBlock>(sql`
    select content_hash, occurrence, position, block
    from wiki.fenced_blocks
    where stack_id = ${harness.stackId} and source_identity = ${SOURCE}
    order by content_hash asc, occurrence asc
  `);
  return rows.map((row) => ({ ...row }));
}

/** The row id one key currently holds, so a case can tell an UPDATE from a delete+insert. */
async function rowId(harness: KgPostgresHarness, contentHash: string, occurrence: number): Promise<string> {
  const rows = await harness.db.execute<{ id: string }>(sql`
    select id from wiki.fenced_blocks
    where stack_id = ${harness.stackId} and source_identity = ${SOURCE}
      and content_hash = ${contentHash} and occurrence = ${occurrence}
  `);
  return rows[0]!.id;
}

/** The capture marker as text, so a case can tell "measured" from "nobody looked". */
async function capturedAt(harness: KgPostgresHarness): Promise<string | null> {
  const rows = await harness.db.execute<{ at: string | null }>(sql`
    select fenced_blocks_captured_at::text as at
    from wiki.source_documents
    where stack_id = ${harness.stackId} and source_identity = ${SOURCE}
  `);
  return rows[0]?.at ?? null;
}

/** One recorded removal as the removals table keeps it. */
type RecordedRemoval = { content_hash: string; occurrence: number; removed_at: string };

/** Every removal this source has recorded, ordered so a comparison is a fact about rows. */
async function storedRemovals(harness: KgPostgresHarness): Promise<RecordedRemoval[]> {
  const rows = await harness.db.execute<RecordedRemoval>(sql`
    select content_hash, occurrence, removed_at::text as removed_at
    from wiki.removed_fenced_blocks
    where stack_id = ${harness.stackId} and source_identity = ${SOURCE}
    order by content_hash asc, occurrence asc
  `);
  return rows.map((row) => ({ ...row }));
}

/** The keys that are BOTH live and recorded -- the state the record must make impossible. */
async function liveAndRecorded(harness: KgPostgresHarness): Promise<string[]> {
  const rows = await harness.db.execute<{ content_hash: string; occurrence: number }>(sql`
    select live.content_hash, live.occurrence
    from wiki.fenced_blocks live
    join wiki.removed_fenced_blocks gone
      on gone.stack_id = live.stack_id and gone.source_identity = live.source_identity
     and gone.content_hash = live.content_hash and gone.occurrence = live.occurrence
    where live.stack_id = ${harness.stackId} and live.source_identity = ${SOURCE}
  `);
  return rows.map((row) => `${row.content_hash}:${row.occurrence}`);
}

/**
 * Seed the source and capture one body in the same order ingest would.
 *
 * @param harness - The provisioned Stack.
 * @param body - Source body to store and capture.
 */
async function capture(harness: KgPostgresHarness, body: string): Promise<void> {
  await seedSource(harness, body);
  await captureSourceBlocks(harness.db, harness.stackId, SOURCE, body);
}

describe.skipIf(!harnessReachable)("the fenced-block store", () => {
  let harness: KgPostgresHarness;

  beforeEach(async () => {
    harness = (await provisionStack("fenced-store")).harness;
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it("keeps a fence that is the FIRST byte of the body byte for byte", async () => {
    const body = `${JS_BLOCK}\n\ntrailing paragraph`;

    await capture(harness, body);
    const rows = await storedBlocks(harness);

    expect(rows).toEqual([
      { content_hash: hashBlockBytes(JS_BLOCK), occurrence: 1, position: 0, block: JS_BLOCK },
    ]);
  });

  it("keeps a fence that is the LAST byte of the body byte for byte", async () => {
    const body = `leading paragraph\n\n${JS_BLOCK}`;

    await capture(harness, body);
    const rows = await storedBlocks(harness);

    expect(rows).toEqual([
      { content_hash: hashBlockBytes(JS_BLOCK), occurrence: 1, position: body.indexOf(JS_BLOCK), block: JS_BLOCK },
    ]);
  });

  it("keeps a fence in the MIDDLE of the body byte for byte, as the control", async () => {
    const body = `leading paragraph\n\n${JS_BLOCK}\n\ntrailing paragraph`;

    await capture(harness, body);
    const rows = await storedBlocks(harness);

    expect(rows).toEqual([
      { content_hash: hashBlockBytes(JS_BLOCK), occurrence: 1, position: body.indexOf(JS_BLOCK), block: JS_BLOCK },
    ]);
  });

  it("leaves the row set and its keys identical when the same body is captured twice", async () => {
    const body = `${JS_BLOCK}\n\nbetween\n\n${JS_BLOCK}\n\n${SH_BLOCK}`;
    const expectedKeys = [
      `${hashBlockBytes(SH_BLOCK)}:1`,
      `${hashBlockBytes(JS_BLOCK)}:1`,
      `${hashBlockBytes(JS_BLOCK)}:2`,
    ];

    await capture(harness, body);
    const first = await storedBlocks(harness);
    await captureSourceBlocks(harness.db, harness.stackId, SOURCE, body);
    const second = await storedBlocks(harness);

    // Both sides are sorted, so the assertion is about the key SET and not about the
    // order a hash happens to sort in.
    expect(first.map((row) => `${row.content_hash}:${row.occurrence}`).sort()).toEqual(expectedKeys.sort());
    expect(first).toHaveLength(expectedKeys.length);
    expect(second).toEqual(first);
  });

  it("moves a reused row's position without touching its key or its row identity", async () => {
    const before = `intro\n\n${JS_BLOCK}`;
    const after = `opening paragraph\n\nintro\n\n${JS_BLOCK}`;

    await capture(harness, before);
    const id = await rowId(harness, hashBlockBytes(JS_BLOCK), 1);
    await captureSourceBlocks(harness.db, harness.stackId, SOURCE, after);
    const rows = await storedBlocks(harness);

    expect(rows).toEqual([
      { content_hash: hashBlockBytes(JS_BLOCK), occurrence: 1, position: after.indexOf(JS_BLOCK), block: JS_BLOCK },
    ]);
    // Both halves matter: the position MOVED, and it moved on the same row under the
    // same occurrence -- an UPDATE of a live key, not a delete and a fresh insert.
    expect(rows[0]!.position).not.toBe(before.indexOf(JS_BLOCK));
    expect(await rowId(harness, hashBlockBytes(JS_BLOCK), 1)).toBe(id);
  });

  it("stores the fence's character index, not its byte offset", async () => {
    const body = `😀 above\n\n${JS_BLOCK}\n\nbelow`;

    await capture(harness, body);
    const rows = await storedBlocks(harness);

    // The emoji is two UTF-16 code units and four UTF-8 bytes, so the two units place
    // this fence at 10 and 12 respectively; the literal below is what tells them apart.
    expect(rows).toEqual([
      { content_hash: hashBlockBytes(JS_BLOCK), occurrence: 1, position: 10, block: JS_BLOCK },
    ]);
    expect(Buffer.byteLength(body.slice(0, body.indexOf(JS_BLOCK)), "utf8")).toBe(12);
  });

  it("assigns max+1 to an identical block inserted again, leaving every live key alone", async () => {
    const oneCopy = `intro\n\n${JS_BLOCK}\n\noutro`;
    const twoCopies = `intro\n\n${JS_BLOCK}\n\noutro\n\n${JS_BLOCK}\n\nend`;

    await capture(harness, oneCopy);
    const before = await storedBlocks(harness);
    await captureSourceBlocks(harness.db, harness.stackId, SOURCE, twoCopies);
    const after = await storedBlocks(harness);

    expect(before).toEqual([
      { content_hash: hashBlockBytes(JS_BLOCK), occurrence: 1, position: oneCopy.indexOf(JS_BLOCK), block: JS_BLOCK },
    ]);
    expect(after).toEqual([
      { content_hash: hashBlockBytes(JS_BLOCK), occurrence: 1, position: before[0]!.position, block: JS_BLOCK },
      { content_hash: hashBlockBytes(JS_BLOCK), occurrence: 2, position: twoCopies.lastIndexOf(JS_BLOCK), block: JS_BLOCK },
    ]);
  });

  it("keeps the survivor's key when one of two identical blocks disappears", async () => {
    const twoCopies = `${JS_BLOCK}\n\nmiddle\n\n${JS_BLOCK}`;
    const oneCopy = `${JS_BLOCK}\n\nmiddle`;

    await capture(harness, twoCopies);
    const before = await storedBlocks(harness);
    await captureSourceBlocks(harness.db, harness.stackId, SOURCE, oneCopy);
    const after = await storedBlocks(harness);

    expect(before.map((row) => row.occurrence)).toEqual([1, 2]);
    expect(after).toEqual([
      { content_hash: hashBlockBytes(JS_BLOCK), occurrence: 1, position: 0, block: JS_BLOCK },
    ]);
  });

  it("keeps occurrence 3 as 3 when the MIDDLE of three identical blocks disappears", async () => {
    // Three identical fences with two DISTINGUISHABLE gaps between them. The gaps are
    // load-bearing: with the same separator around all three blocks, deleting the middle
    // one yields a body byte-identical to truncating the last one, and no implementation
    // could decide which row went away. Different gap text makes the two scenarios
    // different inputs, which is what makes this case discriminate the middle hole.
    const threeCopies = `${JS_BLOCK}\n\nfirst gap\n\n${JS_BLOCK}\n\nsecond gap\n\n${JS_BLOCK}`;
    const middleRemoved = `${JS_BLOCK}\n\nfirst gap\n\nsecond gap\n\n${JS_BLOCK}`;

    await capture(harness, threeCopies);
    const before = await storedBlocks(harness);
    expect(before.map((row) => row.occurrence)).toEqual([1, 2, 3]);

    await captureSourceBlocks(harness.db, harness.stackId, SOURCE, middleRemoved);
    const after = await storedBlocks(harness);

    // Occurrence 3 SURVIVES at its key -- the hole at 2 is recorded, not refilled -- and
    // the survivor's own position is the offset of the fence that is still last.
    expect(after.map((row) => row.occurrence)).toEqual([1, 3]);
    expect(after.some((row) => row.occurrence === 2)).toBe(false);
    expect(after).toEqual([
      { content_hash: hashBlockBytes(JS_BLOCK), occurrence: 1, position: 0, block: JS_BLOCK },
      {
        content_hash: hashBlockBytes(JS_BLOCK),
        occurrence: 3,
        position: middleRemoved.lastIndexOf(JS_BLOCK),
        block: JS_BLOCK,
      },
    ]);
  });

  it("captures the blocks of a document saved through the ingest seam", async () => {
    const document = `---\ntitle: Fenced\n---\n\n${JS_BLOCK}`;

    await saveSourceDocument(harness.db, harness.stackId, { source: SOURCE, title: "Fenced", document });
    const rows = await storedBlocks(harness);
    const { body } = parseFrontmatterStatus(document);

    // `position` is an index into the BODY, which is what the two offsets below tell apart:
    // the frontmatter pushes the fence to a different index in the full document, so a
    // capture that had parsed the frontmatter as body text would store the other number.
    expect(document.indexOf(JS_BLOCK)).not.toBe(body.indexOf(JS_BLOCK));
    expect(rows).toEqual([
      {
        content_hash: hashBlockBytes(JS_BLOCK),
        occurrence: 1,
        position: body.indexOf(JS_BLOCK),
        block: JS_BLOCK,
      },
    ]);
    expect(await capturedAt(harness)).not.toBeNull();
  });

  it("records a captured instant for the source it measured", async () => {
    expect(await capturedAt(harness)).toBeNull();
    await capture(harness, `intro\n\n${JS_BLOCK}`);

    expect(await capturedAt(harness)).not.toBeNull();
  });

  it("records a MEASURED zero for a body that holds no fence", async () => {
    await capture(harness, "just prose, no fence anywhere");

    expect(await storedBlocks(harness)).toEqual([]);
    expect(await capturedAt(harness)).not.toBeNull();
  });

  it("writes no block row when the transaction that saved the source rolls back", async () => {
    const document = `---\ntitle: Fenced\n---\n\n${JS_BLOCK}`;
    const rollback = new Error("rollback requested");

    await expect(
      harness.db.transaction(async (tx) => {
        // The same cast `runInScope` makes: drizzle's transaction type is nominally
        // distinct from the handle the store accepts, while the connection is the point.
        const callerTx = tx as unknown as DatabaseHandle;
        await saveSourceDocument(harness.db, harness.stackId, { source: SOURCE, title: "Fenced", document }, callerTx);
        throw rollback;
      }),
    ).rejects.toBe(rollback);

    // Both rows are gone, which is the point: the block row was written on the caller's
    // transaction, not on a connection of its own that the rollback could not reach.
    expect(await storedBlocks(harness)).toEqual([]);
    expect(await capturedAt(harness)).toBeNull();
  });

  it("records a removed occurrence and never reissues it to a new identical block", async () => {
    await capture(harness, THREE_COPIES);
    expect((await storedBlocks(harness)).map((row) => row.occurrence)).toEqual([1, 2, 3]);

    // Removing the LAST block leaves a trailing hole: live [1, 2], occurrence 3 unaccounted for.
    await captureSourceBlocks(harness.db, harness.stackId, SOURCE, LAST_REMOVED);
    expect((await storedBlocks(harness)).map((row) => row.occurrence)).toEqual([1, 2]);

    await captureSourceBlocks(harness.db, harness.stackId, SOURCE, REAPPENDED);
    const afterAppend = await storedBlocks(harness);

    // The new identical block takes 4 and the hole at 3 stays empty forever, even though no
    // live row carries 3 any more -- the RECORD is what makes the number unavailable.
    expect(afterAppend.map((row) => row.occurrence)).toEqual([1, 2, 4]);
    expect(afterAppend.filter((row) => row.occurrence === 4)[0]!.content_hash).toBe(hashBlockBytes(JS_BLOCK));
    expect(afterAppend.filter((row) => row.occurrence === 4)[0]!.position).toBe(REAPPENDED.lastIndexOf(JS_BLOCK));

    const recorded = await storedRemovals(harness);
    expect(recorded.map((row) => row.occurrence)).toEqual([3]);
    expect(recorded[0]!.content_hash).toBe(hashBlockBytes(JS_BLOCK));
    expect(recorded[0]!.removed_at).not.toBeNull();
  });

  it("keeps a removal without a live row as the normal state, and a live-and-recorded pair as a defect", async () => {
    await capture(harness, THREE_COPIES);
    await captureSourceBlocks(harness.db, harness.stackId, SOURCE, LAST_REMOVED);

    // (i) A removal with NO live row is normal: the hole is the record, not a missing row.
    expect((await storedRemovals(harness)).some((row) => row.occurrence === 3)).toBe(true);
    expect((await storedBlocks(harness)).some((row) => row.occurrence === 3)).toBe(false);
    expect(await liveAndRecorded(harness)).toEqual([]);

    // (ii) A pair both live AND recorded is the defect, so the join stays empty after the
    // reappend -- where assigning the recorded 3 would put one key in both tables at once.
    await captureSourceBlocks(harness.db, harness.stackId, SOURCE, REAPPENDED);
    expect(await liveAndRecorded(harness)).toEqual([]);
    expect((await storedRemovals(harness)).map((row) => row.occurrence)).toEqual([3]);
  });

  it("leaves the middle-hole rows alone and records the middle occurrence as removed", async () => {
    const middleRemoved = `${JS_BLOCK}\n\nfirst gap\n\nsecond gap\n\n${JS_BLOCK}`;

    await capture(harness, THREE_COPIES);
    await captureSourceBlocks(harness.db, harness.stackId, SOURCE, middleRemoved);

    // The survivor keeps occurrence 3 -- the behaviour that was already correct -- and the
    // hole it left behind is now RECORDED rather than merely absent.
    expect((await storedBlocks(harness)).map((row) => row.occurrence)).toEqual([1, 3]);
    expect((await storedRemovals(harness)).map((row) => row.occurrence)).toEqual([2]);
  });

  it("captures a body that is ONLY an untagged fence as exactly one row", async () => {
    // The opening line is three backticks and nothing else: no info string, no tag, no
    // language word. A recognizer that required an info string would store zero rows, so
    // the single row below is the whole claim. D's `kind`/`lang` half has no column to
    // assert against -- `wiki.fenced_blocks` carries no such column by design -- so the
    // language question is answered by ABSENCE here, and the full-row `toEqual` is what
    // keeps an extra column visible if one ever appears.
    const body = "```\nconst answer = 42;\n```";

    await capture(harness, body);
    const rows = await storedBlocks(harness);

    // The body IS the block: the fence is its first byte, so position is 0, and the stored
    // slice is byte-identical to the source.
    expect(rows).toHaveLength(1);
    expect(rows).toEqual([
      { content_hash: hashBlockBytes(body), occurrence: 1, position: 0, block: body },
    ]);
  });
});
