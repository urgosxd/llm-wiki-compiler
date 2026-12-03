/**
 * Behavioral pins for phase-1 fenced-block capture: pin A (NECESSITY), pin B (key
 * stability), pin C (round trip at three positions) and the recognition contract.
 *
 * PIN A IS A NECESSITY ARGUMENT, NOT AN ORDERING PROOF. "Capture before the chunker"
 * proves nothing here: the chunker never receives source markdown — all five call sites
 * of `splitIntoChunks` consume page bodies, and pages are model output, not copies. What
 * pin A proves is that the chunker DESTROYS these bytes — it collapses an interior blank
 * line, replaces newlines with spaces and hard-cuts mid-fence — so an artifact produced
 * from its output could never be byte-identical to the source. Every pin A case asserts
 * both sides: the captured block equals the exact source slice, and the chunker's own
 * output for the same bytes differs.
 *
 * Every assertion goes through the public interface — the captured string, the planned
 * key, the chunker's returned chunks — and never inspects internal storage.
 */
import { describe, expect, it } from "vitest";

import { CHUNK_MAX_CHARS } from "./constants.js";
import {
  FENCE_MIN_RUN,
  MAX_FENCE_INDENT,
  SHA256_HEX_LENGTH,
  extractFencedBlocks,
  planBlockWrites,
} from "./fenced-blocks.js";
import type { BlockWritePlan, ExtractedBlock, LiveBlockRow } from "./fenced-blocks.js";
import { splitIntoChunks } from "./retrieval.js";

/** A block whose bytes are short and easy to compare; its sha256 is pinned below. */
const JS_BLOCK = ["```js", "const answer = 42;", "```"].join("\n");

/** sha256 hex of {@link JS_BLOCK}, so the key's hash leg is pinned to bytes, not to a helper. */
const JS_BLOCK_SHA256 = "4d581a7ffc61cbd5142dec98a33090e503ad3ddb6f37c3a3d1b03d9f87aeab78";

/** Prose that must survive capture untouched on either side of a block. */
const BEFORE = "Intro paragraph before the fence.\n\n";

/** A second block, distinct in content from {@link JS_BLOCK}. */
const SH_BLOCK = ["```sh", "printf '%s' hello", "```"].join("\n");

/** The planner's key set, spelled `contentHash:occurrence` so a diff reads as an identity change. */
const keySet = (plan: BlockWritePlan): string[] =>
  plan.writes.map((write) => `${write.contentHash}:${write.occurrence}`);

/**
 * Asserts the capture half of pin A — exactly one block, byte-identical to the source
 * slice — and returns the chunker's own output for the same bytes, so each necessity
 * case states its destruction without restating the scaffold.
 */
const captureThenChunk = (block: string): string[] => {
  const body = `${block}\n`;
  const captured = extractFencedBlocks(body);
  expect(captured).toHaveLength(1);
  expect(captured[0]!.block).toBe(block);
  return splitIntoChunks(body);
};

/** Asserts a body captures to exactly one block, and returns it so each case reads as its position. */
const onlyCapturedBlock = (body: string): ExtractedBlock => {
  const captured = extractFencedBlocks(body);
  expect(captured).toHaveLength(1);
  return captured[0]!;
};

describe("pin A NECESSITY - the chunker destroys these bytes", () => {
  it("collapses an interior blank line that the captured block keeps", () => {
    const block = ["```text", "first line", "", "", "second line", "```"].join("\n");

    // The measured destruction: the two blank lines inside the block become one.
    const chunks = captureThenChunk(block);
    expect(chunks).toEqual(["```text\nfirst line\n\nsecond line\n```"]);
    expect(chunks.some((chunk) => chunk.includes(block))).toBe(false);
  });

  it("cuts mid-fence when the block exceeds CHUNK_MAX_CHARS", () => {
    const line = "const value = compute(alpha, beta, gamma);";
    const block = ["```ts", ...Array.from({ length: 40 }, () => line), "```"].join("\n");

    const chunks = captureThenChunk(block);
    expect(chunks).toHaveLength(2);
    // The first piece is exactly the cap, and the cap does not land on a line boundary.
    expect(chunks[0]).toHaveLength(CHUNK_MAX_CHARS);
    expect(chunks[0]!.endsWith("\n")).toBe(false);
    expect(chunks.some((chunk) => chunk.includes(block))).toBe(false);
    // Only the fence coherence is lost: the pieces still concatenate back to the bytes.
    expect(chunks.join("")).toBe(block);
  });

  it("turns a multi-line block's newlines into spaces when it is sentence-split", () => {
    const line = "log the event as a plain sentence.";
    const block = ["```text", ...Array.from({ length: 45 }, () => line), "```"].join("\n");
    expect(block).toContain("sentence.\nlog the event");

    const chunks = captureThenChunk(block);
    expect(chunks.some((chunk) => chunk.includes(block))).toBe(false);
    expect(chunks.some((chunk) => chunk.includes("sentence.\nlog the event"))).toBe(false);
    expect(chunks.join(" ")).toContain("sentence. log the event");
  });
});

describe("pin B KEY STABILITY - two captures of unchanged input", () => {
  /** The same source body, with one block repeated so occurrence numbering is exercised. */
  const body = ["Intro.", "", JS_BLOCK, "", SH_BLOCK, "", JS_BLOCK, ""].join("\n");

  it("produces an identical key set when the same body is captured twice", () => {
    const firstPass = planBlockWrites({ blocks: extractFencedBlocks(body), liveRows: [] });
    const secondPass = planBlockWrites({ blocks: extractFencedBlocks(body), liveRows: [] });

    expect(keySet(secondPass)).toEqual(keySet(firstPass));
    const keys = keySet(firstPass);
    expect(keys).toHaveLength(3);
    expect(keys[0]).toBe(`${JS_BLOCK_SHA256}:1`);
    expect(keys[2]).toBe(`${JS_BLOCK_SHA256}:2`);
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[1]!.endsWith(":1")).toBe(true);
  });

  it("reuses every occurrence when a second capture plans against the first pass's rows", () => {
    const firstPass = planBlockWrites({ blocks: extractFencedBlocks(body), liveRows: [] });
    expect(firstPass.removals).toEqual([]);

    const liveRows: LiveBlockRow[] = firstPass.writes.map((write) => ({
      contentHash: write.contentHash,
      occurrence: write.occurrence,
      position: write.position,
    }));
    const secondPass = planBlockWrites({ blocks: extractFencedBlocks(body), liveRows });

    expect(secondPass.writes.every((write) => write.reused)).toBe(true);
    expect(secondPass.writes.map((write) => write.occurrence)).toEqual(
      firstPass.writes.map((write) => write.occurrence),
    );
    expect(secondPass.removals).toEqual([]);
  });
});

describe("the planner keeps a key when its neighbour disappears, and never refills a hole", () => {
  it("keeps the survivor's occurrence and reports the removal", () => {
    const body = ["Intro.", "", JS_BLOCK, "", JS_BLOCK, ""].join("\n");
    const liveRows: LiveBlockRow[] = [
      { contentHash: JS_BLOCK_SHA256, occurrence: 1, position: 8 },
      { contentHash: JS_BLOCK_SHA256, occurrence: 2, position: 38 },
    ];
    // One of the two identical blocks is deleted from the source.
    const plan = planBlockWrites({
      blocks: extractFencedBlocks(body.replace(`${JS_BLOCK}\n\n${JS_BLOCK}`, JS_BLOCK)),
      liveRows,
    });

    expect(plan.writes.map((write) => write.occurrence)).toEqual([1]);
    expect(plan.removals).toEqual([{ contentHash: JS_BLOCK_SHA256, occurrence: 2, position: 38 }]);
  });

  it("assigns max+1 to a second identical block and leaves the live key alone", () => {
    const liveRows: LiveBlockRow[] = [
      { contentHash: JS_BLOCK_SHA256, occurrence: 1, position: 0 },
    ];
    const plan = planBlockWrites({
      blocks: extractFencedBlocks(`${JS_BLOCK}\n\n${JS_BLOCK}`),
      liveRows,
    });

    expect(plan.writes.map((write) => write.occurrence)).toEqual([1, 2]);
    expect(plan.writes.map((write) => write.reused)).toEqual([true, false]);
    expect(plan.removals).toEqual([]);
  });

  it("does not refill a hole the store still remembers", () => {
    const plan = planBlockWrites({
      blocks: extractFencedBlocks(JS_BLOCK),
      liveRows: [],
      highestAssigned: { [JS_BLOCK_SHA256]: 7 },
    });

    expect(plan.writes).toHaveLength(1);
    expect(plan.writes[0]!.occurrence).toBe(8);
    expect(plan.writes[0]!.reused).toBe(false);
    expect(plan.removals).toEqual([]);
  });
});

describe("the planner keeps both keys when bytes are inserted above two identical blocks", () => {
  it("leaves both keys alone when a paragraph is inserted above two identical blocks", () => {
    const old = `intro\n\n${JS_BLOCK}\n\noutro\n\n${JS_BLOCK}\n\nend`;
    const inserted = `an extra inserted paragraph\n\n${old}`;
    const pass1 = planBlockWrites({ blocks: extractFencedBlocks(old), liveRows: [] });
    expect(pass1.writes.map((write) => write.occurrence)).toEqual([1, 2]);

    // An insertion moves fences DOWN, so a row sitting to the RIGHT of a block belongs to
    // a LATER block and must not be claimed.
    const plan = planBlockWrites({
      blocks: extractFencedBlocks(inserted),
      liveRows: pass1.writes.map(({ contentHash, occurrence, position }) => ({
        contentHash,
        occurrence,
        position,
      })),
    });

    expect(plan.writes.map((write) => write.occurrence)).toEqual([1, 2]);
    expect(plan.writes.every((write) => write.reused)).toBe(true);
    expect(plan.removals).toEqual([]);
  });
});

describe("pin C ROUND TRIP at three positions", () => {
  it("captures a fence as the FIRST byte of the body", () => {
    const captured = onlyCapturedBlock(JS_BLOCK);

    expect(captured.block).toBe(JS_BLOCK);
    expect(captured.position).toBe(0);
  });

  it("captures a fence as the LAST byte of the body", () => {
    const captured = onlyCapturedBlock(`${BEFORE}${JS_BLOCK}`);

    expect(captured.block).toBe(JS_BLOCK);
    expect(captured.position).toBe(BEFORE.length);
  });

  it("captures a fence in the middle as the control", () => {
    const captured = onlyCapturedBlock(`${BEFORE}${JS_BLOCK}\n\nAfter the fence.`);

    expect(captured.block).toBe(JS_BLOCK);
    expect(captured.position).toBe(BEFORE.length);
  });
});

function hashExactBytesCase(): void {
  it("hashes the exact block bytes, not a prefix of them", () => {
    const captured = extractFencedBlocks(`${BEFORE}${JS_BLOCK}`);

    expect(captured[0]!.contentHash).toBe(JS_BLOCK_SHA256);
    expect(captured[0]!.contentHash).toHaveLength(SHA256_HEX_LENGTH);
  });
}

function characterIndexCase(): void {
  it("reports a character index, not a byte index", () => {
    // Astral emoji are two UTF-16 code units, so a byte- or code-point-indexed offset differs.
    const body = `\u{1F389}\n\n${JS_BLOCK}`;

    const captured = extractFencedBlocks(body);
    expect(captured[0]!.position).toBe(4);
  });
}

function fenceIndentCase(): void {
  it("accepts up to MAX_FENCE_INDENT leading spaces and rejects one more", () => {
    const indented = extractFencedBlocks("   ```\nx\n   ```");

    expect(MAX_FENCE_INDENT).toBe(3);
    // The opening indent is NOT part of the block; the closing line's indent is.
    expect(indented.map((captured) => captured.block)).toEqual(["```\nx\n   ```"]);
    expect(indented[0]!.position).toBe(3);
    expect(extractFencedBlocks("    ```\nx\n    ```")).toEqual([]);
  });
}

function closingRunCase(): void {
  it("requires a closing run at least as long as the opening run", () => {
    const opening = "`".repeat(FENCE_MIN_RUN + 1);
    const shorter = "`".repeat(FENCE_MIN_RUN);

    expect(extractFencedBlocks(`${opening}\nx\n${opening}`)[0]!.block).toBe(`${opening}\nx\n${opening}`);
    expect(extractFencedBlocks(`${opening}\nx\n${shorter}\ny\n${opening}`)[0]!.block).toBe(
      `${opening}\nx\n${shorter}\ny\n${opening}`,
    );
    expect(extractFencedBlocks(`${opening}\nx\n${shorter}`)).toEqual([]);
  });
}

function unclosedFenceCase(): void {
  it("records nothing for an unclosed fence", () => {
    expect(extractFencedBlocks("```js\nnever closed\n")).toEqual([]);
    expect(extractFencedBlocks("~~~\nx\n~~~ not-a-close\n")).toEqual([]);
  });
}

function inlineCodeCase(): void {
  it("records nothing for inline code spans or four-space indented code", () => {
    expect(extractFencedBlocks("Text with `inline code` and ``double`` spans.\n")).toEqual([]);
    expect(extractFencedBlocks("    const indented = true;\n")).toEqual([]);
  });
}

function htmlBlockCase(): void {
  it("records nothing for a fence inside an HTML block, and resumes after it", () => {
    expect(extractFencedBlocks("<div>\n```js\nx\n```\n</div>\n")).toEqual([]);

    const afterHtml = `<div>\nx\n</div>\n\n${JS_BLOCK}`;
    expect(extractFencedBlocks(afterHtml).map((captured) => captured.block)).toEqual([JS_BLOCK]);
  });
}

function tildeFenceCase(): void {
  it("captures tilde fences and ignores a closing line with trailing non-space text", () => {
    expect(extractFencedBlocks("~~~python\nprint(1)\n~~~")[0]!.block).toBe("~~~python\nprint(1)\n~~~");
    expect(extractFencedBlocks("```js\ncode\n``` trailing")[0]).toBeUndefined();
  });
}

describe("recognition contract", () => {
  hashExactBytesCase();
  characterIndexCase();
  fenceIndentCase();
  closingRunCase();
  unclosedFenceCase();
  inlineCodeCase();
  htmlBlockCase();
  tildeFenceCase();
});
