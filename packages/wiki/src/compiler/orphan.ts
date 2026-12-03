/**
 * Orphan management for deleted source files.
 *
 * When a source is deleted, its exclusively-owned concept pages are marked
 * orphaned (orphaned: true in frontmatter). Shared concepts are deferred so
 * the compiler can rebuild them from their surviving owners in the same run.
 *
 * After compilation, reconciliation candidates and extraction-frozen slugs
 * are checked against the updated state. Any that lost ALL owners are orphaned
 * as a cleanup pass.
 */

import path from "path";
import { parseFrontmatter } from "../utils/markdown.js";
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
import {
  pageStoreOptions,
  type PageBatchTransaction,
  type PageRemover,
  type PageSink,
} from "../trust/page-apply.js";

/**
 * Mark wiki pages as orphaned when their source is deleted.
 * Only orphans concepts exclusively owned by the deleted source.
 * Shared concepts (contributed to by other live sources) are deferred to the
 * deletion-reconciliation generation pass.
 * @param root - Project root directory (needed for the confined file write; stays first).
 * @param sourceFile - Source file path being deleted.
 * @param draft - In-memory CompileStateDraft the function reads/mutates instead of disk state.
 *   root stays first (needed for the confined file write); draft follows.
 * @returns The slugs this call actually MARKED, in the order it marked them. A slug that was shared
 *   (deferred to reconciliation), absent, unsafe, or already orphaned is not in the list: this is
 *   the run's own record of pages it changed, not of pages it considered.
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

  // Compute the orphan write for each exclusively-owned slug (skipping shared
  // ones), then apply the non-null results as ONE journalled deletion-orphan
  // batch under compile's held lock — mirroring the generation reroute.
  const writes: CompilePageWrite[] = [];
  for (const slug of sourceEntry.concepts) {
    if (sharedSlugs.has(slug)) {
      output.status("i", output.dim(`Kept: ${slug}.md (shared with other sources)`));
      continue;
    }
    const write = await orphanPage(root, slug, "source deleted", source);
    if (write) writes.push(write);
  }
  await applyCompilePageWritesLocked(root, writes, pageStoreOptions(sink, remover, transaction));

  draft.removeSource(sourceFile);
  // The SLUGS, not the writes: a caller reporting what the run did needs the page names a reader
  // can recognise, and the batch entry's other members are inert to it.
  return writes.map((write) => write.slug);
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
 * @param root - Project root directory.
 * @param superseded - Alias slug → the slug that absorbed it.
 * @param source - Row-backed page reader, or undefined to read `wiki/concepts`.
 * @param sink - Row writer, or undefined to keep writing files.
 * @param remover - Row remover, or undefined to keep unlinking files.
 */
export async function orphanSupersededAliasPages(
  root: string,
  superseded: ReadonlyMap<string, string>,
  source?: PageContentSource,
  sink?: PageSink,
  remover?: PageRemover,
): Promise<void> {
  const writes: CompilePageWrite[] = [];
  for (const [aliasSlug, canonicalSlug] of superseded) {
    const write = await orphanPage(root, aliasSlug, `merged into "${canonicalSlug}"`, source);
    if (write) writes.push(write);
  }
  await applyCompilePageWritesLocked(root, writes, pageStoreOptions(sink, remover));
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
