/**
 * Orphan management for deleted source files.
 *
 * TWO CAUSES, TWO ACTIONS, and the split is by CAUSE — never by backend, never by a flag.
 *
 *  1. The source's last owner is a RETRACTED identity ({@link removeRetractedSourcePages}).
 *     A retraction is a recorded human act against one identity, so its pages are REMOVED —
 *     row and artifact — and the removal is written to the ledger in the same transaction.
 *  2. The source vanished any other way ({@link markOrphaned}). `rm`, `mv`, a selection
 *     change and a deleted row all arrive in the compiler's deleted bucket looking exactly
 *     like a retraction, and none of them is one. Those pages are MARKED (`orphaned: true`),
 *     as they always were: the mark keeps the bytes, so a mistake stays reversible, which
 *     the deletion would not be.
 *
 * Both causes share the population rule: only pages the vanished source EXCLUSIVELY owned are
 * visited ({@link findSharedConcepts}). A page another live source still claims is deferred so
 * the compiler can rebuild it from its surviving owners in the same run.
 *
 * After compilation, reconciliation candidates and extraction-frozen slugs are checked against
 * the updated state. Any that lost ALL owners are MARKED regardless of cause: that is a different
 * population with a different reason, and it keeps its bytes.
 */

import path from "path";
import { unlink } from "node:fs/promises";
import { parseFrontmatter } from "../utils/markdown.js";
import { confineUnderRoot } from "../utils/path-confine.js";
import {
  readConfinedWikiPage,
  warnDroppedWikiReadIfPresent,
} from "./confined-wiki-read.js";
import { findSharedConcepts } from "./deps.js";
import * as output from "../utils/output.js";
import { CONCEPTS_DIR } from "../utils/constants.js";
import { isSafeFilenameComponent } from "../profile/identity.js";
import { applyCompilePageWritesLocked, type CompilePageWrite } from "./compile-write.js";
import type { CompileStateDraft } from "./compile-state-draft.js";
import type { PageContentSource } from "../dimensions/wiki/page-scan-source.js";
import { COMPILE_ORIGIN } from "../trust/checks.js";
import { applyApprovedMutationsLocked } from "../trust/executor.js";
import type { PagePlannedMutation } from "../trust/planner.js";
import {
  pageStoreOptions,
  type PageBatchTransaction,
  type PageRemovalLedger,
  type PageRemover,
  type PageSink,
  type PageTopologyEmitter,
  type SourceRetractionCleanup,
} from "../trust/page-apply.js";

/**
 * The reason recorded for every removal this pass performs.
 *
 * One value, shared by the log line, the ledger row and the caller that reports it, so the
 * three cannot describe the same removal in three different ways.
 */
const SOURCE_DELETED = "source deleted";

/**
 * MARK the wiki pages a VANISHED source exclusively owned — the cause that is not a retraction.
 *
 * This is the base behaviour, kept for every way a source can disappear that is NOT a recorded
 * retraction: `rm`, `mv`, a selection change, a deleted row. The page keeps its bytes and gains
 * `orphaned: true`, so a source that comes back (a re-select, a restore, a corrected exclude
 * rule) is recoverable by a human rather than by a database restore.
 *
 * WHY IT MAY NOT REMOVE. The deleted bucket this pass is handed cannot tell these causes apart
 * (`hasher.ts`: every one of them produces `{ file, status: "deleted" }`), so the removal is
 * reserved for the identity the retraction mark names — see
 * {@link removeRetractedSourcePages}. A boolean here would default one of the two causes to
 * destruction, which is exactly what the retraction ruling forbids.
 *
 * @param root - Project root directory (needed for the confined file write; stays first).
 * @param sourceFile - Source key that disappeared from the corpus.
 * @param draft - In-memory CompileStateDraft the function reads/mutates instead of disk state.
 * @param source - Row-backed page reader, or undefined to read `wiki/concepts`.
 * @param sink - Row writer, or undefined to keep writing files.
 * @param remover - Row remover, or undefined to keep unlinking files.
 * @param transaction - Runs the whole mark as one unit, for the row backend.
 * @returns The slugs this call actually MARKED, in the order it marked them. A slug that was
 *   shared (deferred to reconciliation), absent, unsafe, or already orphaned is not in the list:
 *   this is the run's own record of pages it changed, not of pages it considered.
 */
export async function markOrphaned(
  root: string,
  sourceFile: string,
  draft: CompileStateDraft,
  source?: PageContentSource,
  sink?: PageSink,
  remover?: PageRemover,
  transaction?: PageBatchTransaction,
): Promise<readonly string[]> {
  const state = draft.read();
  const sourceEntry = state.sources[sourceFile];
  if (!sourceEntry) return [];

  const sharedSlugs = findSharedConcepts(sourceFile, state);
  const writes: CompilePageWrite[] = [];
  for (const slug of exclusivelyOwnedSlugs(sourceEntry.concepts, sharedSlugs)) {
    const write = await orphanPage(root, slug, SOURCE_DELETED, source);
    if (write) writes.push(write);
  }
  await applyCompilePageWritesLocked(root, writes, pageStoreOptions(sink, remover, transaction));

  draft.removeSource(sourceFile);
  // The SLUGS, not the writes: a caller reporting what the run did needs the page names a
  // reader can recognise, and the batch entry's other members are inert to it.
  return writes.map((write) => write.slug);
}

/**
 * REMOVE the wiki pages a RETRACTED source exclusively owned, and record each removal.
 *
 * The one cause that destroys a page. It is a separate function rather than a branch inside
 * {@link markOrphaned} because the two actions are not variants of one another: one keeps bytes
 * for a human to inspect, the other takes them away and leaves a ledger row. A shared entry point
 * with a mode flag is how a caller ends up passing the flag that destroys data by default.
 *
 * The population rule is the same one (`findSharedConcepts`, untouched): losing the LAST owner is
 * the condition, and a page another live source still claims is deferred to the reconciliation
 * generation pass, which rebuilds it from its surviving owners.
 *
 * @param root - Project root directory (needed for the confined file write; stays first).
 * @param retractedIdentity - The RETRACTED source identity: the state key, which on a Stack-backed
 *   run is the document's `source_identity`. Recorded with every removal of this batch.
 * @param draft - In-memory CompileStateDraft the function reads/mutates instead of disk state.
 * @param source - Row-backed page reader, or undefined to read `wiki/concepts`.
 * @param sink - Row writer, or undefined to keep writing files.
 * @param remover - Row remover, or undefined to unlink files.
 * @param transaction - Runs the whole removal as one unit, for the row backend.
 * @param ledger - Records each removal, or undefined when this project keeps no ledger.
 * @param sourceCleanup - Retires the ROWS a retracted source owns that are not pages (its block
 *   index and its tombstone), or undefined when this project has no block index.
 * @returns The slugs this call actually REMOVED, in the order it removed them. A slug that was
 *   shared, absent, or unsafe is not in the list.
 */
export async function removeRetractedSourcePages(
  root: string,
  retractedIdentity: string,
  draft: CompileStateDraft,
  source?: PageContentSource,
  sink?: PageSink,
  remover?: PageRemover,
  transaction?: PageBatchTransaction,
  ledger?: PageRemovalLedger,
  sourceCleanup?: SourceRetractionCleanup,
): Promise<readonly string[]> {
  const state = draft.read();
  const sourceEntry = state.sources[retractedIdentity];
  if (!sourceEntry) return [];

  const sharedSlugs = findSharedConcepts(retractedIdentity, state);
  // Compute the removal for each exclusively-owned slug, then apply the non-null results as ONE
  // batch under compile's held lock -- the same batching the marking pass uses, with the row
  // delete in place of the frontmatter write.
  const removals: PageRemoval[] = [];
  for (const slug of exclusivelyOwnedSlugs(sourceEntry.concepts, sharedSlugs)) {
    const removal = await removalForOrphan(root, slug, SOURCE_DELETED, source);
    if (removal) removals.push(removal);
  }
  const removed = await applyRemovalsLocked(root, removals, {
    sourceIdentity: retractedIdentity, sink, remover, transaction, ledger, sourceCleanup,
  });

  draft.removeSource(retractedIdentity);
  return removed;
}

/**
 * The slugs a vanished source is the ONLY owner of, in its recorded order.
 *
 * ONE home for the population rule this file's two causes share, so neither can drift into a
 * different reading of "exclusively owned". A shared concept is announced and skipped; the
 * decision itself is `findSharedConcepts` and is not re-derived here.
 *
 * @param concepts - The concept slugs the vanished source recorded.
 * @param sharedSlugs - Slugs another live source also claims, from `findSharedConcepts`.
 * @returns The slugs whose last owner is this source.
 */
function exclusivelyOwnedSlugs(
  concepts: readonly string[],
  sharedSlugs: ReadonlySet<string>,
): string[] {
  const exclusive: string[] = [];
  for (const slug of concepts) {
    if (sharedSlugs.has(slug)) {
      output.status("i", output.dim(`Kept: ${slug}.md (shared with other sources)`));
      continue;
    }
    exclusive.push(slug);
  }
  return exclusive;
}

/**
 * One page this pass will remove: its slug, and the bytes it expects to find.
 *
 * The body travels because a page removal is a mutation like any other and the executor
 * re-derives its target from this structure; carrying the bytes the removal was decided ON
 * keeps the decision and the action describing the same page.
 */
interface PageRemoval {
  /** Concept slug to remove. */
  readonly slug: string;
  /** The page's current markdown, as read before the removal. */
  readonly body: string;
}

/**
 * The capabilities one removal batch needs, resolved once by the caller.
 *
 * One object rather than four more positional parameters: the sink, the remover, the
 * transaction and the ledger are one decision ("this run stores pages in rows"), and
 * passing them separately is how a caller ends up with a sink and no remover.
 */
interface RemovalOptions {
  /** The retracted source identity, recorded with every removal of this batch. */
  readonly sourceIdentity: string;
  /** Row writer, or undefined to keep writing files. */
  readonly sink?: PageSink;
  /** Row remover, or undefined to unlink files. */
  readonly remover?: PageRemover;
  /** Runs the whole batch as one unit, for the row backend. */
  readonly transaction?: PageBatchTransaction;
  /** Records each removal, or undefined when this project keeps no ledger. */
  readonly ledger?: PageRemovalLedger;
  /** Retires the source's non-page rows (its block index and tombstone), when it has one. */
  readonly sourceCleanup?: SourceRetractionCleanup;
}

/**
 * Read the page an orphan pass is about to remove, or `null` to SKIP it.
 *
 * TWO GUARDS, both preserved from the marking pass and for the same reasons:
 *  1. UNSAFE slug (`!isSafeFilenameComponent`) -- an out-of-tree slug must never
 *     path-join into a removal; the independent floor at this site.
 *  2. ABSENT/DROPPED page -- there is nothing to remove, and nothing to record. A
 *     retraction whose source compiled no page therefore leaves the ledger untouched
 *     instead of inventing a removal of a page that never existed.
 *
 * The third guard the marking pass had -- "already orphaned, so no-op" -- has no
 * counterpart here and must not grow one: a page whose last owner is deleted is removed
 * whether or not an earlier run marked it, because the mark is exactly the state this
 * change replaces.
 *
 * @param root - Project root directory.
 * @param slug - Concept slug to remove.
 * @param reason - Human-readable reason for the log message.
 * @param source - Row-backed page reader, or undefined to read `wiki/concepts`.
 * @returns The removal to apply, or `null` when either guard skips it.
 */
async function removalForOrphan(
  root: string,
  slug: string,
  reason: string,
  source?: PageContentSource,
): Promise<PageRemoval | null> {
  if (!isSafeFilenameComponent(slug)) return null;
  const content = await readPageForOrphan(root, slug, source);
  if (content === null) return null;
  output.status("⚠", output.warn(`Removed: ${slug}.md (${reason})`));
  return { slug, body: content };
}

/**
 * Apply a set of page REMOVALS as ONE batch, under the caller's already-held lock.
 *
 * ROUTED THROUGH THE EXISTING REMOVAL PRIMITIVE, not a new one: the batch is a set of
 * `delete` page mutations, so it inherits path confinement, the identity floor, the
 * journal on the file backend and the transaction on the row backend from
 * `applyPageMutationLocked` -- the same code every other removal already uses.
 *
 * THE RECORD IS WRITTEN BY THE REMOVER, and that placement is the whole point. The
 * remover is called INSIDE the batch's transaction, so the row delete and the ledger
 * insert commit together: there is no instant, visible to any other statement, in which
 * the page is gone and nothing says it was ever there. Writing the record afterwards
 * would leave exactly that window, and a crash inside it would restore the defect this
 * change exists to fix.
 *
 * THE TRANSACTION IS OPENED HERE, ONCE, AND IT COVERS THE SOURCE CLEANUP TOO. Two
 * things a retraction destroys are not pages: the source's artifact (a file, unlinked
 * after the commit -- see {@link unlinkRemovedArtifacts} for why that order is the only
 * admissible one) and the rows it owns in the block index, which are rows and therefore
 * belong INSIDE this transaction. Opening the unit here rather than handing it to the
 * batch is what lets the block rows, the tombstone and the page deletions be one
 * commit: the batch's sinks join the ambient scope below, exactly as they join it when
 * the executor opens the unit itself. A retraction whose pages committed and whose
 * blocks came back is the hole S3 names, and it is one call away if these two are
 * allowed separate transactions.
 *
 * A SOURCE THAT OWNS NO EXCLUSIVE PAGE STILL GETS CLEANED: its block rows and their
 * tombstone are retired even when `removals` is empty, because a source compiles no page
 * and still states blocks.
 *
 * @param root - Absolute project root the removals stay confined to.
 * @param removals - The pages to remove; an empty set is a no-op unless a cleanup runs.
 * @param options - The batch's capabilities and the identity to record.
 * @returns The slugs the batch removed, in the order it was given them.
 */
async function applyRemovalsLocked(
  root: string,
  removals: readonly PageRemoval[],
  options: RemovalOptions,
): Promise<readonly string[]> {
  if (removals.length === 0 && options.sourceCleanup === undefined) return [];
  const retireSource = async (): Promise<void> => {
    await applyApprovedMutationsLocked(
      root,
      removals.map(toDeleteMutation),
      pageStoreOptions(
        options.sink,
        recordingRemover(options.remover, options.ledger, options.sourceIdentity),
      ),
    );
    // The rows that are not pages: the block index and the tombstone its deletion writes.
    await options.sourceCleanup?.(options.sourceIdentity);
  };
  if (options.transaction === undefined) await retireSource();
  else await options.transaction(retireSource);
  await unlinkRemovedArtifacts(root, removals.map((removal) => removal.slug), options.remover);
  return removals.map((removal) => removal.slug);
}

/**
 * A `delete` page mutation for one concept page.
 *
 * HAND-BUILT rather than planned, which is the shape `deletePageLocked` documents: a
 * delete writes no bytes, so the content floor (which validates the bytes a mutation
 * WRITES) has nothing to validate, and the executor re-asserts the identity and the path
 * confinement at the removing boundary anyway. The provenance is compile's own, so the
 * batch is attributed to the surface that asked for it.
 *
 * @param removal - The page to remove.
 * @returns The mutation the executor applies.
 */
function toDeleteMutation(removal: PageRemoval): PagePlannedMutation {
  return {
    kind: "page",
    operation: "delete",
    target: { directory: "concepts", slug: removal.slug },
    body: removal.body,
    provenance: { origin: COMPILE_ORIGIN, decision: "allow", reviewRouted: false },
  };
}

/**
 * The remover the batch actually gets: the row delete, then the record of it.
 *
 * ADJACENT STATEMENTS IN ONE TRANSACTION, in this order, because the two facts have to be
 * true together: the delete removes what the record describes, and the record describes
 * what the delete removed. The ledger write re-derives nothing -- the identity and the
 * reason come from the caller that decided the removal -- so the two can never disagree
 * about which page went or whose retraction took it.
 *
 * @param remover - The row remover, or undefined for the file backend.
 * @param ledger - The ledger writer, or undefined when this project keeps none.
 * @param sourceIdentity - The retracted identity recorded with each removal.
 * @returns The remover to hand the batch, or undefined to leave files to the journal path.
 */
function recordingRemover(
  remover: PageRemover | undefined,
  ledger: PageRemovalLedger | undefined,
  sourceIdentity: string,
): PageRemover | undefined {
  if (remover === undefined) return undefined;
  return async (request) => {
    await remover(request);
    if (ledger !== undefined) {
      await ledger({
        directory: request.directory,
        slug: request.slug,
        sourceIdentity,
        reason: SOURCE_DELETED,
      });
    }
  };
}

/**
 * Unlink the ARTIFACT of each page a row-backed batch removed.
 *
 * THE ROW COMES FIRST, THEN THE FILE, and that order is only admissible because the
 * intermediate state is unreachable from every named surface: a page is RESOLVED FROM ITS
 * ROW (`createPageContentSource`, `createPageListingSource`, the status scan and every
 * reader answer from `wiki.pages`), so an artifact whose row is already gone is a file
 * nothing lists, reads, searches or renders. The opposite order is the observable one --
 * a row without its file is a page that reads live and cannot be rendered -- which is why
 * the file does not go first.
 *
 * A row remover deletes the row and never touches the filesystem, so this half is the
 * caller's responsibility rather than the remover's. On the file backend the batch's own
 * journalled `deletePageLocked` already unlinked the page (and can still revert it), so
 * there is nothing left to do and `remover` is undefined here.
 *
 * A missing artifact is not an error: the goal state is "not present", and a Stack-backed
 * compile never writes one in the first place.
 *
 * @param root - Absolute project root the unlink stays confined to.
 * @param slugs - The slugs whose artifacts to remove.
 * @param remover - The row remover; undefined means the file path already handled it.
 */
async function unlinkRemovedArtifacts(
  root: string,
  slugs: readonly string[],
  remover: PageRemover | undefined,
): Promise<void> {
  if (remover === undefined) return;
  for (const slug of slugs) {
    const artifact = await confineUnderRoot(
      path.join(CONCEPTS_DIR, `${slug}.md`), root, { mustExist: false },
    );
    try {
      await unlink(artifact);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

/**
 * Check frozen slugs against the updated state after compilation.
 * If no source still claims a reconciliation candidate, orphan its page so it
 * doesn't linger as an untracked stale file.
 * @param root - Project root directory (needed for the confined file write; stays first).
 *   root stays first (needed for the confined file write); draft follows.
 * @param draft - In-memory CompileStateDraft the function reads to check current ownership
 *   instead of disk state, so un-flushed markers from this run are visible.
 * @param frozenSlugs - Reconciliation candidates and extraction-frozen slugs.
 */
export async function orphanUnownedFrozenPages(
  root: string,
  draft: CompileStateDraft,
  frozenSlugs: Set<string>,
  source?: PageContentSource,
  sink?: PageSink,
  remover?: PageRemover,
  transaction?: PageBatchTransaction,
): Promise<void> {
  // Read-after-write: reflects the compiled markers set earlier this run via
  // the same draft, so a slug re-claimed by a just-compiled source is NOT
  // orphaned. Reading disk here would miss those un-flushed markers.
  const currentState = draft.read();
  const ownedSlugs = new Set<string>();
  for (const entry of Object.values(currentState.sources)) {
    for (const slug of entry.concepts) ownedSlugs.add(slug);
  }

  // Apply the unowned frozen slugs as ONE journalled frozen-orphan batch.
  const writes: CompilePageWrite[] = [];
  for (const slug of frozenSlugs) {
    if (ownedSlugs.has(slug)) continue;
    const write = await orphanPage(root, slug, "no remaining sources", source);
    if (write) writes.push(write);
  }
  await applyCompilePageWritesLocked(root, writes, pageStoreOptions(sink, remover, transaction));
}

/**
 * Retire the pages of concept names that folded into another concept.
 *
 * Concept identity can decide that "Vector DB" and "Vector Database" are one
 * concept. The run then writes that one page under the canonical slug, and the
 * page the alias used to own has no producer left. Leaving it in place is exactly
 * the defect the merge exists to remove: two files describing one thing, with the
 * stale one still linked, embedded and counted.
 *
 * The convention is the same one deletion uses — MARK, never delete. An orphaned
 * page keeps its bytes for inspection and is dropped from the index and the
 * embedding refresh, so a wrong merge is reversible by a human rather than by a
 * restore from backup.
 *
 * THIS IS ALSO WHERE A MERGE IS STATED. The compile has already decided that the alias page's
 * identity was superseded (`supersededPageSlugs`), so the fact is emitted here, on the alias
 * node's stream, immediately before that page is stored: the emission rides the batch's own
 * transaction, so the fact and the orphaning commit or roll back together (T8). The repeat rule
 * is the WRITE gate and not a suppression — an already-orphaned page produces no write, so the
 * same merge is never re-stated, while a merge that genuinely happens again appends a new
 * version. No second merge decision is computed here: the map is the compile's own.
 *
 * @param root - Project root directory.
 * @param superseded - Alias slug → the slug that absorbed it.
 * @param source - Row-backed page reader, or undefined to read `wiki/concepts`.
 * @param sink - Row writer, or undefined to keep writing files.
 * @param remover - Row remover, or undefined to keep unlinking files.
 * @param transaction - Runs the whole batch as one unit, for the row backend.
 * @param topology - The topology port, or undefined when this run states no fact.
 */
export async function orphanSupersededAliasPages(
  root: string,
  superseded: ReadonlyMap<string, string>,
  source?: PageContentSource,
  sink?: PageSink,
  remover?: PageRemover,
  transaction?: PageBatchTransaction,
  topology?: PageTopologyEmitter,
): Promise<void> {
  const writes: CompilePageWrite[] = [];
  for (const [aliasSlug, canonicalSlug] of superseded) {
    const write = await orphanPage(root, aliasSlug, `merged into "${canonicalSlug}"`, source);
    if (write) writes.push(write);
  }
  const storing = mergingSink(sink, topology, superseded);
  await applyCompilePageWritesLocked(root, writes, pageStoreOptions(storing, remover, transaction));
}

/**
 * The sink this batch actually gets: the merge fact, then the page write it describes.
 *
 * WRAP THE SINK rather than emitting beside the batch loop, for the reason T7 wraps it in the
 * resolver: the sink is called INSIDE the batch transaction, so a fact appended here cannot
 * commit without its page — and the ordering inside (fact, then write) means a failed write rolls
 * the fact back instead of leaving the log describing an orphaning that did not happen.
 *
 * TWO WAYS THIS IS THE UNWRAPPED SINK, both deliberate: no sink means the file backend, which has
 * no log to write to, and no port means this run states nothing at all. A slug the compile's map
 * does not hold is not a merge, so nothing is invented for it.
 *
 * @param sink - The row writer, or undefined for the file backend.
 * @param topology - The topology port, or undefined when this run states no fact.
 * @param superseded - Alias slug → the slug that absorbed it, exactly as the compile decided.
 * @returns The sink to hand the batch, or the original one when nothing is emitted.
 */
function mergingSink(
  sink: PageSink | undefined,
  topology: PageTopologyEmitter | undefined,
  superseded: ReadonlyMap<string, string>,
): PageSink | undefined {
  if (sink === undefined || topology === undefined) return sink;
  return async (request) => {
    const canonicalSlug = superseded.get(request.slug);
    if (canonicalSlug !== undefined) {
      await topology.merge({ aliasSlug: request.slug, canonicalSlug });
    }
    await sink(request);
  };
}

/**
 * COMPUTE the orphan write for a single concept page, or return `null` to SKIP
 * it (no batch entry). The caller collects the non-null results and applies them
 * through {@link applyCompilePageWritesLocked}, so the write now flows through the
 * unified executor instead of an inline `atomicWrite`.
 *
 * The three SKIP guards are preserved — each returns `null` (never a partial
 * write, never a batch entry):
 *  1. UNSAFE slug (`!isSafeFilenameComponent`) — an out-of-tree slug must never
 *     path-join into a write; the independent floor at this site.
 *  2. ABSENT/DROPPED page (`!("content" in read)`) — a symlinked escape is NOT
 *     read and NOT re-emitted; an absent page is a silent no-op.
 *  3. ALREADY orphaned (`meta.orphaned === true`) — idempotent re-orphan no-op.
 *
 * @param root - Project root directory.
 * @param slug - Concept slug to orphan.
 * @param reason - Human-readable reason for the log message.
 * @param source - Row-backed page reader, or undefined to read `wiki/concepts`.
 * @returns The page write to apply, or `null` when any guard skips it.
 */
async function orphanPage(
  root: string,
  slug: string,
  reason: string,
  source?: PageContentSource,
): Promise<CompilePageWrite | null> {
  if (!isSafeFilenameComponent(slug)) return null;
  const content = await readPageForOrphan(root, slug, source);
  if (content === null) return null;

  const { meta } = parseFrontmatter(content);
  if (meta.orphaned === true) return null;

  const updated = content.replace("---\n", "---\norphaned: true\n");
  output.status("⚠", output.warn(`Orphaned: ${slug}.md (${reason})`));
  return { namespace: "concepts", slug, body: updated };
}

/**
 * Read the page an orphan pass is about to mark, from the configured backend.
 *
 * A row corpus has no path to drop, so the confinement result and its warning only
 * exist on the file branch. Both branches answer `null` for "nothing to orphan",
 * which is the same SKIP the three guards encode.
 *
 * @param root - Project root directory.
 * @param slug - Concept slug to orphan.
 * @param source - Row-backed page reader, or undefined to read `wiki/concepts`.
 * @returns The page's markdown, or null when it is absent, dropped, or unreadable.
 */
async function readPageForOrphan(
  root: string,
  slug: string,
  source: PageContentSource | undefined,
): Promise<string | null> {
  if (source !== undefined) return (await source.read("concepts", slug)) ?? null;
  const read = await readConfinedWikiPage(root, CONCEPTS_DIR, slug);
  if (!("content" in read)) {
    await warnDroppedWikiReadIfPresent(
      path.join(root, CONCEPTS_DIR, `${slug}.md`),
      path.join(CONCEPTS_DIR, `${slug}.md`),
      read.dropped,
    );
    return null;
  }
  return read.content;
}
