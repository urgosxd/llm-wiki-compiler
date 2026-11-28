/**
 * @file packages/foundation/src/docx-to-markdown.test.ts
 * @description What a `.docx` must become for this repository to treat it as a markdown source.
 *
 * WHY THIS FILE EXISTS. Spec S4 of `odd/tasks/kg-docx-ingestion.md` says a `.docx` whose content
 * equals a `.md` source must yield the same downstream outcome, and S5 says there is exactly ONE
 * converter, living in this package because both dimensions declare it and may not import each
 * other. A converter that dropped headings and lists would satisfy every "it returned a string"
 * assertion and still make the KG graph empty for a heading-structured document, so the assertions
 * here are about STRUCTURE and EXACT BYTES, not about a non-empty result.
 *
 * The five tests pin one rule each:
 *
 * 1. a Heading 1 survives as an ATX heading — the exact thing `mammoth.extractRawText` discards;
 * 2. a bulleted list survives as markdown list lines with a `-` marker;
 * 3. body prose is reproduced BYTE-IDENTICALLY, with no escaped punctuation — the exact thing
 *    `mammoth.convertToMarkdown` gets wrong (`quarter\.`);
 * 4. a Word table arrives as a GFM pipe table — header row, separator row, body rows — with
 *    the first `<tr>` promoted to the header AND kept in the body, because Word marks no
 *    header row and dropping it would lose one;
 * 5. invalid bytes REJECT rather than resolving with an empty string, so a caller cannot mistake an
 *    unreadable archive for a document with no text.
 *
 * The fixture is a real Office Open XML archive read from disk through a path resolved from
 * `import.meta.url`, never from the working directory, and the real converters are exercised —
 * nothing is mocked.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { convertDocxToMarkdown } from "./docx-to-markdown.js";

/** The structured fixture: heading, paragraph, three bullets and a 2x2 table, in that order. */
const FIXTURE_PATH = fileURLToPath(
  new URL("../../../test/fixtures/documents/structure.docx", import.meta.url),
);

/** Convert the structured fixture once per test, through the public entry point. */
async function convertFixture(): Promise<string> {
  return convertDocxToMarkdown(await readFile(FIXTURE_PATH));
}

/** Split a conversion into trimmed lines, dropping the blank ones markdown uses as separators. */
function contentLines(markdown: string): string[] {
  return markdown
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Collapse runs of spaces inside a line.
 *
 * Turndown pads a list marker to four columns (`-   item`), which is valid markdown but not what a
 * person types; collapsing the padding lets the assertions state the marker and the text without
 * pinning a column count that carries no meaning.
 */
function collapseSpaces(line: string): string {
  return line.replace(/\s+/g, " ");
}

describe("convertDocxToMarkdown", () => {
  it("keeps a Heading 1 as an ATX heading line", async () => {
    const lines = contentLines(await convertFixture());

    expect(lines).toContain("# Quarterly Report");
  });

  it("keeps a bulleted list as dash-marker markdown list lines", async () => {
    const items = contentLines(await convertFixture())
      .map(collapseSpaces)
      .filter((line) => line.startsWith("- "));

    expect(items).toEqual(["- North region up", "- South region flat", "- West region down"]);
  });

  it("reproduces body prose byte-identically, with no escaped punctuation", async () => {
    const markdown = await convertFixture();
    const sentence = "Revenue grew across every region this quarter.";

    expect(markdown).toContain(sentence);
    expect(markdown).not.toContain("this quarter\\.");
  });

  it("converts the table into a GFM pipe table: header, separator and body rows", async () => {
    const markdown = await convertFixture();

    // Every line of the document, not only the pipe ones: a converter that emitted the table
    // AND the flattened cell paragraphs it replaced would satisfy a pipe-only comparison. The
    // fixture's table carries no header row of its own, so its first row is the header and is
    // repeated as the first body row — no row lost, no column invented, no flat cell left.
    expect(contentLines(markdown).map(collapseSpaces)).toEqual([
      "# Quarterly Report",
      "Revenue grew across every region this quarter.",
      "- North region up",
      "- South region flat",
      "- West region down",
      "| Region | Growth |",
      "| --- | --- |",
      "| Region | Growth |",
      "| North | 12% |",
    ]);
  });

  it("rejects bytes that are not an Office Open XML archive", async () => {
    const bytes = Uint8Array.from([0x00, 0x01, 0x02]);

    await expect(convertDocxToMarkdown(bytes)).rejects.toThrow();
  });
});
