/**
 * @file packages/llmwiki-kg/ts/src/core/section-chunking.test.ts
 * @description Section-aware chunking (S1, S6.1): ATX heading stack, per-section
 * 1024/200 splitting and the bounded header prepended to every chunk.
 */

import { expect, it } from "vitest";

import { splitText } from "./chunking.js";
import { characterCounter } from "./extraction-harness.js";
import {
  CHUNK_CONTEXT_MAX_TOKENS,
  CHUNK_HEADER_TEMPLATE,
  composeSectionChunks,
} from "./section-chunking.js";
import { countTokens } from "./tokenizer.js";

/** The line a header carries for `prefix`. */
function headerLine(chunk: string, prefix: "document" | "section" | "context"): string {
  const line = chunk.split("\n").find((candidate) => candidate.startsWith(`${prefix}: `));
  return line ?? "";
}

/** The value of the `context:` line, without its prefix. */
function contextOf(chunk: string): string {
  return headerLine(chunk, "context").slice("context: ".length);
}

/** One E3 table row, distinct enough that every row carries different prose. */
function tableRow(index: number): string {
  return `| E3.H${String(index)} | Historia ${String(index)} de horarios con detalle operativo suficiente |`;
}

/** The production-shaped markdown fixture: intro, Épicas and a >1024-token E3 table. */
function prodLikeMarkdown(): string {
  const rows = Array.from({ length: 80 }, (_, index) => tableRow(index)).join("\n");
  return [
    "# mentra rrhh",
    "",
    "## Épicas",
    "",
    "24 historias en 7 épicas.",
    "",
    "### E3 · Horarios",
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

it("header template: pins the exact bytes and the 300-token preamble bound", () => {
  expect(CHUNK_HEADER_TEMPLATE).toBe(
    "document: {document}\nsection: {section}\ncontext: {context}\n\n{body}",
  );
  expect(CHUNK_CONTEXT_MAX_TOKENS).toBe(300);
});

it("header template: composes the exact document/section/context/body shape", () => {
  const text = "Primer párrafo del documento.";
  const chunks = composeSectionChunks(text, { title: "Informe" });

  expect(chunks).toEqual([
    "document: Informe\nsection: —\ncontext: Primer párrafo del documento.\n\nPrimer párrafo del documento.",
  ]);
});

it("preamble: uses a non-empty frontmatter description scalar", () => {
  const markdown = [
    "---",
    'title: "Doc"',
    'description: "Resumen declarado del documento"',
    "---",
    "",
    "# Uno",
    "",
    "Cuerpo uno.",
  ].join("\n");
  const chunks = composeSectionChunks(markdown, { title: "Doc" });

  expect(chunks.length).toBeGreaterThan(0);
  for (const chunk of chunks) {
    expect(headerLine(chunk, "context")).toBe("context: Resumen declarado del documento");
  }
});

it("preamble: derives from leading prose with frontmatter and heading lines removed", () => {
  const markdown = [
    "---",
    'title: "Doc"',
    "---",
    "",
    "# Alfa",
    "",
    "  Prosa   inicial",
    "del documento.  ",
    "",
    "## Otra sección",
    "",
    "Sigue la prosa.",
  ].join("\n");
  const [first] = composeSectionChunks(markdown, { title: "Doc" });

  expect(first).toBeDefined();
  expect(contextOf(first ?? "")).toBe("Prosa inicial del documento. Sigue la prosa.");
});

it("preamble: stays stable when only a heading's text changes", () => {
  const withHeading = (heading: string): string => `# ${heading}\n\nProsa compartida.`;
  const [alpha] = composeSectionChunks(withHeading("Alfa"), { title: "T" });
  const [beta] = composeSectionChunks(withHeading("Beta"), { title: "T" });

  expect(contextOf(alpha ?? "")).toBe("Prosa compartida.");
  expect(contextOf(beta ?? "")).toBe("Prosa compartida.");
});

it("preamble: bounds a long prose excerpt deterministically to the token ceiling", () => {
  const text = Array.from({ length: 600 }, (_, index) => `palabra${String(index)}`).join(" ");
  const first = composeSectionChunks(text, { title: "T" });
  const second = composeSectionChunks(text, { title: "T" });

  expect(second).toEqual(first);
  const context = contextOf(first[0] ?? "");
  expect(context.startsWith("palabra0")).toBe(true);
  expect(countTokens(context)).toBeLessThanOrEqual(CHUNK_CONTEXT_MAX_TOKENS);
});

it("preamble: falls back to the document title when the excerpt has no prose", () => {
  const chunks = composeSectionChunks("# Solo título\n\n## Otra sección", {
    title: "Documento sin prosa",
  });

  expect(chunks.length).toBeGreaterThan(0);
  for (const chunk of chunks) {
    expect(headerLine(chunk, "context")).toBe("context: Documento sin prosa");
  }
});

it("headings: keeps a heading stack, pops levels and joins with ' > '", () => {
  const markdown = [
    "# A",
    "",
    "uno",
    "",
    "### B",
    "",
    "dos",
    "",
    "## C",
    "",
    "tres",
    "",
    "#### D",
    "",
    "cuatro",
  ].join("\n");
  const paths = composeSectionChunks(markdown, { title: "T" }).map((chunk) =>
    headerLine(chunk, "section"),
  );

  expect(paths).toEqual([
    "section: A",
    "section: A > B",
    "section: A > C",
    "section: A > C > D",
  ]);
});

it("headings: trims the heading text and keeps the heading line inline", () => {
  const markdown = "##   Espaciado   \n\nCuerpo de la sección.";
  const [chunk] = composeSectionChunks(markdown, { title: "T" });

  expect(headerLine(chunk ?? "", "section")).toBe("section: Espaciado");
  expect(chunk).toContain("\n\n##   Espaciado   \n\nCuerpo de la sección.");
});

it("sections: gives content before the first heading the '—' path", () => {
  const markdown = "Nota inicial.\n\n# Sección\n\nCuerpo.";
  const chunks = composeSectionChunks(markdown, { title: "T" });

  expect(chunks).toHaveLength(2);
  expect(headerLine(chunks[0] ?? "", "section")).toBe("section: —");
  expect(chunks[0]).toContain("Nota inicial.");
  expect(headerLine(chunks[1] ?? "", "section")).toBe("section: Sección");
});

it("sections: produces no chunks for blank text or blank content before a heading", () => {
  expect(composeSectionChunks("", { title: "T" })).toEqual([]);
  expect(composeSectionChunks("   \n\n\t", { title: "T" })).toEqual([]);
  const chunks = composeSectionChunks("   \n\n# Real\n\nCuerpo.", { title: "T" });
  expect(chunks).toHaveLength(1);
  expect(headerLine(chunks[0] ?? "", "section")).toBe("section: Real");
});

it("sections: applies the 1024/200 chunker inside each section with the injected counter", () => {
  const first = "palabra ".repeat(80).trim();
  const second = "termino ".repeat(80).trim();
  const body = `# S\n\n${first}\n\n${second}`;
  const chunks = composeSectionChunks(body, { title: "T" }, characterCounter);
  const expectedBodies = splitText(body, 1024, 200, characterCounter);

  expect(expectedBodies.length).toBeGreaterThan(1);
  expect(chunks.map((chunk) => chunk.slice(chunk.indexOf("\n\n") + 2))).toEqual(expectedBodies);
});

it("S6.1 prod-like draft: carries document, section path and '7 épicas' into E3 and E7", () => {
  const markdown = prodLikeMarkdown();
  const chunks = composeSectionChunks(markdown, { title: "mentra rrhh" });

  const e3 = chunks.filter(
    (chunk) => headerLine(chunk, "section") === "section: mentra rrhh > Épicas > E3 · Horarios",
  );
  expect(e3.length).toBeGreaterThan(1);
  expect(countTokens(markdown)).toBeGreaterThan(1024);
  for (const chunk of e3) {
    expect(chunk.startsWith("document: mentra rrhh\n")).toBe(true);
    expect(headerLine(chunk, "document")).toBe("document: mentra rrhh");
    expect(contextOf(chunk)).toContain("7 épicas");
  }
  expect(e3[0]).toContain("### E3 · Horarios");

  const e7 = chunks.filter(
    (chunk) => headerLine(chunk, "section") === "section: mentra rrhh > Épicas > E7 · Reportes",
  );
  expect(e7).toHaveLength(1);
  expect(headerLine(e7[0] ?? "", "document")).toBe("document: mentra rrhh");
  expect(contextOf(e7[0] ?? "")).toContain("7 épicas");
  expect(e7[0]).toContain("La épica E7 cubre reportes operativos.");

  const intro = chunks.filter(
    (chunk) => headerLine(chunk, "section") === "section: mentra rrhh > Épicas",
  );
  expect(intro).toHaveLength(1);
  expect(intro[0]).toContain("## Épicas\n\n24 historias en 7 épicas.");
  expect(contextOf(intro[0] ?? "")).toContain("7 épicas");
});

it("header rendering: literal {body} in the prose preamble never replaces the chunk body", () => {
  const markdown = [
    "# T",
    "",
    "Configure: the {body} placeholder is replaced by the chunk.",
    "",
    "## Section",
    "",
    "Actual content here.",
  ].join("\n");
  const chunks = composeSectionChunks(markdown, { title: "guide.md" });
  expect(chunks).toHaveLength(2);
  expect(chunks[1]).toContain("context: Configure: the {body} placeholder is replaced by the chunk. Actual content here.");
  expect(chunks[1]).toMatch(/\n\n## Section\n\nActual content here\.$/);
});

it("header rendering: literal {section} in the title stays in the document line", () => {
  const [chunk] = composeSectionChunks("Cuerpo real.", { title: "notas {section}.md" });
  expect(chunk).toBe("document: notas {section}.md\nsection: —\ncontext: Cuerpo real.\n\nCuerpo real.");
});

it("header rendering: literal {context} in a heading stays in the section line", () => {
  const chunks = composeSectionChunks("# Doc\n\n## {context}\n\nCuerpo real.", { title: "T" });
  expect(chunks[1]).toBe(
    "document: T\nsection: Doc > {context}\ncontext: Cuerpo real.\n\n## {context}\n\nCuerpo real.",
  );
});

it("header rendering: literal {body} in a frontmatter description never replaces the body", () => {
  const markdown = "---\ndescription: \"Set the {body} field.\"\n---\n\n# S\n\nCuerpo real.";
  const [chunk] = composeSectionChunks(markdown, { title: "T" });
  expect(chunk).toContain("context: Set the {body} field.\n\n");
  expect(chunk).toMatch(/\n\n---\ndescription: "Set the \{body\} field\."\n---(\n\n# S\n\nCuerpo real\.)?$/);
});
