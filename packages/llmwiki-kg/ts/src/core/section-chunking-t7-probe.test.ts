/**
 * @file packages/llmwiki-kg/ts/src/core/section-chunking-t7-probe.test.ts
 * @description Durable independent-verifier probe from the T7 gate run (S1, S3, S6.5): the
 * prod-like section header/preamble reaches E3/E7, the heading-less fallback uses the em dash,
 * determinism holds across heading renames, and placeholder values are not rescanned.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { composeSectionChunks, CHUNK_HEADER_TEMPLATE, CHUNK_CONTEXT_MAX_TOKENS } from "./section-chunking.js";

const table = Array.from({ length: 220 }, (_, i) => `| E${String(i)} | historia ${String(i)} | detalle ${"x".repeat(12)} |`).join("\n");
const md = [
  "# mentra rrhh",
  "",
  "## Épicas",
  "",
  "24 historias en 7 épicas.",
  "",
  "### E3 · Horarios",
  "",
  table,
  "",
  "### E7 · Nómina",
  "",
  "Contenido de la épica siete.",
].join("\n");

describe("T7 independent probes — S1 prod-like header and placeholder safety", () => {
  it("S1 prod-like section header + preamble reaches E3/E7 and intro keeps content", () => {
    expect(CHUNK_HEADER_TEMPLATE).toBe("document: {document}\nsection: {section}\ncontext: {context}\n\n{body}");
    expect(CHUNK_CONTEXT_MAX_TOKENS).toBe(300);
    const chunks = composeSectionChunks(md, { title: "mentra rrhh" });
    expect(chunks.length).toBeGreaterThan(4);
    const e3 = chunks.filter((c) => c.includes("section: mentra rrhh > Épicas > E3 · Horarios"));
    expect(e3.length).toBeGreaterThan(1);
    const intro = chunks.filter((c) => c.includes("section: mentra rrhh > Épicas\n"));
    expect(intro).toHaveLength(1);
    expect(intro[0]).toContain("## Épicas");
    expect(intro[0]).toContain("24 historias en 7 épicas.");
    const e7 = chunks.filter((c) => c.includes("section: mentra rrhh > Épicas > E7 · Nómina"));
    expect(e7).toHaveLength(1);
    for (const c of [...intro, ...e3, ...e7]) {
      expect(c.startsWith("document: mentra rrhh\nsection: ")).toBe(true);
      expect(c).toMatch(/\ncontext: [^\n]*7 épicas/);
    }
    for (const c of chunks) {
      const ctx = c.split("\ncontext: ")[1]?.split("\n\n")[0] ?? "";
      expect(ctx.length).toBeGreaterThan(0);
    }
  });

  it("S1 placeholder values are not rescanned", () => {
    const out = composeSectionChunks("Prose {body} literal.", { title: "{section}" });
    expect(out[0]).toContain("document: {section}\nsection: —\ncontext: Prose {body} literal.");
    expect(out[0]).toContain("{body}");
  });
});

describe("T7 independent probes — S6.5 heading-less fallback and S3 determinism", () => {
  it("S6.5 heading-less fallback uses em dash + title document + prose preamble", () => {
    const out = composeSectionChunks("Plain body text.", { title: "Solo" });
    expect(out).toEqual(["document: Solo\nsection: —\ncontext: Plain body text.\n\nPlain body text."]);
    const emptyProse = composeSectionChunks("# Heading only", { title: "Solo" });
    expect(emptyProse[0]).toBe("document: Solo\nsection: Heading only\ncontext: Solo\n\n# Heading only");
  });

  it("S3 determinism and heading-change hash scope", () => {
    const a = composeSectionChunks(md, { title: "mentra rrhh" });
    const b = composeSectionChunks(md, { title: "mentra rrhh" });
    expect(b).toEqual(a);
    const changed = composeSectionChunks(md.replace("### E3 · Horarios", "### E3 · Horarios x"), { title: "mentra rrhh" });
    expect(changed.length).toBe(a.length);
    const hash = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
    const aHashes = a.map(hash), cHashes = changed.map(hash);
    const diff = aHashes.map((h, i) => h !== cHashes[i] ? i : -1).filter((i) => i >= 0);
    const e3Idx = a.map((c, i) => c.includes("E3 · Horarios") ? i : -1).filter((i) => i >= 0);
    expect(diff).toEqual(e3Idx);
    expect(a[0]).toBe(changed[0]);
    expect(a.at(-1)).toBe(changed.at(-1));
  });
});
