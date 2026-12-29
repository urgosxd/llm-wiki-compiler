/**
 * Write compiled wiki pages as rows instead of files.
 *
 * ## Why the same parser as the file path
 *
 * A page reaches storage as raw markdown, frontmatter included: title, summary,
 * tags, status flags and body all live in those bytes. The file path derives a
 * `Page` from them with `buildPage`; this sink calls the SAME function. Re-deriving
 * the shape here would let the row and the file describe different pages from
 * identical input, and the difference would only show up as a query answering with
 * a stale title or a missing tag.
 *
 * ## What it deliberately does not do
 *
 * It does not touch the journal, the content floor, or the confinement checks. Those
 * run in the caller, BEFORE this is reached, and they are about the bytes being
 * written rather than about where the bytes are stored. A row has no path to escape
 * and no pre-state to record, so re-running them here would be ceremony without a
 * guarantee behind it.
 */

import type { DatabaseHandle } from "@repo/foundation";
import {
  buildPage,
  type Page,
  type PageDirectory,
  type PageListingSource,
} from "../../pages/list.js";
import { parseFrontmatter } from "../../utils/markdown.js";
import {
  deleteStoredPage,
  getStoredPage,
  getStoredPageSourceIdentity,
  listStoredPages,
  upsertStoredPage,
} from "./page-store.js";
import { recordRemovedPage, type RemovedPageRecord } from "./removed-pages-store.js";
import { stringList } from "./page-string-list.js";
import { activePageBatchTransaction } from "./page-batch-transaction.js";
import type { PageRemovalLedger, PageRemover } from "../../trust/page-apply.js";

/**
 * Where compiled pages are written.
 *
 * Shaped as a function so the executor can take it as a session option rather than
 * importing a database: the executor is on the trust path and must stay usable with
 * no database at all, which is how every existing caller runs today.
 */
export type PageWriteSink = (mutation: PageWriteRequest) => Promise<void>;

/** One page to store: its identity and the markdown it was rendered from. */
export interface PageWriteRequest {
  /** Wiki namespace. The ONLY accepted value is `concepts`; anything else is refused. */
  directory: string;
  /** Bare slug stem, no directory and no extension. */
  slug: string;
  /** Full markdown (frontmatter + prose) exactly as it would be written to disk. */
  body: string;
}

/**
 * The refusal a page write raises when it names a directory that is not a wiki page
 * category.
 *
 * `queries` is the value this exists for: it was a second page category until
 * `odd/tasks/wiki-concepts-only.md` S2 removed it, and reusing its name for a write
 * would put a row into a category no reader in a concepts-only wiki is entitled to
 * see. The message states the accepted value rather than only rejecting, because a
 * caller that guessed wrong needs the answer, not the verdict.
 */
export class PageCategoryRefusedError extends Error {
  /** The directory the refused request named. */
  readonly directory: string;

  constructor(directory: string) {
    super(
      `Page write refused: "${directory}" is not a wiki page category. The wiki holds one category, ` +
        "`concepts`, stored under wiki/concepts/; `queries` was removed with it. Name `concepts`, or " +
        "do not name a directory at all.",
    );
    this.name = "PageCategoryRefusedError";
    this.directory = directory;
  }
}

/**
 * Build a row-writing sink for one Stack.
 *
 * A request naming anything but `concepts` is REFUSED before the row store is reached,
 * so a rejected write cannot leave a row (or a half-open transaction) behind.
 *
 * @param db - The database handle.
 * @param stackId - Stack that owns these pages.
 * @returns A sink the executor can call instead of writing a file.
 */
export function createPageWriteSink(db: DatabaseHandle, stackId: string): PageWriteSink {
  return async (request) => {
    if (!isWikiPageDirectory(request.directory)) throw new PageCategoryRefusedError(request.directory);
    const { meta, body } = parseFrontmatter(request.body);
    // Join the ambient batch transaction when one is open, so a page batch commits
    // as ONE unit. `undefined` means "no batch": open your own, which keeps every
    // single-page and coordinator-owned caller behaving exactly as before.
    await upsertStoredPage(
      db,
      stackId,
      pageFromParsed(request, meta, body),
      activePageBatchTransaction(),
      declaredSourcesOf(meta),
    );
  };
}

/**
 * Build the compile source-ownership guard for one Stack.
 *
 * A rendered page that declares its contributing `sources` may not replace a row
 * owned by a different source. Pages with no `sources` field (in-place rewrites)
 * are not guarded, matching the sink's own update path.
 *
 * @param db - The database handle.
 * @param stackId - Stack whose pages the guard checks.
 * @returns A guard returning a skip reason when the slug is foreign-owned.
 */
export function createPageOwnershipGuard(
  db: DatabaseHandle,
  stackId: string,
): (request: { directory: string; slug: string; body: string }) => Promise<string | undefined> {
  return async (request) => {
    if (!isWikiPageDirectory(request.directory)) return undefined;
    const { meta } = parseFrontmatter(request.body);
    const declared = declaredSourcesOf(meta);
    if (declared === undefined) return undefined;
    const owner = await getStoredPageSourceIdentity(
      db,
      stackId,
      request.directory as PageDirectory,
      request.slug,
    );
    if (owner === undefined || owner === null) return undefined;
    return declared.includes(owner) ? undefined : "source:foreign-owned";
  };
}

/**
 * Build a row DELETING sink for one Stack.
 *
 * Paired with {@link createPageWriteSink} rather than folded into it: the executor
 * takes a writer as a bare function at five call sites, and a store may support
 * writing without supporting deletion. Supplying this is what makes a `delete`
 * mutation reach the row instead of unlink-ing a file that does not exist, which is
 * a complete no-op in a Stack-backed project.
 *
 * @param db - The database handle.
 * @param stackId - Stack that owns these pages.
 * @returns A remover the executor can call instead of unlinking a file.
 */
export function createPageRemoveSink(db: DatabaseHandle, stackId: string): PageRemover {
  return async (request) => {
    await deleteStoredPage(
      db, stackId, request.directory as PageDirectory, request.slug,
      activePageBatchTransaction(),
    );
  };
}

/**
 * Build a row-writing REMOVAL LEDGER for one Stack.
 *
 * The record half of {@link createPageRemoveSink}, supplied together with it by the
 * same seam (`resolvePageSeams`), because a removal that leaves no record is the
 * defect this pair closes: the page is gone and nothing can say it was ever there.
 *
 * It joins the ambient batch transaction for the same reason the remover does. The
 * delete and the record must commit together, or a crash between them leaves a page
 * removed with no evidence it existed -- exactly the state the ledger exists to make
 * impossible.
 *
 * @param db - The database handle.
 * @param stackId - Stack that owns these pages.
 * @returns A ledger writer the compiler can call beside its remover.
 */
export function createRemovedPageSink(db: DatabaseHandle, stackId: string): PageRemovalLedger {
  return async (request) => {
    const record: RemovedPageRecord = {
      pageDirectory: request.directory as PageDirectory,
      slug: request.slug,
      sourceIdentity: request.sourceIdentity,
      reason: request.reason,
    };
    await recordRemovedPage(db, stackId, record, activePageBatchTransaction());
  };
}

/**
 * Turn a rendered page into the `Page` shape the row store expects.
 *
 * Exported for the tests that pin the row/file parity: with the same `request` and
 * the same file bytes, both paths must produce the same object.
 *
 * `aliases` and `attributionGaps` are carried over from the frontmatter here because
 * `buildPage` -- deliberately -- does not know about them: it is the FILE path's
 * builder and its output is public, so teaching it these fields would change what
 * every on-disk `listPages` call reports. This is the row seam, so this is where the
 * facts the file path keeps in frontmatter are handed to the columns (S2, S5).
 *
 * @param request - Page identity and markdown.
 * @returns The parsed page, body included (a row always stores its body).
 */
export function toPage(request: PageWriteRequest): Page {
  const { meta, body } = parseFrontmatter(request.body);
  return pageFromParsed(request, meta, body);
}

/** Build a `Page` from already-parsed frontmatter and body. */
function pageFromParsed(
  request: PageWriteRequest,
  meta: Record<string, unknown>,
  body: string,
): Page {
  const page = buildPage(
    // The directory is a wiki namespace, which is exactly what `PageDirectory` names.
    request.directory as PageDirectory,
    request.slug,
    meta,
    body,
    true,
  );
  return {
    ...page,
    aliases: stringList(meta.aliases),
    attributionGaps: stringList(meta.attributionGaps),
  };
}

/**
 * The contributing sources a rendered page declares, or `undefined` when its
 * frontmatter names no `sources` field (an in-place rewrite, not a compiled page).
 *
 * @param meta - Parsed frontmatter of the page write.
 * @returns Declared source identities, possibly empty, or `undefined` when absent.
 */
function declaredSourcesOf(meta: Record<string, unknown>): readonly string[] | undefined {
  return "sources" in meta ? stringList(meta.sources) : undefined;
}

/**
 * Read pages back from the table, for the listing API to use instead of a directory.
 *
 * Only `concepts` is a wiki page directory; a row in any other `page_directory` — the
 * removed `queries` category, or a profile entity type — is not a wiki page of a
 * concepts-only wiki and is excluded here rather than surfacing as an unknown
 * directory. What happens to `queries` rows already stored in a live Stack is a data
 * decision left open by S3 of `odd/tasks/wiki-concepts-only.md`; nothing in this file
 * migrates them.
 *
 * @param db - The database handle.
 * @param stackId - Stack whose pages to read.
 * @returns A listing source for {@link listPages} and {@link getPage}.
 */
export function createPageListingSource(db: DatabaseHandle, stackId: string): PageListingSource {
  return {
    list: async () => {
      // No limit: `listPages` owns pagination, and a source that truncated would
      // make `total` and the cursor describe a subset it never admitted to.
      const pages = await listStoredPages(db, stackId, Number.MAX_SAFE_INTEGER);
      return pages.filter((page) => isWikiPageDirectory(page.pageDirectory));
    },
    get: async (pageDirectory, slug) => {
      const page = await getStoredPage(db, stackId, pageDirectory, slug);
      return page ?? null;
    },
  };
}

/**
 * Whether a directory names a wiki page namespace.
 *
 * ONE category: `concepts`. `queries` was a second one until
 * `odd/tasks/wiki-concepts-only.md` S2 removed it. The predicate is shared by the two
 * directions that have to agree on the answer — what the sink will write, and what the
 * listing source will read back.
 *
 * @param directory - The candidate `page_directory`.
 * @returns True for `concepts` only.
 */
export function isWikiPageDirectory(directory: string): boolean {
  return directory === "concepts";
}
