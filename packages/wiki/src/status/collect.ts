/**
 * Read-only project-status collector shared by the MCP `wiki_status` tool and the in-process SDK.
 *
 * Derives stale/orphaned page classification from the freshness module so
 * agents get source-level accuracy rather than frontmatter-only orphans.
 * Uses `readStateClassified` throughout — never `readState` — so corrupt
 * state.json never produces a `.bak` side-effect.
 *
 * `pendingChanges` is derived directly from the freshness snapshot (which
 * already has per-source currentHash/recordedHash/exists) plus a cheap
 * selected-file listing — no second hash pass. `detectChanges` is NOT called.
 *
 * `sources` is that same listing's LENGTH — the selected `sources/` corpus, in every
 * case, with or without a Stack. It must equal `listSources().sources.length`, and
 * `listSources()` reads no rows at all: it enumerates the selected listing
 * (`sources/store.ts` → `listSelectedSourceFiles`). Counting the Stack's
 * `wiki.source_documents` rows instead reported sources a caller can neither list nor
 * read — an excluded one, or one whose projected file was deleted.
 */

import path from "path";
import { listSelectedSourceFiles } from "../sources/scan.js";
import { collectPageSummaries, scanWikiPages } from "../compiler/indexgen.js";
import {
  summarizeScanned,
  type PageScanSource,
} from "../dimensions/wiki/page-scan-source.js";
import { countCandidates } from "../compiler/candidates.js";
import { isPlainObject } from "../utils/state.js";
import { readStateClassifiedFor, readRemovedPagesFor } from "../dimensions/wiki/page-source-seam.js";
import type { RemovedPageEntry } from "../dimensions/wiki/removed-pages-store.js";
import type { StateStatus } from "../utils/state.js";
import { buildProjectFreshnessSnapshot, computeFreshness } from "../freshness/index.js";
import { CONCEPTS_DIR } from "../utils/constants.js";
import { journalHealthWarning } from "../trust/journal-health-warning.js";
import type { ReadSurfaceWarning } from "../trust/journal-health-warning.js";
import { pendingEmbeddingsWarning } from "../trust/pending-embeddings-warning.js";
import { quarantinedEmbeddingsWarning } from "../trust/quarantined-embeddings-warning.js";
import type { FreshnessSnapshot } from "../freshness/types.js";
import type { EntityProblemView } from "../profile/types.js";

/**
 * Maximum number of items returned in each agent-facing list (stalePages,
 * orphanedPages, pendingChanges). Bounds the MCP response size and agent
 * context consumption on large wikis. True totals are in the matching *Count fields.
 */
export const MAX_STATUS_LIST = 100;

/** Shape returned by `collectStatus` and surfaced by the `wiki_status` tool. */
export interface WikiStatus {
  pages: { concepts: number; total: number };
  /**
   * Sources this project has: always `listSources().sources.length`.
   *
   * Counted from the selected `sources/` listing — the one corpus both methods answer
   * for. The `sourceDocuments` seam deliberately does NOT feed it: those rows answer
   * what the Stack HOLDS, which includes a source whose projected file was deleted and
   * one the Stack's `sources.exclude` removes from the corpus, while a count naming a
   * source nobody can list or read is the disagreement this field must never report.
   * `listSources()` applies no default limit (`sources/store.ts:29`), so that listing
   * and this count are both unpaginated.
   */
  sources: number;
  lastCompiledAt: string | null;
  /**
   * Concept slugs whose source changed or partially disappeared since compile.
   * Capped at MAX_STATUS_LIST (sorted ascending); see staleCount for the true total.
   */
  stalePages: string[];
  /** True total of stale pages (may exceed stalePages.length when capped). */
  staleCount: number;
  /**
   * Concept slugs whose every owning source was deleted, or frontmatter-flagged orphaned.
   * Capped at MAX_STATUS_LIST (sorted ascending); see orphanedCount for the true total.
   */
  orphanedPages: string[];
  /** True total of orphaned pages (may exceed orphanedPages.length when capped). */
  orphanedCount: number;
  /**
   * Readability of .llmwiki/state.json — surfaced so corrupt OR too-new state
   * (written by a newer llmwiki) is never silently reported as healthy.
   */
  stateStatus: StateStatus;
  /** Number of compile candidates awaiting human review. */
  pendingCandidates: number;
  /**
   * Source files with changes since last compile (new/changed/deleted).
   * Capped at MAX_STATUS_LIST (sorted by file); see pendingChangesCount for the true total.
   */
  pendingChanges: Array<{ file: string; status: string }>;
  /** True total of pending changes (may exceed pendingChanges.length when capped). */
  pendingChangesCount: number;
  /**
   * Every source ROW this Stack holds, with whether it is `live` or `retracted`.
   *
   * ## What it answers that nothing else could
   *
   * Deleting a source RETRACTS it: the graph hard-deletes by cascade, while this dimension keeps its
   * row and marks it (`retracted_at`, cleared again when the same identity is ingested anew). That
   * mark is the only surviving evidence that a source was REMOVED rather than never received, and
   * this member is the read that publishes it. Three answers, no glyph sharing: an identity present
   * with `state: "live"` is ingested and current, one present with `state: "retracted"` was ingested
   * and has since been removed, and an identity ABSENT from the array was never ingested at all.
   *
   * ## Why this count and `sources` must never be combined
   *
   * `sources` counts FILES on disk (the selected `sources/` listing); `sourceDocuments` counts STORED
   * ROWS (`wiki.source_documents`). Their lengths need not agree, and they diverge EXACTLY where
   * this member matters: a source file removed whose row is retracted is one row and no file, and a
   * row whose projected file was never written is the mirror case. NO arithmetic may be performed
   * across the two populations — no difference, ratio, or "unaccounted" remainder. The two agree on
   * most fixtures, and that near-equality is what makes the rule necessary rather than obvious.
   *
   * ## Optional, and what its absence means
   *
   * ABSENT (key omitted) when the read cannot report the states at all — no Stack, or a listing seam
   * that does not implement `listStates`. It is never replaced by `[]`, which spells the different
   * and unverified claim "this Stack holds no rows": a status that cannot tell which rows exist must
   * say nothing rather than say "none". This follows `warnings` below, absent for a healthy project
   * so a clean envelope stays byte-identical, while a population that IS known and empty (like
   * `pendingChanges`) is reported as an empty array.
   *
   * Sorted ascending by `identity`, and the order is part of the payload: the comparison is by CODE
   * UNIT, never `localeCompare`, so two hosts cannot disagree about it. The rule is the one stated
   * for contradiction keys (`packages/foundation/src/contradiction-key.ts:30-32`, restated at
   * `docs/high-threat-resolutions.md:333`).
   */
  sourceDocuments?: ReadonlyArray<{ readonly identity: string; readonly state: "live" | "retracted" }>;
  /**
   * Pages REMOVED because their last owning source was retracted, newest identity first.
   *
   * ## The question only this member answers
   *
   * A page that vanished with its source and a page that was never compiled both leave
   * `wiki.pages`, `/api/pages`, `read_page` and `search_pages` saying nothing at all. This
   * member is the difference: an entry here means this slug WAS a page, and the identity
   * named beside it is the retraction that took it. `removedCount` is the true total, so a
   * health or status read reports the figure without guessing from a capped list.
   *
   * It is a LEDGER OF REMOVALS, not a claim of absence: a page compiled again afterwards
   * is live, and its entry still describes the removal that happened earlier. Nothing here
   * is deleted, because a removal is a fact.
   *
   * ## Optional, and what its absence means
   *
   * ABSENT (key omitted) when there is no ledger to read -- a project with no Stack keeps
   * its pages on disk and has nowhere durable to record a removal. It is never replaced by
   * `[]`, which would spell the different and false claim "nothing was ever removed here".
   * This is the contract `sourceDocuments` above already follows. Both members are present
   * or absent together with `removedCount`, which counts this same population.
   *
   * Capped at {@link MAX_STATUS_LIST}, sorted by slug ascending by CODE UNIT (never
   * `localeCompare`), for the reason stated at `sourceDocuments`.
   */
  removedPages?: ReadonlyArray<RemovedPageEntry>;
  /** True total of removed pages (may exceed removedPages.length when capped). */
  removedCount?: number;
  /**
   * Read-surface health warnings carried alongside the status payload. ABSENT
   * (key omitted) for a healthy project, so a clean status envelope is
   * byte-identical (parity-safe); present ONLY when the journal is `pending`
   * (`incomplete-compile`) or `unavailable` (`journal-unavailable`), or when an
   * embeddings refresh is pending, quarantined, or its retry marker is unreadable, so partial
   * post-crash / tampered state OR a skipped embeddings update is never reported as
   * silently healthy. Mirrors the journal-warning surfacing on viewer/export/context.
   */
  warnings?: ReadSurfaceWarning[];
}

/** Classify scanned concept pages into stale/orphaned arrays using the freshness snapshot. */
function classifyConceptPages(
  scanned: { slug: string; meta: Record<string, unknown> }[],
  snapshot: FreshnessSnapshot,
): { stalePages: string[]; orphanedPages: string[] } {
  const stalePages: string[] = [];
  const orphanedPages: string[] = [];
  for (const { slug, meta } of scanned) {
    const { freshnessStatus } = computeFreshness(
      { slug, pageDirectory: "concepts", frontmatter: meta },
      snapshot,
    );
    if (freshnessStatus === "stale") stalePages.push(slug);
    else if (freshnessStatus === "orphaned") orphanedPages.push(slug);
  }
  return { stalePages, orphanedPages };
}

/**
 * Derive the last compile time from state sources, or null if no sources.
 * Belt-and-suspenders: a non-plain-object `sources` (e.g. a too-new state with
 * no v1-shaped map) is coerced to `{}` so no caller can crash this read.
 */
function lastCompileTime(sources: Record<string, { compiledAt: string }>): string | null {
  const safe = isPlainObject(sources) ? sources : {};
  const times = Object.values(safe).map((s) => s.compiledAt);
  return times.length > 0 ? times.sort().slice(-1)[0] : null;
}

/**
 * Derive pending source changes (new/changed/deleted) from the freshness snapshot — no extra hashing.
 * The snapshot already contains recordedHash, currentHash, and exists for each tracked source,
 * The selected-file listing also detects retirement after a selection change,
 * even when the original source remains on disk with an unchanged hash.
 */
function pendingChangesFromSnapshot(
  snapshot: FreshnessSnapshot,
  sourceFilesOnDisk: string[],
): Array<{ file: string; status: string }> {
  const out: Array<{ file: string; status: string }> = [];
  const selected = new Set(sourceFilesOnDisk);
  for (const [file, s] of Object.entries(snapshot.sources)) {
    if (!s.exists || !selected.has(file)) out.push({ file, status: "deleted" });
    else if (s.currentHash !== s.recordedHash) out.push({ file, status: "changed" });
  }
  const recorded = new Set(Object.keys(snapshot.sources));
  for (const file of sourceFilesOnDisk) {
    if (!recorded.has(file)) out.push({ file, status: "new" });
  }
  return out;
}

/**
 * Sort a slug list ascending and cap it at MAX_STATUS_LIST.
 * Deterministic truncation ensures agents see the same subset on repeated calls.
 */
function capSlugs(slugs: string[]): string[] {
  return slugs.slice().sort().slice(0, MAX_STATUS_LIST);
}

/**
 * Compare two stored-source entries by `identity`, by CODE UNIT.
 *
 * Explicitly NOT `localeCompare`: that makes the order depend on the host's collation, and then two
 * machines computing the same payload would disagree about the arrangement of a list that is part
 * of the answer. The same rule and the same reason as contradiction keys
 * (`packages/foundation/src/contradiction-key.ts:30-32`); that module's comparator is private, so
 * this is the rule restated, not an import.
 *
 * @param left - One entry.
 * @param right - The other.
 * @returns A negative number, zero, or a positive number, as `Array.prototype.sort` expects.
 */
function byIdentityCodeUnits(
  left: { readonly identity: string },
  right: { readonly identity: string },
): number {
  if (left.identity < right.identity) return -1;
  return left.identity > right.identity ? 1 : 0;
}

/**
 * Sort removed-page entries by slug, by CODE UNIT.
 *
 * The same rule and reason as {@link byIdentityCodeUnits}: the arrangement is part of the
 * answer, so it may not depend on the host's collation.
 *
 * @param left - One entry.
 * @param right - The other.
 * @returns A negative number, zero, or a positive number, as `Array.prototype.sort` expects.
 */
function bySlugCodeUnits(left: RemovedPageEntry, right: RemovedPageEntry): number {
  if (left.slug < right.slug) return -1;
  return left.slug > right.slug ? 1 : 0;
}

/**
 * Sort a removed-page list by slug ascending and cap it at {@link MAX_STATUS_LIST}.
 *
 * Deterministic truncation, matching {@link capSlugs}: the same Stack answers the same
 * subset on repeated calls, and `removedCount` carries the true total.
 *
 * @param entries - The ledger's entries.
 * @returns The published subset.
 */
function capRemovedPages(entries: readonly RemovedPageEntry[]): RemovedPageEntry[] {
  return entries.slice().sort(bySlugCodeUnits).slice(0, MAX_STATUS_LIST);
}

/**
 * Read the Stack's stored-source states when the seam can report them, sorted by {@link byIdentityCodeUnits}.
 *
 * `undefined` means the seam could not answer, which keeps the payload's key OMITTED. The two
 * extremes are deliberately different: `undefined` is "nobody can tell me which rows exist", while
 * a reported empty array is the true statement that this Stack holds none.
 *
 * @param listing - The injected listing, or `undefined` for the on-disk backend.
 * @returns The sorted states, or `undefined` when they cannot be read.
 */
async function readSourceDocumentStates(
  listing: SourceDocumentListing | undefined,
): Promise<WikiStatus["sourceDocuments"]> {
  if (listing === undefined || listing.listStates === undefined) return undefined;
  const states = await listing.listStates();
  return states.slice().sort(byIdentityCodeUnits);
}

/**
 * Sort a pending-change list by file name ascending and cap at MAX_STATUS_LIST.
 * Deterministic truncation matches capSlugs behaviour for consistency.
 */
function capPendingChanges(
  changes: Array<{ file: string; status: string }>,
): Array<{ file: string; status: string }> {
  return changes.slice().sort((a, b) => a.file.localeCompare(b.file)).slice(0, MAX_STATUS_LIST);
}

/**
 * Options for {@link collectStatus}.
 *
 * `pageScan` is optional so every existing caller keeps the on-disk scan. Supplied,
 * the page counts and the stale/orphaned classification read rows instead, which is
 * what lets a Stack-backed project report status with no `wiki/` on disk.
 */
export interface CollectStatusOptions {
  /** Row-backed scan source; omit to read `wiki/` from disk. */
  pageScan?: PageScanSource;
  /**
   * Row-backed source corpus; omit to read `sources/` from disk.
   *
   * Separate from `pageScan` because sources and pages are different tables, and
   * omitting this is what made `wiki_status` report a Stack's pages from rows while
   * counting its PENDING CHANGES against the repository's own `sources/` directory.
   * The two numbers came from different worlds in one object: a stack with one page
   * reported `pages: 1, sources: 1` beside `pendingChanges: 23`, every one of those 23
   * being an unrelated file in the checkout. Adding the seam here is the same fix
   * `detectChanges` already had.
   *
   * This drives `pendingChanges` and the freshness snapshot only — NOT `WikiStatus.sources`,
   * which follows the selected `sources/` listing in every case so it can equal
   * `listSources().sources.length`.
   */
  sourceDocuments?: SourceDocumentListing;
  /**
   * Environment naming the Stack this status is about; `process.env` when omitted.
   *
   * The compile state is Stack-scoped: `readStateClassifiedFor` reads
   * `wiki.source_compile_state` for whichever Stack the environment names, and with
   * no environment it names whichever Stack the PROCESS is bound to. Omitting it here
   * was the leak that put one object together from two deployments — a named Stack's
   * page and source corpora beside ANOTHER Stack's `sources`, `lastCompiledAt` and
   * `pendingChanges`. Measured on a call naming a Stack with 0 pages while the ambient
   * deployment had compiled 2 sources: `pages: { total: 0 }` and `sources: 2` in the
   * same payload.
   *
   * Optional so every on-disk caller (the CLI among them) keeps resolving exactly as
   * it does today; the MCP tool path passes the per-request environment explicitly.
   */
  env?: NodeJS.ProcessEnv;
}

/** The Stack's own documents, as the status needs them. */
export interface SourceDocumentListing {
  /**
   * Source identities, their stored hashes, and their text.
   *
   * `content` is present because the row already carries it: `listSourceDocuments`
   * selects it for every document. Freshness compares hashes and ignores the text;
   * the citation rules need the text itself to count lines for claim-level spans,
   * and re-reading it per rule would be a second query for data already in hand.
   */
  list(): Promise<Array<{ sourceIdentity: string; contentHash: string; content?: string }>>;
  /**
   * Every stored source ROW, with its state; retracted rows INCLUDED.
   *
   * This is a different question over the same table than {@link list}, and it must stay a second
   * method: that listing is the compile's change detector, and an identity missing from it counts as
   * a deleted source — so a retracted row listed THERE would compile as live forever and the removal
   * would do nothing.
   *
   * OPTIONAL, and the optionality is the contract. An implementor that cannot answer it (an injected
   * listing of live documents, as the status tests drive) leaves `WikiStatus.sourceDocuments` ABSENT
   * rather than reporting `[]`, because "this Stack holds no rows" and "nobody can tell me which
   * rows it holds" are different answers and an empty array spells the first.
   */
  listStates?(): Promise<Array<{ identity: string; state: "live" | "retracted" }>>;
}

/** Build a read-only status snapshot used by the `wiki_status` MCP tool. */
export async function collectStatus(
  root: string,
  options: CollectStatusOptions = {},
): Promise<WikiStatus> {
  const classified = await readStateClassifiedFor(root, options.env);
  // The corpus comes from the Stack when one is configured, for the snapshot as well as
  // for the pending list: a snapshot that judges `exists` against `sources/` reported
  // every Stack source as deleted, because its keys are capability URLs and no such
  // file is ever on disk.
  const stackDocuments = options.sourceDocuments === undefined
    ? undefined
    : await options.sourceDocuments.list();
  // A SEPARATE read of the same table, because it answers a question the listing above must not:
  // which rows exist and which of them is marked. Sequential rather than concurrent with the
  // snapshot below, so one connection's work stays one call wide.
  const sourceDocuments = await readSourceDocumentStates(options.sourceDocuments);
  // The third read of the run's own record, and the only one that can tell a page removed with
  // its source from a page that never existed. `undefined` means this project keeps no ledger
  // (no Stack), which leaves the payload's keys OMITTED rather than answering `[]`.
  const removedPages = await readRemovedPagesFor(options.env);
  // Hand the listing over explicitly. Letting the helper resolve its own corpus would
  // make the snapshot and the pending list read two different sources: an injected
  // listing (how the status tests, and the MCP tool, drive this) reached the pending
  // list while the snapshot ignored it and judged a live owner `orphaned`.
  const snapshot = await buildProjectFreshnessSnapshot(
    root,
    classified,
    stackDocuments,
    options.env,
  );

  const scan = options.pageScan;
  // Rows are authoritative when a Stack is configured, exactly as in `detectChanges`.
  // The directory is consulted only when it is not, so a project that never opted into
  // the backend keeps reporting the same numbers it always did.
  const sourceFilesOnDisk = stackDocuments?.map((doc) => doc.sourceIdentity);
  // The corpus `listSources()` enumerates, started here so it overlaps the rest of the
  // batch. It is the SAME call that listing makes (`listSelectedSourceFiles`, which
  // owns recursion, the `.md` filter, symlink refusal and `sources.exclude`), so the
  // count below and the list cannot be computed by two different rule sets — the way
  // they drifted when one side counted rows. A project without a Stack reuses it as
  // `filesFromDisk`, so `sources/` is still walked once.
  const selectedSourceListing = listSelectedSourceFiles(root);
  const [conceptSummaries, scannedConcepts, pendingCandidates, filesFromDisk] = await Promise.all([
    // Summaries are DERIVED from the same scan the classification uses, so a row
    // listing cannot report a page count that disagrees with its own stale list.
    scan === undefined
      ? collectPageSummaries(path.join(root, CONCEPTS_DIR))
      : scan.scan("concepts").then(summarizeScanned),
    scan === undefined
      ? scanWikiPages(path.join(root, CONCEPTS_DIR))
      : scan.scan("concepts"),
    countCandidates(root, options.env),
    sourceFilesOnDisk === undefined
      ? selectedSourceListing
      : Promise.resolve(sourceFilesOnDisk),
  ]);
  // Unpaginated by construction: `listSources` uses the whole listing unless a caller
  // passes a limit, so this length is what an unpaginated `listSources()` returns.
  const listedSourceCount = (await selectedSourceListing).length;

  const { stalePages, orphanedPages } = classifyConceptPages(scannedConcepts, snapshot);
  // Surface read-surface health signals so an agent never reads a degraded status
  // as silently healthy: a pending/unavailable journal (unfinished or tampered
  // compile) AND a pending embeddings refresh (a compile that skipped/failed the
  // embeddings update). Each mapper returns null when healthy, so the combined
  // array is empty for a clean project and the field stays absent (parity-safe).
  const [journalWarning, pendingWarning, quarantineWarning] = await Promise.all([
    journalHealthWarning(root),
    pendingEmbeddingsWarning(root),
    quarantinedEmbeddingsWarning(root),
  ]);
  const warnings = [journalWarning, pendingWarning, quarantineWarning].filter(
    (w): w is ReadSurfaceWarning => w !== null,
  ).map(({ code, message }) => ({ code, message }));

  // Suppress pendingChanges when state is corrupt OR too-new: comparing against an
  // empty snapshot would classify every source file as "new", which is false precision
  // (and would make a too-new project look like an ordinary fresh checkout).
  // On missing state the snapshot is legitimately empty, so every on-disk source is "new" — correct.
  const stateUnusable = classified.status === "corrupt" || classified.status === "too-new";
  const pendingChanges = stateUnusable
    ? []
    : pendingChangesFromSnapshot(snapshot, filesFromDisk);

  // A too-new state carries the RAW parsed object, which need not be v1-shaped:
  // its `sources` may be absent. Fail closed by reading an empty map for any
  // unusable state, so the last-compile read cannot crash.
  const usableSources = stateUnusable ? {} : classified.state.sources;

  return {
    pages: { concepts: conceptSummaries.length, total: conceptSummaries.length },
    // The selected listing's length — never the compile state's keys, never the Stack's
    // rows. State keys only appear once a compile records them, so counting them reported
    // 0 beside a one-item `listSources()`; counting ROWS fixed that one case and broke the
    // three where rows and files differ (a hidden dot-file, a config-excluded source, a row
    // whose projected file was deleted). `listSources()` reads the selected `sources/`
    // listing and nothing else, so this counts the same listing it does.
    sources: listedSourceCount,
    lastCompiledAt: lastCompileTime(usableSources),
    stalePages: capSlugs(stalePages),
    staleCount: stalePages.length,
    orphanedPages: capSlugs(orphanedPages),
    orphanedCount: orphanedPages.length,
    stateStatus: classified.status,
    pendingCandidates,
    pendingChanges: capPendingChanges(pendingChanges),
    pendingChangesCount: pendingChanges.length,
    // Omitted, not empty, when the states could not be read: see the member's own contract.
    ...(sourceDocuments === undefined ? {} : { sourceDocuments }),
    // Same contract, same reason: a project with no ledger omits both keys instead of
    // claiming nothing was ever removed.
    ...(removedPages === undefined
      ? {}
      : { removedPages: capRemovedPages(removedPages), removedCount: removedPages.length }),
    ...(warnings.length ? { warnings } : {}),
  };
}
