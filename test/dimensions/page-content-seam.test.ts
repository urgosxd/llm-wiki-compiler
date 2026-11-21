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
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { createKgPostgresHarness, DATABASE_URL } from "../fixtures/kg-postgres.js";
import { getStoredPage, upsertStoredPage } from "../../packages/wiki/src/dimensions/wiki/page-store.js";
import { createPageListingSource } from "../../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import type { StackAuthority } from "../../packages/wiki/src/dimensions/stack-authority.js";
import { getPage, listPages } from "../../packages/wiki/src/pages/list.js";
import type { PageDirectory, Page } from "../../packages/wiki/src/pages/list.js";
import { readPageRecord } from "../../packages/wiki/src/pages/read.js";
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

/**
 * A page whose FILE STEM is title-shaped: a wikilink to it arrives as
 * `7-subdominios-ddd`, which is not the name on disk.
 */
const TITLE_SHAPED: FixturePage = {
  pageDirectory: "concepts",
  slug: "7. Subdominios DDD",
  title: "Subdominios DDD",
  summary: "Contextos delimitados.",
  body: "Siete subdominios.\n",
};

/** The page key set {@link PAGES} must produce, sorted. */
const PAGE_KEYS = ["concepts/alpha", "concepts/vector-db", "queries/beta"];

const harness = await createKgPostgresHarness("page-content-seam");
const diskRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "pcs-disk-")));
const mixedRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "pcs-mixed-")));
const titleRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "pcs-title-")));

afterAll(async () => {
  await rm(diskRoot, { recursive: true, force: true });
  await rm(mixedRoot, { recursive: true, force: true });
  await rm(titleRoot, { recursive: true, force: true });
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
  // The TEXT rule is ONE rule on both backends: `get()` carries the AUTHORED body — the raw
  // scan and the row `collect()` report the artifact verbatim, separators included. Identity
  // is shared too.
  for (const authority of [FILE_AUTHORITY, STACK_AUTHORITY]) {
    const scanned = await withSeam(diskRoot, authority, async (seam) => await seam.collect());
    const listed = await withSeam(diskRoot, authority, async (seam) => await seam.list());
    const one = present(await withSeam(diskRoot, authority, async (seam) => await seam.get("concepts", "alpha")), "concepts/alpha");
    const collected = required(scanned, byAlpha, "concepts/alpha in the collection");
    expect(one.title).toBe(collected.title);
    expect(one.body).toBe((collected.body ?? "").trim());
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

it("never answers get() from disk when the authority is rows", async () => {
  requireDatabase();
  await materialize(mixedRoot, [DISK_ONLY]);
  await materializeRows();
  // The file IS under this root and no row ever held it: a seam that fell through to
  // disk here would serve two truths from one call.
  const fromRows = await withSeam(mixedRoot, STACK_AUTHORITY, async (seam) => await seam.get("concepts", "disk-only"));
  expect(fromRows).toBeNull();
});

it("carries get().body TRIMMED on BOTH backends, and leaves the stored bytes verbatim", async () => {
  requireDatabase();
  await materialize(diskRoot, PAGES);
  await materializeRows();
  const fromDisk = present(await withSeam(diskRoot, FILE_AUTHORITY, async (seam) => await seam.get("concepts", "alpha")), "concepts/alpha on disk");
  const fromRows = present(await withSeam(diskRoot, STACK_AUTHORITY, async (seam) => await seam.get("concepts", "alpha")), "concepts/alpha in rows");
  // U5 CLOSED the asymmetry that used to sit here. Both backends now carry the AUTHORED
  // body, and the side was decided by the compiler's write path, not by preference: the
  // renderer emits `${frontmatter}\n\n${pageBody}\n` (`compiler/page-renderer.ts:145`), so a
  // stored body carries the separators the RENDERER added, and `parse(render(row)) == row`
  // proves the row faithful to the ARTIFACT rather than to the page. The disk branch trims
  // (`pages/read.ts:129`) and so recovers the author's text, which is what both serve now.
  // The fixture body ends in a newline, so a trim is observable on both sides.
  expect(fromDisk.body).toBe("Alpha body.");
  expect(fromRows.body).toBe("Alpha body.");
  // THE STORE IS UNTOUCHED: it still holds exactly the bytes the compiler wrote. The
  // alignment lives in the seam's rows branch, never in `page-store.ts` or `toPage`.
  const stored = await getStoredPage(harness.db, harness.stackId, "concepts", "alpha");
  expect(stored?.body).toBe("Alpha body.\n");
});

it("resolves a title-shaped stem on disk exactly as read_page does", async () => {
  await materialize(titleRoot, [TITLE_SHAPED]);
  // `7-subdominios-ddd` is the id a wikilink mints for `7. Subdominios DDD.md`.
  const one = present(
    await withSeam(titleRoot, FILE_AUTHORITY, async (seam) => await seam.get("concepts", "7-subdominios-ddd")),
    "the title-shaped page",
  );
  const record = await readPageRecord(titleRoot, "concepts/7-subdominios-ddd");
  if (record === null) throw new Error("read_page no longer resolves the title-shaped stem");
  expect(one.title).toBe("Subdominios DDD");
  // Same page, same body: the seam is not a second reading of `read_page`'s contract.
  expect(one.body).toBe(record.body);
  expect(one.slug).toBe("7-subdominios-ddd");
});

it("skips an unreadable page by default and propagates the fault on request", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "pcs-fault-")));
  const readable: FixturePage = { pageDirectory: "concepts", slug: "alpha", title: "Alpha", summary: "About alpha.", body: "Alpha body.\n" };
  const broken = path.join(root, "wiki", "concepts", "broken.md");
  try {
    await materialize(root, [readable, { ...readable, slug: "broken" }]);
    await chmod(broken, 0o000);
    // The default is the viewer's and the exports' answer: one bad file, one absent row.
    const skipped = await withSeam(root, FILE_AUTHORITY, async (seam) => await seam.collect());
    expect(keysOf(skipped)).toEqual(["concepts/alpha"]);
    // The answer-citation index PROPAGATES this today: an unreadable page is not an
    // empty index. The fault itself must surface, not a wrapper or a stack.
    const failure = await withSeam(root, FILE_AUTHORITY, async (seam) => await seam.collect({ onUnreadable: "throw" }))
      .then(() => null, (err: unknown) => err);
    expect((failure as NodeJS.ErrnoException | null)?.code).toBe("EACCES");
    expect((failure as Error | null)?.message).toContain("broken.md");
  } finally {
    await chmod(broken, 0o644);
    await rm(root, { recursive: true, force: true });
  }
});

it("hands a withPageSource caller the same answers as the legacy row factory", async () => {
  requireDatabase();
  await materializeRows();
  const options = { includeBody: true, includeArchived: true, includeOrphaned: true };
  const legacy = createPageListingSource(harness.db, harness.stackId);
  const viaLegacy = {
    listing: await listPages(diskRoot, { ...options, pageSource: legacy }),
    one: await getPage(diskRoot, { pageDirectory: "concepts", slug: "alpha" }, legacy),
  };
  // Read INSIDE the callback: the seam's handle is closed when it returns.
  const viaHanded = await withPageSource(ENV, async (source) => source === undefined ? undefined : {
    listing: await listPages(diskRoot, { ...options, pageSource: source }),
    one: await getPage(diskRoot, { pageDirectory: "concepts", slug: "alpha" }, source),
  }, STACK_AUTHORITY);
  expect(viaHanded).toBeDefined();
  expect(viaHanded?.listing).toEqual(viaLegacy.listing);
  const legacyOne = present(viaLegacy.one, "the legacy factory's concepts/alpha");
  const handedOne = present(viaHanded?.one ?? null, "the seam's concepts/alpha");
  const { body: legacyBody, ...legacyRest } = legacyOne;
  const { body: handedBody, ...handedRest } = handedOne;
  // The adapter DELEGATES the backend decision, and that is what this pins: every field
  // but the body is the same object the raw row factory hands over.
  expect(handedRest).toEqual(legacyRest);
  // The ONE deliberate delta, and it is the alignment this slice made: the seam serves the
  // AUTHORED body while the factory keeps serving the STORED bytes ({@link withTrimmedBody}).
  // A `getPage` caller through this adapter now sees the page's text, not the renderer's
  // separators — which is the intended, Risk: item 3 change of this commit, not a drift.
  expect(handedBody).toBe((legacyBody ?? "").trim());
});
