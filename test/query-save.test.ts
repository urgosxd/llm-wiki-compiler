/**
 * @file `query --save` refuses to persist an answer — the S6 ruling, at the query boundary.
 *
 * The two cases below used to assert a saved page: that its frontmatter carried a summary
 * and that the summary reached `wiki/index.md` under `## Saved Queries`. Neither can hold
 * any more. S6 (`odd/tasks/wiki-concepts-only.md`) was ruled by the Manager and the save is
 * REFUSED, not redirected: an answer is *derived*, a concept is *compiled source
 * knowledge*, and persisting answers under `concepts` would make generated material
 * indistinguishable from what a source actually said.
 *
 * So these are the refusal witnesses (R17), and they assert the whole refusal rather than
 * its wording: the exact message, that nothing was saved, and that the root's `wiki/` tree
 * is byte-identical afterwards — a refusal that leaves debris is not a refusal. The
 * summary helper keeps its own coverage untouched below.
 */
import "./fixtures/file-mode.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildFrontmatter } from "../packages/wiki/src/utils/markdown.js";
import { generateAnswer, summarizeAnswer } from "../packages/wiki/src/commands/query.js";
import { callClaude } from "../packages/wiki/src/utils/llm.js";
import { makeTempRoot } from "./fixtures/temp-root.js";
import { generateAndReadIndex } from "./fixtures/generate-and-read-index.js";

vi.mock("../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));

/**
 * The refusal, written out as a literal on purpose.
 *
 * Importing the production constant would make this witness tautological: a reworded
 * refusal would keep the test green while the docs and the MCP description kept the old
 * sentence. The contract is the STRING.
 */
const REFUSAL = "query --save refused: the wiki stores concepts, and an answer is not one.";

/**
 * SHA-256 over every file under `wiki/`, path and bytes, in sorted order.
 *
 * @param root - Project root whose `wiki/` tree is hashed.
 * @returns Hex digest of the tree.
 */
async function wikiTreeHash(root: string): Promise<string> {
  const entries = await readdir(path.join(root, "wiki"), { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
    .sort();
  const hash = createHash("sha256");
  for (const file of files) hash.update(file).update(await readFile(path.join(root, file)));
  return hash.digest("hex");
}

describe("summarizeAnswer", () => {
  it("extracts the first sentence from an answer", () => {
    const answer = "Knowledge compilation transforms raw sources into structured wiki pages. It uses a two-phase pipeline.";
    expect(summarizeAnswer(answer)).toBe("Knowledge compilation transforms raw sources into structured wiki pages.");
  });

  it("truncates long first sentences to 120 chars", () => {
    const longSentence = "A".repeat(200) + ". Second sentence.";
    expect(summarizeAnswer(longSentence).length).toBe(120);
  });

  it("handles single-line answers", () => {
    const answer = "LLMs are large language models.";
    expect(summarizeAnswer(answer)).toBe("LLMs are large language models.");
  });

  it("uses only the first line of multi-line answers", () => {
    const answer = "First line answer.\n\nSecond paragraph with more detail.";
    expect(summarizeAnswer(answer)).toBe("First line answer.");
  });

  it("handles empty answer", () => {
    expect(summarizeAnswer("")).toBe("");
  });
});

describe("query --save refuses the answer it generated", () => {
  let root: string;

  beforeEach(async () => {
    root = await makeTempRoot("qsave");
    const conceptFm = buildFrontmatter({ title: "LLM", summary: "Large language models" });
    await writeFile(path.join(root, "wiki/concepts/llm.md"), `${conceptFm}\n\nLLMs are neural networks.\n`);
    vi.stubEnv("VOYAGE_API_KEY", "");
    vi.stubEnv("LLMWIKI_EMBEDDINGS", "off");
  });

  afterEach(() => vi.unstubAllEnvs());

  /**
   * Stub both provider requests, keeping retrieval, refusal and logging real.
   *
   * @param answer - The answer body the generation step returns.
   */
  function answerWith(answer: string): void {
    vi.mocked(callClaude).mockReset().mockImplementation(async (options) => {
      if (options.tools) return JSON.stringify({ pages: ["concepts/llm"], reasoning: "Selected llm" });
      return answer;
    });
  }

  it("refuses, leaves the wiki tree byte-identical, and adds no saved section to the index", async () => {
    answerWith("An LLM is a large language model trained on text corpora.");
    const treeBefore = await wikiTreeHash(root);

    const result = await generateAnswer(root, "What is an LLM?", { save: true });

    expect(result.publicationRefusal?.message).toBe(REFUSAL);
    expect(result.saved).toBeUndefined();
    // The refusal is what the request receives; the answer itself is still generated.
    expect(result.answer).toBe("An LLM is a large language model trained on text corpora.");
    expect(await wikiTreeHash(root)).toBe(treeBefore);
    // The two assertions this case used to make, inverted: the index holds no saved
    // section and no entry for the answer, because no page was produced to list.
    const index = await generateAndReadIndex(root);
    expect(index).not.toContain("## Saved Queries");
    expect(index).not.toContain("what-is-an-llm");
  });

  it("refuses even when every citation resolves, so the rule is the destination and not the links", async () => {
    answerWith("LLMs are neural networks, per [[LLM]].");
    const treeBefore = await wikiTreeHash(root);

    const result = await generateAnswer(root, "What is an LLM?", { save: true });

    expect(result.answerCitations?.citations).toEqual([
      { target: "llm", status: "resolved", pageId: "concepts/llm" },
    ]);
    expect(result.publicationRefusal?.message).toBe(REFUSAL);
    expect(result.saved).toBeUndefined();
    expect(await wikiTreeHash(root)).toBe(treeBefore);
  });
});
