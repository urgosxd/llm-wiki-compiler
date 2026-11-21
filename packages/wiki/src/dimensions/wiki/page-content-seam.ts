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
 * existing caller is the requirement of this slice:
 *
 *  - `collect()`: a row synthesizes `filePath` from the project root and rebuilds
 *    `frontmatter` from columns; disk reports the real path and the parsed YAML.
 *  - `list()`/`get()`: disk reads through `buildPage`, which falls back `title` to the
 *    slug and derives `links` from the body; a row reports its `title` and `links`
 *    columns as stored, plus `updatedAt` from `updated_at`.
 *
 * Reconciling those differences is a separate, separately-scoped gap. What this slice
 * guarantees is that each backend still answers exactly what it answered before.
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
import type { RawWikiPage } from "../../wiki/collect.js";
import { collectRawWikiPages } from "../../wiki/collect.js";
import type { StackAuthority } from "../stack-authority.js";
import { createRawPageSource } from "./page-scan-source.js";
import { createPageListingSource } from "./page-write-sink.js";
import { withResolvedBackend } from "./page-backend-resolution.js";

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
   * @returns Raw pages, in the backend's natural order for each directory.
   */
  collect(): Promise<RawWikiPage[]>;

  /**
   * The SINGLE-PAGE projection, by identity — what `read_page` asks for.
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
    collect: async () =>
      await createRawPageSource(db, stackId, requireRoot(root, "collect")).collect(),
    get: async (pageDirectory, slug) => await listing.get(pageDirectory, slug),
    list: async () => await listing.list(),
  };
}

/**
 * Build the seam over disk markdown under one project root.
 *
 * The three primitives are the ones the file-backed callers already read through, so the
 * disk answers are unchanged by construction: `collectRawWikiPages` is the export and
 * viewer walk, `getPage` is the single-page read `read_page` falls back to, and
 * `listPages` is the listing with its own orphan/archive filters.
 *
 * @param root - Project root holding `wiki/`.
 * @returns The seam backed by disk.
 */
function createDiskPageContentSeam(root: string | undefined): PageContentSeam {
  return {
    collect: async () => await collectRawWikiPages(requireRoot(root, "collect")),
    get: async (pageDirectory, slug) =>
      await getPage(requireRoot(root, "get"), { pageDirectory, slug }),
    list: async () =>
      (await listPages(requireRoot(root, "list"), { includeBody: true })).pages,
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
