import "./fixtures/file-mode.js";
import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import { collectExportPages } from "../packages/wiki/src/export/collect.js";
import { buildOkfBundle } from "../packages/wiki/src/export/okf/bundle.js";
import { importOkfBundle } from "../packages/wiki/src/import/okf-import.js";
import { canonicalBody } from "../packages/wiki/src/export/okf/mapping.js";
import { parseFrontmatter } from "../packages/wiki/src/utils/markdown.js";

let dir: string;
afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

async function seedWiki(root: string): Promise<void> {
  await mkdir(path.join(root, "wiki/concepts"), { recursive: true });
  await writeFile(path.join(root, "wiki/concepts/rag.md"),
    "---\ntitle: RAG\nsummary: retrieval\nkind: concept\nconfidence: 0.9\nsources: [rag.md]\naliases: [rag]\n---\n\nText. ^[rag.md:1-2]\n");
}

describe("OKF native round-trip (export -> import)", () => {
  it("preserves canonical body (byte-equal), kind and sources", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "okf-rt-"));
    await seedWiki(dir);
    const pages = await collectExportPages(dir);
    const out = path.join(dir, "bundle");
    await buildOkfBundle(dir, pages, out);
    const fresh = path.join(dir, "fresh-project");
    await mkdir(fresh, { recursive: true });
    const { pages: imported } = await importOkfBundle(out, fresh);
    const rag = imported.find((p) => p.slug === "rag")!;
    const { meta, body } = parseFrontmatter(rag.body);
    const original = pages.find((p) => p.slug === "rag")!;
    expect(canonicalBody(body)).toBe(canonicalBody(original.body));
    expect(meta.kind).toBe("concept");
    expect((meta.sources as string[]).filter((s) => !s.startsWith("okf:"))).toEqual(["rag.md"]);
    expect(body).toContain("^[rag.md:1-2]");
    // A saved answer used to round-trip as a `queries` page; that category was removed
    // (`odd/tasks/wiki-concepts-only.md` S2), so the bundle carries one concept and no
    // page names a target directory other than `concepts`.
    expect(imported.map((p) => `${p.targetDirectory}/${p.slug}`)).toEqual(["concepts/rag"]);
  });
});
