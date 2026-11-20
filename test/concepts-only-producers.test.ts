/**
 * @file test/concepts-only-producers.test.ts
 * @description The four producers that used to mint the `queries` page category.
 *
 * S2 of `odd/tasks/wiki-concepts-only.md` is the target state: the wiki holds ONE
 * page category, `concepts`, and a `queries` value is a REJECTED input rather than an
 * ignored one. These cases pin the four producers that could still say otherwise —
 * the disk collector (R1), the export path mapping (R2), the OKF bundle importer
 * (R3), the row write sink (R4) — plus the default profile that declares the
 * categories in the first place.
 *
 * Every case asserts the observable outcome of its rule: exactly what the collector
 * returned, exactly what the import did to the `wiki/` tree, and — for the refusals —
 * the exact error and the storage left untouched behind it.
 *
 * The file declares file mode (no database): these are the FILE and MAPPING
 * producers, and none of them may depend on a Stack.
 */

import "./fixtures/file-mode.js";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "@repo/foundation";
import { collectRawWikiPages } from "../packages/wiki/src/wiki/collect.js";
import { collectExportPages } from "../packages/wiki/src/export/collect.js";
import { runOkfImport } from "../packages/wiki/src/import/run.js";
import { RemovedPageCategoryError } from "../packages/wiki/src/import/okf-map.js";
import {
  createPageWriteSink,
  isWikiPageDirectory,
  PageCategoryRefusedError,
} from "../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { DEFAULT_PROFILE } from "../packages/wiki/src/profile/default.js";

const CONCEPT = "---\ntitle: Alpha\nsummary: The core idea.\n---\n\nAlpha is the core idea.\n";
const SAVED_ANSWER = "---\ntitle: Saved Answer\nsummary: A saved query.\n---\n\nAnswer body.\n";
const RENDERED = "---\ntitle: Vector DB\nsummary: A store.\n---\n\nBody.\n";

/** Exact refusal text R3 must raise, restated here so the contract is pinned. */
const R3_REFUSAL =
  'The OKF document "queries/answer.md" targets the removed `queries` page category. ' +
  "The wiki holds one page category, `concepts`, so there is no wiki/queries/ to write it to. " +
  "Move the document under concepts/ (or drop its x-llmwiki.pageDirectory) and import again.";

/** Exact refusal text R4 must raise for a write that names the removed category. */
const R4_REFUSAL =
  'Page write refused: "queries" is not a wiki page category. The wiki holds one category, ' +
  "`concepts`, stored under wiki/concepts/; `queries` was removed with it. Name `concepts`, or " +
  "do not name a directory at all.";

const roots: string[] = [];

/**
 * A throwaway project root, removed in `afterEach` whatever the case did.
 *
 * @param prefix - Short label so a leaked root is traceable to its case.
 * @returns Absolute path to the new root.
 */
async function makeRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `concepts-only-${prefix}-`));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/**
 * Every file under `dir`, project-relative and sorted.
 *
 * @param dir - Directory to walk; an absent directory is an empty tree.
 * @param base - Root the reported paths are relative to.
 * @returns Sorted relative file paths.
 */
async function tree(dir: string, base: string = dir): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await tree(full, base)));
    else out.push(path.relative(base, full));
  }
  return out.sort();
}

/** A root holding one concept page and one saved answer under `wiki/queries/`. */
async function rootWithBothCategories(prefix: string): Promise<string> {
  const root = await makeRoot(prefix);
  await mkdir(path.join(root, "wiki/concepts"), { recursive: true });
  await mkdir(path.join(root, "wiki/queries"), { recursive: true });
  await writeFile(path.join(root, "wiki/concepts/alpha.md"), CONCEPT);
  await writeFile(path.join(root, "wiki/queries/saved-answer.md"), SAVED_ANSWER);
  return root;
}

/**
 * Write an OKF bundle under `<root>/kb` from `relPath → body`.
 *
 * @param root - Project root the bundle is created under.
 * @param files - Bundle-relative path to document body.
 * @returns The bundle directory.
 */
async function bundle(root: string, files: Record<string, string>): Promise<string> {
  const dir = path.join(root, "kb");
  for (const [relPath, body] of Object.entries(files)) {
    const target = path.join(dir, relPath);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, body);
  }
  return dir;
}

/** An import of a freshly written bundle that is expected to be refused. */
interface RefusedImport {
  /** Whatever the import threw; the cases assert its type, message and identity. */
  error: unknown;
  /** The project root, for comparing the tree before and after. */
  root: string;
  /** Every file in `root` at the moment the import was attempted. */
  before: string[];
}

/**
 * Import a bundle that must be refused, capturing the state it was refused against.
 *
 * @param prefix - Label for the throwaway root.
 * @param files - Bundle-relative path to document body.
 * @param opts - The import options under test (`trusted` / `dryRun`).
 * @returns The thrown error, the root, and its file tree before the call.
 */
async function refusedImport(
  prefix: string,
  files: Record<string, string>,
  opts: { trusted?: boolean; dryRun?: boolean },
): Promise<RefusedImport> {
  const root = await makeRoot(prefix);
  const dir = await bundle(root, files);
  const before = await tree(root);
  const error = await runOkfImport(root, dir, opts).catch((thrown: unknown) => thrown);
  return { error, root, before };
}

describe("R1 — the compiler stops producing the queries category from disk", () => {
  it("collects the concept and leaves the queries page uncollected", async () => {
    const root = await rootWithBothCategories("r1");

    const pages = await collectRawWikiPages(root);

    expect(pages.map((page) => `${page.pageDirectory}/${page.slug}`)).toEqual(["concepts/alpha"]);
  });
});

describe("R2 — the export collector no longer maps a page to wiki/queries", () => {
  it("resolves the only page into its concepts path", async () => {
    const root = await rootWithBothCategories("r2");

    const pages = await collectExportPages(root);

    expect(pages.map((page) => [page.pageDirectory, page.slug, page.path])).toEqual([
      ["concepts", "alpha", "wiki/concepts/alpha.md"],
    ]);
  });
});

describe("R3 — ingest refuses a document that names the removed category", () => {
  it("refuses a bundle document under queries/ and writes nothing at all", async () => {
    const { error, root, before } = await refusedImport(
      "r3-path",
      {
        "concepts/kept.md": "---\ntype: concept\ntitle: Kept\n---\n\nBody.\n",
        "queries/answer.md": "---\ntype: query\ntitle: Answer\n---\n\nBody.\n",
      },
      { trusted: true },
    );

    expect(error).toBeInstanceOf(RemovedPageCategoryError);
    expect((error as RemovedPageCategoryError).okfPath).toBe("queries/answer.md");
    expect((error as Error).message).toBe(R3_REFUSAL);
    // Nothing was written — not the refused document, and not its sibling either.
    expect(await tree(root)).toEqual(before);
  });

  it("refuses a concept document whose x-llmwiki names the removed category", async () => {
    const { error, root, before } = await refusedImport(
      "r3-frontmatter",
      {
        "concepts/answer.md":
          "---\ntype: query\ntitle: Answer\nx-llmwiki:\n  schemaVersion: \"0.1\"\n  pageDirectory: queries\n---\n\nBody.\n",
      },
      { trusted: true },
    );

    expect(error).toBeInstanceOf(RemovedPageCategoryError);
    expect(await tree(root)).toEqual(before);
  });
});

describe("R3 — ingest refuses the preview too, and still imports a concepts-only bundle", () => {
  it("refuses the preview too, so a dry run cannot report a page it will never write", async () => {
    const { error, root, before } = await refusedImport(
      "r3-dry-run",
      { "queries/answer.md": "---\ntype: query\ntitle: Answer\n---\n\nBody.\n" },
      { dryRun: true },
    );

    expect(error).toBeInstanceOf(RemovedPageCategoryError);
    expect(await tree(root)).toEqual(before);
  });

  it("still imports a concepts-only bundle, in both modes", async () => {
    const root = await makeRoot("r3-preserve");
    const dir = await bundle(root, {
      "concepts/kept.md": "---\ntype: concept\ntitle: Kept\n---\n\nBody.\n",
    });

    const preview = await runOkfImport(root, dir, { dryRun: true });
    expect(preview.mode).toBe("dry-run");
    expect(preview.pages.map((page) => page.slug)).toEqual(["kept"]);
    expect(await tree(path.join(root, "wiki"))).toEqual([]);

    const written = await runOkfImport(root, dir, { trusted: true });
    expect(written.mode).toBe("written");
    expect(written.pages.map((page) => [page.slug, page.targetDirectory])).toEqual([
      ["kept", "concepts"],
    ]);
    // The page itself, and nothing under the removed category. `index.md` and a
    // `MOC.md` are the import's own index refresh, not a page category.
    const categories = (await tree(path.join(root, "wiki"))).filter(
      (file) => file.startsWith("concepts/") || file.startsWith("queries/"),
    );
    expect(categories).toEqual(["concepts/kept.md"]);
  });
});

describe("R4 — the write sink refuses the category as an input", () => {
  it("answers the predicate for the one surviving category", () => {
    expect(isWikiPageDirectory("concepts")).toBe(true);
    expect(isWikiPageDirectory("queries")).toBe(false);
  });

  it("refuses a write naming queries before it touches storage", async () => {
    // A handle that RECORDS any use: the refusal has to happen before the row store,
    // so a request naming the removed category cannot reach a write at all.
    const touched: string[] = [];
    const db = {
      execute: (...args: unknown[]) => {
        touched.push(`execute(${args.length})`);
        return Promise.resolve([]);
      },
      transaction: (...args: unknown[]) => {
        touched.push(`transaction(${args.length})`);
        return Promise.resolve();
      },
    } as unknown as DatabaseHandle;
    const sink = createPageWriteSink(db, "stack-under-test");

    const error = await sink({ directory: "queries", slug: "saved-answer", body: RENDERED }).catch(
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(PageCategoryRefusedError);
    expect((error as PageCategoryRefusedError).directory).toBe("queries");
    expect((error as Error).message).toBe(R4_REFUSAL);
    expect(touched).toEqual([]);
  });
});

describe("the default profile describes one page category", () => {
  it("declares concepts and no queries entity", () => {
    expect(Object.keys(DEFAULT_PROFILE.entities)).toEqual(["concepts"]);
  });
});
