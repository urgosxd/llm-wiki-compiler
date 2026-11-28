/**
 * @file test/ingest/docx-adapter.test.ts
 * @description What the wiki `.docx` adapter must hand the pipeline: MARKDOWN, not
 * flattened prose, with a title, and never a crash of its own making.
 *
 * ## Why a `.docx` has its own adapter
 *
 * A `.docx` is a zip container of OOXML parts, so reading it as UTF-8 text yields
 * binary noise and detecting it by content is pointless — the extension is the only
 * cheap signal. That is why the format gets a dispatch entry (`SourceType` gains
 * `"docx"`) and one adapter, `src/ingest/docx.ts`, instead of a new branch inside
 * `src/ingest/file.ts` (S5: one seam, no per-format pipeline fork).
 *
 * ## What changed, and why these tests are the spec of it
 *
 * The adapter used to call `mammoth.extractRawText` itself; it now delegates to the
 * one converter both surfaces reuse, `@repo/foundation/docx-to-markdown`
 * (`packages/foundation/src/docx-to-markdown.ts`), so its `content` is markdown.
 * That is the intended behaviour change, not a side effect: the body written to the
 * page is what the extractor downstream reads, so a heading and a list that arrive
 * as bare prose are lost to the knowledge graph. The format knowledge now lives in
 * exactly one place; what these tests still pin is what the adapter OWNS.
 *
 * ## The four rules, one test each
 *
 * 1. **Structure survives.** The fixture carries a Heading 1, one paragraph and a
 *    three-item bulleted list; a flattened conversion ("every paragraph is prose")
 *    reads as success while the heading hierarchy and list membership are gone.
 * 2. **Prose is byte-identical.** `mammoth.convertToMarkdown` escapes punctuation
 *    that is not markdown syntax, so the sentence would carry a backslash the author
 *    never typed; that must not appear.
 * 3. **The table is flattened, asserted as TRUE.** A Word table becomes consecutive
 *    paragraphs of cell text with no pipe syntax in every candidate converter
 *    measured, so the fixture's four cells are asserted in reading order and the
 *    output is asserted to carry no `|`. This states a known limitation instead of
 *    promising table support.
 * 4. **Unchanged behaviour still holds.** A corrupt archive fails with the adapter's
 *    own message naming the file and the format (S7: no stack-trace leak), and a
 *    document with no text resolves with empty content and is rejected by the shared
 *    `enforceMinContent` guard rather than by a per-format Policy copy.
 *
 * The fixtures are produced by `test/fixtures/documents/make-fixtures.mjs` and read
 * through absolute paths resolved from `import.meta.url`, never from the working
 * directory. The real parser is exercised — nothing is mocked.
 */

import { describe, it, expect } from "vitest";
import ingestDocx from "../../packages/wiki/src/ingest/docx.js";
import { titleFromFilename } from "../../packages/wiki/src/ingest/shared.js";
import { enforceCharLimit, enforceMinContent } from "../../packages/wiki/src/services/ingest/document.js";
import { fixture, settle } from "./document-fixtures.js";

describe("ingestDocx: a document arrives as markdown", () => {
  it("keeps the document structure: an ATX heading and the three list items", async () => {
    const { content } = await ingestDocx(fixture("structure.docx"));

    // The Heading 1 must arrive as an ATX heading LINE. Flattened prose says
    // "Quarterly Report" on its own line too, so the marker is what is asserted.
    expect(content).toMatch(/^# Quarterly Report$/m);
    // Three bullets, each on its own line, carrying a dash list marker (Turndown
    // pads it to an alignment column, which is valid markdown either way).
    for (const item of ["North region up", "South region flat", "West region down"]) {
      expect(content).toMatch(new RegExp(`^-\\s+${item}$`, "m"));
    }
  });

  /**
   * Paragraph ORDER, on the plainest fixture there is.
   *
   * `probe.docx` holds exactly two prose paragraphs and no heading, list or table,
   * so it isolates one question: does the converter keep the paragraphs in the
   * order the author wrote them? A converter that collects paragraphs into a set,
   * or walks the body bottom-up, still CONTAINS both strings — presence alone
   * reads as success while the document is scrambled — so only the relative
   * positions can catch it. The richer `structure.docx` cases above assert
   * structure, not sequence, which is why this stays its own fixture and its own
   * test.
   */
  it("keeps the two prose paragraphs in document order", async () => {
    const { content } = await ingestDocx(fixture("probe.docx"));

    const bravo = content.indexOf("DOCX probe sentinel bravo");
    const foxtrot = content.indexOf("DOCX probe sentinel foxtrot");

    expect(bravo).toBeGreaterThan(-1);
    expect(foxtrot).toBeGreaterThan(-1);
    expect(bravo).toBeLessThan(foxtrot);
  });

  it("reproduces body prose byte-identically, with no escaped punctuation", async () => {
    const { content } = await ingestDocx(fixture("structure.docx"));

    expect(content).toContain("Revenue grew across every region this quarter.");
    expect(content).not.toContain("this quarter\\.");
  });

  it("EXPECTED flattening: table cells arrive as text in order, with no pipe tables", async () => {
    const { content } = await ingestDocx(fixture("structure.docx"));

    // The table is the document's tail, so the cell sequence is measured from its
    // first cell: the earlier bullet that also says "North region up" cannot be
    // mistaken for a cell.
    const head = content.search(/^Region$/m);
    expect(head).toBeGreaterThan(-1);
    const paragraphLines = (markdown: string): string[] =>
      markdown.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);

    // Cell texts survive as consecutive paragraph lines, in exact reading order, and
    // nothing else follows them.
    expect(paragraphLines(content.slice(head))).toEqual(["Region", "Growth", "North", "12%"]);

    // No pipe-table syntax from any candidate converter: the KNOWN LIMITATION (S4).
    expect(content).not.toContain("|");
  });
});

describe("ingestDocx: behaviour the shared converter must not break", () => {

  it("derives the title from the filename like every other adapter", async () => {
    const path = fixture("structure.docx");
    const { title } = await ingestDocx(path);

    expect(title).toBe(titleFromFilename(path));
    expect(title).toBe("structure");
  });

  it("rejects a file that only claims to be .docx with an actionable message", async () => {
    const { error } = await settle(() => ingestDocx(fixture("corrupt.docx")));

    expect(error).toBeInstanceOf(Error);
    // Actionable means the operator can tell WHICH file and WHICH format the reader
    // choked on; the raw archive-library message names neither.
    expect(error?.message).toContain("corrupt.docx");
    expect(error?.message).toContain("not a valid .docx (Office Open XML) archive");
  });

  it("resolves empty content for a text-free document and lets the guard reject it", async () => {
    const { title, content } = await ingestDocx(fixture("empty.docx"));

    expect(title).toBe("empty");
    expect(content).toBe("");
    expect(() => enforceMinContent(enforceCharLimit(content).content)).toThrow(
      "No readable content could be extracted from the source.",
    );
  });
});
