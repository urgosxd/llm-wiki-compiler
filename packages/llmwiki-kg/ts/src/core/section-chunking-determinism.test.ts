/**
 * @file packages/llmwiki-kg/ts/src/core/section-chunking-determinism.test.ts
 * @description Determinism, heading-change hash scope and no-heading fallback (T4; S3, S6.2,
 * S6.5).
 *
 * ## Why this suite is a pure sibling of `section-chunking.test.ts`
 *
 * T2 pinned the header template and the prod-like shape. T4 pins the invariants a re-ingest
 * or heal depends on: repeated runs compose the exact same chunks and hashes, a heading
 * rename moves only the chunks whose section path or body it touched (the preamble is
 * heading-independent), and a document with no ATX headings still carries the bounded
 * title/preamble header over the plain 1024/200 split.
 *
 * ## Why the boundary assertions inject `characterCounter`
 *
 * `countTokens` is an approximation, so comparing composed bodies with `splitText` under a
 * second counter would make chunk boundaries a claim about the approximation instead of
 * about the composer. `characterCounter` isolates the exact split: the same counter reaches
 * `composeSectionChunks` and `splitText`.
 *
 * `chunkAndEmbed` has no counter seam, so its determinism checks use the production counter
 * over the prod-like fixture whose E3 table is already proven past 1024 tokens, with the
 * shared provider double stubbed only for the embedding batch.
 */

import "./extraction-provider-env.js";

import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";

import { splitText } from "./chunking.js";
import { chunkAndEmbed } from "./extraction.js";
import {
  DOCUMENT_ID,
  STACK_ID,
  characterCounter,
  restoreEmbeddings,
  stubEmbeddings,
} from "./extraction-harness.js";
import {
  CHUNK_CONTEXT_MAX_TOKENS,
  composeSectionChunks,
} from "./section-chunking.js";
import { countTokens } from "./tokenizer.js";

/** Document title used by the prod-like fixture. */
const TITLE = "mentra rrhh";

beforeEach(() => {
  // Only the embedding batch is faked: chunking, hashing and indexing stay real.
  stubEmbeddings();
});

afterEach(() => {
  restoreEmbeddings();
});

/** Hex SHA-256 of one chunk's exact bytes. */
function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** SHA-256 digests of a chunk list, in order. */
function hashesOf(chunks: readonly string[]): string[] {
  return chunks.map(sha256);
}

/** One header line of `chunk`, or the empty string when it is absent. */
function headerLine(chunk: string, prefix: "document" | "section" | "context"): string {
  return chunk.split("\n").find((line) => line.startsWith(`${prefix}: `)) ?? "";
}

/** The body after the header's separating blank line. */
function bodyOf(chunk: string): string {
  const marker = "\n\n";
  const index = chunk.indexOf(marker);
  return index === -1 ? "" : chunk.slice(index + marker.length);
}

/** Indices of the chunks whose `section:` line names `path` exactly. */
function sectionIndices(chunks: readonly string[], path: string): number[] {
  return chunks.flatMap((chunk, index) =>
    headerLine(chunk, "section") === `section: ${path}` ? [index] : [],
  );
}

/** One distinct E3 table row, enough per row to carry real prose. */
function tableRow(index: number): string {
  return `| E3.H${String(index)} | Historia ${String(index)} de horarios con detalle operativo suficiente |`;
}

/** Production-shaped markdown with parameterizable root, Épicas and E3 headings. */
function prodLikeMarkdown(
  root = TITLE,
  e3Heading = "E3 · Horarios",
  epicsHeading = "Épicas",
): string {
  const rows = Array.from({ length: 80 }, (_, index) => tableRow(index)).join("\n");
  return [
    `# ${root}`,
    "",
    `## ${epicsHeading}`,
    "",
    "24 historias en 7 épicas.",
    "",
    `### ${e3Heading}`,
    "",
    "| id | historia |",
    "| --- | --- |",
    rows,
    "",
    "### E7 · Reportes",
    "",
    "La épica E7 cubre reportes operativos.",
  ].join("\n");
}

/** Three repeated prose paragraphs with zero ATX headings: well over 1024 tokens. */
function longNoHeadingMarkdown(): string {
  const paragraph = Array.from({ length: 60 }, (_, index) =>
    `La nota ${String(index)} describe el procedimiento operativo del equipo.`,
  ).join(" ");
  return `${paragraph}\n\n${paragraph}\n\n${paragraph}`;
}

it("R1: composeSectionChunks repeats identical chunks, headers and boundaries", () => {
  const markdown = prodLikeMarkdown();
  const first = composeSectionChunks(markdown, { title: TITLE });
  const second = composeSectionChunks(markdown, { title: TITLE });

  expect(second).toEqual(first);
  expect(hashesOf(second)).toEqual(hashesOf(first));
  expect(first.length).toBeGreaterThan(4);
  for (const chunk of first) {
    const headers = [
      headerLine(chunk, "document"),
      headerLine(chunk, "section"),
      headerLine(chunk, "context"),
    ];
    expect(headers[0]).toBe(`document: ${TITLE}`);
    expect(headers[1]).toMatch(/^section: \S/);
    expect(headers[2]).toMatch(/^context: \S/);
    expect(bodyOf(chunk)).not.toBe("");
    expect(chunk).toBe(`${headers.join("\n")}\n\n${bodyOf(chunk)}`);
  }
});

it("R1: chunkAndEmbed repeats identical hashes, sha256 contents and contiguous indices", async () => {
  const markdown = prodLikeMarkdown();
  const expected = composeSectionChunks(markdown, { title: TITLE });
  const first = await chunkAndEmbed(markdown, STACK_ID, DOCUMENT_ID, { title: TITLE });
  const second = await chunkAndEmbed(markdown, STACK_ID, DOCUMENT_ID, { title: TITLE });
  const firstHashes = first.map((chunk) => chunk.contentHash);

  expect(first.length).toBeGreaterThan(1);
  expect(second.map((chunk) => chunk.contentHash)).toEqual(firstHashes);
  expect(first.map((chunk) => chunk.content)).toEqual(expected);
  expect(first.map((chunk) => chunk.chunkIndex)).toEqual(first.map((_, index) => index));
  for (const chunk of first) {
    expect(chunk.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(chunk.contentHash).toBe(sha256(chunk.content));
  }
});

it("R1: a different title changes every chunk hash", async () => {
  const markdown = prodLikeMarkdown();
  const original = await chunkAndEmbed(markdown, STACK_ID, DOCUMENT_ID, { title: TITLE });
  const retitled = await chunkAndEmbed(markdown, STACK_ID, DOCUMENT_ID, {
    title: "otro título",
  });

  expect(retitled).toHaveLength(original.length);
  for (let index = 0; index < original.length; index += 1) {
    expect(retitled[index]?.contentHash).not.toBe(original[index]?.contentHash);
    expect(headerLine(retitled[index]?.content ?? "", "document")).toBe(
      "document: otro título",
    );
  }
});

it("R2: renaming one section heading changes only that section's chunk hashes", () => {
  const before = composeSectionChunks(prodLikeMarkdown(), { title: TITLE });
  const after = composeSectionChunks(prodLikeMarkdown(TITLE, "E3 · Horarios x"), {
    title: TITLE,
  });
  const beforeHashes = hashesOf(before);
  const afterHashes = hashesOf(after);
  const e3Path = "mentra rrhh > Épicas > E3 · Horarios";
  const e3 = sectionIndices(before, e3Path);

  expect(after).toHaveLength(before.length);
  expect(e3.length).toBeGreaterThan(1);
  expect(sectionIndices(after, `${e3Path} x`)).toEqual(e3);
  for (let index = 0; index < before.length; index += 1) {
    expect(headerLine(after[index] ?? "", "document")).toBe(
      headerLine(before[index] ?? "", "document"),
    );
    expect(headerLine(after[index] ?? "", "context")).toBe(
      headerLine(before[index] ?? "", "context"),
    );
    if (e3.includes(index)) {
      expect(afterHashes[index]).not.toBe(beforeHashes[index]);
    } else {
      expect(after[index]).toBe(before[index]);
      expect(afterHashes[index]).toBe(beforeHashes[index]);
    }
  }
  for (const path of ["mentra rrhh > Épicas", "mentra rrhh > Épicas > E7 · Reportes"]) {
    const indices = sectionIndices(before, path);
    expect(indices.length).toBeGreaterThan(0);
    expect(indices.every((index) => !e3.includes(index))).toBe(true);
  }
});

it("R2: renaming the root heading changes every chunk hash", () => {
  const before = composeSectionChunks(prodLikeMarkdown(), { title: TITLE });
  const after = composeSectionChunks(prodLikeMarkdown("mentra rrhh v2"), { title: TITLE });
  const beforeHashes = hashesOf(before);
  const afterHashes = hashesOf(after);

  expect(after).toHaveLength(before.length);
  expect(before.length).toBeGreaterThan(1);
  for (let index = 0; index < before.length; index += 1) {
    expect(afterHashes[index]).not.toBe(beforeHashes[index]);
    expect(headerLine(after[index] ?? "", "section")).not.toBe(
      headerLine(before[index] ?? "", "section"),
    );
  }
});

it("S3: renaming a parent heading changes every descendant hash and keeps context", () => {
  const before = composeSectionChunks(prodLikeMarkdown(), { title: TITLE });
  const after = composeSectionChunks(prodLikeMarkdown(TITLE, "E3 · Horarios", "Épicas v2"), {
    title: TITLE,
  });
  const beforeHashes = hashesOf(before);
  const afterHashes = hashesOf(after);
  const descendantPaths = [
    "mentra rrhh > Épicas",
    "mentra rrhh > Épicas > E3 · Horarios",
    "mentra rrhh > Épicas > E7 · Reportes",
  ];
  const descendants = descendantPaths.flatMap((path) => sectionIndices(before, path));

  expect(after).toHaveLength(before.length);
  expect(descendants.length).toBeGreaterThan(3);
  expect(sectionIndices(before, "mentra rrhh > Épicas > E7 · Reportes")).toHaveLength(1);
  for (let index = 0; index < before.length; index += 1) {
    expect(headerLine(after[index] ?? "", "context")).toBe(
      headerLine(before[index] ?? "", "context"),
    );
    if (descendants.includes(index)) {
      expect(afterHashes[index]).not.toBe(beforeHashes[index]);
      expect(headerLine(after[index] ?? "", "section")).toContain(" > Épicas v2");
    }
  }
});

it("R3: long heading-less markdown splits into multiple heading-less chunks", () => {
  const markdown = longNoHeadingMarkdown();
  const chunks = composeSectionChunks(markdown, { title: "Informe" }, characterCounter);
  const context = headerLine(chunks[0] ?? "", "context").slice("context: ".length);
  const normalized = markdown.replace(/\s+/g, " ").trim();

  expect(countTokens(markdown)).toBeGreaterThan(1024);
  expect(chunks.length).toBeGreaterThan(1);
  expect(context.length).toBeGreaterThan(0);
  expect(normalized.startsWith(context)).toBe(true);
  expect(countTokens(context)).toBeLessThanOrEqual(CHUNK_CONTEXT_MAX_TOKENS);
  for (const chunk of chunks) {
    expect(chunk.startsWith(`document: Informe\nsection: \u2014\ncontext: ${context}\n\n`)).toBe(
      true,
    );
    expect(headerLine(chunk, "section")).toBe("section: \u2014");
    expect(headerLine(chunk, "context")).toBe(`context: ${context}`);
  }
});

it("R3: heading-less chunk bodies equal the plain splitText output", () => {
  const markdown = longNoHeadingMarkdown();
  const chunks = composeSectionChunks(markdown, { title: "Informe" }, characterCounter);

  expect(chunks.map(bodyOf)).toEqual(splitText(markdown, 1024, 200, characterCounter));
});

it("R3: a short heading-less document is one exact header-plus-body chunk", () => {
  const body = "Nota breve sin títulos.";
  const chunks = composeSectionChunks(body, { title: "Informe" });

  expect(chunks).toEqual([
    `document: Informe\nsection: \u2014\ncontext: ${body}\n\n${body}`,
  ]);
});

it("S6.5: an over-budget frontmatter description is bounded, shared and deterministic", () => {
  const description = Array.from(
    { length: 600 },
    (_, index) => `palabra${String(index)}`,
  ).join(" ");
  const markdown = [
    "---",
    "title: Doc",
    `description: ${description}`,
    "---",
    "",
    "# Sección",
    "",
    "Cuerpo de la sección.",
    "",
    "## Otra",
    "",
    "Cuerpo dos.",
  ].join("\n");
  const first = composeSectionChunks(markdown, { title: "Doc" });
  const second = composeSectionChunks(markdown, { title: "Doc" });
  const context = headerLine(first[0] ?? "", "context").slice("context: ".length);

  expect(first.length).toBeGreaterThan(1);
  expect(second).toEqual(first);
  expect(hashesOf(second)).toEqual(hashesOf(first));
  expect(context.length).toBeGreaterThan(0);
  expect(context.length).toBeLessThan(description.length);
  expect(context.startsWith("palabra0")).toBe(true);
  expect(countTokens(context)).toBeLessThanOrEqual(CHUNK_CONTEXT_MAX_TOKENS);
  expect(new Set(first.map((chunk) => headerLine(chunk, "context"))).size).toBe(1);
});

it("R3: a frontmatter description is the context when no headings exist", () => {
  const markdown = [
    "---",
    "title: Doc",
    'description: "Resumen declarado"',
    "---",
    "",
    "Cuerpo sin encabezados.",
  ].join("\n");
  const chunks = composeSectionChunks(markdown, { title: "Doc" });
  const chunk = chunks[0] ?? "";

  expect(chunks).toHaveLength(1);
  expect(headerLine(chunk, "context")).toBe("context: Resumen declarado");
  expect(headerLine(chunk, "section")).toBe("section: \u2014");
  expect(bodyOf(chunk)).toBe(markdown);
});
