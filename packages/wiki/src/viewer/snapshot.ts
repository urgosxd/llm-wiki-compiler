/**
 * Build the frozen-at-startup `ViewerSnapshot` consumed by every viewer
 * endpoint. Every count, page list, and index payload that the HTTP
 * layer needs is captured here exactly once — v1 deliberately does not
 * live-watch the filesystem, so post-startup mutations are intentionally
 * invisible to the running viewer until it restarts.
 *
 * The snapshot consolidates six data sources:
 *   - `collectViewerPages` for the decorated DEFAULT page list AND the
 *     concept/query counts (deriving counts from the already-confined
 *     page list means symlinked entries dropped by the collector
 *     cannot quietly inflate the counts via a second unconfined scan)
 *   - `collectTypedViewerInputs` for a non-default profile's typed entity
 *     pages, in all three shapes they are needed in (page records, graph
 *     nodes/edges, route allowlist); `undefined` for the default profile
 *   - `readStateClassified` (read-only, never writes a `.bak`) for the
 *     compiled-source count AND as the input to the freshness snapshot
 *   - `buildFreshnessSnapshot` for per-page freshness and the aggregate
 *     stale/orphaned counts (one state read + one hash pass over sources/)
 *   - `countCandidates` for the pending-reviews count
 *   - selected source discovery for the source-file count and read allowlist
 */

import { readFile, realpath } from "fs/promises";
import path from "path";
import { listSelectedSourceEntries } from "../sources/scan.js";
import { countCandidates } from "../compiler/candidates.js";
import { isPlainObject } from "../utils/state.js";
import { readStateClassifiedFor } from "../dimensions/wiki/page-source-seam.js";
import type { ClassifiedState } from "../utils/state.js";
import { collectViewerPages, resolveBareSlugList } from "./collect.js";
import { extractWikilinkSlugs } from "../wiki/collect.js";
import { isMalformedCitationEntry, splitCitationMarker } from "../utils/markdown.js";
import { buildGraphData, unavailableGraphData } from "./graph.js";
import { pageTimestamp } from "./page-fields.js";
import { buildProjectFreshnessSnapshot, computeFreshness } from "../freshness/index.js";
import { journalHealthWarning } from "../trust/journal-health-warning.js";
import { attachEntityContexts } from "./entity-context.js";
import type { FreshnessSnapshot } from "../freshness/types.js";
import { UNRESOLVED_CITATION_CODE } from "./types.js";
import type {
  DefaultViewerPage,
  GraphData,
  GraphTopologyEdge,
  ViewerCounts,
  ViewerIndex,
  ViewerPage,
  ViewerProject,
  ViewerRecentPage,
  ViewerSnapshot,
  ViewerWarning,
} from "./types.js";
import { withPageContentSeam } from "../dimensions/wiki/page-content-seam.js";
import { withResolvedBackend } from "../dimensions/wiki/page-backend-resolution.js";
import { readWikiTopologyRows } from "../dimensions/wiki/topology-rows.js";
import type { StackAuthority } from "../dimensions/stack-authority.js";

const RECENT_PAGES_LIMIT = 8;
const INDEX_HREF = "/#/index";

/**
 * What the boot knew about the Stack, beyond the authority it resolved.
 *
 * A parameter of its own rather than a third {@link StackAuthority} kind: the authority
 * answers "which backend", and this answers "was there one to ask at all". S14 of
 * `odd/tasks/stack-authority-per-request.md` is the reason it exists.
 */
export interface SnapshotOptions {
  /**
   * The boot resolved NO Stack (`hasNoResolvableStack`), so this snapshot holds an EMPTY
   * corpus instead of resolving a backend from the environment.
   *
   * Set by the launcher's boot on the one deployment shape S6 requires to listen: a database
   * configured and `public.stacks` empty, because `POST /stacks` is how the first Stack
   * arrives and a host that refuses to bind cannot receive it. Without this flag such a boot
   * cannot build a snapshot at all: every Stack-scoped read below resolves an authority from
   * `env` with no database handle in hand, which is the named refusal.
   *
   * What it must NEVER become is a file-backed snapshot. A configured database forbids
   * answering from the checkout (S3), so the corpus is empty and the counts are zero — no
   * `sources/` listing, no `.llmwiki/candidates`, no `state.json` — which also makes the
   * emptiness measurable from outside instead of inferred.
   *
   * That emptiness is a PROPERTY OF THIS READ MODEL, not of the deployment: the snapshot is
   * built once per process and served to every request, so it cannot describe a Stack created
   * after boot (S14). Requests that name their Stack resolve it per request on the surfaces
   * listed there; this snapshot is the part T14 must turn into a per-Stack read.
   */
  readonly stackUnresolved?: true;
}

/**
 * The snapshot a boot freezes when it has a database and no Stack yet.
 *
 * Every field is the empty value of its own type and NO read is performed — not the page
 * corpus, not the compile state, not the candidate directory, not the index file, not the
 * source listing. That is the whole contract: a host that resolved no Stack serves nothing
 * rather than serving the checkout it happens to be running in, which is what S3 forbids and
 * what would otherwise be invisible in a 200 response.
 *
 * `stateStatus` is `missing` because that is the honest classification of a state that was
 * never read: `StateStatus` describes the OUTCOME of a state read (`utils/state.ts:102`), and
 * no state was read here. It is deliberately NOT a fifth value — that union lives in files
 * outside this change and is carried in a published `/api/health` payload that clients switch
 * on, and the REASON behind the classification belongs to the boot (S14), not to the state.
 *
 * @param root - Absolute project root the snapshot is labelled with.
 * @returns A snapshot with no pages, no counts and no warnings.
 */
function unresolvedStackSnapshot(root: string): ViewerSnapshot {
  return {
    root,
    generatedAt: new Date().toISOString(),
    stateStatus: "missing",
    project: buildProject(root),
    counts: {
      concepts: 0,
      sourceFiles: 0,
      pendingReviews: 0,
      compiledSources: 0,
      stale: 0,
      orphaned: 0,
      // No pages at all, so this is the exact count rather than a placeholder.
      unowned: 0,
    },
    index: { available: false, href: INDEX_HREF, body: "", outgoingLinks: [] },
    recentPages: [],
    pages: [],
    sourceFilenames: [],
    // No Stack, so no topology projection: the unavailable graph, not an empty one.
    graph: unavailableGraphData(),
  };
}

/**
 * Build the immutable startup snapshot for a project root. Reads pages,
 * counts, source state, candidates, and the optional `wiki/index.md`
 * exactly once and returns a fully populated `ViewerSnapshot`. Callers
 * must NOT re-derive any of these from disk on a per-request path —
 * `readLintCache` in `src/viewer/health.ts` is the sole exception.
 * @param root - Project root to snapshot.
 * @param env - Environment naming the Stack this snapshot is about; `process.env`
 *   when omitted, so the viewer and every CLI caller keep resolving exactly as they
 *   do today. The page corpus, the compile state, the freshness snapshot and the
 *   review-queue count are all Stack-scoped: with no environment they describe the
 *   deployment the PROCESS serves, not a Stack a caller named.
 * @param authority - The Stack the caller already resolved; omitted, each Stack-scoped
 *   read below resolves one from `env`.
 *
 *   A caller that resolved an authority normally passes it, so the four reads that branch on a
 *   backend (pages, compile state, freshness corpus, review queue) branch on the same answer
 *   instead of each asking the environment again. The launcher's boot passes `undefined` on
 *   purpose since S6: it resolves no Stack, so the environment is the only thing that can
 *   speak for a deployment that names one, and `options.stackUnresolved` covers the deployment
 *   that names none.
 * @param options - What the boot knew about the Stack beyond the authority, if anything.
 * @returns The frozen startup snapshot.
 */
export async function buildViewerSnapshot(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
  authority?: StackAuthority,
  options?: SnapshotOptions,
): Promise<ViewerSnapshot> {
  // The boot resolved nothing, so there is nothing to read: answering from `env` here is the
  // named refusal, and answering from the checkout is the silent file fallback S3 deletes.
  if (options?.stackUnresolved === true) return unresolvedStackSnapshot(root);
  const [defaultPages, classified, pendingReviews, sourceFilenames, index, graphEdges] =
    await Promise.all([
      // Entered here, read here: `withPageContentSeam` owns the database handle and closes it
      // when this callback returns, so the seam must not outlive the call that made it.
      withPageContentSeam(env, (seam) => collectViewerPages(root, seam), { root, authority }),
      readStateClassifiedFor(root, env, authority),
      countCandidates(root, env, authority),
      listSelectedSourceEntries(root),
      readIndexFile(root),
      // The graph's edge set, read through the same one backend resolution as every read above:
      // `undefined` here IS the file mode, and a file-backed run has no projection to serve.
      readWikiGraphEdges(env, authority),
    ]);
  const freshnessSnapshot = await buildProjectFreshnessSnapshot(
    root, classified, undefined, env, authority,
  );
  const decorate = buildPageDecorator(sourceFilenames, freshnessSnapshot);
  const annotatedDefault = defaultPages.map(decorate);
  // Typed entity pages came from a non-default profile, which no longer exists:
  // `concepts` is fixed and declares no fields. The page list is
  // therefore the default one, and no relation edges exist to annotate with.
  const pages = attachEntityContexts(annotatedDefault, [], sourceFilenames);
  // Surface a pending/unavailable compile journal so the viewer never renders
  // partial post-crash or tampered state as silently healthy. ABSENT when the
  // journal is ok, so the default snapshot is byte-identical (parity-safe).
  const journalWarning = await journalHealthWarning(root);
  return {
    root,
    generatedAt: new Date().toISOString(),
    stateStatus: classified.status,
    project: buildProject(root),
    counts: buildCounts(annotatedDefault, sourceFilenames, pendingReviews, countableState(classified)),
    index: buildFullIndex(index, defaultPages),
    recentPages: buildRecentPages(pages),
    pages,
    sourceFilenames,
    graph: buildSnapshotGraph(annotatedDefault, graphEdges),
    ...(journalWarning ? { warnings: [journalWarning] } : {}),
  };
}

/**
 * Build the snapshot's graph from the projected edge set, or report it unavailable.
 *
 * The two arms are the whole of the availability rule: a run that read the projection gets a graph
 * built from THOSE edges, and a run that has no projection gets the unavailable graph. There is no
 * third arm, so no state of the world can reach a body-derived edge — the page list the first arm
 * receives is passed to a builder that takes its edges as an argument.
 *
 * @param pages - The page corpus (node membership).
 * @param edges - The projection's edges, or `undefined` when no projection was read.
 * @returns The graph the snapshot serves.
 */
function buildSnapshotGraph(
  pages: DefaultViewerPage[],
  edges: readonly GraphTopologyEdge[] | undefined,
): GraphData {
  return edges === undefined ? unavailableGraphData() : buildGraphData(pages, edges);
}

/**
 * The wiki topology PROJECTION's live edges for this run, or `undefined` when there is none.
 *
 * Read through `withResolvedBackend` — the ONE place a read is resolved to rows or to disk — with
 * the same resolved `StackAuthority` the other Stack-scoped reads of the snapshot take, so the
 * graph cannot describe a different Stack than the pages it is built over. `undefined` is the
 * `file` mode of that resolution: no database is configured, there is no projection, and the caller
 * reports the graph unavailable rather than deriving one from page bodies.
 *
 * The tenant id `readWikiTopologyRows` binds is the resolved `stack.stackId`, i.e. the handle and the
 * Stack the resolution already produced; nothing here resolves a backend a second time.
 *
 * EXPORTED for `eval/graph-health.ts`, which must answer the same question the same way: one
 * helper, so the two consumers cannot drift on which backend supplies a graph's edges.
 *
 * @param env - Environment the authority is resolved from.
 * @param authority - The Stack this run already resolved, when it has one.
 * @returns The live projected edges, or `undefined` when no projection is readable.
 * @throws {StackAuthorityError} when a database is configured and no Stack resolves.
 */
export async function readWikiGraphEdges(
  env: NodeJS.ProcessEnv,
  authority?: StackAuthority,
): Promise<readonly GraphTopologyEdge[] | undefined> {
  return await withResolvedBackend(env, authority, {
    file: async () => undefined,
    stack: async (db, stack) => (await readWikiTopologyRows(db, stack.stackId)).edges,
  });
}

/**
 * The per-page decoration every page in the snapshot receives, default and typed
 * alike: citation warnings resolved against the project's source files, then
 * computed freshness. Returned as a closure so the source-file set is built once
 * and both page lists provably get the SAME treatment.
 */
function buildPageDecorator(
  sourceFilenames: string[],
  freshness: FreshnessSnapshot,
): <T extends ViewerPage>(page: T) => T {
  const sourceFileSet = new Set(sourceFilenames);
  return <T extends ViewerPage>(page: T): T =>
    attachFreshness(annotateCitationWarnings(page, sourceFileSet), freshness);
}

/**
 * The `sources` map `buildCounts` may safely tally. A too-new/corrupt state
 * carries the RAW parsed object, which need not be v1-shaped (its `sources` may
 * be absent), so any non-ok state yields an empty map and `compiledSources`
 * fails closed instead of crashing.
 */
function countableState(classified: ClassifiedState): { sources: Record<string, unknown> } {
  return classified.status === "ok" ? classified.state : { sources: {} };
}

/** The captured `wiki/index.md` state plus its wikilinks resolved against the default pages. */
function buildFullIndex(
  index: { available: boolean; body: string },
  defaultPages: DefaultViewerPage[],
): ViewerIndex {
  return {
    available: index.available,
    href: INDEX_HREF,
    body: index.body,
    outgoingLinks: resolveBareSlugList(extractWikilinkSlugs(index.body), defaultPages),
  };
}

/**
 * Append `unresolved_citation` and `malformed_citation` warnings to a
 * page based on its parsed citations and the project's source-file
 * list. Slice 1 only produced parser-level warnings; citation
 * resolvability needs the snapshot's source-file list, so this is the
 * earliest layer that can decide.
 *
 * The body is re-scanned for raw `^[…]` markers (rather than iterating
 * `page.citations`) because `extractClaimCitations` drops citations
 * whose ONLY entry has an invalid line range — but those still need a
 * `malformed_citation` warning. Scanning the body gives every marker a
 * chance to be classified.
 *
 * Applies equally to typed entity pages: a citation marker's resolvability is a
 * property of the body and the project's sources, not of the profile a page was
 * written under. Generic over the page type so a `DefaultViewerPage` stays one.
 */
function annotateCitationWarnings<T extends ViewerPage>(
  page: T,
  sourceFiles: ReadonlySet<string>,
): T {
  const extra: ViewerWarning[] = [];
  const markerPattern = /\^\[([^\]\n]+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = markerPattern.exec(page.body)) !== null) {
    appendCitationWarningsForMarker(match[1], sourceFiles, extra);
  }
  if (extra.length === 0) return page;
  return { ...page, warnings: [...page.warnings, ...extra] };
}

/**
 * Derive the frozen counts from the annotated DEFAULT page list, source
 * filenames, candidates count, and state. The concept count is derived from
 * pages (the already-confined collector list) so symlinked drops don't inflate
 * it.
 *
 * Typed entity pages are deliberately not counted here. `concepts`
 * is documented as scoped to the literal `wiki/concepts` directory
 * and would exclude a typed page anyway; `stale`/`orphaned` are the freshness
 * tally OVER those same pages, and mixing in a corpus that has no source
 * ownership at all (see `classify` in src/freshness/index.ts) would put two
 * different populations behind one number with no way to tell them apart.
 *
 * Belt-and-suspenders: a non-plain-object `state.sources` (e.g. a too-new state
 * with no v1-shaped map) is coerced to `{}` so `compiledSources` cannot crash.
 */
function buildCounts(
  pages: DefaultViewerPage[],
  sourceFilenames: string[],
  pendingReviews: number,
  state: { sources: Record<string, unknown> },
): ViewerCounts {
  const sources = isPlainObject(state.sources) ? state.sources : {};
  return {
    concepts: pages.filter((p) => p.pageDirectory === "concepts").length,
    sourceFiles: sourceFilenames.length,
    pendingReviews,
    compiledSources: Object.keys(sources).length,
    stale: pages.filter((p) => p.freshness.freshnessStatus === "stale").length,
    orphaned: pages.filter((p) => p.freshness.freshnessStatus === "orphaned").length,
    // Counted, never summed: `concepts` above already includes these pages, and
    // `unowned` is its own state, not a kind of orphaned.
    unowned: pages.filter((p) => p.freshness.freshnessStatus === "unowned").length,
  };
}

/**
 * Attach computed source-freshness to a page. Called once per page during
 * snapshot build so freshness is frozen at startup alongside all other
 * snapshot data.
 *
 * Typed entity pages go through the SAME computation rather than being handed a
 * default: source ownership is recorded only for default concepts, so a typed
 * page finds no owners and lands on `unowned` — the snapshot records no owning
 * source for it, and keeps no record of a retracted owner — by the path `classify`
 * already documents, while still picking up the
 * `contradicted`/`archived` frontmatter signals if it declares them.
 */
function attachFreshness<T extends ViewerPage>(page: T, snapshot: FreshnessSnapshot): T {
  return {
    ...page,
    freshness: computeFreshness(
      { slug: page.slug, pageDirectory: page.pageDirectory, frontmatter: page.frontmatter },
      snapshot,
    ),
  };
}

/** Classify every source entry inside one `^[...]` marker. */
function appendCitationWarningsForMarker(
  raw: string,
  sourceFiles: ReadonlySet<string>,
  into: ViewerWarning[],
): void {
  for (const entry of splitCitationMarker(raw)) {
    const trimmed = entry.trim();
    if (trimmed.length === 0) continue;
    if (isMalformedCitationEntry(trimmed)) {
      into.push({
        code: "malformed_citation",
        message: `Malformed citation entry: ${trimmed}`,
      });
      continue;
    }
    const file = trimmed.split(/[:#]/)[0];
    if (file.length > 0 && !sourceFiles.has(file)) {
      into.push({
        code: UNRESOLVED_CITATION_CODE,
        message: `Source not found: ${file}`,
      });
    }
  }
}


/** Project title and bare directory name for the dashboard header. */
function buildProject(root: string): ViewerProject {
  const rootName = path.basename(root);
  return { title: rootName, rootName };
}

/**
 * Read `wiki/index.md` if present. Missing index is not an error: many
 * projects compile without an index page, and the viewer renders an
 * "index unavailable" placeholder for the `/#/index` route.
 *
 * Stricter than "stays under project root": `realpath(wiki/index.md)`
 * must equal the literal canonical path `<root>/wiki/index.md`. A
 * symlinked `wiki/index.md` is treated as unavailable, even when the
 * link target also lives inside the project — pointing the index at
 * (say) `<root>/README.md` would let the index endpoint render
 * content that has no business being the project's compiled index.
 * A symlinked `wiki/` directory is dropped by the same equality check.
 */
async function readIndexFile(root: string): Promise<{ available: boolean; body: string }> {
  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(root);
  } catch {
    return { available: false, body: "" };
  }
  const expectedIndex = path.join(canonicalRoot, "wiki", "index.md");
  let resolved: string;
  try {
    resolved = await realpath(expectedIndex);
  } catch {
    return { available: false, body: "" };
  }
  if (resolved !== expectedIndex) {
    return { available: false, body: "" };
  }
  try {
    const body = await readFile(resolved, "utf-8");
    return { available: true, body };
  } catch {
    return { available: false, body: "" };
  }
}

/**
 * Top-N recently updated pages for the dashboard, ranked by each page's
 * EFFECTIVE timestamp (see {@link pageTimestamp}) — so a saved query, which
 * carries `createdAt` and no `updatedAt`, ranks by when it was actually
 * written instead of being pinned below every dated concept. Pages declaring
 * no timestamp at all still sort to the end with an empty string, keeping the
 * list deterministic.
 */
function buildRecentPages(pages: ViewerPage[]): ViewerRecentPage[] {
  const rows: ViewerRecentPage[] = pages.map((page) => ({
    id: page.id,
    pageDirectory: page.pageDirectory,
    slug: page.slug,
    title: page.title,
    updatedAt: pageTimestamp(page.frontmatter),
    ...(page.entityType !== undefined ? { entityType: page.entityType } : {}),
  }));
  rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return rows.slice(0, RECENT_PAGES_LIMIT);
}
