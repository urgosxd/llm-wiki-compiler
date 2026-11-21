/**
 * @file One page corpus, two backends: rows and disk must project the SAME pages.
 *
 * ## What this file proves
 *
 * U1 of T1 replaces the per-consumer backend branches with ONE page-content seam
 * (`packages/wiki/src/dimensions/wiki/page-content-seam.ts`). The consolidation is worth
 * nothing unless both backends answer the same for the same content, so this file
 * materializes ONE fixture twice — real `.md` files under a temp root, and `wiki.pages`
 * rows in a provisioned Stack — and compares the seam's three projections.
 *
 * ## Why one root serves BOTH authorities
 *
 * The single-decision tests need a root whose DISK content disagrees with the rows, so
 * that an adapter still choosing its own backend is caught by the page KEYS rather than
 * by an exception. `withRawPageSource`, `withPageSource` and the resolver must therefore
 * resolve the same backend for one given authority, from the same root: rows on a Stack,
 * disk on a file authority (where the legacy answer is `undefined`, meaning "walk
 * `wiki/` yourself"). That pair is what fails if any one of them branches on its own
 * facts instead of delegating.
 *
 * ## What is deliberately NOT compared
 *
 * The backends keep their current field-level differences; normalising them is a
 * separate, separately-scoped gap. `collect()` synthesizes `filePath` from the root and
 * rebuilds `frontmatter` from columns on rows, while the disk scan reports the real path
 * and the parsed YAML; `Page.links` comes from a column on rows and from the body on
 * disk; and the row LISTING query does not select `body` at all, so a listing carries
 * text on disk and none on rows. Comparisons are limited to identity, text where both
 * backends carry it (`collect`, `get`) and key SETS, because a listing is ordered by
 * each backend's own rule.
 *
 * ## Why an unreachable harness FAILS rather than skips
 *
 * A differential that compares nothing is this campaign's bug class in test form
 * (`test/fixtures/rows-only-stack.ts:54`). {@link requireDatabase} states that the proof
 * is void instead of quietly passing.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { createKgPostgresHarness, DATABASE_URL } from "../fixtures/kg-postgres.js";
import { upsertStoredPage } from "../../packages/wiki/src/dimensions/wiki/page-store.js";
import type { StackAuthority } from "../../packages/wiki/src/dimensions/stack-authority.js";
import type { PageDirectory, Page } from "../../packages/wiki/src/pages/list.js";
import type { RawWikiPage } from "../../packages/wiki/src/wiki/collect.js";
import {
  withPageContentSeam,
  type PageContentSeam,
} from "../../packages/wiki/src/dimensions/wiki/page-content-seam.js";
import {
  withPageSource,
  withRawPageSource,
} from "../../packages/wiki/src/dimensions/wiki/page-source-seam.js";

/** One page as BOTH backends must carry it: identity, text, and nothing else. */
interface FixturePage {
  readonly pageDirectory: PageDirectory;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
}

/** Several pages across BOTH wiki directories, one of them title-shaped. */
const PAGES: readonly FixturePage[] = [
  { pageDirectory: "concepts", slug: "alpha", title: "Alpha", summary: "About alpha.", body: "Alpha body.\n" },
  { pageDirectory: "concepts", slug: "vector-db", title: "Vector DB", summary: "About vectors.", body: "Vector body.\n" },
  { pageDirectory: "queries", slug: "beta", title: "Beta", summary: "About beta.", body: "Beta body.\n" },
];

/** A page that exists ONLY on disk, used to make the two backends DISAGREE. */
const DISK_ONLY: FixturePage = {
  pageDirectory: "concepts",
  slug: "disk-only",
  title: "Disk only",
  summary: "Only on disk.",
  body: "Disk only body.\n",
};

/** The page key set {@link PAGES} must produce, sorted. */
const PAGE_KEYS = ["concepts/alpha", "concepts/vector-db", "queries/beta"];

const harness = await createKgPostgresHarness("page-content-seam");
const diskRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "pcs-disk-")));
const mixedRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "pcs-mixed-")));

afterAll(async () => {
  await rm(diskRoot, { recursive: true, force: true });
  await rm(mixedRoot, { recursive: true, force: true });
  await harness.cleanup();
});

/** The environment naming this suite's Stack and the database that holds it. */
const ENV = { AKS_STACK_ID: harness.stackId, AKS_DATABASE_URL: DATABASE_URL } as NodeJS.ProcessEnv;
/** The authority a deployment with no database at all resolves. */
const FILE_AUTHORITY: StackAuthority = { kind: "file", reason: "no-database-configured" };
/** The authority this suite's Stack resolves. */
const STACK_AUTHORITY: StackAuthority = { kind: "stack", stackId: harness.stackId };

/** Refuse to compare against rows a database never held. */
function requireDatabase(): void {
  expect(harness.reachable, "no database reached this worker: the disk-versus-row differential is void").toBe(true);
}

/** Materialize pages as real `.md` files under one root's compiled wiki directories. */
async function materialize(root: string, pages: readonly FixturePage[]): Promise<void> {
  for (const page of pages) {
    const dir = path.join(root, "wiki", page.pageDirectory);
    await mkdir(dir, { recursive: true });
    const frontmatter = `---\ntitle: ${page.title}\nsummary: ${page.summary}\n---\n`;
    await writeFile(path.join(dir, `${page.slug}.md`), `${frontmatter}${page.body}`);
  }
}

/** The `wiki.pages` row one fixture page compiles to, body text carried verbatim. */
function storedRowOf(page: FixturePage) {
  return {
    pageDirectory: page.pageDirectory,
    slug: page.slug,
    title: page.title,
    summary: page.summary,
    tags: [],
    links: [],
    orphaned: false,
    archived: false,
    body: page.body,
  };
}

/** Materialize the SAME fixture as `wiki.pages` rows, through the production upsert. */
async function materializeRows(): Promise<void> {
  for (const page of PAGES) await upsertStoredPage(harness.db, harness.stackId, storedRowOf(page));
}

/** Run one body against the seam the authority names, reading disk from `root`. */
async function withSeam<T>(root: string, authority: StackAuthority, body: (seam: PageContentSeam) => Promise<T>): Promise<T> {
  return await withPageContentSeam(ENV, (seam) => body(seam), { root, authority });
}

/** Identity plus text: the projection both backends must agree on where they carry text. */
function textOf(page: RawWikiPage | Page): { slug: string; pageDirectory: PageDirectory; title: string | undefined; body: string } {
  return { slug: page.slug, pageDirectory: page.pageDirectory, title: page.title, body: page.body ?? "" };
}

/** Identity only: what a LISTING must agree on, its body rule being per backend. */
function identityOf(page: RawWikiPage | Page): { slug: string; pageDirectory: PageDirectory; title: string | undefined } {
  return { slug: page.slug, pageDirectory: page.pageDirectory, title: page.title };
}

/** The same pages keyed `"<directory>/<slug>"`, so ordering never decides a comparison. */
function keyed<T>(pages: readonly (RawWikiPage | Page)[], project: (page: RawWikiPage | Page) => T): Record<string, T> {
  const out: Record<string, T> = {};
  for (const page of pages) out[`${page.pageDirectory}/${page.slug}`] = project(page);
  return out;
}

/** The page key set of one projection, sorted: a listing's order is the backend's own. */
function keysOf(pages: readonly (RawWikiPage | Page)[]): string[] {
  return Object.keys(keyed(pages, identityOf)).sort();
}

/** The one item a projection must contain, or a failure that names what was missing. */
function required<T>(items: readonly T[], match: (item: T) => boolean, what: string): T {
  const found = items.find(match);
  if (found === undefined) throw new Error(`the seam exposed no ${what}`);
  return found;
}

/** A single-page projection, or a failure naming the page absent from both backends. */
function present(page: Page | null, what: string): Page {
  if (page === null) throw new Error(`the seam returned no ${what}`);
  return page;
}

/** The page key set both legacy adapters must resolve, from ONE root and authority. */
async function adapterKeySets(root: string, authority: StackAuthority): Promise<{ raw?: string[]; listing?: string[] }> {
  const raw = await withRawPageSource(root, ENV, async (source) =>
    source === undefined ? undefined : keysOf(await source.collect()), authority);
  const listing = await withPageSource(ENV, async (source) =>
    source === undefined ? undefined : keysOf(await source.list()), authority);
  return { raw, listing };
}

it("collect() reports the same pages and text from disk and from rows", async () => {
  requireDatabase();
  await materialize(diskRoot, PAGES);
  await materializeRows();
  const fromDisk = await withSeam(diskRoot, FILE_AUTHORITY, async (seam) => await seam.collect());
  const fromRows = await withSeam(diskRoot, STACK_AUTHORITY, async (seam) => await seam.collect());
  // NON-VACUOUS: two empty projections would agree trivially.
  expect(keysOf(fromDisk)).toEqual(PAGE_KEYS);
  expect(keyed(fromRows, textOf)).toEqual(keyed(fromDisk, textOf));
});

it("list() reports the same pages and titles from disk and from rows", async () => {
  requireDatabase();
  await materialize(diskRoot, PAGES);
  await materializeRows();
  const fromDisk = await withSeam(diskRoot, FILE_AUTHORITY, async (seam) => await seam.list());
  const fromRows = await withSeam(diskRoot, STACK_AUTHORITY, async (seam) => await seam.list());
  expect(keysOf(fromDisk)).toEqual(PAGE_KEYS);
  expect(keyed(fromRows, identityOf)).toEqual(keyed(fromDisk, identityOf));
  // PRESERVED GAP: the row listing query selects no `body` (`page-store.ts:212`), so a
  // listing carries text on disk and none on rows. Text consumers use `get`/`collect`.
  expect(fromDisk.every((page) => page.body !== undefined)).toBe(true);
  expect(fromRows.every((page) => page.body === undefined)).toBe(true);
});

it("get() returns the page collect() and list() expose, on BOTH backends", async () => {
  requireDatabase();
  await materialize(diskRoot, PAGES);
  await materializeRows();
  const byAlpha = (page: RawWikiPage | Page) => page.pageDirectory === "concepts" && page.slug === "alpha";
  for (const authority of [FILE_AUTHORITY, STACK_AUTHORITY]) {
    const scanned = await withSeam(diskRoot, authority, async (seam) => await seam.collect());
    const listed = await withSeam(diskRoot, authority, async (seam) => await seam.list());
    const one = present(await withSeam(diskRoot, authority, async (seam) => await seam.get("concepts", "alpha")), "concepts/alpha");
    expect(textOf(one)).toEqual(textOf(required(scanned, byAlpha, "concepts/alpha in the collection")));
    expect(identityOf(one)).toEqual(identityOf(required(listed, byAlpha, "concepts/alpha in the listing")));
  }
});

it("get() returns null for a page neither backend has", async () => {
  requireDatabase();
  await materialize(diskRoot, PAGES);
  await materializeRows();
  for (const authority of [FILE_AUTHORITY, STACK_AUTHORITY]) {
    const missing = await withSeam(diskRoot, authority, async (seam) => await seam.get("queries", "gone"));
    expect(missing).toBeNull();
  }
});

it("resolves ONE backend, rows, for the resolver and both old adapters from ONE root", async () => {
  requireDatabase();
  await materialize(mixedRoot, [DISK_ONLY]);
  await materializeRows();
  const resolved = keysOf(await withSeam(mixedRoot, STACK_AUTHORITY, async (seam) => await seam.collect()));
  const { raw, listing } = await adapterKeySets(mixedRoot, STACK_AUTHORITY);
  // The disk-only page must NOT appear: it is what an adapter reading disk would return.
  expect(resolved).toEqual(PAGE_KEYS);
  expect(raw).toEqual(resolved);
  expect(listing).toEqual(resolved);
});

it("serves the DISK truth from that same root, and both old adapters choose file", async () => {
  requireDatabase();
  await materialize(mixedRoot, [DISK_ONLY]);
  await materializeRows();
  const resolved = keysOf(await withSeam(mixedRoot, FILE_AUTHORITY, async (seam) => await seam.collect()));
  const { raw, listing } = await adapterKeySets(mixedRoot, FILE_AUTHORITY);
  // ONE root, two authorities, two different answers: the decision is the authority's.
  expect(resolved).toEqual(["concepts/disk-only"]);
  // The legacy FILE answer is `undefined` -- "walk `wiki/` yourself" -- which is that
  // same decision, not a second one, and it is what every existing caller still gets.
  expect(raw).toBeUndefined();
  expect(listing).toBeUndefined();
});
