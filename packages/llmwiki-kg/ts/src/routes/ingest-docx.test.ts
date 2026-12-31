/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest-docx.test.ts
 * @description A `.docx` on the KG ingest surface: the MARKDOWN path, fed by a converter.
 *
 * ## Why this suite exists
 *
 * Spec S4 of `odd/tasks/kg-docx-ingestion.md` quotes the user's requirement: "to be checked
 * that docx converts to markdown, the source is saved as markdown, and the flow is the same."
 * The defect it fixes was silent: a `.docx` decode failed, the route answered 415 before
 * `chunkAndEmbed` ever ran, and a client saw an empty graph rather than a refusal. So the
 * assertions here are about the OUTCOME downstream of the decode seam — stored chunk text and
 * retrievability — not about "the upload was accepted".
 *
 * ## The same-flow test MEASURES its claim instead of asserting one
 *
 * The two sources compared below carry the same heading, paragraph, bulleted list and table.
 * The converter emits a GFM pipe table for a Word table, and because Word marks no header row
 * the converter's first row is promoted to the header and rendered once, so both chunk texts
 * carry the same three pipe lines for the same table. The test therefore asserts the strongest
 * TRUE statement: both produce at least one chunk, the document block is identical line for
 * line, and both tables arrive in pipe syntax, named explicitly.
 *
 * ## Retrievability IS asserted, because it runs locally
 *
 * `retrieveRelevantChunks` (`src/core/retrieval.ts`) is one SQL query with no provider call, and
 * the suite already installs the embedding fetch stub, so the query embedding is the same
 * synthetic vector the ingest stored. No gateway is reached and nothing is mocked that the
 * production path would not otherwise call.
 *
 * The fixture is a real Office Open XML archive read from `test/fixtures/documents/` through a
 * path resolved from `import.meta.url`, so the suite finds it from any working directory.
 */

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import type { Express } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { fakeVector } from "../core/extraction-harness.js";
import { retrieveRelevantChunks } from "../core/retrieval.js";
import { composeSectionChunks } from "../core/section-chunking.js";
import { RESPONSE_KEYS, createDocument, createStack, database, ingestUrl, skipReason, storedChunks, useDomainPrefix, useIngestSuite } from "./ingest-harness.js";

// This file owns its own domain namespace: the split suites run in parallel
// against one database and the cleanup deletes by prefix.
useDomainPrefix("docx");

/** The structured fixture: Heading 1, one paragraph, three bullets and a 2x2 table. */
const STRUCTURE_DOCX = fileURLToPath(
  new URL("../../../../../test/fixtures/documents/structure.docx", import.meta.url),
);

/** The `.md` source carrying the fixture's content, table included as GFM pipe syntax. */
const MD_SOURCE = [
  "# Quarterly Report",
  "",
  "Revenue grew across every region this quarter.",
  "",
  "- North region up",
  "- South region flat",
  "- West region down",
  "",
  "| Region | Growth |",
  "| --- | --- |",
  "| North | 12% |",
  "",
].join("\n");

/**
 * A chunk text as comparable lines: trimmed, with runs of inner spaces collapsed.
 *
 * Turndown pads a list marker to four columns (`-   North region up`), which is valid
 * markdown but not what a person types; collapsing the padding lets a DOCX chunk and the
 * hand-written `.md` be compared on what they say instead of on a column count.
 */
function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0);
}

/** Stores one source and ingests it, returning the 200 plus the chunk texts it stored. */
async function ingestSource(app: Express, source: string | Uint8Array, filename: string) {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, source, filename);
  const response = await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  const chunks = await database().transaction((tx) => storedChunks(tx, stackId, documentId));
  const contents = chunks.map((chunk) => chunk.content);
  return { stackId, documentId, response, contents, text: contents.join("\n") };
}

// One setup for every case in this file: the suite shares it, so it lives in the harness
// instead of being copied into each `describe`.
let app: Express;
useIngestSuite((created) => {
  app = created;
});

describe.skipIf(skipReason !== false)("ingest a docx: the converter reaches the markdown path", () => {
  it("chunks a real DOCX: 200, stored markdown, structure and cells intact", async () => {
    const stackId = await createStack();
    const documentId = await createDocument(
      stackId,
      await readFile(STRUCTURE_DOCX),
      "structure.docx",
    );

    const response = await request(app).post(ingestUrl(stackId, documentId)).expect(200);

    // The counters this phase owns. `extraction_pending` stays true: entity counts are
    // the compile route's, exactly as they are for a `.md` source.
    expect(response.body.chunks_created).toBeGreaterThan(0);
    expect(response.body.extraction_pending).toBe(true);
    expect(response.body.truncated).toBe(false);

    const chunks = await database().transaction((tx) => storedChunks(tx, stackId, documentId));
    const text = chunks.map((chunk) => chunk.content).join("\n");
    const stored = lines(text);
    // Heading survives as an ATX heading LINE, so the hierarchy reaches the extractor.
    expect(stored).toContain("# Quarterly Report");
    // Prose is byte-identical: no escaping was introduced on the way through the converter.
    expect(text).toContain("Revenue grew across every region this quarter.");
    expect(stored).toEqual(
      expect.arrayContaining(["- North region up", "- South region flat", "- West region down"]),
    );
    // The GFM pipe table the converter emits, header row and separator included: the first
    // row is promoted to the header and rendered once, since Word marks none.
    expect(stored).toEqual(
      expect.arrayContaining(["| Region | Growth |", "| --- | --- |", "| North | 12% |"]),
    );
  });

  it("makes the DOCX chunk retrievable for a query that names the report", async () => {
    // Retrieval is one local SQL query: the vector is the same synthetic one the stub
    // embedded with, and the text arm is pg_trgm. No external service is reached.
    const docx = await ingestSource(app, await readFile(STRUCTURE_DOCX), "structure.docx");

    const retrieved = await retrieveRelevantChunks(
      database(),
      docx.stackId,
      "Quarterly Report",
      fakeVector(),
      5,
    );

    expect(retrieved.map((chunk) => chunk.content).join("\n")).toContain("# Quarterly Report");
  });
});

describe.skipIf(skipReason !== false)("ingest a docx: the same flow as the equivalent markdown", () => {
  it("reaches the markdown path through a converter: identical document block, both tables in pipes", async () => {
    const docx = await ingestSource(app, await readFile(STRUCTURE_DOCX), "structure.docx");
    const markdown = await ingestSource(app, MD_SOURCE, "quarterly.md");

    expect(docx.response.body.chunks_created).toBeGreaterThanOrEqual(1);
    expect(markdown.response.body.chunks_created).toBeGreaterThanOrEqual(1);
    expect(docx.response.body.chunks_created).toBe(markdown.response.body.chunks_created);

    // MEASURED, both sides: one chunk each, header included. The composed chunk carries
    // `document: <filename>`, the heading path and the bounded context line; the document
    // block and table below it are the same lines in the same order for both sources.
    const expectedDocx = composeSectionChunks(MD_SOURCE, { title: "structure.docx" });
    const expectedMarkdown = composeSectionChunks(MD_SOURCE, { title: "quarterly.md" });
    expect(expectedDocx).toHaveLength(1);
    expect(expectedMarkdown).toHaveLength(1);
    expect(docx.contents).toHaveLength(1);
    expect(markdown.contents).toHaveLength(1);
    expect(markdown.contents).toEqual(expectedMarkdown);
    const docxLines = lines(docx.contents[0] ?? "");
    const mdLines = lines(markdown.contents[0] ?? "");
    expect(docxLines).toEqual(lines(expectedDocx[0] ?? ""));

    // The table region, asserted as bytes: the `.md` keeps the hand-written GFM table and the
    // converter emits the same three lines — first row promoted to the header and rendered once,
    // because Word marks no header row.
    const tableLines = ["| Region | Growth |", "| --- | --- |", "| North | 12% |"];
    expect(mdLines.slice(-3)).toEqual(tableLines);
    expect(docxLines.slice(-3)).toEqual(tableLines);
  });

  it("still ingests UTF-8 text with the unchanged response envelope", async () => {
    // PRESERVE: the `.md`/`.txt` decode is the path this change shares code with, so its
    // answer is pinned here at the boundary the DOCX branch was added to.
    const markdown = await ingestSource(app, MD_SOURCE, "quarterly.md");

    expect(Object.keys(markdown.response.body)).toEqual([...RESPONSE_KEYS]);
    expect(markdown.response.body).toMatchObject({
      document_id: markdown.documentId,
      extraction_pending: true,
      entities_extracted: 0,
      relationships_extracted: 0,
      relationships_written: 0,
      truncated: false,
      descriptions_synthesized: false,
    });
    expect(markdown.text).toContain("# Quarterly Report");
  });
});
