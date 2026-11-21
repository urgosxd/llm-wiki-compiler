/**
 * @file One page corpus, two ways to reach it: the viewer and the export producers must not
 * tell the difference.
 *
 * ## What this file is for
 *
 * The viewer snapshot (`viewer/snapshot.ts`) and the export producers (`commands/export.ts`,
 * `export/okf/run.ts`) stopped resolving a page backend for themselves: each enters
 * `withPageContentSeam` once and hands the seam's `collect` projection to
 * `collectViewerPages` / `collectExportPages`. A migration like that is only correct if the
 * output it feeds users is UNCHANGED, and "unchanged" has to be computed, not asserted: the
 * pre-migration paths are still in the tree (the row factory in `page-scan-source.ts` and
 * the collectors' own file walk), so every case below runs BOTH paths over ONE corpus and
 * compares what users receive — the decorated pages, the GraphML/JSON-LD/JSON bytes and the
 * whole OKF bundle tree.
 *
 * ## Why the viewer and the exports share one file
 *
 * They consume the same corpus in the same two backends. A second copy of this fixture for
 * the second consumer is exactly the duplication the export/viewer repairs are gated
 * against, so the fixture is materialized once and both consumers are compared in it. The
 * citation equivalent lives in `answer-citation-source-parity.test.ts` for the same reason.
 *
 * ## No RED was available, and here is the exact regression these cases WOULD catch
 *
 * The migration is behaviour-preserving by construction: `withPageContentSeam` on the row
 * backend is the same `createRawPageSource` factory the old `withRawPageSource` adapter
 * handed over, and on the file backend its `collect()` is the same `collectRawWikiPages`
 * call the old `undefined` arm made. Nothing observable moved, so no case here fails before
 * the change and claiming a RED would be a lie.
 *
 * What each case DOES pin is the failure mode of a future commit: a consumer that goes back
 * to deciding a backend itself. The guard cases give the environment and the authority
 * DISAGREEING answers (the environment names the Stack, the authority says file, and each
 * side holds a page the other does not), so a site that re-resolved from `env` instead of
 * honouring what its seam call resolved answers with the other corpus and fails.
 *
 * ## Why an unreachable harness FAILS rather than skips
 *
 * `withRowsStack` returns silently without a database, and a differential that compares
 * nothing is this campaign's bug class in test form. {@link requireDatabase} states that the
 * proof is void instead.
 */

import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { writePage } from "./fixtures/write-page.js";
import { createRawPageSource } from "../packages/wiki/src/dimensions/wiki/page-scan-source.js";
import { createPageWriteSink } from "../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { withPageContentSeam } from "../packages/wiki/src/dimensions/wiki/page-content-seam.js";
import type { StackAuthority } from "../packages/wiki/src/dimensions/stack-authority.js";
import { collectExportPages } from "../packages/wiki/src/export/collect.js";
import { buildGraphml } from "../packages/wiki/src/export/graphml.js";
import { buildJsonExportDocument } from "../packages/wiki/src/export/json-export.js";
import { buildJsonLd } from "../packages/wiki/src/export/json-ld.js";
import { buildOkfBundle } from "../packages/wiki/src/export/okf/bundle.js";
import type { ExportPage, PageDirectory } from "../packages/wiki/src/export/types.js";
import { buildFrontmatter } from "../packages/wiki/src/utils/markdown.js";
import { collectViewerPages } from "../packages/wiki/src/viewer/collect.js";
import { buildViewerSnapshot } from "../packages/wiki/src/viewer/snapshot.js";
import type { DefaultViewerPage } from "../packages/wiki/src/viewer/types.js";

/** One page as BOTH backends must carry it: identity, text, and the frontmatter exports read. */
interface FixturePage {
  readonly pageDirectory: PageDirectory;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly aliases?: readonly string[];
}

/** The shared corpus: a wikilink pair (a GraphML edge), a citation, and a declared alias. */
const PAGES: readonly FixturePage[] = [
  {
    pageDirectory: "concepts",
    slug: "alpha",
    title: "Alpha",
    summary: "About alpha.",
    body: "Alpha grounds itself ^[design-notes.md:4-9] and links to [[beta]].\n",
  },
  {
    pageDirectory: "concepts",
    slug: "vector-db",
    title: "Vector DB",
    summary: "About vectors.",
    body: "Vectors, in one page.\n",
    aliases: ["Vector Database"],
  },
  { pageDirectory: "queries", slug: "beta", title: "Beta", summary: "About beta.", body: "Beta links back to [[alpha]].\n" },
];

/**
 * A page only the FILE backend holds.
 *
 * Its job is to make the two backends answer DIFFERENTLY for the same root, which is what
 * turns the guard cases into evidence: a consumer that resolved its own backend would return
 * {@link STACK_ONLY} here instead.
 */
const DISK_ONLY: FixturePage = {
  pageDirectory: "concepts", slug: "disk-only", title: "Disk Only", summary: "Only on disk.", body: "Disk only.\n",
};

/** A page only the ROW backend holds — the mirror of {@link DISK_ONLY}. */
const STACK_ONLY: FixturePage = {
  pageDirectory: "concepts", slug: "stack-only", title: "Stack Only", summary: "Only in rows.", body: "Stack only.\n",
};

const harness = await createKgPostgresHarness("export-viewer-seam-parity");
const diskRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "seam-parity-disk-")));
const rowRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "seam-parity-rows-")));

/** Every bundle directory a case writes, removed together in {@link afterAll}. */
const bundles: string[] = [];

afterAll(async () => {
  for (const dir of [diskRoot, rowRoot, ...bundles]) await rm(dir, { recursive: true, force: true });
  await harness.cleanup();
});

/** The environment naming this suite's Stack — what a caller adds for a Stack-scoped export. */
const ENV = { AKS_STACK_ID: harness.stackId, AKS_DATABASE_URL: harness.url };
/** The authority a deployment with no database at all resolves. */
const FILE_AUTHORITY: StackAuthority = { kind: "file", reason: "no-database-configured" };
/** The authority this suite's Stack resolves. */
const STACK_AUTHORITY: StackAuthority = { kind: "stack", stackId: harness.stackId };

/** Refuse to compare against rows a database never held. */
function requireDatabase(): void {
  expect(harness.reachable, "no database reached this worker: the seam-versus-pre-seam differential is void").toBe(true);
}

/** The frontmatter a page declares, which both backends must read back the same way. */
function fieldsOf(page: FixturePage): Record<string, unknown> {
  const aliases = page.aliases === undefined ? {} : { aliases: [...page.aliases] };
  return { title: page.title, summary: page.summary, ...aliases };
}

/**
 * The page as the compiler writes it, frontmatter included.
 *
 * Built with the product's own `buildFrontmatter`, which is the function the file writer and
 * the row writer below both agree on -- a hand-rolled `---` block here could describe a page
 * the compiler would never produce, and the row sink parses frontmatter back out of it.
 */
function pageMarkdown(page: FixturePage): string {
  return `${buildFrontmatter(fieldsOf(page))}\n\n${page.body}\n`;
}

/** Materialize the corpus as real `.md` files under one temp root's compiled wiki directories. */
async function materializeFiles(): Promise<void> {
  for (const page of [...PAGES, DISK_ONLY]) {
    const dir = path.join(diskRoot, "wiki", page.pageDirectory);
    await mkdir(dir, { recursive: true });
    await writePage(dir, page.slug, fieldsOf(page), page.body);
  }
}

/** Materialize the corpus as rows through the PRODUCTION sink; {@link rowRoot} stays empty. */
async function materializeRows(): Promise<void> {
  const write = createPageWriteSink(harness.db, harness.stackId);
  for (const page of [...PAGES, STACK_ONLY]) {
    await write({ directory: page.pageDirectory, slug: page.slug, body: pageMarkdown(page) });
  }
}

/** The migrated EXPORT path: one seam call, read inside it (the seam dies when it returns). */
async function seamExportPages(root: string, authority: StackAuthority): Promise<ExportPage[]> {
  return await withPageContentSeam(ENV, (seam) => collectExportPages(root, seam, ENV), { root, authority });
}

/** The migrated VIEWER path: the same shape, at the collector the snapshot now calls this way. */
async function seamViewerPages(root: string, authority: StackAuthority): Promise<DefaultViewerPage[]> {
  return await withPageContentSeam(ENV, (seam) => collectViewerPages(root, seam), { root, authority });
}

/** The PRE-migration row path: the factory `withRawPageSource` handed over, at the same call. */
async function oldRowExportPages(): Promise<ExportPage[]> {
  return await collectExportPages(rowRoot, createRawPageSource(harness.db, harness.stackId, rowRoot), ENV);
}

/** The PRE-migration row path for the viewer decoration. */
async function oldRowViewerPages(): Promise<DefaultViewerPage[]> {
  return await collectViewerPages(rowRoot, createRawPageSource(harness.db, harness.stackId, rowRoot));
}

/** The slugs one corpus carries, in collector order — the shape every guard case reads. */
function slugsOf(pages: ReadonlyArray<{ slug: string }>): string[] {
  return pages.map((page) => page.slug);
}

/** Every file the bundle wrote, keyed by its path inside the bundle and read back verbatim. */
async function bundleContents(out: string, prefix = ""): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(out, { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      for (const [name, body] of await bundleContents(path.join(out, entry.name), rel)) files.set(name, body);
      continue;
    }
    files.set(rel, await readFile(path.join(out, entry.name), "utf-8"));
  }
  return files;
}

/** Build one OKF bundle into a fresh temp dir outside the worktree and read it back. */
async function okfBundle(pages: ExportPage[]): Promise<Map<string, string>> {
  const out = await mkdtemp(path.join(os.tmpdir(), "seam-parity-okf-"));
  bundles.push(out);
  await buildOkfBundle(rowRoot, pages, out, () => undefined, ENV);
  return await bundleContents(out);
}

it("collects the same export pages as the pre-seam row path, provenance and contentHash included", async () => {
  requireDatabase();
  await materializeRows();
  // The premise: nothing here can pass by falling back to disk.
  await expect(readdir(path.join(rowRoot, "wiki"))).rejects.toMatchObject({ code: "ENOENT" });
  const before = await oldRowExportPages();
  const migrated = await seamExportPages(rowRoot, STACK_AUTHORITY);
  // NON-VACUOUS: the corpus that reaches the exporters, and the fields the brief names.
  expect(slugsOf(before)).toEqual(["alpha", "beta", "stack-only", "vector-db"]);
  expect(before[0]?.contentHash).toMatch(/^[0-9a-f]{64}$/);
  expect(before[0]?.citations.length).toBeGreaterThan(0);
  expect(before[0]?.links).toEqual(["beta"]);
  // Both halves are right, and therefore equal — the differential this migration owes.
  expect(migrated).toEqual(before);
});

it("collects the same export pages on the file backend through the seam", async () => {
  requireDatabase();
  await materializeFiles();
  // The pre-migration file path: no source, so the collector walks `wiki/` itself.
  const before = await collectExportPages(diskRoot, undefined, ENV);
  const migrated = await seamExportPages(diskRoot, FILE_AUTHORITY);
  expect(slugsOf(before)).toEqual(["alpha", "beta", "disk-only", "vector-db"]);
  expect(migrated).toEqual(before);
});

it("serialises GraphML and JSON-LD byte-identically from either path", async () => {
  requireDatabase();
  await materializeRows();
  const before = await oldRowExportPages();
  const migrated = await seamExportPages(rowRoot, STACK_AUTHORITY);
  for (const render of [buildGraphml, buildJsonLd]) {
    const expected = render(before);
    // NON-VACUOUS: an empty corpus renders something else, so two blank documents cannot agree.
    expect(expected).not.toBe(render([]));
    expect(render(migrated)).toBe(expected);
  }
  // The JSON document carries `exportedAt` — the export RUN's clock, not the corpus — so the
  // comparison pins that ONE field and leaves every page field, `contentHash` and the whole
  // provenance block included, byte for byte.
  const pinned = (pages: ExportPage[]): string =>
    JSON.stringify({ ...buildJsonExportDocument(pages), exportedAt: "pinned" });
  expect(pinned(migrated)).toBe(pinned(before));
  expect(pinned([])).not.toBe(pinned(before));
});

it("writes byte-identical OKF bundles from either path", async () => {
  requireDatabase();
  await materializeRows();
  const before = await okfBundle(await oldRowExportPages());
  const migrated = await okfBundle(await seamExportPages(rowRoot, STACK_AUTHORITY));
  // NON-VACUOUS: the index, the log and one document per page actually made it to disk.
  expect(before.get("index.md")).toBeDefined();
  expect(before.get("log.md")).toBeDefined();
  expect([...before.keys()].filter((name) => name.endsWith(".md"))).toHaveLength(PAGES.length + 3);
  expect(migrated).toEqual(before);
});

it("decorates the same viewer pages as the pre-seam row path", async () => {
  requireDatabase();
  await materializeRows();
  await expect(readdir(path.join(rowRoot, "wiki"))).rejects.toMatchObject({ code: "ENOENT" });
  const before = await oldRowViewerPages();
  const migrated = await seamViewerPages(rowRoot, STACK_AUTHORITY);
  // NON-VACUOUS: ids, resolved links and citations are the fields the viewer envelope serves.
  // A SET, not an ordered list: the row listing orders by `updated_at desc`, so within `concepts` the
  // order is the row backend's own and pinning it here would pin a coincidence of insertion.
  const ids = new Set(before.map((page) => page.id));
  expect(ids).toEqual(new Set([
    "concepts/alpha", "concepts/stack-only", "concepts/vector-db", "queries/beta",
  ]));
  expect(before.find((page) => page.slug === "alpha")?.outgoingLinks).toEqual(["queries/beta"]);
  expect(migrated).toEqual(before);
});

it("decorates the same viewer pages on the file backend through the seam", async () => {
  requireDatabase();
  await materializeFiles();
  const before = await collectViewerPages(diskRoot);
  const migrated = await seamViewerPages(diskRoot, FILE_AUTHORITY);
  expect(slugsOf(before)).toEqual(["alpha", "disk-only", "vector-db", "beta"]);
  expect(migrated).toEqual(before);
});

it("serves the viewer snapshot from the backend the seam resolved, not one it resolves itself", async () => {
  requireDatabase();
  await materializeFiles();
  await materializeRows();
  const fromDisk = await buildViewerSnapshot(diskRoot, ENV, FILE_AUTHORITY);
  const fromRows = await buildViewerSnapshot(rowRoot, ENV, STACK_AUTHORITY);
  expect(slugsOf(fromDisk.pages)).toContain("disk-only");
  expect(slugsOf(fromDisk.pages)).not.toContain("stack-only");
  expect(slugsOf(fromRows.pages)).toContain("stack-only");
  expect(slugsOf(fromRows.pages)).not.toContain("disk-only");
  // The counts follow the same corpus: the envelope's numbers describe the pages it serves.
  expect(fromDisk.counts.concepts).toBe(3);
  expect(fromRows.counts.concepts).toBe(3);
});

it("exports the corpus the seam resolved, not one the consumer resolves itself", async () => {
  requireDatabase();
  await materializeFiles();
  await materializeRows();
  // The environment names this suite's Stack and the authority says FILE: only a consumer
  // that re-resolved from `env` could answer with the rows here.
  const asFile = await seamExportPages(diskRoot, FILE_AUTHORITY);
  const asRows = await seamExportPages(diskRoot, STACK_AUTHORITY);
  expect(slugsOf(asFile)).toEqual(["alpha", "beta", "disk-only", "vector-db"]);
  expect(slugsOf(asRows)).toEqual(["alpha", "beta", "stack-only", "vector-db"]);
});
