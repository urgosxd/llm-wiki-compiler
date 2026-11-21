/**
 * Fresh resolution snapshots in production concepts-then-queries scan order.
 * Retained metadata uses the shared handle-bound confinement proof and borrows
 * the streaming reader; pending records use existing candidate admission with
 * strict I/O enabled. No cache or mutation lock is owned here, so a publication
 * caller can collect fresh state while already holding its project lock.
 *
 * ## Where the pages come from: the caller's seam decides, never this module
 *
 * A project's pages are either files under `wiki/` or rows in its Stack's
 * `wiki.pages`. This module used to assume the first, so on a row-backed Stack it
 * walked a directory that does not exist, produced an EMPTY index, and every
 * citation the answer made was reported broken no matter what the answer said.
 *
 * The DECISION is not this module's to take. The caller enters
 * `withPageContentSeam` once and hands over what that call resolved
 * ({@link AnswerCitationContent}), together with the backend it resolved; this module
 * reads `content.backend`, which is a decision already taken, and selects a policy
 * from it. It never resolves an authority of its own — it imports only TYPES from the
 * seam module, so it cannot: a second resolution here is exactly how one command ended
 * up serving rows to one reader and disk to another.
 *
 * The row backend's pages are the seam's `collect()` projection, which is the same
 * `createRawPageSource` factory this module read before the seam existed, so the row
 * answer is unchanged by construction.
 *
 * ## RECORDED GAP: the DISK walk does not go through `seam.collect()` yet
 *
 * Tempting, and wrong today, because the two disk reads are not the same read. The
 * seam's disk `collect()` answers with a plain `readFile` under a single
 * `onUnreadable` policy; this module's file read is a HANDLE-BOUND CONFINED read
 * (`utils/confined-read.ts`) that binds the opened inode to the expected path and
 * separates ABSENT (ENOENT, ELOOP, non-regular, realpath drift) from UNREADABLE
 * (EACCES, EIO). Measured, not argued: routing this walk through
 * `collect({ onUnreadable: "throw" })` failed eight existing cases — a page deleted
 * mid-walk would fail the WHOLE index instead of being skipped, a directory named
 * `*.md` would fail it, `readdir`/`realpath`/`open`/`read` faults would be silently
 * swallowed into an empty index rather than propagated, and the TOCTOU parent-swap
 * guard would be gone.
 *
 * So the FILE backend keeps its own walk and the gap is NAMED here instead of hidden.
 * It is closed by the seam-hardening unit, which must give the disk scanner the confined
 * read and the absent-versus-unreadable classification. WHAT DEPENDS ON IT: publication
 * refusal (`answer-publication.ts`) and the query diagnostic boundary
 * (`commands/query-citation-report.ts`) both refuse or degrade on this fault contract;
 * any consumer migrated onto `seam.collect()` before that unit lands inherits its loss.
 * The override layer does not depend on it: overrides are row-backed only, so the disk
 * path can never carry one.

 * ## Why an unreadable source is an ERROR
 *
 * `{ retained: [], pending: [] }` already means "this index was read and holds
 * nothing to check". A root that cannot be resolved is a different fact, and
 * collapsing it into that value is how a failed read spent a release looking like
 * a healthy empty Stack. It throws instead: see
 * {@link AnswerCitationIndexUnreadableError}.
 */
import { readdir } from "fs/promises";
import path from "path";
import type { AnswerCitationIndex, PendingCitationTarget, RetainedCitationTarget } from "./answer-types.js";
import type { PageDirectory } from "../export/types.js";
import type { PageContentBackend, PageContentSeam } from "../dimensions/wiki/page-content-seam.js";
import type { RawWikiPage } from "../wiki/collect.js";
import { CONCEPTS_DIR, QUERIES_DIR } from "../utils/constants.js";
import { isInsideDir, safeRealpath } from "../utils/path-confine.js";
import { readConfinedPageWith } from "../utils/confined-read.js";
import { listCandidates } from "../compiler/candidate-read.js";
import { slugify } from "../utils/markdown.js";
import { readResolutionFrontmatter } from "./frontmatter-reader.js";

const STRICT_IO = { strictIo: true };

/**
 * The index could not be built: the caller's source was not readable.
 *
 * Deliberately NOT an empty index. An index of zero entries is a legitimate answer
 * ("this Stack has no pages yet") and every consumer already treats it as one, so the
 * unreadable case needs its own type or it cannot be told apart from a healthy one.
 *
 * The error carries the root the caller asked about, which is the only fact a
 * boundary can report without guessing why the read failed.
 */
export class AnswerCitationIndexUnreadableError extends Error {
  /**
   * @param root - The project root whose pages could not be resolved.
   */
  constructor(readonly root: string) {
    super(`the answer citation index cannot be read: ${root} is not a resolvable project root`);
    this.name = "AnswerCitationIndexUnreadableError";
  }
}

/**
 * The page content ONE seam call resolved, and which backend it resolved.
 *
 * Both halves are what the caller already knows and this module must not re-derive:
 * the seam is the only reader of a Stack's pages, and `backend` is that call's own
 * answer to "rows or disk". A consumer that re-resolved the authority instead would
 * be the second backend decision the seam exists to remove.
 *
 * READ IT INSIDE THE CALL THAT MADE IT. `withPageContentSeam` owns the database handle
 * and closes it when its callback returns, so a seam carried out of that callback is
 * dead: the next `collect()` writes to a closed connection. Passing this object down a
 * chain of functions is fine only while the whole chain runs inside the callback.
 */
export interface AnswerCitationContent {
  /** The page-content seam the caller entered; the source of every row-backed page. */
  readonly seam: PageContentSeam;
  /** Which backend the SAME seam call resolved. Read, never recomputed. */
  readonly backend: PageContentBackend;
}

/** Preserve collector order, filename identity, and string-only viewer aliases. */
async function collectRetainedDirectory(root: string, dir: string, pageDirectory: PageDirectory): Promise<RetainedCitationTarget[]> {
  const expectedDir = path.join(root, dir);
  if (await safeRealpath(expectedDir, STRICT_IO) !== expectedDir) return [];
  const retained: RetainedCitationTarget[] = [];
  for (const file of await directoryFiles(expectedDir)) {
    if (!file.endsWith(".md")) continue;
    const real = await safeRealpath(path.join(expectedDir, file), STRICT_IO);
    if (!real || !isInsideDir(real, expectedDir)) continue;
    const read = await readConfinedPageWith(real, expectedDir, readResolutionFrontmatter, STRICT_IO);
    if (read.kind === "unreadable") throw read.cause;
    if (read.kind !== "ok") continue;
    const slug = file.slice(0, -3);
    const aliases = Array.isArray(read.value.aliases)
      ? read.value.aliases.filter((alias): alias is string => typeof alias === "string") : [];
    retained.push({ id: `${pageDirectory}/${slug}`, pageDirectory, slug, aliases });
  }
  return retained;
}

/** Directory disappearance is benign; genuine listing failures are not. */
async function directoryFiles(dir: string): Promise<string[]> {
  try { return await readdir(dir); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

/**
 * Project the row source's pages into retained targets, in the source's order.
 *
 * The identity is `<directory>/<slug>`, the same string the disk walk mints and the
 * viewer's `PageId`, because a bare slug cannot name a page: `concepts/alpha` and
 * `queries/alpha` are two pages. Aliases are read from the SAME carrier the disk walk
 * reads (`frontmatter.aliases`, string entries only), so a citation naming a declared
 * alias resolves identically on both backends.
 *
 * EXPORTED so the migration's differential can compute the pre-seam row projection with
 * this same code rather than a transcription of it: a copy in a test would pass while
 * the production projection drifted, which is the failure a parity test is for.
 *
 * @param pages - Pages as the raw source reported them, concepts before queries.
 * @returns Retained targets in the order given.
 */
export function retainedFromRawPages(pages: readonly RawWikiPage[]): RetainedCitationTarget[] {
  return pages.map((page) => ({
    id: `${page.pageDirectory}/${page.slug}`,
    pageDirectory: page.pageDirectory,
    slug: page.slug,
    aliases: Array.isArray(page.frontmatter.aliases)
      ? page.frontmatter.aliases.filter((alias): alias is string => typeof alias === "string") : [],
  }));
}

/**
 * Admitted proposals that could still become a default page, in queue order.
 *
 * @param root - Project root; the candidate queue is read through the same root.
 * @returns Pending targets for the report to match against.
 */
async function collectPendingTargets(root: string): Promise<PendingCitationTarget[]> {
  const candidates = await listCandidates(root, STRICT_IO);
  return candidates.filter((candidate) => !candidate.targetEntityType
    && (candidate.targetDirectory === undefined || candidate.targetDirectory === "concepts" || candidate.targetDirectory === "queries")
    // Approval writes the literal filename slug: normalization must not invent a
    // future target that the production bare-slug resolver could never match.
    && candidate.slug.length > 0 && slugify(candidate.slug) === candidate.slug)
    .map((candidate) => ({ target: candidate.slug, candidateId: candidate.id }));
}

/**
 * Collect resolution metadata without caching or acquiring a project lock.
 *
 * The backend is not decided here: `content` is what the caller's single
 * `withPageContentSeam` call resolved, and {@link AnswerCitationContent.backend} is that
 * call's own answer. Omitted, the caller resolved no Stack at all, and every read is the
 * file read it always was — never a fallback, because falling back to disk on a Stack
 * yields the empty index this module exists to stop inventing.
 *
 * @param root - Project root. Read for pending proposals in both modes, and for pages
 *   only in the file mode.
 * @param content - The page content the caller's seam resolved, with the backend it
 *   resolved. Omitted for a run with no Stack.
 * @returns Retained pages and admitted proposals, concepts before queries.
 * @throws {AnswerCitationIndexUnreadableError} on the file backend when `root` cannot be
 *   resolved, because then nothing was read at all and an empty index would claim
 *   otherwise. This guard is about the ROOT, not the walk, so it stays reachable above
 *   it exactly as before.
 */
export async function collectAnswerCitationIndex(
  root: string,
  content?: AnswerCitationContent,
): Promise<AnswerCitationIndex> {
  if (content?.backend === "rows") {
    // Row-backed: the pages are rows, so the disk walk is not attempted and a root
    // that a Stack deployment does not have cannot fail the read.
    return { retained: retainedFromRawPages(await content.seam.collect()), pending: await collectPendingTargets(root) };
  }
  const canonicalRoot = await safeRealpath(root, STRICT_IO);
  if (canonicalRoot === null) throw new AnswerCitationIndexUnreadableError(root);
  const concepts = await collectRetainedDirectory(canonicalRoot, CONCEPTS_DIR, "concepts");
  const queries = await collectRetainedDirectory(canonicalRoot, QUERIES_DIR, "queries");
  return { retained: [...concepts, ...queries], pending: await collectPendingTargets(canonicalRoot) };
}
