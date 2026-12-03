/**
 * T3 of `odd/tasks/fenced-block-search.md` (S2, S4): a PAGE CHUNK carries no fenced block.
 *
 * `wiki.pages.body` holds the fenced blocks (`utils/fenced-blocks-store.ts:80` extracts them
 * from it) and that same body is what the page chunker splits
 * (`utils/embeddings-collect.ts:135`). The chunker is `splitIntoChunks` (`utils/retrieval.ts`),
 * and it damages a block on the way through: `extractParagraphs` splits blank-line runs and
 * trims every piece (`:87-90`), `hardCut` slices mid-fence at `CHUNK_MAX_CHARS` (`:123`). A
 * model therefore receives neither the page nor the block.
 *
 * These tests are written against the CHUNK-PRODUCING entry point, not against storage: what
 * is asserted is the text a chunk carries, and every hash in the store is derived from that
 * same text (`hashChunkText` over the chunk strings, `utils/embeddings-collect.ts:140`).
 *
 * R1 and R2 were RED on the unfixed chunker and say so; R3 pins the normal path so a strip
 * cannot disturb a fence-free body; R4 pins BOTH readings of an unclosed fence — the chunker's
 * (keep the remainder: page bodies are model output, so a malformed fence must not delete a
 * page) and the missing-link linter's (drop the remainder, its unchanged default).
 */
import { describe, it, expect } from "vitest";
import { splitIntoChunks } from "../packages/wiki/src/utils/retrieval.js";
import { stripFencedBlocks } from "../packages/wiki/src/utils/fenced-blocks.js";

/** A paragraph of prose long enough to stand alone, built from words so it reads as text. */
function paragraph(word: string, repeats: number): string {
  return Array.from({ length: repeats }, (_, index) => `${word}${index}`).join(" ");
}

/** The prose, then a fenced block, then more prose: the shape a compiled page has. */
function bodyWithFence(): string {
  return [
    paragraph("alpha", 40),
    "",
    "```ts",
    "const answer = 42;",
    "export function doomed() {}",
    "```",
    "",
    paragraph("omega", 40),
  ].join("\n");
}

/** The same body with the fence and its content removed, and nothing else touched. */
function bodyWithoutFence(): string {
  return [paragraph("alpha", 40), "", "", "", "", paragraph("omega", 40)].join("\n");
}

describe("page chunks carry no fenced block (T3, S1/S4)", () => {
  /**
   * R1 — the defect itself. Every line of the block's content and both of its fences must be
   * absent from every chunk, so no chunk can leak a fragment of a fence to a model. Fails on
   * the unfixed chunker, which emits the block as a trimmed paragraph of its own.
   */
  it("R1: produces chunks containing no line of the fenced block's content", () => {
    const chunks = splitIntoChunks(bodyWithFence());
    const carried = chunks.join("\n");

    expect(carried).not.toContain("const answer = 42;");
    expect(carried).not.toContain("export function doomed() {}");
    expect(carried).not.toContain("```ts");
    expect(chunks.some((chunk) => chunk.includes("```"))).toBe(false);
  });

  /**
   * R2 — removing the block must not reflow what surrounds it. The chunks of the body that
   * carries a fence are exactly the chunks of the same prose with the fence lines deleted, so
   * a page's prose chunks survive the strip byte for byte rather than being re-merged around
   * the hole the block left.
   */
  it("R2: a fenced block does not change the chunks of the surrounding prose", () => {
    expect(splitIntoChunks(bodyWithFence())).toEqual(splitIntoChunks(bodyWithoutFence()));
  });

  /**
   * R3 — the normal path, pinned. A fence-free body chunks as it always has: one paragraph
   * per paragraph, joined by a blank line while the target size allows, and the two
   * paragraphs are large enough to exceed `CHUNK_TARGET_CHARS` (800) together, so the
   * boundary is fixed here rather than incidental. The strings are compared as bytes.
   */
  it("R3: a body with no fence chunks byte-identically", () => {
    const first = paragraph("alpha", 100);
    const second = paragraph("omega", 100);

    expect(splitIntoChunks(`${first}\n\n${second}`)).toEqual([first, second]);
  });

  /**
   * R4 (a) — the malformed-fence case on the PAGE-CHUNKING path, and the reason the stripper
   * takes a policy argument. An opening fence nothing closes is NOT a block, which is the rule
   * `extractFencedBlocks` already applies to the same bytes, so the chunker keeps the whole
   * tail as ordinary text. The alternative — running the fence to the end of the page — would
   * silently truncate the text a model receives, and page bodies are model output.
   */
  it("R4a: an unclosed fence does not swallow the rest of the page", () => {
    const carried = splitIntoChunks(unclosedFenceBody()).join("\n");

    expect(carried).toContain("const answer = 42;");
    expect(carried).toContain("Prose after the malformed fence.");
    expect(carried).not.toBe("Prose before the fence.");
  });

  /**
   * R4 (b) — the same input through the missing-link linter's reading, PINNED AS OBSERVED: with
   * no policy argument the stripper still runs an unterminated fence to the end of the text, so
   * everything after the opening fence line is dropped. Its own doc comment states that rule and
   * the reason it was chosen (the linter must not resume matching inside a block nobody closed);
   * the default preserves it byte for byte, so moving the function changed nothing for that
   * caller. This asserts the behaviour, it does not bless it.
   */
  it("R4b: the default policy still drops an unclosed fence's remainder", () => {
    expect(stripFencedBlocks(unclosedFenceBody())).toBe("Prose before the fence.\n");
  });

  /** An opening fence with no closing line, wrapped in prose on both sides. */
  function unclosedFenceBody(): string {
    return [
      "Prose before the fence.",
      "",
      "```ts",
      "const answer = 42;",
      "",
      "Prose after the malformed fence.",
    ].join("\n");
  }
});
