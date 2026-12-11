/**
 * Serve the wiki page SCAN shape from rows.
 *
 * ## Why this shape and not `Page`
 *
 * Several consumers (`status`, the index builder, the refresh planner) read pages
 * through `scanWikiPages`, which returns `{ slug, meta }` -- the parsed frontmatter,
 * not a typed page. Rebuilding that from a `Page` would mean re-serialising metadata
 * a row already stores as columns, and the inverse mapping is where these would
 * drift. The adapter therefore produces the shape the consumers actually ask for.
 *
 * ## Why the handle is typed structurally
 *
 * This module reaches the DTS graph through `compiler-cli`, which cannot resolve the
 * `llmwiki-kg` package -- the same limitation documented at `compiler/index.ts`. A
 * nominal `Database` import breaks `tsup`'s declaration build, and a failed build
 * CLEARS `.llmwiki/build-stamp.json`, which wedges every subsequent test run. The
 * parameter is therefore declared by the only method this module calls.
 *
 * ## Why `meta` is reconstructed rather than stored
 *
 * `wiki.pages` keeps `title`, `summary`, `tags`, `orphaned` and `archived` as
 * columns; `meta` is just those columns under the names the file's frontmatter
 * parser produces. Building it here keeps one translation in one place instead of
 * making every consumer know both vocabularies.
 */

import { getStoredPage, listStoredPages, listStoredPagesUnfiltered } from "./page-store.js";
import type { Page, PageDirectory } from "../../pages/list.js";
import type { ResolverPageSource } from "../../compiler/resolver.js";
import { indexMembershipOf } from "../../compiler/index-membership.js";
import type { RawWikiPage } from "../../wiki/collect.js";
import type { NamespacedPageRecord } from "../../utils/embeddings-pages.js";
import path from "node:path";

/** A page as `scanWikiPages` reports it: identity plus parsed frontmatter. */
export interface ScannedPageShape {
  slug: string;
  meta: Record<string, unknown>;
}

/** A page as `collectPageSummaries` reports it. */
export interface PageSummaryShape {
  title: string;
  slug: string;
  summary: string;
}

/**
 * The only capability this module needs from the database handle.
 *
 * Declared locally as `unknown` on purpose. `Parameters<typeof listStoredPages>[0]`
 * would pull `page-store.ts`'s real client type into the declaration graph, and that
 * type names `llmwiki-kg`, which `tsup`'s DTS build cannot resolve from here. The
 * real check happens at the CALL SITE, where `listStoredPages` still demands its own
 * parameter type -- so nothing is actually loosened.
 */
export type PageStoreHandle = unknown;

/** Where the scan-shaped reads come from. */
export interface PageScanSource {
  /**
   * Every page in one wiki directory, in the scan's shape.
   *
   * @param directory - `concepts` or `queries`.
   * @returns Pages with parsed frontmatter, archived ones included (the file scan
   *   does not filter, so neither may this).
   */
  scan(directory: PageDirectory): Promise<ScannedPageShape[]>;
}

/**
 * Build the row-backed scan source for one Stack.
 *
 * @param db - Database handle.
 * @param stackId - Stack whose pages to read.
 * @returns A source for `status`, the index builder and the refresh planner.
 */
export function createPageScanSource(
  db: PageStoreHandle,
  stackId: string,
): PageScanSource {
  return {
    scan: async (directory) => {
      // UNFILTERED, and this is load-bearing: `scanWikiPages` does not filter either,
      // and its consumers classify orphaned pages rather than hiding them. Filtering
      // here would report `orphaned: false` for every page while also dropping the
      // real orphans -- a stale/orphaned count that is silently always zero.
      const pages = await listStoredPagesUnfiltered(db as never, stackId);
      return pages
        .filter((page) => page.pageDirectory === directory)
        .map(toScannedShape);
    },
  };
}

/**
 * Translate a stored page into the scan shape.
 *
 * `orphaned` and `archived` are always present, never omitted, because the file
 * frontmatter parser reports them as `undefined` when absent and every caller tests
 * them for truthiness -- a missing key and a `false` value read the same there.
 *
 * @param page - A page from the row store.
 * @returns Its scan shape.
 */
function toScannedShape(page: Page): ScannedPageShape {
  const meta: Record<string, unknown> = {
    title: page.title,
    summary: page.summary,
    tags: page.tags,
    orphaned: page.orphaned,
    archived: page.archived,
  };
  if (page.createdAt !== undefined) meta.createdAt = page.createdAt;
  if (page.updatedAt !== undefined) meta.updatedAt = page.updatedAt;
  return { slug: page.slug, meta };
}

/**
 * The `collectPageSummaries` projection, applied to a scan source.
 *
 * Mirrors `collectPageSummaries` exactly: a title is required and an orphaned page
 * is excluded. Kept beside the source so the two filter rules cannot diverge.
 *
 * @param scanned - Pages in the scan shape.
 * @returns Summaries as the index builder and status expect them.
 */
export function summarizeScanned(scanned: ScannedPageShape[]): PageSummaryShape[] {
  return projectSummaries(scanned);
}

/**
 * Project scanned pages into index summaries, dropping pages that cannot be indexed.
 *
 * A page with no string `title` has nothing to list under, and an orphaned page is
 * excluded by definition. BOTH rules were written twice -- once here and once in
 * `compiler/indexgen.ts`, which builds summaries from the filesystem scan -- so a
 * change to one silently desynchronized the row path from the file path. One
 * projection means the two backends cannot disagree about which pages an index lists.
 *
 * @param scanned - Pages in any shape carrying `slug` and a frontmatter `meta`.
 * @returns Summaries, in the order given.
 */
export function projectSummaries(scanned: readonly ScannedPageShape[]): PageSummaryShape[] {
  return scanned
    .filter(({ meta }) => meta.title && typeof meta.title === "string" && !meta.orphaned)
    .map(({ slug, meta }) => ({
      title: meta.title as string,
      slug,
      summary: typeof meta.summary === "string" ? meta.summary : "",
    }));
}

/**
 * Serve the resolver's read-modify-write view from rows.
 *
 * ## Why `content` is rebuilt from columns
 *
 * The resolver rewrites a page by replacing its BODY inside its FULL markdown
 * (`content`), then writes that back. A row stores the body and the metadata as
 * separate columns, so `content` is reconstructed here -- frontmatter rendered from
 * those columns, then the body. Rendering it in one place keeps the two from
 * drifting, and keeps the resolver from having to know a row's shape.
 *
 * @param db - Database handle.
 * @param stackId - Stack whose pages to read.
 * @returns A source for `resolveLinks`.
 */
export function createResolverPageSource(
  db: PageStoreHandle,
  stackId: string,
): ResolverPageSource {
  return {
    listConcepts: async () => {
      // Unfiltered then filtered here, so the eligibility rule lives in ONE place
      // rather than being split between this query and `indexFromSource`.
      const pages = await listStoredPagesUnfiltered(db as never, stackId);
      return pages
        .filter((page) => page.pageDirectory === "concepts" && !page.orphaned)
        .map((page) => ({
          slug: page.slug,
          title: page.title,
          content: renderPageMarkdown(page),
          body: page.body ?? "",
        }));
    },
  };
}

/**
 * Where the resolver's INDEX MEMBERSHIP comes from, for a port that must derive it itself.
 *
 * A capability rather than a set, because a set is what the defect was: the post-seam stages used
 * to hand the emitter the slugs their own listing held, and a listing is not the index
 * (`page-scan-source.ts:83-91` keeps ORPHANED rows deliberately). The port asks here instead, so
 * no stage can be the thing that decides what a link resolves to.
 */
export interface IndexMembershipSource {
  /**
   * The slugs of the pages a mention can resolve to, right now.
   *
   * @returns The index's membership, orphans excluded by the ONE rule.
   */
  membership(): Promise<ReadonlySet<string>>;
}

/**
 * Build the row-backed source of the resolver's index membership for one Stack.
 *
 * THE SAME SOURCE THE INDEX IS BUILT FROM, and the same rule: the rows of the concepts directory,
 * read UNFILTERED and then narrowed by `isIndexMember` — the predicate `indexFromSource` applies to
 * every entry of the title index. Filtering in the QUERY instead would be a second copy of the rule,
 * and a second copy is exactly what both this file and the emitter have to stop carrying.
 *
 * @param db - Database handle.
 * @param stackId - Stack whose pages to read.
 * @returns A source the topology port can ask once per emission scope.
 */
export function createIndexMembershipSource(
  db: PageStoreHandle,
  stackId: string,
): IndexMembershipSource {
  return {
    membership: async () => {
      const pages = await listStoredPagesUnfiltered(db as never, stackId);
      return indexMembershipOf(
        pages
          .filter((page) => page.pageDirectory === "concepts")
          .map((page) => ({ slug: page.slug, title: page.title, orphaned: page.orphaned })),
      );
    },
  };
}

/**
 * Render a stored page back to the markdown a resolver expects.
 *
 * Only the fields link resolution and identity actually act on are emitted, and a
 * field the row does not hold is omitted rather than written as an empty value,
 * because `orphaned: false` and a missing `orphaned` mean the same thing to the
 * parser but render differently.
 *
 * `aliases` and `attributionGaps` are emitted from their columns for the same reason
 * the other fields are emitted from theirs: this function is the ONLY way a row becomes
 * markdown, and every reader that must agree with the file path goes through it --
 * `snapshotIncumbentConcepts` (the identity tier), `readWikiPageFrom` (re-render, link
 * repair, orphaning, seeding) and the resolver's read-modify-write. A page rebuilt
 * without its aliases re-decides identity from scratch on every run, and a page rebuilt
 * without its gaps reads as fully attributed when it is not (S2, S5).
 *
 * Both are omitted when empty, matching the file path: `applyDeclaredAliases` deletes
 * the key rather than writing `[]`, and `buildMergedFrontmatter` writes
 * `attributionGaps` only for a page that is not fully attributed.
 *
 * THE SEPARATOR IS THE PARSER'S, NOT THE RENDERER'S. This function is the exact inverse
 * of `parseFrontmatter` (`src/utils/markdown.ts`), which strips the closing fence AND the
 * single newline that terminates it. The stored body already BEGINS with one newline: the
 * compiler writes `${frontmatter}\n\n${prose}\n` (`page-renderer.ts`), so stripping the
 * block leaves the blank line in the body, and the file path parses its own bytes the
 * same way. Emitting a `\n\n` separator here therefore handed the parser one newline more
 * than it wrote, and the resolver stores the rendered markdown back whenever it adds a
 * link: a row-backed page gained one leading blank line per rewrite, forever. Emitting
 * exactly one newline after the fence makes the trip idempotent for ANY stored body, and
 * makes the rendered markdown carry the same framing a page file has.
 *
 * @param page - A page from the row store.
 * @returns Frontmatter plus the page's body.
 */
function renderPageMarkdown(page: Page): string {
  const lines = [`title: ${JSON.stringify(page.title)}`];
  if (page.summary !== "") lines.push(`summary: ${JSON.stringify(page.summary)}`);
  emitList(lines, "tags", page.tags);
  if (page.orphaned) lines.push("orphaned: true");
  if (page.archived) lines.push("archived: true");
  emitList(lines, "aliases", page.aliases ?? []);
  emitList(lines, "attributionGaps", page.attributionGaps ?? []);
  return `---\n${lines.join("\n")}\n---\n${page.body ?? ""}`;
}

/**
 * Append one frontmatter list field, omitted entirely when it has no entries.
 *
 * One shape for all four list fields, because the omission rule is the part that has
 * to match the file path: `applyDeclaredAliases` deletes the key rather than writing
 * an empty array, and `buildMergedFrontmatter` writes `attributionGaps` only for a
 * page that is not fully attributed.
 *
 * @param lines - Frontmatter lines to append to.
 * @param field - Frontmatter key.
 * @param values - Field values, in order.
 */
function emitList(lines: string[], field: string, values: readonly string[]): void {
  if (values.length === 0) return;
  lines.push(`${field}:\n${values.map((value) => `  - ${value}`).join("\n")}`);
}

/**
 * Serve the `RawWikiPage` shape from rows, for the export and viewer collectors.
 *
 * ## Why the parse flags are constants here
 *
 * `RawPageParseStatus` describes how well a FILE parsed. A row could not have been
 * written without valid metadata, so by construction it has a frontmatter block, has
 * no malformed YAML, and carries a title unless the column is empty. Reporting `true`
 * for `hasFrontmatterBlock` is therefore not a shortcut -- it is the only value a row
 * can have.
 *
 * @param db - Database handle.
 * @param stackId - Stack whose pages to read.
 * @param root - Project root, used only to synthesize a diagnostic path per page.
 * @returns Both wiki directories as one list, concepts first, matching the scan order.
 */
export function createRawPageSource(
  db: PageStoreHandle,
  stackId: string,
  root: string,
): RawPageSource {
  return {
    collect: async () => {
      // UNFILTERED: the collectors classify orphaned pages themselves, and the
      // listing query would have dropped them before they could be counted.
      const pages = await listStoredPagesUnfiltered(db as never, stackId);
      const toRaw = (page: Page): RawWikiPage => ({
        slug: page.slug,
        pageDirectory: page.pageDirectory,
        // Synthesized for diagnostics only: a row has no file, but every consumer
        // treats this as a label rather than opening it.
        filePath: path.join(root, "wiki", page.pageDirectory, `${page.slug}.md`),
        title: page.title === "" ? undefined : page.title,
        frontmatter: {
          title: page.title,
          summary: page.summary,
          tags: page.tags,
          // ALIASES ARE PART OF THE PAGE, not decoration. The file scan parses them
          // out of frontmatter, and two readers resolve identity with them: the
          // viewer's bare-slug fallback (`viewer/collect.ts`) and the answer-citation
          // index (`citations/answer-index.ts`). Omitting them here made the row
          // backend resolve fewer names than the file backend for the same content.
          // Omitted when empty, matching the file path, where an empty list is a
          // deleted key (`applyDeclaredAliases`) and not `[]`.
          ...(page.aliases !== undefined && page.aliases.length > 0 ? { aliases: page.aliases } : {}),
          ...(page.orphaned ? { orphaned: true } : {}),
          ...(page.archived ? { archived: true } : {}),
        },
        body: page.body ?? "",
        parseStatus: {
          hasFrontmatterBlock: true,
          malformedFrontmatter: false,
          hasTitle: page.title !== "",
          orphaned: page.orphaned,
        },
      });
      return pages.map(toRaw);
    },
  };
}

/**
 * Read ONE page's markdown by identity, from rows or from disk.
 *
 * ## Why a per-page read is a separate shape
 *
 * Four compile stages ask for a single page by slug rather than walking the wiki:
 * link repair, orphaning, page re-rendering and seed generation. They each used
 * `readWikiPageContentOrWarn`, which resolves a PATH -- and with a row corpus there
 * is no path, so the read returns nothing and the stage quietly does no work. The
 * listing-shaped sources above cannot answer them: they enumerate, and enumerating
 * every page to fetch one is both slower and a different query.
 *
 * `undefined` means "this backend has no such page", which is a NORMAL answer here:
 * a new page is absent, a related slug may name nothing, and a page being generated
 * for the first time has no previous version. A caller must not read it as a fault.
 */
export interface PageContentSource {
  /**
   * One page's full markdown, frontmatter included.
   *
   * @param directory - The wiki namespace the page lives in.
   * @param slug - Bare slug stem, no extension.
   * @returns Frontmatter plus body, or undefined when the backend has no such page.
   */
  read(directory: PageDirectory, slug: string): Promise<string | undefined>;
  /**
   * Every page slug in one wiki namespace, in the backend's natural order.
   *
   * Needed where a stage wants a SIBLING set rather than one known page: choosing
   * which pages to show as cross-reference context starts from "what else exists",
   * which is a listing even though each page is then read individually.
   *
   * @param directory - The wiki namespace to enumerate.
   * @returns Slugs, no directories and no extensions.
   */
  listSlugs(directory: PageDirectory): Promise<string[]>;
}

/**
 * Build the row-backed per-page content source for one Stack.
 *
 * Rendering reuses {@link renderPageMarkdown}, the same translation the resolver
 * source uses, so a rewritten page and a re-rendered page cannot come back with
 * different frontmatter from the same row.
 *
 * @param db - Database handle.
 * @param stackId - Stack whose pages to read.
 * @returns A source for the stages that read one page at a time.
 */
export function createPageContentSource(
  db: PageStoreHandle,
  stackId: string,
): PageContentSource {
  return {
    read: async (directory, slug) => {
      const page = await getStoredPage(db as never, stackId, directory, slug);
      return page === undefined ? undefined : renderPageMarkdown(page);
    },
    listSlugs: async (directory) => {
      // Unfiltered: a caller deciding what to show chooses its own eligibility, and
      // a pre-filtered list would hide an orphaned page from the caller that has to
      // recognise and skip it.
      const pages = await listStoredPagesUnfiltered(db as never, stackId);
      return pages.filter((page) => page.pageDirectory === directory).map((page) => page.slug);
    },
  };
}

/** Where the raw page list comes from. */
export interface RawPageSource {
  /**
   * Every page in both wiki directories, concepts first.
   *
   * @returns Untitled and orphaned pages INCLUDED -- the collectors filter.
   */
  collect(): Promise<RawWikiPage[]>;
}

/**
 * Serve the embedding collector's page records from rows.
 *
 * ## Why orphaned pages are dropped here
 *
 * `readConfinedPageRecord` returns null for an orphaned page, so the disk path never
 * embeds one. Matching that rule here is not an optimisation: a row corpus that
 * embedded orphans would compute vectors for pages the next disk-backed run considers
 * gone, and the store would disagree with itself across a deployment change.
 *
 * @param db - Database handle.
 * @param stackId - Stack whose pages to read.
 * @returns Namespaced records for the wiki's page directory.
 */
export function createEmbeddingPageSource(
  db: PageStoreHandle,
  stackId: string,
): EmbeddingPageSource {
  return {
    collectNamespaced: async () => {
      const pages = await listStoredPagesUnfiltered(db as never, stackId);
      const out: NamespacedPageRecord[] = [];
      for (const page of pages) {
        if (page.orphaned) continue;
        if (page.title === "") continue;
        out.push({
          namespace: "concepts",
          record: {
              slug: page.slug,
              title: page.title,
              summary: page.summary,
              // Trimmed to match the disk reader, which builds its record from
              // `page.body.trim()`. The CHUNK HASHES do not depend on this --
              // `extractParagraphs` trims every paragraph and drops whitespace-only
              // ones, so edge whitespace never reaches a chunk. What does depend on
              // it is the body text answer grounding renders: an untrimmed row would
              // show a page with leading blank lines the file path never had.
              body: (page.body ?? "").trim(),
          },
        });
      }
      return out;
    },
    exists: async (pageId) => {
      // A qualified id is `<namespace>/<slug>`; anything else is not a page this
      // store can answer for, and "unknown" is the honest answer rather than
      // reporting it absent and pruning its vectors.
      const slash = pageId.indexOf("/");
      if (slash <= 0) return "unknown";
      const namespace = pageId.slice(0, slash);
      const slug = pageId.slice(slash + 1);
      if (namespace !== "concepts") return "unknown";
      const found = await getStoredPage(db as never, stackId, namespace, slug);
      return found === undefined ? "absent" : "present";
    },
  };
}

/** Where embedding collection reads pages from. */
export interface EmbeddingPageSource {
  /**
   * Every embeddable page in the wiki's page directory, orphaned ones excluded.
   *
   * @returns Namespaced records.
   */
  collectNamespaced(): Promise<NamespacedPageRecord[]>;

  /**
   * Whether one page id still exists for this Stack.
   *
   * @param pageId - Qualified id, e.g. `concepts/alpha`.
   * @returns `present`, `absent`, or `unknown` when the id cannot be read.
   */
  exists(pageId: string): Promise<"present" | "absent" | "unknown">;
}
