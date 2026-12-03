/**
 * Read-only project-state collector behind the `get_context_pack` MCP tool.
 *
 * Inspects a project root and reports counts, lint cache status,
 * and structural warnings without acquiring locks, mutating disk, or
 * running compile/lint. Designed to be cheap on small projects and to
 * stay cheap on large wikis by using directory mtimes as a stale-lint
 * proxy instead of stat-ing every page.
 *
 * Stale-lint detection is intentionally approximate per the spec:
 * directory-structure changes after the last lint run produce a
 * `lint-cache-stale` warning. Content-only edits may not trigger it on
 * every filesystem; exact lint freshness belongs to the `lint_wiki` tool.
 *
 * Candidate reads are race-tolerant: this collector delegates to
 * `countCandidates`, which skips malformed/partial candidate JSON instead of
 * failing the count.
 */

import { stat, readdir, readFile } from "fs/promises";
import path from "path";
import {
  SOURCES_DIR,
  CONCEPTS_DIR,
  LLMWIKI_DIR,
  LAST_LINT_FILE,
  INDEX_FILE,
} from "../utils/constants.js";
import { countCandidates } from "../compiler/candidates.js";
import { listSelectedSourceFiles } from "../sources/scan.js";
import { LINT_CACHE_TIMESTAMP_PATTERN } from "../linter/cache.js";
import type { LintCacheEntry } from "../linter/cache.js";
import { readStateClassifiedFor } from "../dimensions/wiki/page-source-seam.js";
import type { StateStatus } from "../utils/state.js";

/** Markdown extension treated as a wiki page for counting purposes. */
const MARKDOWN_EXT = ".md";

/** Warning codes the v1 collector may emit. Pinned by tests. */
type ProjectStateWarningCode =
  | "lint-cache-stale"
  | "lint-cache-unparseable"
  | "freshness-cache-stale"
  | "index-missing"
  | "sources-not-compiled"
  | "pending-candidates"
  | "project-unreadable"
  | "state-unreadable"
  | "state-too-new"
  | "stale-pages";

/** One structural warning surfaced alongside the primary state. */
export interface ProjectStateWarning {
  code: ProjectStateWarningCode;
  message: string;
}

/** Three-state lint-cache shape per the JSON contract. */
interface LintCacheStatus {
  /** True when a cache file exists on disk, even if it failed to parse. */
  present: boolean;
  /** Parsed cache entry; null when no file exists OR file failed to parse. */
  entry: LintCacheEntry | null;
}

/** Full project-state snapshot consumed by `recommendNextAction` and renderers. */
export interface ProjectState {
  root: string;
  hasSourcesDir: boolean;
  hasWikiDir: boolean;
  hasInternalDir: boolean;
  sourceCount: number;
  /**
   * Markdown FILES under `wiki/concepts` on disk — a file count, not a page population.
   *
   * It was named `conceptCount` and read as the wiki's page count, which it never measured: it
   * counts every `.md` entry in that directory, unconditionally and without consulting a row, so a
   * file that outlived its record is counted as a page. Both directions of that gap are real and
   * neither is this field's to fix:
   *
   * - A Stack-backed project keeps its pages in `wiki.pages` rows and writes no artifact at all, so
   *   this is ZERO there while pages exist. Everything derived from it — the `index-missing` and
   *   `sources-not-compiled` warnings, and the `wiki-ready` classification — is then answering about
   *   files rather than about the wiki. That product decision (a row-backed project-state read) is
   *   recorded as open in `odd/tasks/test-alignment.md`, not taken here.
   * - A leftover `.md` whose row is gone — the state a project migrated off the file backend is in —
   *   IS counted here, as if it were a page.
   *
   * After the retraction change this can no longer arise FROM a retraction on a file-backed project:
   * that backend has no retraction concept, never deletes a page, and marks instead, so the file and
   * the page cannot diverge there. What remains is the two cases above, which is what the name says.
   */
  conceptFiles: number;
  pendingCandidates: number;
  hasIndex: boolean;
  lint: LintCacheStatus;
  latestWikiMtimeMs: number | null;
  latestSourceMtimeMs: number | null;
  warnings: ProjectStateWarning[];
}

/**
 * Collect a full ProjectState snapshot for `root`. Never throws on
 * expected absent-file paths — those become `false`/`0`/`null` fields.
 * Returns a `project-unreadable` warning when the root itself cannot be
 * stat-ed; callers escalate that to the `broken-project` primary state.
 *
 * @param root - Absolute project root to inspect.
 * @param env - Environment naming the Stack this state is about; `process.env` when
 *   omitted, which keeps every CLI caller answering about the deployment it runs in.
 *   The compile-state read and the review-queue count are Stack-scoped, so a caller
 *   answering about a NAMED Stack must pass its own environment here.
 */
export async function collectProjectState(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProjectState> {
  const rootReadable = await isDirectory(root);
  if (!rootReadable) return brokenProjectState(root);
  const dirs = await collectDirPresence(root);
  const counts = await collectPageCounts(root, dirs, env);
  const lint = await collectLintCacheStatus(root);
  const mtimes = await collectMtimes(root, dirs);
  // Read-only; never writes a .bak file — safe for the cheap orientation command.
  const stateStatus = (await readStateClassifiedFor(root, env)).status;
  return assembleState({ root, dirs, counts, lint, mtimes, stateStatus });
}

/** State returned when `root` itself cannot be inspected. */
function brokenProjectState(root: string): ProjectState {
  return {
    root,
    hasSourcesDir: false,
    hasWikiDir: false,
    hasInternalDir: false,
    sourceCount: 0,
    conceptFiles: 0,
    pendingCandidates: 0,
    hasIndex: false,
    lint: { present: false, entry: null },
    latestWikiMtimeMs: null,
    latestSourceMtimeMs: null,
    warnings: [
      {
        code: "project-unreadable",
        message: `Project root is unreadable or could not be inspected: ${root}`,
      },
    ],
  };
}

/** Cheap presence probes for the three structural directories the recommender keys on. */
interface DirPresence {
  hasSourcesDir: boolean;
  hasWikiDir: boolean;
  hasInternalDir: boolean;
}

/** Raw page counts surfaced into ProjectState; computed in one pass to keep collectProjectState short. */
interface PageCounts {
  sourceCount: number;
  /** Markdown files under `wiki/concepts`, not pages — see {@link ProjectState.conceptFiles}. */
  conceptFiles: number;
  pendingCandidates: number;
  hasIndex: boolean;
}

/** Mtime proxies used for the cheap stale-lint approximation. */
interface MtimePair {
  latestWikiMtimeMs: number | null;
  latestSourceMtimeMs: number | null;
}

/** Probe the three structural directories without listing their contents. */
async function collectDirPresence(root: string): Promise<DirPresence> {
  const [hasSourcesDir, hasWikiDir, hasInternalDir] = await Promise.all([
    isDirectory(path.join(root, SOURCES_DIR)),
    isDirectory(path.join(root, "wiki")),
    isDirectory(path.join(root, LLMWIKI_DIR)),
  ]);
  return { hasSourcesDir, hasWikiDir, hasInternalDir };
}

/** Compute page counts plus the wiki/index.md presence flag. */
async function collectPageCounts(
  root: string,
  dirs: DirPresence,
  env: NodeJS.ProcessEnv,
): Promise<PageCounts> {
  const [sources, conceptFiles, pendingCandidates, hasIndex] = await Promise.all([
    listSelectedSourceFiles(root),
    dirs.hasWikiDir ? countMarkdownFiles(path.join(root, CONCEPTS_DIR)) : 0,
    dirs.hasInternalDir ? safeCountCandidates(root, env) : 0,
    dirs.hasWikiDir ? isFile(path.join(root, INDEX_FILE)) : false,
  ]);
  return { sourceCount: sources.length, conceptFiles, pendingCandidates, hasIndex };
}

/** Read directory mtimes only when the directories exist; absent dirs report null. */
async function collectMtimes(root: string, dirs: DirPresence): Promise<MtimePair> {
  const [latestWikiMtimeMs, latestSourceMtimeMs] = await Promise.all([
    dirs.hasWikiDir ? safeMtime(path.join(root, "wiki")) : Promise.resolve(null),
    dirs.hasSourcesDir ? safeMtime(path.join(root, SOURCES_DIR)) : Promise.resolve(null),
  ]);
  return { latestWikiMtimeMs, latestSourceMtimeMs };
}

/** Read and validate the lint cache, distinguishing missing from corrupt. */
async function collectLintCacheStatus(root: string): Promise<LintCacheStatus> {
  const cachePath = path.join(root, LAST_LINT_FILE);
  const exists = await isFile(cachePath);
  if (!exists) return { present: false, entry: null };
  const entry = await readLintCacheEntry(cachePath);
  return { present: true, entry };
}

/** Strict parse + validate, returning null for any unreadable/corrupt cache file. */
async function readLintCacheEntry(cachePath: string): Promise<LintCacheEntry | null> {
  let raw: string;
  try {
    raw = await readFile(cachePath, "utf-8");
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return validateCacheShape(parsed);
  } catch {
    return null;
  }
}

/**
 * Validate the lint cache JSON shape, carrying the optional `freshness` field
 * through when it is present and well-formed. Returns null for any missing or
 * corrupt field in the required subset ({@link LintCacheEntry}).
 */
function validateCacheShape(value: unknown): LintCacheEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  const { warnings, errors, at, freshness } = candidate;
  if (!isNonNegativeInteger(warnings)) return null;
  if (!isNonNegativeInteger(errors)) return null;
  if (typeof at !== "string" || !LINT_CACHE_TIMESTAMP_PATTERN.test(at)) return null;
  const entry: LintCacheEntry = { warnings, errors, at };
  // Intentionally lenient (diverges from cache.ts:isValidEntry): a malformed
  // `freshness` sub-field is silently dropped rather than rejecting the whole
  // entry, so `next` still surfaces valid lint counts. Do not "align" the two.
  if (isValidFreshnessShape(freshness)) entry.freshness = freshness;
  return entry;
}

/** True when `value` is a well-formed freshness sub-object. */
function isValidFreshnessShape(
  value: unknown,
): value is { stalePages: number; orphanedPages: number } {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return isNonNegativeInteger(c.stalePages) && isNonNegativeInteger(c.orphanedPages);
}

/** True for finite, non-negative integers. NaN and Infinity fail Number.isInteger. */
function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** Inputs to {@link assembleState}, grouped to keep the function's arity within limits. */
interface AssembleStateInput {
  root: string;
  dirs: DirPresence;
  counts: PageCounts;
  lint: LintCacheStatus;
  mtimes: MtimePair;
  stateStatus: StateStatus;
}

/** Combine the per-section reads into the final ProjectState + warning list. */
function assembleState(input: AssembleStateInput): ProjectState {
  const { root, dirs, counts, lint, mtimes, stateStatus } = input;
  const warnings = buildWarnings({ dirs, counts, lint, mtimes, stateStatus });
  return { root, ...dirs, ...counts, lint, ...mtimes, warnings };
}

/** Inputs for warning derivation; passed as a record to keep argument lists short. */
interface WarningInput {
  dirs: DirPresence;
  counts: PageCounts;
  lint: LintCacheStatus;
  mtimes: MtimePair;
  stateStatus: StateStatus;
}

/** Derive every structural warning from the already-collected state slices. */
function buildWarnings(input: WarningInput): ProjectStateWarning[] {
  const warnings: ProjectStateWarning[] = [];
  appendLintWarnings(warnings, input.lint, input.mtimes.latestWikiMtimeMs);
  appendStructuralWarnings(warnings, input.dirs, input.counts);
  appendFreshnessWarnings(warnings, input.lint, input.stateStatus, input.mtimes.latestSourceMtimeMs);
  return warnings;
}

/** Lint-cache warnings: unparseable file or stale-vs-wiki-mtime. */
function appendLintWarnings(
  warnings: ProjectStateWarning[],
  lint: LintCacheStatus,
  latestWikiMtimeMs: number | null,
): void {
  if (lint.present && lint.entry === null) {
    warnings.push({
      code: "lint-cache-unparseable",
      message: "Lint cache file exists but could not be parsed. Re-run the `lint_wiki` tool.",
    });
    return;
  }
  if (lint.entry && isLintCacheStale(lint.entry, latestWikiMtimeMs)) {
    warnings.push({
      code: "lint-cache-stale",
      message: "Lint cache is older than the wiki directory; pages were added or removed since the last lint.",
    });
  }
}

/** Structural warnings: missing index, pending candidates, uncompiled sources. */
function appendStructuralWarnings(
  warnings: ProjectStateWarning[],
  dirs: DirPresence,
  counts: PageCounts,
): void {
  // A FILE count, so the two warnings below speak about `wiki/concepts` artifacts and not about
  // `wiki.pages` rows. Naming it `hasPages` is what let a Stack-backed project be told no pages
  // existed while they sat in rows; the row-backed read this would need is an open decision
  // (`odd/tasks/test-alignment.md`), and this rename does not take it.
  const hasPageFiles = counts.conceptFiles > 0;
  if (hasPageFiles && !counts.hasIndex) {
    warnings.push({
      code: "index-missing",
      message: "wiki/index.md is missing even though pages exist.",
    });
  }
  if (counts.pendingCandidates > 0) {
    warnings.push({
      code: "pending-candidates",
      message: `${counts.pendingCandidates} generated candidate${counts.pendingCandidates === 1 ? "" : "s"} waiting for review.`,
    });
  }
  if (dirs.hasSourcesDir && counts.sourceCount > 0 && !hasPageFiles) {
    warnings.push({
      code: "sources-not-compiled",
      message: "Sources exist but no wiki pages were found. Call the MCP tool `compile_wiki`.",
    });
  }
}

/**
 * Freshness warnings: corrupt state.json (fail-loud, not silent), stale/orphaned
 * page counts from the lint cache, and a heuristic freshness-cache-stale warning
 * when sources/ changed after the last lint.
 *
 * Missing state stays quiet — it is normal before the first compile.
 * Only corrupt state warns because it silently zeros all findings.
 */
function appendFreshnessWarnings(
  warnings: ProjectStateWarning[],
  lint: LintCacheStatus,
  stateStatus: StateStatus,
  latestSourceMtimeMs: number | null,
): void {
  if (stateStatus === "corrupt") {
    warnings.push({
      code: "state-unreadable",
      message:
        ".llmwiki/state.json is corrupt — call the MCP tool `compile_wiki` to rebuild it (freshness figures shown are from the last lint and may be stale).",
    });
  }
  if (stateStatus === "too-new") {
    warnings.push({
      code: "state-too-new",
      message:
        ".llmwiki/state.json was written by a newer version of this product, which this build cannot read — run a newer build to read this project (freshness figures shown are from the last lint and may be stale).",
    });
  }
  const f = lint.entry?.freshness;
  if (f && (f.stalePages > 0 || f.orphanedPages > 0)) {
    warnings.push({
      code: "stale-pages",
      message: `${f.stalePages} stale, ${f.orphanedPages} orphaned page(s) as of the last lint — call the MCP tool \`compile_wiki\` to refresh.`,
    });
  }
  if (lint.entry && isFreshnessCacheStale(lint.entry, latestSourceMtimeMs)) {
    warnings.push({
      code: "freshness-cache-stale",
      message:
        "sources/ changed since the last lint — freshness counts may be out of date; run the `lint_wiki` tool to refresh.",
    });
  }
}

/**
 * Heuristic: the sources/ directory mtime is newer than the last lint run.
 * Catches added/removed source files; may NOT detect in-place content edits on
 * all filesystems (same limitation as the wiki-mtime lint-cache-stale check).
 */
function isFreshnessCacheStale(entry: LintCacheEntry, latestSourceMtimeMs: number | null): boolean {
  if (latestSourceMtimeMs === null) return false;
  const lintMs = Date.parse(entry.at);
  if (Number.isNaN(lintMs)) return false;
  return latestSourceMtimeMs > lintMs;
}

/** Cheap structural staleness: last-lint timestamp older than wiki dir mtime. */
function isLintCacheStale(entry: LintCacheEntry, latestWikiMtimeMs: number | null): boolean {
  if (latestWikiMtimeMs === null) return false;
  const lintMs = Date.parse(entry.at);
  if (Number.isNaN(lintMs)) return false;
  return latestWikiMtimeMs > lintMs;
}

/** True when `target` is a directory; false for missing paths or any other type. */
async function isDirectory(target: string): Promise<boolean> {
  try {
    const stats = await stat(target);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

/** True when `target` is a regular file; false for missing paths or directories. */
async function isFile(target: string): Promise<boolean> {
  try {
    const stats = await stat(target);
    return stats.isFile();
  } catch {
    return false;
  }
}

/** Directory mtime in ms epoch, or null when the directory cannot be stat-ed. */
async function safeMtime(target: string): Promise<number | null> {
  try {
    const stats = await stat(target);
    return stats.mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Count `.md` files in a directory; 0 for missing dirs or any other error.
 *
 * UNCONDITIONAL by design: it opens nothing, checks no record, and cannot tell a page artifact from
 * a stale file, which is why its result is published as `conceptFiles` rather than as a page count.
 */
async function countMarkdownFiles(dir: string): Promise<number> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    let count = 0;
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(MARKDOWN_EXT)) count += 1;
    }
    return count;
  } catch {
    return 0;
  }
}

/** Race-tolerant candidate count; defers to `countCandidates` and swallows IO errors. */
async function safeCountCandidates(root: string, env: NodeJS.ProcessEnv): Promise<number> {
  try {
    return await countCandidates(root, env);
  } catch {
    return 0;
  }
}
