/**
 * Computed source-freshness layer.
 *
 * Derives a page's freshness on demand from a FreshnessSnapshot (state.json
 * hashes + current source hashes). Pure — never reads or writes the filesystem
 * and never persists freshness.
 */

import type { FreshnessSnapshot, PageFreshness, PageFreshnessInput, FreshnessStatus, SourceFreshness } from "./types.js";
import { existsSync } from "fs";
import { realpath } from "fs/promises";
import path from "path";
import { readStateClassifiedFor, withSourceDocuments } from "../dimensions/wiki/page-source-seam.js";
import type { StackAuthority } from "../dimensions/stack-authority.js";

/** The Stack's documents in the shape the snapshot consumes. */
export type StackDocuments = ReadonlyArray<{ sourceIdentity: string; contentHash: string }>;
import type { ClassifiedState } from "../utils/state.js";
import { hashFile } from "../compiler/hasher.js";
import { SOURCES_DIR } from "../utils/constants.js";

/** Compute the three orthogonal freshness signals for one page. */
export function computeFreshness(page: PageFreshnessInput, snapshot: FreshnessSnapshot): PageFreshness {
  return {
    freshnessStatus: classify(page, snapshot),
    contradicted: Array.isArray(page.frontmatter.contradictedBy) && page.frontmatter.contradictedBy.length > 0,
    archived: page.frontmatter.archived === true,
  };
}

/**
 * Source-derived freshness status, per the spec's ordered ownership algorithm.
 *
 * THE ORDER OF THE THREE GUARDS IS THE CONTRACT. Unread state first: an axis that
 * was never computed must not answer as a measured zero. The `orphaned` marker
 * second: it is what the source-DELETION path writes BEFORE it deletes the source
 * entry (`orphanPage` -> `draft.removeSource` in `compiler/orphan.ts`), so a marked
 * page is `orphaned` and never `unowned`. Empty owners last, and it is the only
 * branch that reports a MEASURED absence of owners.
 *
 * WHAT `unowned` MEANS HERE: "no owning source recorded in the snapshot" — not
 * "never owned". `removeSourceFrom` deletes the source key, so a snapshot keeps no
 * record that an owner was ever retracted; this classifies what the snapshot knows,
 * not what happened.
 *
 * SCOPED LIMITATION (typed entity pages). Source ownership is recorded only for
 * DEFAULT concepts (in `state.sources[file].concepts`). TYPED entity pages
 * (non-concepts produced by a non-default profile, e.g. `papers/`, `ideas/`)
 * have no source ownership entry, so `ownersOf` returns empty and they are
 * INTENTIONALLY classified `unowned` — and therefore excluded from orphan
 * pruning — in this phase. This is a known, scoped limitation: typed-page
 * source ownership (and orphan pruning) is deferred to a later phase.
 */
function classify(page: PageFreshnessInput, snapshot: FreshnessSnapshot): FreshnessStatus {
  if (snapshot.stateStatus !== "ok") return "unverified";
  if (page.frontmatter.orphaned === true) return "orphaned";

  const owners = ownersOf(page.slug, snapshot);
  // A measured zero, not an unread one: the state read succeeded and no source
  // records this slug among its concepts.
  if (owners.length === 0) return "unowned";

  const live = owners.filter((o) => o.exists);
  if (live.length === 0) return "orphaned";
  if (live.length < owners.length) return "stale";
  if (live.some((o) => o.currentHash !== o.recordedHash)) return "stale";
  return "fresh";
}

/** Sources whose recorded concept set includes this page's slug (state is authoritative). */
function ownersOf(slug: string, snapshot: FreshnessSnapshot) {
  return Object.values(snapshot.sources).filter((s) => s.concepts.includes(slug));
}

/**
 * Build the per-run freshness snapshot: one read-only state read + one hash
 * pass over sources/. Shared by every freshness consumer so hashing happens once.
 *
 * @param classified - Optional pre-read classified state. When supplied the
 *   disk read is skipped, letting callers that already have state avoid a
 *   redundant read. Omit (or pass `undefined`) to read from disk as usual.
 */
export async function buildFreshnessSnapshot(
  root: string,
  classified?: ClassifiedState,
  /** The Stack's own documents, when one is configured; omit to hash `sources/`. */
  stackDocuments?: ReadonlyArray<{ sourceIdentity: string; contentHash: string }>,
): Promise<FreshnessSnapshot> {
  const { status, state } = classified ?? (await readStateClassifiedFor(root));
  const sources: FreshnessSnapshot["sources"] = {};
  if (status === "ok" && stackDocuments !== undefined) {
    // A Stack's corpus is its rows, and its keys are source IDENTITIES -- capability
    // URLs, not filenames. Judging `exists` against `sources/` therefore said every
    // Stack source was deleted: `path.resolve(sourcesRoot, "http://…")` lands outside
    // the directory, so the containment check bailed with `exists: false` and the
    // status reported a document as `deleted` while it sat in the table. The page was
    // then one compile away from being orphaned and dropped.
    const byIdentity = new Map(stackDocuments.map((doc) => [doc.sourceIdentity, doc.contentHash]));
    for (const [identity, entry] of Object.entries(state.sources)) {
      const currentHash = byIdentity.get(identity);
      sources[identity] = {
        recordedHash: entry.hash,
        currentHash: currentHash ?? null,
        exists: currentHash !== undefined,
        concepts: entry.concepts,
      };
    }
    return { stateStatus: status, sources };
  }
  if (status === "ok") {
    const sourcesRoot = path.resolve(root, SOURCES_DIR);
    // Resolve the real sources root ONCE — the per-source containment check reuses it,
    // so a snapshot over N sources does at most N (not 2N) realpath syscalls.
    const realSourcesRoot = await realSourcesRootOrFallback(sourcesRoot);
    for (const [file, entry] of Object.entries(state.sources)) {
      sources[file] = await classifySource(sourcesRoot, realSourcesRoot, file, entry);
    }
  }
  return { stateStatus: status, sources };
}

/**
 * Build the snapshot from the corpus the project actually has, choosing the
 * backend itself.
 *
 * ## Why this exists instead of five careful call sites
 *
 * {@link buildFreshnessSnapshot} takes the Stack's documents as an optional third
 * argument, so a caller that omits it silently falls back to hashing `sources/`.
 * On a Stack that directory is empty and every source identity is a capability
 * URL, so the snapshot reports every source as deleted and every owned page as
 * `orphaned` — confidently, and with no error.
 *
 * That omission shipped twice. `status` passed the argument and `lint` did not, so
 * the two surfaces disagreed about the same corpus. Three more call sites still
 * omit it, and one of them is worse than a wrong number: `collectExportPages`
 * filters orphaned pages out, so an export on a healthy Stack silently dropped 233
 * of 387 pages — a consumer of that bundle cannot tell it lost most of the corpus.
 *
 * Making the argument REQUIRED at every call site would push the same care onto
 * six more places. Resolving it here instead means the backend is a property of
 * the project, not of the caller's memory: there is no argument left to forget.
 *
 * ## A corpus the caller already holds wins over the environment
 *
 * The helper resolves the corpus itself so no call site has to remember the
 * argument. But a caller that ALREADY resolved one must be able to hand it over,
 * or the helper becomes a second, silent source of truth. `collectStatus` accepts
 * `sourceDocuments` as an option and the MCP tool passes the real listing; when the
 * helper resolved from ambient `env` regardless, that injected listing reached the
 * pending-change list while the snapshot ignored it — two corpora in one object,
 * disagreeing. Measured with an injected one-document listing and no
 * `AKS_STACK_ID`: a page with a live owner was classified `orphaned`.
 *
 * So: a supplied corpus is used as given, and only an absent one is resolved from
 * `env`. That keeps the forget-proof default while letting an injected listing win
 * — which is the injection path the status tests drive.
 *
 * ## The state read takes the same `env`, because it answers the same question
 *
 * A snapshot is TWO reads: the compile state, and the corpus it judges. Only the corpus
 * was resolved from `env`; the state read was called with no environment at all, so it
 * silently used ambient `process.env` while the corpus came from the caller's. One object
 * therefore described two projects: a request that named its Stack got that Stack's rows
 * for the corpus and the ambient environment's answer for the state — a file-backed state
 * beside a row-backed corpus, which is the masquerade S5 of
 * `odd/tasks/single-stack-authority.md` removes, or, once that masquerade became a named
 * refusal, a hard failure reading `no database handle was supplied to resolve it`.
 *
 * Both reads are handed the SAME `env` now, so the one authority decides the backend for
 * both halves of one snapshot from the environment the caller actually supplied.
 *
 * ## The authority a caller already resolved is consumed here, not asked for again
 *
 * Both reads above branch on a Stack authority. Resolving one takes no database handle and
 * provisions nothing: it reads the Stack this run's OWN environment names, and a run that
 * names none while a database is configured is refused by name. A caller that already
 * holds an authority passes it, so its snapshot describes the Stack that caller resolved
 * instead of asking the environment a second time. With no database configured there is
 * nothing to pass and nothing to look up: the caller-supplied `env` alone settles the
 * named file mode.
 *
 * @param root - Project root, used by the state read and the on-disk hash pass.
 * @param classified - Optional pre-read classified state, to avoid a redundant read.
 * @param documents - A corpus the caller already resolved; omitted means "resolve it".
 * @param env - Environment naming the Stack, for BOTH the corpus and the state read;
 *   `process.env` when omitted.
 * @param authority - The Stack the caller already resolved; omitted, each read resolves
 *   one from `env`.
 * @returns The snapshot for whichever corpus this project has.
 */
export async function buildProjectFreshnessSnapshot(
  root: string,
  classified?: ClassifiedState,
  documents?: StackDocuments,
  env: NodeJS.ProcessEnv = process.env,
  authority?: StackAuthority,
): Promise<FreshnessSnapshot> {
  const corpus = documents ?? await withSourceDocuments(env, async (listing) =>
    listing === undefined ? undefined : await listing.list(), authority);
  const state = classified ?? await readStateClassifiedFor(root, env, authority);
  return await buildFreshnessSnapshot(root, state, corpus);
}

/**
 * Real path of the sources root, falling back to the lexical path if realpath
 * throws (e.g. sources/ does not exist yet). The fallback is safe: a missing
 * sources root means no source file can resolve inside it, and per-file
 * existsSync already gates hashing.
 */
async function realSourcesRootOrFallback(sourcesRoot: string): Promise<string> {
  try {
    return await realpath(sourcesRoot);
  } catch {
    return sourcesRoot;
  }
}

/**
 * Resolve a file's symlinks and check whether its real path is inside the
 * pre-resolved real sources root. The root is realpath'd once by the caller so
 * projects under symlinked temp dirs (e.g. macOS /tmp → /private/tmp) still pass.
 * Returns false on any error (treat as not inside, refuse to hash).
 */
async function resolvesInsideSources(resolved: string, realSourcesRoot: string): Promise<boolean> {
  try {
    const realFile = await realpath(resolved);
    return realFile === realSourcesRoot || realFile.startsWith(realSourcesRoot + path.sep);
  } catch {
    return false;
  }
}

/**
 * Classify one source entry from state.json, guarding against both path traversal
 * and symlink escapes. A poisoned key like `../../etc/passwd` is rejected by the
 * cheap lexical check (first gate). A symlink inside sources/ pointing outside is
 * rejected by the realpath check (second gate). Both cases return exists:false.
 */
async function classifySource(
  sourcesRoot: string,
  realSourcesRoot: string,
  file: string,
  entry: { hash: string; concepts: string[] },
): Promise<SourceFreshness> {
  const resolved = path.resolve(sourcesRoot, file);
  const lexicallyInside = resolved === sourcesRoot || resolved.startsWith(sourcesRoot + path.sep);
  if (!lexicallyInside) {
    return { recordedHash: entry.hash, currentHash: null, exists: false, concepts: entry.concepts };
  }
  const exists = existsSync(resolved);
  if (exists && !(await resolvesInsideSources(resolved, realSourcesRoot))) {
    // Symlink escapes sources/ — treat as unverifiable, never hash/read it.
    return { recordedHash: entry.hash, currentHash: null, exists: false, concepts: entry.concepts };
  }
  return {
    recordedHash: entry.hash,
    currentHash: exists ? await hashFile(resolved) : null,
    exists,
    concepts: entry.concepts,
  };
}
