/**
 * @file One page-content seam: the same three page projections over rows and over `wiki/`.
 *
 * ## Why this module exists
 *
 * Every consumer of compiled page content used to choose a backend for itself. The
 * `with*` helpers in `page-source-seam.ts` each branched between `wiki.pages` rows and
 * disk markdown, and each answered with a DIFFERENT shape (six row factories), so
 * "which pages does this command see?" was six questions with six answers. The shipped
 * consequence is still in the code: `linter/index.ts:298` exports from DISK on a Stack
 * while `:313` feeds the rule corpus from ROWS, so one command serves two truths.
 *
 * This module answers THREE of those questions through ONE shape, on BOTH backends:
 * {@link PageContentSeam.collect} (the full-content projection: citations, viewer,
 * exports, linter), {@link PageContentSeam.get} (one page, as `read_page` asks it) and
 * {@link PageContentSeam.list} (the listing). A consumer takes the seam and never learns
 * which backend answered.
 *
 * ## Where the rows-versus-disk decision lives
 *
 * Exactly once, in `page-backend-resolution.ts`: `authorityFor` settles the Stack and
 * `withResolvedBackend` owns the database handle and reads the authority's `kind`. This
 * module DELEGATES to that runner instead of repeating its branch: {@link withPageContentSeam}
 * is the only resolver defined here, and both legacy adapters in `page-source-seam.ts`
 * run through it.
 *
 * The resolver lives in its own module, and NOT in `page-source-seam.ts`, because that
 * file consumes this one: keeping the runner there made the two import each other. The
 * import graph is now one direction — `page-backend-resolution` <-
 * `page-content-seam` <- `page-source-seam` — so a module added below cannot inherit an
 * evaluation order nobody reasoned about.
 *
 * ## Composition, not re-implementation
 *
 * The row seam reuses `createRawPageSource` and `createPageListingSource`, which already
 * map `wiki.pages` columns onto the product shapes. The disk seam reuses
 * `collectRawWikiPages`, `getPage` and `listPages`, the primitives every file-backed
 * caller reads through today. Nothing here re-derives a page from a row or from a file,
 * so a mapping rule has one home and cannot drift between the seam and its factories.
 *
 * ## The backends are NOT normalised, on purpose
 *
 * Each backend keeps the mapping it already had, because zero behaviour change for an
 * existing caller was the requirement of the seam slice, and an alignment is made only
 * where the compiler's write path PROVES a canonical side. DECLARED DIFFERENCES — this is
 * the complete list, one entry per difference, with the settled one named as closed:
 *
 *  1. LISTING BODY: the row listing query selects no `body` (`page-store.ts:212`), so a
 *     listing carries text on disk and none on rows. Not decided, and NOT adjudicable
 *     today: no caller in the tree needs a listing body.
 *  2. BODY TRIM on `get()`: CLOSED. Both backends serve the AUTHORED body. The side was
 *     decided by the compiler's write path, not by preference — {@link withTrimmedBody}
 *     records the evidence, and it is worth reading before re-opening this.
 *  3. PATH SAFETY on `get()`: disk runs `assertSafeSlug` (`pages/list.ts:267`, rule at
 *     `viewer/path-safety.ts:41`) and THROWS on an unsafe slug; a row answers `null` for
 *     the same argument. Not decided.
 *  4. ALIASES / ATTRIBUTION GAPS: carried on `get()` and `list()` from columns on rows
 *     (`page-store.ts:135-136`) and never on disk, whose `buildPage` (`pages/list.ts:207`)
 *     does not lift them out of frontmatter. Not decided.
 *  5. TIMESTAMPS: `get()`/`list()` report `createdAt`/`updatedAt` from the row's
 *     `created_at`/`updated_at` (`page-store.ts:138-139`); disk reports them only when
 *     the frontmatter itself declares them (`pages/list.ts:221-222`). Not decided.
 *  6. FRONTMATTER KEYS on `collect()`: a row's `frontmatter` is rebuilt from columns, so
 *     `title`/`tags` are always present (`page-scan-source.ts:285-289`); disk reports the
 *     parsed YAML, where a key is absent unless the file declared it. Not decided.
 *  7. DIAGNOSTIC PATH AND FALLBACKS: `collect()` synthesizes `filePath` from the root on
 *     rows and reports the real path on disk; `title` falls back to the slug on disk
 *     (`pages/list.ts:217`) and stays as stored on a row; `links` are derived from the
 *     body on disk (`pages/list.ts:220`) and reported from the column on rows. Not decided.
 *
 * Where the tree did not settle a side, this module CARRIES the consumer's contract and
 * declares it, so the difference is a decision on the record rather than a drift.
 *
 * ## The two consumer contracts the disk side carries
 *
 * Two consumers this seam will serve already depend on behaviour that a thin disk read
 * did not have, and answering thinly would silently change what they report:
 *
 *  - `get()` reproduces `read_page`: `readPageRecord` (`pages/read.ts`) trims the body
 *    and resolves a TITLE-SHAPED stem (`7-subdominios-ddd` names the file
 *    `7. Subdominios DDD.md`). {@link readDiskPage} REUSES that function instead of
 *    writing a second slugifier, so the two cannot drift apart.
 *  - `collect()` carries a FAULT POLICY. The answer-citation index's disk walk propagates
 *    EACCES/EIO because an unreadable corpus is not an empty one, while the viewer and
 *    the export producers want one bad file skipped. Both are legitimate, so the policy
 *    is a named argument ({@link PageContentReadOptions.onUnreadable}) whose DEFAULT is
 *    today's answer for every existing collector: skip.
 *
 * ## What this module does not do yet
 *
 * No consumer is migrated. `read_page`, the citation index, the viewer snapshot, the
 * export producers and the linter still take their own seams, so this slice adds the
 * shape, routes the two legacy adapters through it, and proves the two backends agree.
 * Migrating the consumers is the following, separately reviewed slices.
 */

import type { PageDirectory, Page } from "../../pages/list.js";
import { getPage, listPages } from "../../pages/list.js";
import type { PageRecord } from "../../pages/read.js";
import { readPageRecord } from "../../pages/read.js";
import type { RawWikiPage, UnreadablePagePolicy } from "../../wiki/collect.js";
import { collectRawWikiPages } from "../../wiki/collect.js";
import type { StackAuthority } from "../stack-authority.js";
import { createRawPageSource } from "./page-scan-source.js";
import { createPageListingSource } from "./page-write-sink.js";
import { withResolvedBackend } from "./page-backend-resolution.js";

/**
 * What a caller may ask of a projection.
 *
 * Only `collect()` has a policy to honour, and only on disk: a row cannot be unreadable.
 * The option lives on the shared shape so a caller never has to know which backend
 * answered before it can decide how to report a fault.
 */
export interface PageContentReadOptions {
  /**
   * What `collect()` does with a page file it cannot READ (EACCES, EIO).
   *
   * `skip` (the default) omits the page, which is what the viewer snapshot and the
   * export producers answer today. `throw` propagates the raw I/O error, which is the
   * answer-citation index's contract: an unreadable corpus must never be reported as an
   * empty one. Two policies exist because "no page here" and "I could not read this
   * corpus" are different facts, and neither default is right for both callers.
   *
   * The ROW backend accepts this and ignores it.
   */
  readonly onUnreadable?: UnreadablePagePolicy | undefined;
}

/**
 * What one page-content read answers, on BOTH backends.
 *
 * The three capabilities are the three shapes consumers ask for today, served from one
 * object so a run cannot read rows for one projection and disk for another.
 */
export interface PageContentSeam {
  /**
   * The FULL-CONTENT projection: every page of both wiki directories, concepts first.
   *
   * Untitled and orphaned pages are INCLUDED — the collectors classify them, and a
   * projection that dropped them would leave the export and viewer collectors unable to
   * count them. This is the shape the answer-citation index, the viewer snapshot, the
   * GraphML/JSON-LD/OKF export producers and the linter read.
   *
   * @param options - The fault policy; defaults to today's `skip`.
   * @returns Raw pages, in the backend's natural order for each directory.
   */
  collect(options?: PageContentReadOptions): Promise<RawWikiPage[]>;

  /**
   * The SINGLE-PAGE projection, by identity — what `read_page` asks for.
   *
   * The BODY is the AUTHORED text on both backends: trimmed, because a stored body carries
   * the separator bytes the renderer added, not the author's prose ({@link withTrimmedBody}).
   * DISK additionally reproduces `read_page`'s disk branch — a title-shaped stem resolves
   * through the qualified-id stem lookup, because that is the page the tool names — while
   * ROWS resolve the literal slug only. That stem asymmetry is declared difference 3 in the
   * file header; the body asymmetry was declared difference 2 and is closed.
   *
   * @param pageDirectory - The wiki namespace the page lives in.
   * @param slug - Bare slug stem, no extension.
   * @returns The page with its body, or null when this backend has no such page.
   */
  get(pageDirectory: PageDirectory, slug: string): Promise<Page | null>;

  /**
   * The LISTING projection: the pages a wiki presents.
   *
   * Orphaned and archived pages are excluded by the backend's own listing rule, which is
   * the rule both backends already applied before this seam existed.
   *
   * KNOWN GAP, deliberately preserved: the row listing query does not select `body`
   * (`PAGE_LISTING_COLUMNS`, `page-store.ts:212`), so this projection carries bodies on
   * disk and omits them on rows. Adding them would change what a row-backed `listPages`
   * returns today, which this slice must not do; a consumer that needs text uses
   * {@link PageContentSeam.collect} or {@link PageContentSeam.get}, which carry it on
   * both backends. Reconciling the listing is a separate, separately-scoped gap.
   *
   * @returns Pages; the order is the backend's own, so callers sort.
   */
  list(): Promise<Page[]>;
}

/** Which backend answered a seam call: the branch already taken, never a new decision. */
export type PageContentBackend = "rows" | "file";

/** What a caller hands {@link withPageContentSeam}. */
export interface PageContentSeamOptions {
  /**
   * Project root the DISK projections read, and the label a ROW page's `filePath` is
   * synthesized from.
   *
   * Optional because `withPageSource`'s file branch answers `undefined` and lets its own
   * caller walk `wiki/` itself: it never asks for a projection that needs a root. Asking
   * for one without a root is a programming error, reported as one — never answered from
   * the working directory, which would silently read the wrong corpus.
   */
  readonly root?: string | undefined;
  /** The Stack this run already resolved; omitted, the resolver resolves one from `env`. */
  readonly authority?: StackAuthority | undefined;
}

/** The database handle `createPageListingSource` accepts, as the resolver opens it. */
type RowSeamHandle = Parameters<typeof createPageListingSource>[0];

/**
 * Build the seam over `wiki.pages` rows for one Stack.
 *
 * Both factories are the EXISTING row seams, so the row→shape translation stays in the
 * one place that already owns it, including the rule that the raw projection is
 * unfiltered while the listing excludes orphaned and archived pages.
 *
 * @param db - The run's database handle.
 * @param stackId - Stack whose pages to read.
 * @param root - Project root, used only to synthesize a diagnostic path per page.
 * @returns The seam backed by rows.
 */
function createRowPageContentSeam(
  db: RowSeamHandle,
  stackId: string,
  root: string | undefined,
): PageContentSeam {
  const listing = createPageListingSource(db, stackId);
  return {
    // The raw factory is built per call so a caller that never collects (the legacy
    // `withPageSource` adapter, which has no root to give) is not refused at construction.
    // The options argument is accepted and IGNORED: a row cannot be unreadable, and the
    // shape stays single so a caller never narrows it per backend.
    collect: async () =>
      await createRawPageSource(db, stackId, requireRoot(root, "collect")).collect(),
    // The row factory answers EFFECTIVE content, not raw columns: the body is trimmed
    // here, in the seam, so the store stays byte-faithful to what the compiler wrote
    // (`getStoredPage`/`listStoredPages` keep returning those bytes, and their verbatim
    // round-trip test is the evidence of write fidelity). This is also the shape the
    // override layer attaches to: effective content, per projection, applied once.
    get: async (pageDirectory, slug) => {
      const page = await listing.get(pageDirectory, slug);
      return page === null ? null : withTrimmedBody(page);
    },
    list: async () => await listing.list(),
  };
}

/**
 * Build the seam over disk markdown under one project root.
 *
 * The primitives are the ones the file-backed callers already read through, so the disk
 * answers are unchanged by construction: `collectRawWikiPages` is the export and viewer
 * walk (with the fault policy passed straight through), `readDiskPage` is the
 * single-page read `read_page` performs, and `listPages` is the listing with its own
 * orphan/archive filters.
 *
 * @param root - Project root holding `wiki/`.
 * @returns The seam backed by disk.
 */
function createDiskPageContentSeam(root: string | undefined): PageContentSeam {
  return {
    collect: async (options) =>
      await collectRawWikiPages(requireRoot(root, "collect"), options ?? {}),
    get: async (pageDirectory, slug) =>
      await readDiskPage(requireRoot(root, "get"), pageDirectory, slug),
    list: async () =>
      (await listPages(requireRoot(root, "list"), { includeBody: true })).pages,
  };
}

/**
 * One disk page, answered as `read_page`'s disk branch answers it.
 *
 * The EXACT stem is served by `getPage`, which keeps every field a file-backed caller
 * already sees — including the disk-only path-safety check — with the body trimmed to
 * `read_page`'s contract. A TITLE-SHAPED stem exists nowhere as a path (`7-subdominios-ddd`
 * for `7. Subdominios DDD.md`), so `readPageRecord` resolves it through the ONE
 * qualified-id stem lookup rather than a second rule living here.
 *
 * A resolved-by-record page answers with the fields a record carries: it has no `tags`,
 * `orphaned` or `archived` (the record does not hold them, and `read_page` already
 * refused an orphaned page), which is exactly what `read_page` reports for it today.
 *
 * @param root - Project root holding `wiki/`.
 * @param pageDirectory - The wiki namespace the page lives in.
 * @param slug - Bare slug stem, or the id a wikilink mints for a title-shaped one.
 * @returns The page, or null when nothing answers to it on disk.
 */
async function readDiskPage(
  root: string,
  pageDirectory: PageDirectory,
  slug: string,
): Promise<Page | null> {
  // Both arms answer with the AUTHORED body, so the disk projection cannot drift from the
  // row projection on this field: the exact arm goes through the seam's one body rule
  // below, and the record arm already carries the trimmed body `read_page` reports.
  const exact = await getPage(root, { pageDirectory, slug });
  if (exact !== null) return withTrimmedBody(exact);
  const record = await readPageRecord(root, `${pageDirectory}/${slug}`);
  return record === null ? null : pageFromRecord(pageDirectory, slug, record);
}

/**
 * The page with its AUTHORED body, identity unchanged — the one body rule of this seam.
 *
 * ## Why the authored body is canonical, and not a preference
 *
 * The page's stored body is not the author's prose; it is the RENDERED ARTIFACT. The
 * renderer emits `` `${frontmatter}\n\n${pageBody}\n` `` (`compiler/page-renderer.ts:145`),
 * so the bytes a row (or a file) holds are `"\n" + pageBody + "\n"` — the separator bytes
 * the renderer added. Comparing `parse(render(row))` against the row holds byte-exactly,
 * which proves the row FAITHFUL TO THE ARTIFACT; it says nothing about the page. The disk
 * reader trims (`pages/read.ts:129`) and thereby recovers `pageBody`: the text the compiler
 * was GIVEN. That is the value a page-serving consumer asks for, so an untrimmed body
 * misdescribes the page, and this seam serves the trimmed one on BOTH backends.
 *
 * The repository had already recorded this direction once:
 * `page-scan-source.ts:427-432` trims its row→`RawWikiPage` projection "to match the disk
 * reader … an untrimmed row would show a page with leading blank lines the file path never
 * had". The STORE keeps the untrimmed bytes on purpose — write fidelity is a property
 * worth preserving — and the trimming is applied at the seam so it can never be confused
 * with what the compile produced.
 *
 * @param page - A page as this seam's backend built it, body possibly carrying separators.
 * @returns The same page, its body trimmed to the authored text.
 */
function withTrimmedBody(page: Page): Page {
  return page.body === undefined ? page : { ...page, body: page.body.trim() };
}

/**
 * A `Page` from a `read_page` record, for a page the file is not named after.
 *
 * @param pageDirectory - The wiki namespace the page lives in.
 * @param slug - The slug the caller asked for, reported as the page's identity.
 * @param record - The record `read_page` resolves for it.
 * @returns The page, with the fields a record cannot carry left at their empty answer.
 */
function pageFromRecord(pageDirectory: PageDirectory, slug: string, record: PageRecord): Page {
  return {
    slug,
    pageDirectory,
    title: record.title,
    summary: record.summary,
    tags: [],
    links: record.links?.map((link) => link.slug) ?? [],
    orphaned: false,
    archived: false,
    body: record.body,
  };
}

/**
 * The project root a projection needs, or a named refusal.
 *
 * Resolution is deferred to the first projection that needs a root rather than done at
 * construction, because a caller that only wants the rows side legitimately has none to
 * give (`withPageSource` answers `undefined` on files and its caller walks `wiki/`).
 *
 * @param root - The root the caller supplied, when it supplied one.
 * @param projection - Which capability asked, so the failure names it.
 * @returns The project root.
 * @throws {Error} when a projection that reads disk was asked for without a root.
 */
function requireRoot(root: string | undefined, projection: string): string {
  if (root === undefined) {
    throw new Error(
      `page-content ${projection}() needs a project root: pass \`root\` to withPageContentSeam`,
    );
  }
  return root;
}

/**
 * Run `fn` against the page-content seam this environment's authority names.
 *
 * THE resolver of this module, and the only entry point a consumer or an adapter should
 * use: it delegates the backend decision to `withResolvedBackend`, so the authority is
 * resolved once and the handle is opened and closed once, for every projection `fn` takes.
 *
 * `fn` is also told which backend answered, so an adapter that must keep handing
 * `undefined` to a legacy caller can read the decision instead of re-deriving it.
 *
 * @param env - Environment the Stack authority is resolved from.
 * @param fn - Receives the seam and which backend answered it.
 * @param options - The project root, and the Stack this run already resolved.
 * @returns Whatever `fn` returned.
 * @throws {StackAuthorityError} when a database is configured and no Stack resolves.
 * @throws {Error} when a disk-backed projection is asked for without a project root.
 */
export async function withPageContentSeam<T>(
  env: NodeJS.ProcessEnv,
  fn: (seam: PageContentSeam, backend: PageContentBackend) => Promise<T>,
  options: PageContentSeamOptions = {},
): Promise<T> {
  return await withResolvedBackend(env, options.authority, {
    file: async () => await fn(createDiskPageContentSeam(options.root), "file"),
    stack: async (db, stack) =>
      await fn(createRowPageContentSeam(db, stack.stackId, options.root), "rows"),
  });
}
