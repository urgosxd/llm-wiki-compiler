/**
 * @file packages/wiki/src/utils/fenced-blocks-store.test.ts
 * @description T4 of `odd/tasks/block-capture.md` (S3, S9): the store's rows, read back
 * from the database instead of from the store's own answer.
 *
 * ## Why every case queries the table
 *
 * The store's contract is about what a LATER reader finds, not about what this call returned,
 * and the two can disagree in exactly the ways that matter here: a write that lands under a
 * different occurrence, a removal that renumbers its neighbour, a marker only set in a return
 * value. So each case issues its own `select` and asserts the rows a reader would see.
 *
 * ## Why the queries live in a fixture module
 *
 * The seeding, the raw `select`s and the bodies the cases run against are shared by every
 * case, and a second copy of that SQL would be a second definition of what the table keeps.
 * They live in `test/fixtures/fenced-blocks-store-harness.ts`, which is not a `.test.ts` so
 * the collector never treats it as a suite; this file keeps the CASES.
 *
 * ## Why the source row is seeded directly
 *
 * The block rows hang off `(stack_id, source_identity)` by foreign key, and this suite is
 * about the store, not about ingest: seeding the source lets every case call the capture step
 * any number of times without a second copy of ingest's rules in the way. The wiring is
 * covered by the existing source-ingest suites, which this task must leave unchanged.
 *
 * ## Why a real database
 *
 * Occurrence assignment is only promised under a row lock, the key is enforced by a unique
 * constraint, and the marker is a real column: a stubbed handle would prove that arguments
 * reached a function. The harness is the one the neighbouring dimension suites use (a
 * migrated per-run database plus one Stack this file owns).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import { provisionStack, wikiReachable } from "../../../../test/fixtures/stack-harness.js";
import type { KgPostgresHarness } from "../../../../test/fixtures/kg-postgres.js";
import {
  JS_BLOCK,
  LAST_REMOVED,
  REAPPENDED,
  SH_BLOCK,
  SOURCE,
  THREE_COPIES,
  capture,
  captureAndClassify,
  capturedAt,
  countCodeRows,
  liveAndRecorded,
  rowId,
  storedBlocks,
  storedRemovals,
} from "../../../../test/fixtures/fenced-blocks-store-harness.js";
import { saveSourceDocument } from "../dimensions/wiki/source-documents-store.js";
import { parseFrontmatterStatus } from "./markdown.js";
import { hashBlockBytes } from "./fenced-blocks.js";
import { captureSourceBlocks } from "./fenced-blocks-store.js";

/** The block table must exist for these cases to mean anything. */
const harnessReachable = await wikiReachable("fenced-store");

let harness: KgPostgresHarness;

function firstByteCase(): void {
  it("keeps a fence that is the FIRST byte of the body byte for byte", async () => {
    const body = `${JS_BLOCK}\n\ntrailing paragraph`;

    await capture(harness, body);
    const rows = await storedBlocks(harness);

    expect(rows).toEqual([
      { content_hash: hashBlockBytes(JS_BLOCK), occurrence: 1, position: 0, block: JS_BLOCK },
    ]);
  });
}

function lastByteCase(): void {
  it("keeps a fence that is the LAST byte of the body byte for byte", async () => {
    const body = `leading paragraph\n\n${JS_BLOCK}`;

    await capture(harness, body);
    const rows = await storedBlocks(harness);

    expect(rows).toEqual([
      { content_hash: hashBlockBytes(JS_BLOCK), occurrence: 1, position: body.indexOf(JS_BLOCK), block: JS_BLOCK },
    ]);
  });
}

function middleControlCase(): void {
  it("keeps a fence in the MIDDLE of the body byte for byte, as the control", async () => {
    const body = `leading paragraph\n\n${JS_BLOCK}\n\ntrailing paragraph`;

    await capture(harness, body);
    const rows = await storedBlocks(harness);

    expect(rows).toEqual([
      { content_hash: hashBlockBytes(JS_BLOCK), occurrence: 1, position: body.indexOf(JS_BLOCK), block: JS_BLOCK },
    ]);
  });
}

function repeatCaptureCase(): void {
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
}

function reusedRowPositionCase(): void {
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
}

function characterIndexCase(): void {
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
}

function insertedIdenticalBlockCase(): void {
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
}

function survivorKeyCase(): void {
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
}

function middleOfThreeCase(): void {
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
}

function ingestSeamCase(): void {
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
}

function capturedInstantCase(): void {
  it("records a captured instant for the source it measured", async () => {
    expect(await capturedAt(harness)).toBeNull();
    await capture(harness, `intro\n\n${JS_BLOCK}`);

    expect(await capturedAt(harness)).not.toBeNull();
  });
}

function measuredZeroCase(): void {
  it("records a MEASURED zero for a body that holds no fence", async () => {
    await capture(harness, "just prose, no fence anywhere");

    expect(await storedBlocks(harness)).toEqual([]);
    expect(await capturedAt(harness)).not.toBeNull();
  });
}

function rolledBackSaveCase(): void {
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
}

function removedOccurrenceCase(): void {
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
}

function liveAndRecordedCase(): void {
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
}

function middleHoleCase(): void {
  it("leaves the middle-hole rows alone and records the middle occurrence as removed", async () => {
    const middleRemoved = `${JS_BLOCK}\n\nfirst gap\n\nsecond gap\n\n${JS_BLOCK}`;

    await capture(harness, THREE_COPIES);
    await captureSourceBlocks(harness.db, harness.stackId, SOURCE, middleRemoved);

    // The survivor keeps occurrence 3 -- the behaviour that was already correct -- and the
    // hole it left behind is now RECORDED rather than merely absent.
    expect((await storedBlocks(harness)).map((row) => row.occurrence)).toEqual([1, 3]);
    expect((await storedRemovals(harness)).map((row) => row.occurrence)).toEqual([2]);
  });
}

function untaggedFenceOnlyCase(): void {
  it("captures a body that is ONLY an untagged fence as exactly one row", async () => {
    // The opening line is three backticks and nothing else: no info string, no tag, no
    // language word. A recognizer that required an info string would store zero rows, so
    // the single row below is the whole claim, and the classification columns are asserted
    // by the cases that follow.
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
}

function untaggedClassificationCase(): void {
  it("classifies an untagged fence as code, with a NULL lang and never an empty string", async () => {
    const body = "```\nconst answer = 42;\n```";

    const row = await captureAndClassify(harness, body, "code");

    // The absence of a tag is an ABSENT value, not a zero-length one: an empty string is a
    // tag whose characters happen to be none, and no consumer can tell that from a real one
    // unless this case refuses it.
    expect(row.lang).toBeNull();
    expect(row.lang).not.toBe("");
  });
}

function mermaidFenceCase(): void {
  it("classifies a `mermaid` fence as a diagram and leaves it out of the code count", async () => {
    const body = "```mermaid\ngraph TD;\n  a --> b;\n```";

    const row = await captureAndClassify(harness, body, "diagram");

    expect(row).toEqual({
      content_hash: hashBlockBytes(body),
      occurrence: 1,
      kind: "diagram",
      lang: "mermaid",
    });
    // The count is the half a per-row assertion cannot state: a classifier that wrote
    // 'diagram' and ALSO left a code row for the same source would satisfy the row above.
    expect(await countCodeRows(harness)).toBe(0);
  });
}

function tagCharactersCase(): void {
  it("stores the tag's exact characters while comparing it case-insensitively", async () => {
    const body = "```Mermaid\ngraph TD;\n  a --> b;\n```";

    const row = await captureAndClassify(harness, body, "diagram");

    // Verbatim: the characters the author wrote, not the ones the comparison used.
    expect(row.lang).toBe("Mermaid");
  });
}

function taggedCodeFenceCase(): void {
  it("classifies a tagged non-mermaid fence as code and keeps the tag", async () => {
    const body = "```js\nconst answer = 42;\n```";

    const row = await captureAndClassify(harness, body, "code");

    expect(row.lang).toBe("js");
  });
}

describe.skipIf(!harnessReachable)("the fenced-block store", () => {
  beforeEach(async () => {
    harness = (await provisionStack("fenced-store")).harness;
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  firstByteCase();
  lastByteCase();
  middleControlCase();
  repeatCaptureCase();
  reusedRowPositionCase();
  characterIndexCase();
  insertedIdenticalBlockCase();
  survivorKeyCase();
  middleOfThreeCase();
  ingestSeamCase();
  capturedInstantCase();
  measuredZeroCase();
  rolledBackSaveCase();
  removedOccurrenceCase();
  liveAndRecordedCase();
  middleHoleCase();
  untaggedFenceOnlyCase();
  untaggedClassificationCase();
  mermaidFenceCase();
  tagCharactersCase();
  taggedCodeFenceCase();
});
