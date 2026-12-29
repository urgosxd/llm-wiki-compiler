/**
 * Open a wiki read on whichever backend `page-backend-resolution.ts` resolved.
 *
 * ## Where the rows-versus-disk decision lives
 *
 * NOT here. `./page-backend-resolution.ts` owns it: one `authorityFor` that settles the
 * Stack, one `withResolvedBackend` that opens the handle and branches on the authority's
 * `kind`. This module is the family of `with*` helpers built on that runner, plus two
 * thin adapters over the page-content seam, and it IMPORTS the resolver rather than
 * holding it -- holding it here made this file and `page-content-seam.ts` import each
 * other. The direction is one way:
 *
 *     page-backend-resolution  <-  page-content-seam  <-  page-source-seam
 *
 * ## Why a seam instead of a required argument
 *
 * Every reader of compiled pages -- the SDK, the dimension reader, search, query --
 * asks for pages with no database in hand. Making the source a required argument
 * would thread a handle through all of them and change the meaning of a call that
 * works today on a project with no Stack.
 *
 * ## Why the handle is opened per call rather than held
 *
 * A long-lived pool keeps the event loop alive, which is why the ingest path opens
 * and closes one per operation. Holding one in the SDK would do exactly that for
 * every embedder, including the many that never touch a Stack. The cost of opening
 * one only on the row path is a connection per listing, and the alternative -- a
 * module-level pool -- would be a resource leak the caller never agreed to.
 */

import { readdir } from "node:fs/promises";
import path from "node:path";
import type { PageListingSource } from "../../pages/list.js";
import { createDimensionsDatabase, AKS_STACK_ID_ENV_VAR } from "../activation.js";
import {
  StackAuthorityError,
  resolveStackAuthorityWithoutLookup,
  type StackAuthority,
} from "../stack-authority.js";
import { generateIndex } from "../../compiler/indexgen.js";
import { generateMOC } from "../../compiler/obsidian.js";
import {
  createPageOwnershipGuard,
  createPageRemoveSink,
  createPageWriteSink,
  createRemovedPageSink,
} from "./page-write-sink.js";
import { activePageBatchTransaction, withPageBatchTransaction } from "./page-batch-transaction.js";
import { retireSourceGraphRows } from "../kg/index.js";
import { retractSourceBlocks } from "../../utils/fenced-blocks-store.js";
import { sql } from "drizzle-orm";
import type { PageBatchTransaction, SourceRetractionCleanup } from "../../trust/page-apply.js";
import { createResolverPageSource } from "./page-scan-source.js";
import type { ResolverPageSource } from "../../compiler/resolver.js";
import type { PageRemovalLedger, PageRemover, PageSink } from "../../trust/page-apply.js";
import type { PageOwnershipGuard } from "../../compiler/compile-write.js";
import type { PageTopologyEmitter } from "../../trust/page-apply.js";
import { createPageTopologyEmitter } from "./topology-emission.js";
import { readStateClassified, writeState, type StateStatus } from "../../utils/state.js";
import type { WikiState } from "../../utils/types.js";
import { readStateClassifiedFromRows, writeWikiStateToRows } from "./wiki-state-source.js";
import { createRegistryPageSource } from "./page-registry-source.js";
import { authorityFor, withResolvedBackend } from "./page-backend-resolution.js";
import { withPageContentSeam } from "./page-content-seam.js";
import { databaseEmbeddingSource } from "../../utils/embeddings-database.js";
import { createRowCuratedLinkStore } from "./curated-links-row-store.js";
import { createRowCategoryStore } from "./categories-row-store.js";
import { createFileCategoryStore } from "../../categories/store.js";
import type { CuratedLinkStorePort } from "../../compiler/curated-links.js";
import type { CategoryStorePort } from "../../categories/types.js";
import { listSourceDocumentStates, listSourceDocuments } from "./source-documents-store.js";
import { listRemovedPages, type RemovedPageEntry } from "./removed-pages-store.js";
import type { SourceDocumentListing } from "../../status/collect.js";
import type { EmbeddingStoreSource } from "../../utils/embeddings-load.js";
import type { RegistryPageSource } from "../../utils/page-registry.js";
import {
  createPageContentSource,
  createPageScanSource,
  type PageContentSource,
  type PageScanSource,
  type PageStoreHandle,
  type RawPageSource,
} from "./page-scan-source.js";

/**
 * Run `fn` against the page source for this environment, or against the file path.
 *
 * A THIN ADAPTER over {@link withPageContentSeam}: the listing this hands over is that
 * seam's `list`/`get` pair, built by the one resolver that decides rows-versus-disk. The
 * exported signature and the `undefined` on a file backend are unchanged, because every
 * existing caller still walks `wiki/` itself in that case and must keep working byte for
 * byte.
 *
 * @param env - Environment the Stack is resolved from.
 * @param fn - Receives the row source, or `undefined` to keep reading `wiki/`.
 * @param authority - The Stack this run already resolved; omitted, this call resolves
 *   one from `env` and branches on its kind.
 * @returns Whatever `fn` returns.
 */
export async function withPageSource<T>(
  env: NodeJS.ProcessEnv,
  fn: (source: PageListingSource | undefined) => Promise<T>,
  authority?: StackAuthority,
): Promise<T> {
  return await withPageContentSeam(
    env,
    async (seam, backend) =>
      // The seam is a structural superset of `PageListingSource`, so the caller sees the
      // same two capabilities it always did and nothing else it would act on.
      backend === "file" ? await fn(undefined) : await fn(seam),
    { authority },
  );
}

/**
 * Run `fn` with the row-backed SCAN source, or `undefined` for the file scan.
 *
 * Kept separate from {@link withPageSource} because the two answer different
 * shapes: `listPages` wants typed pages, while status and the index builder want
 * `{ slug, meta }`. One seam returning both would force each caller to narrow a
 * union it does not otherwise care about.
 *
 * @param env - Environment to read the Stack from.
 * @param fn - Receives the scan source, or `undefined` to read `wiki/` from disk.
 * @param authority - The Stack this run already resolved; omitted, this call resolves
 *   one from `env`.
 * @returns Whatever `fn` returns.
 */
export async function withPageScan<T>(
  env: NodeJS.ProcessEnv,
  fn: (source: PageScanSource | undefined) => Promise<T>,
  authority?: StackAuthority,
): Promise<T> {
  return await withResolvedBackend(env, authority, {
    file: async () => await fn(undefined),
    stack: async (db, stack) => await fn(createPageScanSource(db, stack.stackId)),
  });
}

/**
 * Run `fn` with the row-backed SOURCE DOCUMENT listing, or `undefined` for the directory.
 *
 * ## Why this is separate from `withPageScan`
 *
 * Sources and pages live in different tables and answer different questions. The
 * status surface needs both, and it had only adopted the page one: `wiki_status`
 * reported a Stack's pages from rows while computing its pending changes against the
 * repository's own `sources/` directory. Measured consequence on a one-document Stack:
 * `pages: 1, sources: 1` beside `pendingChanges: 23`, every one of the 23 an unrelated
 * file in the checkout that the Stack had never contained.
 *
 * `detectChanges` already reads rows when a Stack is configured; this exposes the same
 * authority to the read surfaces so the two cannot disagree.
 *
 * TWO reads, because they answer two questions: `list` reports the LIVE corpus, which is what the
 * freshness snapshot and the pending-change list consume, and `listStates` reports every stored row
 * with its retraction state. The second one is optional on the seam, so an implementor that cannot
 * answer it says nothing instead of answering "no rows" — the status then omits the key.
 *
 * @param env - Environment to read the Stack from.
 * @param fn - Receives the listing, or `undefined` to read `sources/` from disk.
 * @param authority - The Stack this run already resolved; omitted, this call resolves
 *   one from `env`.
 * @returns Whatever `fn` returns.
 */
export async function withSourceDocuments<T>(
  env: NodeJS.ProcessEnv,
  fn: (listing: SourceDocumentListing | undefined) => Promise<T>,
  authority?: StackAuthority,
): Promise<T> {
  return await withResolvedBackend(env, authority, {
    file: async () => await fn(undefined),
    stack: async (db, stack) =>
      await fn({
        list: async () => listSourceDocuments(db, stack.stackId),
        listStates: async () => listSourceDocumentStates(db, stack.stackId),
      }),
  });
}

/**
 * Whether this project has any compiled page at all.
 *
 * Replaces the `existsSync(index.md)` test that query used as a proxy. The index is
 * DERIVED from pages, so its absence never meant "nothing compiled" -- and in a
 * Stack-backed project there is no file to find even when every page is present.
 *
 * Asks about EVERY page, not just `concepts`. A profile may declare its entities in
 * any `wiki/<dir>` (`papers`, `articles`, ...), so a project whose pages all live
 * outside `concepts` is a perfectly compiled project -- and the previous
 * concepts-only test told `query` it had nothing to ground on.
 *
 * @param root - Project root, used by the on-disk scan.
 * @param env - Environment to read the Stack from.
 * @param authority - The Stack this run already resolved; omitted, the scan seam
 *   resolves one from `env`.
 * @returns True when at least one page exists in either backend.
 */
export async function hasCompiledPages(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
  authority?: StackAuthority,
): Promise<boolean> {
  return withPageSource(env, async (source) => {
    if (source !== undefined) return (await source.list()).length > 0;
    const wikiDir = path.join(root, "wiki");
    const dirs = await readdir(wikiDir, { withFileTypes: true }).catch(() => []);
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      const entries = await readdir(path.join(wikiDir, dir.name)).catch(() => [] as string[]);
      if (entries.some((entry) => entry.endsWith(".md"))) return true;
    }
    return false;
  }, authority);
}

/**
 * Run `fn` with the raw-page source, or `undefined` for the on-disk scan.
 *
 * The third shape this seam carries. `RawWikiPage` is what the export and viewer
 * collectors consume, and it differs from both the listing (`Page`) and the scan
 * (`{ slug, meta }`) by including the parse-status flags those collectors filter on.
 *
 * A THIN ADAPTER over {@link withPageContentSeam}: what it hands over is that seam's
 * `collect` projection, so this shape and the seam cannot disagree about which backend a
 * run is reading. The root still reaches it, because the row projection labels each page
 * with a diagnostic path under it.
 *
 * @param root - Project root, used only to synthesize a diagnostic path per page.
 * @param env - Environment the Stack is resolved from.
 * @param fn - Receives the raw source, or `undefined` to read `wiki/` from disk.
 * @param authority - The Stack this run already resolved; omitted, this call resolves
 *   one from `env`.
 * @returns Whatever `fn` returns.
 */
export async function withRawPageSource<T>(
  root: string,
  env: NodeJS.ProcessEnv,
  fn: (source: RawPageSource | undefined) => Promise<T>,
  authority?: StackAuthority,
): Promise<T> {
  return await withPageContentSeam(
    env,
    async (seam, backend) => (backend === "file" ? await fn(undefined) : await fn(seam)),
    { root, authority },
  );
}

/**
 * Regenerate the derived navigational artifacts — `index.md` and `MOC.md`.
 *
 * They are called together everywhere except `query-save`, which writes only the
 * index. Bundling them here means the backend is resolved ONCE for the pair instead
 * of twice, and a caller cannot regenerate one while leaving the other summarizing a
 * directory the run no longer writes.
 *
 * `env` reaches BOTH renderers, not only the scan: the rendered artifacts are stored
 * in the Stack this environment names, so passing it only to {@link withPageScan} left
 * the two writes resolving the ambient Stack while their input came from the request's.
 *
 * @param root - Project root.
 * @param env - Environment to read the Stack from, and to store the renders in.
 * @param options - `skipMoc` for the index-only caller, and the `authority` this run
 *   already resolved so the pair is rendered from the Stack it resolved instead of
 *   from a second look at `env`.
 * @returns Resolves when both artifacts are written.
 */
export async function regenerateIndices(
  root: string,
  env: NodeJS.ProcessEnv,
  options: { skipMoc?: boolean; authority?: StackAuthority } = {},
): Promise<void> {
  await withPageScan(env, async (source) => {
    await generateIndex(root, env, source);
    if (options.skipMoc !== true) await generateMOC(root, env, source);
  }, options.authority);
}

/**
 * Run `fn` with the row-backed REGISTRY source, or `undefined` for file reads.
 *
 * The search and answer paths ask the registry three separate questions -- which
 * pages are live, what a page's live hashes are, and what its body says -- and all
 * three must be answered by the same backend. Passing `undefined` when no Stack is
 * configured is what keeps every existing file-backed caller byte-identical.
 *
 * @param env - Environment carrying the Stack id and database URL.
 * @param fn - Receives the row source, or `undefined` to read files.
 * @param authority - The Stack this run already resolved; omitted, this call resolves
 *   one from `env`.
 * @returns Whatever `fn` returns.
 */
export async function withRegistrySource<T>(
  env: NodeJS.ProcessEnv,
  fn: (source: RegistryPageSource | undefined) => Promise<T>,
  authority?: StackAuthority,
): Promise<T> {
  return await withResolvedBackend(env, authority, {
    file: async () => await fn(undefined),
    stack: async (db, stack) => await fn(createRegistryPageSource(db, stack.stackId)),
  });
}

/**
 * Run `fn` with the row-backed EMBEDDING source, or `undefined` for the file path.
 *
 * Symmetric with {@link withRegistrySource} and needed for the same reason: the
 * retrieval pipeline only searches vectors when it is handed a store source, and
 * with no source it falls straight through to a disk enumeration. On a Stack that
 * makes a fully compiled, fully embedded corpus invisible -- the vectors sit in
 * `wiki.page_embeddings` while the query looks at a filesystem that has no page
 * files at all.
 *
 * @param env - Environment to read the Stack from.
 * @param fn - Receives the source, or `undefined` for the file-backed path.
 * @param authority - The Stack this run already resolved; omitted, this call resolves
 *   one from `env`.
 * @returns Whatever `fn` returns.
 */
export async function withEmbeddingStoreSource<T>(
  env: NodeJS.ProcessEnv,
  fn: (source: EmbeddingStoreSource | undefined) => Promise<T>,
  authority?: StackAuthority,
): Promise<T> {
  return await withResolvedBackend(env, authority, {
    file: async () => await fn(undefined),
    stack: async (db, stack) => await fn(databaseEmbeddingSource(db as never, stack.stackId)),
  });
}

/**
 * Run `fn` with the row-backed page REMOVER, or `undefined` for the file path.
 *
 * The delete counterpart of {@link withPageSource}, and the only way a caller that
 * already holds a lock can reach the remover without opening a database of its own
 * or importing the dimensions graph. `src/sources/removal.ts` deletes pages under
 * the lock via `deleteWikiPagesLocked`, which needs exactly this handle: with a
 * Stack the page is a row, so unlinking `wiki/concepts/<slug>.md` removes nothing
 * and reports success for a page that is still there.
 *
 * The handle is closed before returning, whatever `fn` does.
 *
 * THE TRANSACTION IS PASSED BESIDE THE REMOVER, because a delete batch has the same
 * partial-application window as a write batch: without a unit around the loop each
 * removal commits on its own. `fn` receives it as its SECOND argument, so a callback
 * that only wants the remover — which is every existing one — is unchanged.
 *
 * @param env - Environment to read the Stack from.
 * @param fn - Receives the row remover (or `undefined` to unlink files) and the
 *   batch transaction (or `undefined` for the file path).
 * @param authority - The Stack this run already resolved; omitted, this call resolves
 *   one from `env`.
 * @returns Whatever `fn` returns.
 */
export async function withPageRemover<T>(
  env: NodeJS.ProcessEnv,
  fn: (remover: PageRemover | undefined, transaction?: PageBatchTransaction) => Promise<T>,
  authority?: StackAuthority,
): Promise<T> {
  return await withResolvedBackend(env, authority, {
    file: async () => await fn(undefined, undefined),
    stack: async (db, stack) => {
      const store = db as never;
      return await fn(
        createPageRemoveSink(store, stack.stackId),
        createPageBatchTransaction(store, stack.stackId),
      );
    },
  });
}

/**
 * Every page seam a compile stage may need, resolved together.
 *
 * ## Why one bundle instead of four parameters
 *
 * Five compile stages write pages and seven read them, and each needs a different
 * subset: generation reads a page's previous version, seeding reads related pages,
 * orphan and repair read one page and write another. Passing the seams individually
 * would add three parameters to functions that already carry eight, and would let a
 * stage be wired to a sink while its reader still pointed at disk -- the exact
 * mixed-backend defect this whole migration keeps re-introducing.
 *
 * Resolving them from ONE variable also means a run cannot store rows while
 * repairing files, or read rows while writing `wiki/`.
 *
 * All fields are `undefined` for a project with no Stack, which is the case every
 * existing caller still runs, so the file path is untouched.
 */
export interface PageSeams {
  /** Read one page by identity, for re-render, seeding, orphaning and repair. */
  content?: PageContentSource;
  /** Enumerate a wiki directory, for the sibling-context and repair scans. */
  scan?: PageScanSource;
  /** Store a compiled page as a row instead of writing a file. */
  sink?: PageSink;
  /**
   * Skip a rendered page whose slug is owned by a source it does not declare.
   *
   * Resolved beside the sink because it reads the same row store; compile's page
   * batch consults it before planning so a skipped page is never reported written
   * or recorded in source state.
   */
  pageOwnershipGuard?: PageOwnershipGuard;
  /** Remove a page from the row store instead of unlinking a file. */
  remover?: PageRemover;
  /**
   * Record a REMOVAL, so a page that went with its source is distinguishable from one
   * that never existed.
   *
   * Resolved beside the remover and never without it: a record with no removal would
   * claim a page was deleted that is still there, and a removal with no record is the
   * state this ledger exists to make impossible.
   */
  removalLedger?: PageRemovalLedger;
  /**
   * Name the identities this Stack holds a RETRACTION MARK for.
   *
   * The removal pass needs it to decide BY CAUSE: a page whose last owner is one of these
   * identities is deleted, and a page whose last owner merely vanished (`rm`, `mv`, a
   * selection change, a deleted row) is marked. Those causes reach the compiler looking
   * identical — one `{ file, status: "deleted" }` bucket entry each — so the retraction fact
   * has to be read from where it is recorded rather than inferred from the bucket.
   *
   * ABSENT on the file backend, and that is the truthful answer rather than an empty set: a
   * file-backed project has no `wiki.source_documents` row and no retraction route, so it has
   * no retracted identities at all and nothing it can retract. A run that cannot name one must
   * not delete, which is why this is a capability and not a boolean defaulting to removal.
   */
  retractedSources?: RetractedSourceReader;
  /**
   * Retire the ROWS a retracted source owns that are not pages: its block index and the
   * tombstone that keeps their occurrence numbers.
   *
   * Resolved beside the remover, the ledger and the batch transaction because it belongs to
   * the same act: a removal that takes the page rows and leaves the block rows is S3's hole,
   * and one that takes neither is a retraction that did nothing. The batch's own transaction
   * is what it runs in -- see {@link SourceRetractionCleanup} for why that placement, and not
   * the implementation, is the contract.
   *
   * ABSENT on the file backend, which has no block index and no retraction route.
   */
  sourceCleanup?: SourceRetractionCleanup;
  /**
   * Append the run's wiki TOPOLOGY facts, beside the page write that makes them true.
   *
   * Resolved HERE, beside the sink and the transaction, because it is the same decision: a fact
   * about a page must commit or roll back with that page, so a run that writes rows for pages and
   * keeps no topology anywhere would leave the log describing a wiki nobody wrote. The resolver
   * receives it as a structural function type and never learns what a database is.
   *
   * ABSENT for the `file` mode, and that absence is the mechanism rather than a gap: a project
   * with no Stack has no log, and a run that resolves no port emits nothing (S7 keeps its bytes
   * byte-identical).
   */
  topologyEmission?: PageTopologyEmitter;
  /** Enumerate concept pages for link RESOLUTION (a different shape than `scan`). */
  resolver?: ResolverPageSource;
  /**
   * Run a page batch as ONE all-or-nothing transaction.
   *
   * Resolved HERE, beside the sink and the remover, because it belongs to the same
   * decision: a batch that writes rows and a batch that commits them one by one are
   * the same kind of mixed answer as reading rows while writing files. A caller that
   * takes the sink without this gets a per-page commit, which is the defect it is
   * here to close.
   */
  transaction?: PageBatchTransaction;
  /**
   * Store the run's durable CURATED LINKS in rows instead of `.llmwiki/`.
   *
   * Resolved here, beside the page seams, because it is the same decision: a curated
   * link is a promise about a page body, so a run that writes its pages to rows and its
   * records to a file on the compiling host keeps half of its promise on one machine.
   * With this in the same bundle, no run can be database-backed for pages and
   * file-backed for curated links, and there is no second notion of "is this a Stack".
   *
   * The OVERLAY is not here: re-anchoring a record onto a regenerated body is one shared
   * function (`curated-links-apply.ts`) and a backend variant of it would be the fork
   * D3 forbids.
   */
  curatedLinks?: CuratedLinkStorePort;
  /**
   * Store the run's CATEGORIES and their membership evidence in rows instead of
   * `wiki/categories/`.
   *
   * Resolved here, beside the page seams, because it is the same decision: a category
   * groups the pages of THIS Stack, and its membership records why each page was put in.
   * A run that writes its pages to rows and its taxonomy to a directory on the
   * compiling host leaves the Stack with a wiki nobody can browse by topic, and two
   * hosts serving one Stack would disagree about what its categories are.
   *
   * The stage itself is not here: reuse-by-canonical-key, the criterion test and the
   * evidence recorded per member are `src/categories/assign.ts` and run unchanged on
   * both backends, so no rule can fork per store.
   */
  categories?: CategoryStorePort;
}

/**
 * The identities a Stack has RETRACTED, as the removal pass asks for them.
 *
 * One read per compile rather than one per deleted identity: `listSourceDocumentStates`
 * answers for the whole Stack in one statement, and a per-identity query would be N round
 * trips to answer a question that is already a set.
 */
export interface RetractedSourceReader {
  /**
   * Every identity this Stack holds a retraction mark for.
   *
   * @returns A set of identities; empty when this Stack has retracted nothing.
   */
  list(): Promise<ReadonlySet<string>>;
}

/**
 * Resolve the page seams this run should use.
 *
 * @param db - The run's database handle.
 * @param env - Environment to read the Stack from; defaults to `process.env`.
 * @param authority - The Stack this run already resolved; omitted, the authority a
 *   synchronous read can settle is resolved from `env` by
 *   {@link resolveStackAuthorityWithoutLookup}, which refuses rather than answering
 *   `file` when a database is configured and nothing settled it.
 * @returns The seams, empty in the named `file` mode.
 * @throws {StackAuthorityError} when a database is configured and no Stack resolved.
 */
export function resolvePageSeams(
  db: PageStoreHandle,
  env: NodeJS.ProcessEnv = process.env,
  authority?: StackAuthority,
): PageSeams {
  const resolved = resolveStackAuthorityWithoutLookup(
    { authority, stackId: env[AKS_STACK_ID_ENV_VAR], env },
    "resolvePageSeams",
  );
  if (resolved.kind === "file") return {};
  return {
    content: createPageContentSource(db, resolved.stackId),
    scan: createPageScanSource(db, resolved.stackId),
    sink: createPageWriteSink(db as never, resolved.stackId),
    pageOwnershipGuard: createPageOwnershipGuard(db as never, resolved.stackId),
    remover: createPageRemoveSink(db as never, resolved.stackId),
    removalLedger: createRemovedPageSink(db as never, resolved.stackId),
    retractedSources: createRetractedSourceReader(db as never, resolved.stackId),
    sourceCleanup: createSourceRetractionCleanup(resolved.stackId),
    resolver: createResolverPageSource(db as never, resolved.stackId),
    topologyEmission: createPageTopologyEmitter(db as never, resolved.stackId),
    transaction: createPageBatchTransaction(db as never, resolved.stackId),
    curatedLinks: createRowCuratedLinkStore(db as never, resolved.stackId),
    categories: createRowCategoryStore(db as never, resolved.stackId),
  };
}

/**
 * Build the reader that names this Stack's retracted identities.
 *
 * Reuses {@link listSourceDocumentStates} — the read that already answers "which stored rows
 * does this Stack hold, and which of them is marked" — instead of adding a statement of its own,
 * so the set the compile deletes on cannot disagree with the set the status read reports.
 *
 * Only `retracted` entries become members: a `live` row is still a source, and an identity with
 * no row at all is not retracted — it is ABSENT, which is the other cause and must keep marking.
 *
 * Typed `PageStoreHandle` and narrowed at the call, like the sink and the ledger beside it: this
 * file must not name a pooled-handle type its DTS graph cannot resolve.
 *
 * @param db - The run's database handle.
 * @param stackId - The tenant to read the marks for.
 * @returns The reader the removal pass asks for the set.
 */
function createRetractedSourceReader(db: PageStoreHandle, stackId: string): RetractedSourceReader {
  return {
    list: async () => {
      const entries = await listSourceDocumentStates(db as never, stackId);
      return new Set(
        entries.filter((entry) => entry.state === "retracted").map((entry) => entry.identity),
      );
    },
  };
}

/**
 * Build the cleanup that retires a retracted source's rows that are not pages.
 *
 * IT RUNS ON THE BATCH'S TRANSACTION, taken from the ambient scope rather than passed in, for
 * the reason that scope exists: a page batch's sinks join it without every call site threading
 * a handle, and this cleanup is the same kind of participant. The scope is entered by
 * `createPageBatchTransaction` below, so a removal batch that is running at all has it set.
 *
 * TWO STORES, ONE HANDLE. The wiki's block index and tombstone go first
 * (`retractSourceBlocks`), then the graph rows this source alone supported
 * (`retireSourceGraphRows`, which is `forgetDocumentRows` on this same handle): a block entity
 * carries no document column, so neither the page delete nor any foreign key can reach it, and a
 * retirement that left it behind would keep serving a block whose source and page are gone
 * (`odd/tasks/fenced-block-kg-entities.md` S3). Both statements run on the ONE transaction above,
 * so an entity delete can never commit while the pages it died with are still pending.
 *
 * A call OUTSIDE a batch transaction THROWS instead of opening one. There is no correct answer
 * for that shape: opening a transaction here would commit the block deletion on its own while
 * the caller's page deletions were still to come, which is the split commit S3 forbids. Failing
 * loudly leaves nothing deleted, and the removal is retried by the next compile.
 *
 * No pooled handle is taken: a handle here would be exactly the thing that makes an inner
 * transaction possible, and the tenant comes from the scope's own binding.
 *
 * @param stackId - The tenant to clean.
 * @returns The cleanup the removal batch invokes.
 */
function createSourceRetractionCleanup(stackId: string): SourceRetractionCleanup {
  return async (sourceIdentity) => {
    const tx = activePageBatchTransaction();
    if (tx === undefined) {
      throw new Error(
        "source retraction cleanup ran outside a removal batch transaction — its rows would commit alone",
      );
    }
    await retractSourceBlocks(tx, stackId, sourceIdentity);
    await retireSourceGraphRows(tx, stackId, sourceIdentity);
  };
}

/**
 * Build the batch transaction a row-backed page write runs inside.
 *
 * Opens ONE transaction and binds the tenant in it, then runs the supplied work with
 * that transaction as the ambient one so every sink inside joins it. Mirrors
 * `withTenant`'s own `db.transaction` branch, which cannot be reused directly here:
 * the batch body decides which sinks to call, and they are not a single `work`
 * callback.
 *
 * @param db - The run's database handle.
 * @param stackId - The tenant to bind for the duration.
 * @returns A function that runs work as one unit.
 */
function createPageBatchTransaction(db: PageStoreHandle, stackId: string): PageBatchTransaction {
  // STRUCTURAL ON PURPOSE. Naming `llmwiki-kg`'s `Database` here drags the package
  // into the `compiler-cli` DTS graph, which does not resolve it — the same rule that
  // keeps every other seam in this file expressed as `PageStoreHandle` (an `unknown`
  // the caller narrows). The batch only needs "something that can open a transaction
  // and execute a statement", which is all this declares.
  const handle = db as TransactionCapableHandle;
  return async (work) =>
    await handle.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
      return await withPageBatchTransaction(tx as never, work);
    });
}

/** The narrow slice of a pooled handle a page batch needs, without naming the package. */
interface TransactionCapableHandle {
  transaction<T>(fn: (tx: TransactionCapableTx) => Promise<T>): Promise<T>;
}

/** The narrow slice of an open transaction a page batch needs. */
interface TransactionCapableTx {
  execute(statement: unknown): Promise<unknown>;
}

/**
 * Run `fn` with EVERY page seam resolved together, or all-undefined for files.
 *
 * The individual `with*` helpers exist for callers that need one capability. The
 * link-repair and link-resolve paths need all four at once, and taking them from
 * separate handles would open the database four times for one operation. More
 * importantly, a caller that takes SOME of them writes rows and reads files: the
 * repair pass would rewrite a page through the sink while listing pages from a
 * directory a Stack never populates. One handle, one consistent view.
 *
 * @param env - Environment to read the Stack from.
 * @param fn - Receives the seams; all undefined on a file-backed project.
 * @param authority - The Stack this run already resolved; omitted, this call resolves
 *   one from `env` -- once, and every seam inside is built from that one answer.
 * @returns Whatever `fn` returns.
 */
export async function withPageSeams<T>(
  env: NodeJS.ProcessEnv,
  fn: (seams: PageSeams) => Promise<T>,
  authority?: StackAuthority,
): Promise<T> {
  return await withResolvedBackend(env, authority, {
    file: async () => await fn({}),
    stack: async (db, stack) => await fn(resolvePageSeams(db as never, env, stack)),
  });
}

/**
 * Run `fn` with the CATEGORY store this project's storage answers.
 *
 * ## Why a read-only command asks HERE instead of choosing a backend itself
 *
 * The compile path and every Stack-aware read resolve their backend in ONE place,
 * {@link resolvePageSeams}, from ONE variable (`AKS_STACK_ID`). A command that picked
 * its own would be a second opinion about what "database-backed" means, and the two
 * would disagree the moment one of them changed -- which is exactly how the category
 * read verbs ended up answering from `wiki/categories/*.md` while the compile that
 * produced the taxonomy wrote `wiki.categories` rows.
 *
 * The PATTERN is the one `graph-health` uses (`buildViewerSnapshot`): a wrapper that
 * resolves the seams internally and hands the caller the capability, so the command
 * never imports a row store, never reads the environment and never opens a database.
 *
 * ## Why files are the default and rows are not a fallback
 *
 * A project with no database keeps its categories in `wiki/categories/<categoryId>.md`,
 * so the authority's named `file` mode is the correct answer there, not a degradation.
 * The two cases are decided ONCE, by {@link resolveStackAuthority}, and this function
 * branches on which kind it answered.
 *
 * The dangerous case is the third one: a Stack IS addressed and its database cannot be
 * reached. There the file port is NOT substituted, because a checkout can hold leftover
 * category files (or none), and answering from them would report a taxonomy the Stack
 * does not have while looking exactly like a successful read. The query error therefore
 * propagates to the caller, which is the only layer that can report it.
 *
 * @param root - Project root, used only by the file backend.
 * @param env - Environment to read the Stack from.
 * @param fn - Receives the port; only its read operations are meaningful to a reader.
 * @param authority - The Stack this run already resolved; omitted, this call resolves
 *   one from `env` and hands it to {@link withPageSeams} instead of resolving twice.
 * @returns Whatever `fn` returns.
 */
export async function withCategoryStore<T>(
  root: string,
  env: NodeJS.ProcessEnv,
  fn: (store: CategoryStorePort) => Promise<T>,
  authority?: StackAuthority,
): Promise<T> {
  const resolved = await authorityFor(env, authority);
  if (resolved.kind === "file") return await fn(createFileCategoryStore(root));
  return await withPageSeams(
    env,
    async (seams) => await fn(rowBackedCategoryStore(seams)),
    resolved,
  );
}

/**
 * The category port a STACK-mode run resolved, or a named refusal.
 *
 * `PageSeams` keeps every field optional because the `file` mode has none of them, and
 * narrowing the interface per mode would change a shape thirty callers read. In the
 * `stack` mode {@link resolvePageSeams} always sets this one, so its absence there is a
 * defect in the factory -- and answering it with the file port is the exact degradation
 * this file no longer does.
 *
 * @param seams - The seams a Stack-mode run resolved.
 * @returns The row-backed category store.
 * @throws {StackAuthorityError} when the factory produced none for a run that has a Stack.
 */
function rowBackedCategoryStore(seams: PageSeams): CategoryStorePort {
  const store = seams.categories;
  if (store === undefined) {
    throw new StackAuthorityError(
      "this run has a Stack, but resolvePageSeams resolved no category store for it",
    );
  }
  return store;
}

/**
 * Classify this environment's compile state, from rows when a Stack is configured.
 *
 * ONE function so the seven read-only callers do not each repeat the
 * stack-check / open-handle / close-handle dance. Lives here rather than in
 * `wiki-state-source.ts` because that module is reachable from the compile path,
 * which must not pull the dimensions database into its graph -- the same rule that
 * governs every other seam in this file.
 *
 * @param root - Project root, used only by the file backend.
 * @param env - Environment to read the Stack from; defaults to `process.env`.
 * @param authority - The Stack this run already resolved; omitted, this call resolves
 *   one from `env`.
 * @returns The status plus the carried state.
 */
export async function readStateClassifiedFor(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
  authority?: StackAuthority,
): Promise<{ status: StateStatus; state: WikiState }> {
  const resolved = await authorityFor(env, authority);
  if (resolved.kind === "file") return readStateClassified(root);
  const dimensionsDb = createDimensionsDatabase(env);
  try {
    return await readStateClassifiedFromRows(dimensionsDb.db, resolved.stackId);
  } finally {
    await dimensionsDb.close();
  }
}

/**
 * Read this Stack's REMOVED-PAGES ledger, when there is a Stack to read it from.
 *
 * The read half of the removal record, and the reason it lives here rather than in
 * `status/collect.ts`: the status read must not learn how to open a database, exactly
 * as it must not learn how to read pages. Every backend decision in this codebase is
 * settled in one place, and a second opinion about "is this a Stack" is how two
 * answers to one question start disagreeing.
 *
 * `undefined` means "this project keeps no ledger", which is the truthful answer for
 * the file backend: a page removed there is unlinked and nothing durable records it,
 * because the file backend has no database to record it in. Returning `[]` instead
 * would spell the different and false claim "this Stack has removed no page".
 *
 * @param env - Environment to read the Stack from; defaults to `process.env`.
 * @param authority - The Stack this run already resolved; omitted, this call resolves
 *   one from `env`.
 * @returns The recorded removals, or `undefined` when there is no ledger to read.
 */
export async function readRemovedPagesFor(
  env: NodeJS.ProcessEnv = process.env,
  authority?: StackAuthority,
): Promise<RemovedPageEntry[] | undefined> {
  const resolved = await authorityFor(env, authority);
  if (resolved.kind === "file") return undefined;
  const dimensionsDb = createDimensionsDatabase(env);
  try {
    return await listRemovedPages(dimensionsDb.db, resolved.stackId);
  } finally {
    await dimensionsDb.close();
  }
}

/**
 * Persist this environment's compile state, to rows when a Stack is configured.
 *
 * The write half of {@link readStateClassifiedFor}, and it exists for the same
 * reason: a caller that LOADS rows and SAVES a file duplicates the state on the
 * next read — the file it wrote is never the one anything loads. `sources/removal`
 * is exactly such a caller, which is why the pair lives together.
 *
 * @param root - Project root, used only by the file backend.
 * @param state - The state to persist.
 * @param env - Environment to read the Stack from; defaults to `process.env`.
 * @param authority - The Stack this run already resolved; omitted, this call resolves
 *   one from `env`.
 */
export async function writeStateFor(
  root: string,
  state: WikiState,
  env: NodeJS.ProcessEnv = process.env,
  authority?: StackAuthority,
): Promise<void> {
  const resolved = await authorityFor(env, authority);
  if (resolved.kind === "file") {
    await writeState(root, state);
    return;
  }
  const dimensionsDb = createDimensionsDatabase(env);
  try {
    await writeWikiStateToRows(dimensionsDb.db, resolved.stackId, state);
  } finally {
    await dimensionsDb.close();
  }
}
