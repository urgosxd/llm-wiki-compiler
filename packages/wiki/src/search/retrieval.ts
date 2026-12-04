/**
 * Semantic and LLM-based page retrieval for llmwiki (v3 pageId pipeline).
 *
 * Exports `pickSearchRefs`, which resolves relevant pages for a question through
 * the v3 read pipeline ({@link loadEmbeddingsForSearch} → chunk-level, then
 * page-level {@link findRelevantPagesV3}), then falls back to LLM-driven
 * selection over LIVE, surface-eligible, pageId-keyed candidates (NOT the
 * rendered `index.md` — see {@link selectFallbackRefs}). Every hit carries its
 * qualified `pageId`, so a concept `foo` and a query `foo` are distinct, and a
 * typed page surfaces under its `EntityId`.
 *
 * ## What degrades, and the one thing that refuses
 *
 * An UNAVAILABLE store (absent, older version, failed integrity validation) and a
 * failed EMBEDDING CALL both surface a structured warning instead of silently
 * contributing nothing: each is a loss of capability, and the answer can still be
 * assembled more weakly from the LLM/index fallback.
 *
 * A store recorded in ANOTHER EMBEDDING SPACE does neither. It throws
 * `EmbeddingSpaceMismatchError` through BOTH catch-alls below, including when the
 * caller passed `embeddingFailure: "fallback"`: that opt-in recovers from a request
 * that did not complete, while a mismatch is a completed store whose vectors are not
 * comparable. Ranking it scores noise, and answering without it says "nothing
 * matched" about a corpus that was never comparable — the confidently-wrong answer
 * this refusal exists to remove.
 *
 * `pickSearchSlugs` is the bare-slug compatibility shim (the legacy contract);
 * `loadSelectedRefs` rehydrates refs to full records from the LIVE files via the
 * confined registry loader (never store-cached text — S12).
 */

import {
  loadEmbeddingsForSearch,
  loadMetaForSearch,
  isMetaOnlyStore,
  findRelevantChunksV3,
  findRelevantPagesV3,
  type ChunkHitV3,
  type PageHitV3,
  type EmbeddingWarning,
  type EmbeddingStoreSource,
} from "../utils/embeddings-load.js";
import { createQueryVectorSource, type QueryVectorSource } from "../utils/query-vector-source.js";
import type { EmbeddingStoreV3 } from "../utils/embeddings-store.js";
// A VALUE import, not a type: the refusal is recognised by CLASS below, so that no
// message text ever has to be matched to tell it from an embedder failure.
import { EmbeddingSpaceMismatchError } from "../utils/embeddings-store.js";
import {
  loadSelectedPagesByPageId,
  loadPageRecordPairsByPageId,
  buildNamespaceDirs,
  buildSurfaceEligibleCandidates,
  type SurfaceCandidate,
  type PageRecordWithId,
  type RegistryPageSource,
} from "../utils/page-registry.js";
import type { PageId } from "../utils/page-id.js";
import { loadProfile } from "../profile/load.js";
import { selectPages } from "../commands/page-selection.js";
import { CHUNK_TOP_K, EMBEDDING_TOP_K, BLOCK_TOP_K } from "../utils/constants.js";
import type { LoadedProfile } from "../profile/types.js";
import type { PageRecord } from "../pages/read.js";
import { journalHealthWarning } from "../trust/journal-health-warning.js";
import type { JournalWarning } from "../trust/journal-health-warning.js";
import {
  countSearchDiscards,
  emptySearchDiscards,
  mergeSearchDiscards,
  unmeasuredPopulations,
  type SearchDiscardCounts,
  type SearchStorePopulations,
} from "../utils/search-discards.js";
import type { BlockHit, BlockSearchSource } from "./block-search.js";

export type { SearchDiscardCounts } from "../utils/search-discards.js";

/**
 * A warning surfaced on a search result: an embedding-degrade signal, the
 * shared journal-health warning (`incomplete-compile` / `journal-unavailable`),
 * or a block-read failure (`block-search-unavailable`). Every member shares a
 * `{ code, message }` shape; a healthy, fully-compiled project surfaces none of
 * them, so the default search warnings list stays empty.
 */
export type SearchWarning = EmbeddingWarning | JournalWarning | BlockSearchWarning;

/**
 * The warning a block read that FAILED carries, so a caller can tell it from an empty answer.
 *
 * Its own member of {@link SearchWarning} rather than a new member of `EmbeddingWarning`: this is
 * not an embedding signal, and a reader that branches on the embedding codes must not have to
 * learn about the fenced-block index to stay correct.
 */
export interface BlockSearchWarning {
  code: "block-search-unavailable";
  message: string;
}

/** A selected page reference carrying its qualified identity plus derived slug. */
export interface SelectedPageRef {
  pageId: PageId;
  slug: string;
  title: string;
  /** Whether the ref came from chunk-level, page-level, or index selection. */
  kind: "chunk" | "page" | "index";
  /**
   * Cosine similarity between the query embedding and this page's (or chunk's)
   * embedding: `-1`..`1`, higher meaning more similar, and in practice roughly
   * `0`..`1` for text embeddings. Read it as "how close was this to the query",
   * so `0.8` is a strong match while `0.1` is barely related.
   *
   * It is the EXACT value the retrieval ranked by, not a re-derivation: refs of
   * kind `"chunk"`/`"page"` come back sorted by it descending, which makes the
   * array monotonically non-increasing. A caller may therefore threshold on it
   * and still see the same pages the pipeline preferred.
   *
   * ABSENT for kind `"index"` refs. That fallback path selects pages with an LLM
   * over the live page index and computes no similarity at all, so there is no
   * honest number to report — the key is omitted (not `0`, not `null`) rather
   * than fabricating one a client could threshold on.
   */
  score?: number;
}

/** Outcome of a search: ordered refs plus any degrade warnings (S6). */
export interface SearchSelection {
  refs: SelectedPageRef[];
  warnings: SearchWarning[];
  /**
   * What this read threw away, keyed by the store it was addressed to and then by the
   * reason it left (S2).
   *
   * ALWAYS present and always FULL: every store carries every reason, at zero when
   * nothing landed there. A client must be able to read "attributed, nothing dropped"
   * and tell it from "this build does not attribute that store", which an absent key
   * cannot do — and there is deliberately no total, because a single number hides the
   * split that makes a discard actionable.
   */
  discards: SearchDiscardCounts;
  /**
   * The rows each store held and returned, beside the records of what it discarded (S2).
   *
   * ALWAYS present and always one entry per store, exactly as `discards` is. A store this read
   * did not measure reports `{ considered: null, returned: null }` — `null`, never `0`, because
   * an unread store's population is unknown and a zero there would be a measured claim about a
   * population nobody counted.
   *
   * Only `block_chunks` is measured today, and only when a block source was consulted: the
   * block read owns its candidate population, so it can state both numbers. `page_body` has no
   * candidate population at its counting site (it counts keys a selector invented), and
   * `search_index` does not reconcile — its `stale_entry` term comes from a different walk over
   * a population this read does not own — so emitting a denominator for either would be the
   * unreconciled partition this field exists to forbid. Both stay `null` until a read that owns
   * such a population exists to measure it.
   */
  population: SearchStorePopulations;
  /**
   * Fenced-block hits for the same query, nearest first (S1, S2).
   *
   * ALWAYS present, and empty in FIVE different situations. All five are distinguishable from the
   * payload alone, through `population.block_chunks` and `warnings`:
   *
   * | #   | state                                             | `population.block_chunks` | warning |
   * | --- | ------------------------------------------------- | ------------------------- | ------- |
   * | i   | consulted, holds no row                           | `{ considered: 0, returned: 0 }` | none |
   * | ii  | consulted, every row attributed away              | `{ considered: n, returned: 0 }` | none |
   * | iii | the read FAILED                                   | `{ considered: null, returned: null }` | `block-search-unavailable` |
   * | iv  | no block index was consulted                      | `{ considered: null, returned: null }` | none |
   * | v   | a rankable row the similarity read did not answer | `{ considered: n, returned: r }`, 0 < r | none |
   *
   * State (v) is NOT a store discard and gets no bucket of its own. The row passed attribution and
   * was ADMITTED TO RANKING -- which is what `returned` counts, never "rows answered in `blocks`"
   * -- and the ranking keeps only the rows the similarity statement returned, so a row removed by
   * a write BETWEEN the candidate read and the similarity read vanishes from `blocks` while
   * staying counted. It is not producible within a single read: nothing in one read can change
   * the table between those two statements. It is also why `blocks` may hold fewer entries than
   * `returned` for a second reason beyond the fixed top-K truncation.
   *
   * State (v) is IDENTIFIED, not merely undeniable: the shipped path ranks at most the fixed
   * `BLOCK_TOP_K` (10, `utils/constants.ts`), so slicing a non-empty scored set always yields at
   * least one entry -- which makes `blocks: []` with `returned > 0` reachable only when every
   * admitted row was absent from the similarity read.
   *
   * `discards.block_chunks` is the partition of `considered - returned` -- `source_retracted`,
   * `unknown_key` and `vector_missing` -- and is a measured zero in the first state, never an
   * absent key. It cannot separate the states by itself: a store that was never read and a read
   * that FAILED both classified no row, so both report zeros there. The denominator and the
   * warning are what separate them, so neither is optional.
   *
   * Only `block_chunks` is measured. `page_body` and `search_index` report `null`/`null` because
   * this read owns no candidate population for them -- see `population` above -- and `null` is
   * the only spelling that cannot be misread as a measured zero.
   *
   * These are NOT pages: a block's identity is `(source, contentHash, occurrence, chunkIndex)`
   * and its `kind`/`lang` say what it is, which is what lets a model tell a `ts` snippet from a
   * prose page instead of having to guess from the text.
   */
  blocks: BlockHit[];
}

/** Opt-in recovery from embedding EMBEDDER failures; omitted preserves public error semantics. */
export interface RetrievalOptions {
  embeddingFailure?: "throw" | "fallback";
  /**
   * Where to read the embedding store from.
   *
   * Omitted reads the on-disk store, which is the existing behaviour. A caller that
   * holds a database handle passes one here, so the choice of authoritative store is
   * made by the process that knows it rather than guessed inside the loader.
   */
  embeddingStoreSource?: EmbeddingStoreSource;
  /**
   * Where to read page bodies and live hashes from.
   *
   * Omitted reads the files, which is the existing behaviour. A caller holding a
   * database handle passes one here: the pages a query hydrates must come from the
   * same backend that ranked them, or a hit's freshness is checked against a file
   * that no longer exists while its row sits right there.
   */
  registrySource?: RegistryPageSource;
  /**
   * Where to read fenced-block hits from.
   *
   * Omitted is the answer for a caller with no Stack: the block index is row-backed and has no
   * file form, so there is nothing to read and `blocks` comes back empty. A caller holding a
   * database handle passes one here, and the same selection path then returns blocks beside its
   * pages -- one path for the SDK and the MCP tool, never two that could disagree.
   */
  blockSource?: BlockSearchSource;
}

/**
 * Project chunk hits into refs, carrying the cosine score the chunk ranking used.
 *
 * `score` is not recomputed and not re-ranked: it is the value the pipeline sorted
 * by, so the refs keep the pipeline's order. `title` stays blank because
 * `ChunkHitV3` carries no title and the chunk query never loads one; the same
 * response already carries full page records (titles included) under `pages`.
 */
function chunkHitsToRefs(hits: readonly ChunkHitV3[]): SelectedPageRef[] {
  return hits.map((hit) => ({
    pageId: hit.pageId,
    slug: hit.slug,
    title: "",
    kind: "chunk" as const,
    score: hit.score,
  }));
}

/** Project page hits into refs, carrying the cosine score the page ranking used. */
function pageHitsToRefs(hits: readonly PageHitV3[]): SelectedPageRef[] {
  return hits.map((hit) => ({
    pageId: hit.pageId,
    slug: hit.slug,
    title: hit.title,
    kind: "page" as const,
    score: hit.score,
  }));
}

/** Deduplicate refs by pageId, preserving first-seen ordering. */
function dedupeRefs(refs: SelectedPageRef[]): SelectedPageRef[] {
  const seen = new Set<PageId>();
  const out: SelectedPageRef[] = [];
  for (const ref of refs) {
    if (seen.has(ref.pageId)) continue;
    seen.add(ref.pageId);
    out.push(ref);
  }
  return out;
}

/**
 * Resolve a query against the wiki: pages, blocks, warnings, and what the read threw away.
 *
 * The ONE selection path. The MCP tool and the SDK facade both call it, so a hit source added
 * here reaches both surfaces by construction rather than by two edits that could drift.
 *
 * @param root - Absolute path to the wiki workspace root.
 * @param question - The query used to rank pages and blocks.
 * @param options - Store sources, and the block source when the caller has a Stack.
 * @returns Ordered refs (pageId-keyed), block hits, structured warnings, and the attribution.
 */
export async function pickSearchRefs(root: string, question: string, options: RetrievalOptions = {}): Promise<SearchSelection> {
  // ONE query embedding per search, shared by every store that ranks: the page index and the
  // block index are separate tables holding separate vectors, and a search asks both.
  const queryVectors = createQueryVectorSource(question);
  const pages = await resolvePageSelection(root, question, options, queryVectors);
  return await withBlockHits(pages, question, options, queryVectors);
}

/**
 * The page half of a search: the existing pipeline, unchanged and unaware of blocks.
 *
 * @param root - Absolute path to the wiki workspace root.
 * @param question - The query used to rank pages.
 * @param options - Store and registry sources.
 * @returns Ordered refs, warnings, and the page-side discard attribution.
 */
async function resolvePageSelection(
  root: string,
  question: string,
  options: RetrievalOptions,
  queryVectors: QueryVectorSource,
): Promise<Omit<SearchSelection, "blocks">> {
  const profile = await loadProfile(root);
  // The header-only load applies only when a backend can rank without a store. The
  // file-backed path has no header, so it takes the ordinary materializing load.
  const outcome = options.embeddingStoreSource === undefined
    ? await loadEmbeddingsForSearch(root)
    : await loadMetaForSearch(root, options.embeddingStoreSource);
  // A pending/unavailable compile journal applies to the whole result regardless
  // of which retrieval branch wins, so prepend it to the base warnings ONCE. An
  // ok journal contributes nothing, so the default warnings list is unchanged.
  const journalWarning = await journalHealthWarning(root);
  const base: SearchWarning[] = journalWarning ? [journalWarning, ...outcome.warnings] : outcome.warnings;
  let warnings = base;
  // Nothing discarded yet. Kept as the answer when no store was reachable at all, so
  // the fallback's own discards are merged onto a FULL record rather than a partial one.
  let discards = emptySearchDiscards();
  // Nothing measured yet either: this half of the search owns no candidate population, so every
  // store starts unknown and only a store's own read may replace its entry.
  const population = unmeasuredPopulations();
  if (outcome.store) {
    const semantic = await selectViaEmbeddings(root, outcome.store, question, profile, options, queryVectors);
    discards = semantic.discards;
    // Stale entries are a read-path signal regardless of hit count, so enrich the
    // warnings BEFORE branching — the all-stale/zero-hits fallback must keep it;
    // an embedding-degrade warning rides the same channel.
    const withDegrade = semantic.warning ? [...base, semantic.warning] : base;
    warnings = withStaleWarning(withDegrade, semantic.stalePageIds);
    if (semantic.refs.length > 0) return { refs: dedupeRefs(semantic.refs), warnings, discards, population };
  }
  const { refs, discardedKeys } = await selectFallbackSelection(root, question, "search", profile, undefined, options.registrySource);
  // A selector key that named no candidate page is a discard from the live page store.
  const fallbackDiscards = countSearchDiscards("page_body", "unknown_key", discardedKeys);
  return { refs, warnings, discards: mergeSearchDiscards(discards, fallbackDiscards), population };
}

/**
 * Add the block half to a resolved page selection, sharing the ONE query embedding.
 *
 * ## Why the block read cannot fail the page answer
 *
 * A block hit is an ADDITION to a result whose primary contract is its pages, and it comes from
 * a table the page path never reads. A failure on that read -- a database error, or an
 * embedding provider that cannot answer for a block row -- therefore returns no blocks rather
 * than no search: turning an additive source into a reason to fail the whole request would be a
 * regression for every existing consumer. What travels instead is the block store's population,
 * left UNMEASURED (`null`, never `0`) and paired with `block-search-unavailable` in `warnings`:
 * those two together say the store was never successfully read, which a discard record of zeros
 * cannot say on its own.
 *
 * ## Why the query embedding is created here
 *
 * The block read is handed a RESOLVER, not a vector, so it asks for the embedding only when it
 * has a row to score. That keeps a corpus whose block vectors have not been filled yet at zero
 * provider requests, and when the page path did need the vector this returns it without a
 * second call.
 *
 * @param pages - The page-side selection.
 * @param question - The same query text the page half ranked with.
 * @param options - Retrieval options, whose block source is the one thing used here.
 * @param queryVectors - The SAME embedding source the page half ranked with.
 * @returns The selection with `blocks` filled, the block store's population recorded, and the block
 *   discards merged in.
 */
async function withBlockHits(
  pages: Omit<SearchSelection, "blocks">,
  question: string,
  options: RetrievalOptions,
  queryVectors: QueryVectorSource,
): Promise<SearchSelection> {
  const source = options.blockSource;
  // No block index was consulted at all: `population.block_chunks` therefore stays unknown, and
  // that is a DIFFERENT payload from a store that was read and held nothing. No warning either —
  // a deployment with no block index is a supported answer, not a degradation.
  if (source === undefined) return { ...pages, blocks: [] };
  try {
    const ranked = await source.search({ resolveQueryVector: async (dimensions) => await queryVectors.get(dimensions), limit: BLOCK_TOP_K });
    return {
      ...pages,
      blocks: ranked.blocks,
      // The block store's OWN measurement, in its own slot: no other store's entry is touched.
      population: { ...pages.population, block_chunks: ranked.population },
      discards: mergeSearchDiscards(pages.discards, ranked.discards),
    };
  } catch (err) {
    // A read that FAILED is not a read that matched nothing: it classified no row, so every
    // bucket is zero while the population stays UNMEASURED (`null`, never `0`) and the failure
    // rides `warnings`. Those two facts together are what tell a caller the store was never
    // successfully read, which a discard record of zeros cannot say.
    return { ...pages, blocks: [], warnings: [...pages.warnings, blockSearchWarning(detailOf(err))] };
  }
}

/**
 * The warning one failed block read carries.
 *
 * The message names the cause (the failure's own text), the loss (no block hit is reported) and
 * what survived (the page results), because the two things a caller must decide from it are "can
 * I trust this answer" and "is it worth retrying".
 *
 * @param detail - The failure's own message.
 * @returns The warning the selection appends.
 */
function blockSearchWarning(detail: string): BlockSearchWarning {
  return {
    code: "block-search-unavailable",
    message: `The fenced-block index could not be read (${detail}), `
      + "so no block hit is reported beside these pages; the page results are unaffected.",
  };
}

/** The text of a caught error, for a warning that must say what went wrong. */
function detailOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Outcome of the v3 selection: ordered refs plus the ids dropped for staleness. */
interface SemanticSelection {
  refs: SelectedPageRef[];
  stalePageIds: PageId[];
  /** What the chunk and page levels threw away, before the fallback runs. */
  discards: SearchDiscardCounts;
  /** Set when the embedding call failed and selection degraded to zero refs. */
  warning?: SearchWarning;
}

/**
 * Attribute the entries a freshness walk dropped as `search_index` / `stale_entry`.
 *
 * A dropped entry is not an unknown key: the store holds it and the page is live, but
 * the row's recorded hash describes text that has since changed, which is a different
 * repair (rebuild that entry) from a key nothing resolves (drop it).
 *
 * @param discards - What the level already attributed.
 * @param stalePageIds - Ids the walk dropped; one count per drop, not per distinct id.
 * @returns The record with the stale drops added.
 */
function withStaleDiscards(
  discards: SearchDiscardCounts,
  stalePageIds: readonly PageId[],
): SearchDiscardCounts {
  return mergeSearchDiscards(discards, countSearchDiscards("search_index", "stale_entry", stalePageIds.length));
}

/**
 * Append an `embedding-entry-stale` warning when the read pipeline dropped any
 * store entry as stale (not-live / hash-mismatched), mirroring how a non-v3 load
 * surfaces `embedding-index-outdated`. A read-path signal only — the store is
 * repaired on the next compile, never mutated here.
 */
export function withStaleWarning(base: SearchWarning[], stalePageIds: PageId[]): SearchWarning[] {
  if (stalePageIds.length === 0) return base;
  return [
    ...base,
    {
      code: "embedding-entry-stale",
      message: "Some embedding entries are stale (their page changed or was removed); rebuild with the MCP tool `compile_wiki`.",
    },
  ];
}

/**
 * Run chunk-then-page retrieval, preserving public failure semantics by default.
 * Explicit fallback returns a structured warning, never a stdout diagnostic:
 * this library also serves the MCP stdio transport.
 */
async function selectViaEmbeddings(
  root: string,
  store: EmbeddingStoreV3,
  question: string,
  profile: LoadedProfile,
  options: RetrievalOptions,
  queryVectors?: QueryVectorSource,
): Promise<SemanticSelection> {
  try {
    return await rankLevels(root, store, question, profile, options, queryVectors);
  } catch (err) {
    // A wrong SPACE is not a failure of the embedding CALL. The opt-in below exists
    // to survive a request that could not complete; this one completed, and its
    // vectors cannot be compared with the store. Degrading it to a warning is the
    // "confidently and wrongly" answer the refusal was added to prevent, so it
    // escapes before the opt-in is consulted.
    if (err instanceof EmbeddingSpaceMismatchError) throw err;
    if (options.embeddingFailure !== "fallback") throw err;
    const message = err instanceof Error ? err.message : String(err);
    return {
      refs: [],
      stalePageIds: [],
      // A failed call attributed nothing: the counts a level had gathered died with it.
      discards: emptySearchDiscards(),
      warning: {
        code: "embedding-degraded",
        message: `Semantic retrieval embedding failed (${message}); degraded to LLM/index fallback selection.`,
      },
    };
  }
}

/**
 * The chunk level, then the page level, against one store and ONE query embedding.
 *
 * Split out of {@link selectViaEmbeddings} so the failure policy stays readable in one place
 * while the cascade stays a plain sequence: a level that finds nothing falls through, and the
 * query vector both levels score against comes from the caller's shared source.
 *
 * @param root - Absolute path to the wiki workspace root.
 * @param store - The loaded store the levels rank.
 * @param question - The query, embedded once per width by the shared source.
 * @param profile - Active profile, for the candidate prefilter.
 * @param options - Store and registry sources.
 * @param queryVectors - The query embedding shared with every other store this search ranks.
 * @returns The refs the cascade selected, and what it dropped.
 */
async function rankLevels(
  root: string,
  store: EmbeddingStoreV3,
  question: string,
  profile: LoadedProfile,
  options: RetrievalOptions,
  queryVectors?: QueryVectorSource,
): Promise<SemanticSelection> {
  const { hits: chunkHits, stalePageIds: chunkStale, discards: chunkDiscards } = await findRelevantChunksV3(
    root, store, "search", question, CHUNK_TOP_K, profile,
    options.registrySource, options.embeddingStoreSource, undefined, queryVectors,
  );
  const chunkOnly: SemanticSelection = { refs: chunkHitsToRefs(chunkHits), stalePageIds: chunkStale, discards: withStaleDiscards(chunkDiscards, chunkStale) };
  if (chunkHits.length > 0) return chunkOnly;
  // The page level needs `store.entries`, and a lightweight store deliberately
  // has none: it carries the header only. Falling through with `entries: []`
  // would quietly delete a whole level from the cascade, so the full store is
  // materialized here -- only on the rare path where chunk ranking found nothing.
  const pageStore = isMetaOnlyStore(store)
    ? await materializeForPages(root, options.embeddingStoreSource)
    : store;
  if (pageStore === null) return { ...chunkOnly, refs: [] };
  const { hits: pageHits, stalePageIds: pageStale, discards: pageDiscards } =
    await findRelevantPagesV3(root, pageStore, "search", question, EMBEDDING_TOP_K, profile, options.registrySource, queryVectors);
  // Same score the page ranking used (`PageHitV3.score`), carried through so the
  // ordering a caller sees is the ordering the pipeline chose.
  const stalePageIds = [...chunkStale, ...pageStale];
  const bothLevels = mergeSearchDiscards(chunkDiscards, pageDiscards);
  return { refs: pageHitsToRefs(pageHits), stalePageIds, discards: withStaleDiscards(bothLevels, stalePageIds) };
}

/**
 * Read the whole store, for the page-embedding level.
 *
 * Only reached when a lightweight store yielded no chunk hits. Returns null rather
 * than throwing: a page level that cannot be loaded degrades to the LLM/index
 * fallback, which is the branch the caller already takes for "no refs".
 *
 * The one exception is a mismatch, which is rethrown. The header that got us here
 * AGREED, so a full store that disagrees is the same refusal arriving one level
 * lower; returning null would erase it into "no refs", the empty answer this
 * pipeline must refuse to produce rather than report.
 *
 * @param root - Wiki root, used when the store lives on disk.
 * @param source - Backend to read from; undefined reads the file.
 * @returns The full store, or null when it cannot be read.
 * @throws {@link EmbeddingSpaceMismatchError} when the store names another embedding space.
 */
async function materializeForPages(
  root: string,
  source: RetrievalOptions["embeddingStoreSource"],
): Promise<EmbeddingStoreV3 | null> {
  try {
    const outcome = await loadEmbeddingsForSearch(root, source);
    return outcome.store ?? null;
  } catch (err) {
    if (err instanceof EmbeddingSpaceMismatchError) throw err;
    return null;
  }
}

/** Render a surface candidate as a selector bullet keyed by its QUALIFIED pageId. */
function renderCandidate(candidate: SurfaceCandidate): string {
  return `- **${candidate.pageId}**: ${candidate.title} — ${candidate.summary}`;
}

/**
 * LLM fallback selection over LIVE surface-eligible candidates (NOT the rendered
 * index): opted-out/both-false typed pages are never enumerated (privacy), and
 * each candidate is keyed by its qualified pageId so picks resolve to the right
 * namespace (a saved query → queries/<slug>, a typed page → <type>/<slug>) and
 * same-slug pages never collapse.
 *
 * A returned token that is not a KNOWN candidate pageId is dropped — never
 * fabricated into `concepts/<token>` (the old leak/mis-key bug).
 *
 * @param root - Absolute path to the wiki workspace root.
 * @param question - The query the model selects pages for.
 * @param surface - Retrieval surface whose flag gates typed candidates.
 * @param profile - Active loaded profile (entity types + directories).
 * @returns Resolved pageId-keyed refs plus the model's reasoning.
 */
export async function selectFallbackRefs(
  root: string,
  question: string,
  surface: "search" | "context",
  profile: LoadedProfile,
  pageScope?: readonly string[],
  source?: RegistryPageSource,
): Promise<{ refs: SelectedPageRef[]; reasoning: string }> {
  const { refs, reasoning } = await selectFallbackSelection(root, question, surface, profile, pageScope, source);
  // The discard count stays INTERNAL to this projection: callers pin this exact shape.
  return { refs, reasoning };
}

/** What the fallback selector resolved, and how many of its picks named no candidate. */
interface FallbackSelection {
  refs: SelectedPageRef[];
  reasoning: string;
  discardedKeys: number;
}

/**
 * The fallback selection itself, attribution included (see {@link selectFallbackRefs}).
 *
 * @param root - Absolute path to the wiki workspace root.
 * @param question - The query the model selects pages for.
 * @param surface - Retrieval surface whose flag gates typed candidates.
 * @param profile - Active loaded profile (entity types + directories).
 * @param pageScope - Optional page ids the selector may offer.
 * @param source - Registry page source, when rows back the corpus.
 * @returns The refs, the reasoning, and the count of picks that resolved to nothing.
 */
async function selectFallbackSelection(
  root: string,
  question: string,
  surface: "search" | "context",
  profile: LoadedProfile,
  pageScope?: readonly string[],
  source?: RegistryPageSource,
): Promise<FallbackSelection> {
  const namespaces = ["concepts", ...Object.keys(profile.profile.entities)];
  const dirs = buildNamespaceDirs(profile.profile);
  const eligible = await buildSurfaceEligibleCandidates(root, surface, namespaces, dirs, profile, source);
  // D-GROUNDING-SCOPE: a scoped caller may only be offered in-scope pages, here too.
  const candidates = pageScope === undefined ? eligible : eligible.filter((candidate) => pageScope.includes(candidate.pageId));
  if (candidates.length === 0) {
    return { refs: [], reasoning: "No eligible pages.", discardedKeys: 0 };
  }
  const rendered = candidates.map(renderCandidate).join("\n");
  const { pages, reasoning } = await selectPages(question, rendered);
  const byPageId = new Map(candidates.map((c) => [c.pageId, c]));
  const refs = pages
    .map((token) => byPageId.get(token))
    .filter((c): c is SurfaceCandidate => c !== undefined)
    // No `score`: index selection picks pages with an LLM over the live index and
    // computes no similarity, so the ref omits the key rather than carrying a 0.
    .map((c) => ({ pageId: c.pageId, slug: c.slug, title: c.title, kind: "index" as const }));
  // Every token the selector returned and this map did not resolve is a discarded key:
  // it named no candidate, so it reached no page and the caller must be able to see it.
  return { refs, reasoning, discardedKeys: pages.length - refs.length };
}

/**
 * Resolve relevant page slugs for a question — the bare-slug compatibility shim.
 * Internally runs the v3 pipeline and projects each ref to its slug, preserving
 * the legacy `string[]` return contract.
 *
 * @param root - Absolute path to the wiki workspace root.
 * @param question - The query used to rank pages.
 * @returns Ordered list of relevant page slugs.
 */
export async function pickSearchSlugs(root: string, question: string): Promise<string[]> {
  const { refs } = await pickSearchRefs(root, question);
  return refs.map((ref) => ref.slug);
}

/**
 * Load full content for selected refs from the LIVE files via the confined
 * registry loader (S12 — never store-cached text), skipping any that resolve to
 * an absent / out-of-tree page.
 *
 * @param root - Absolute path to the wiki workspace root.
 * @param refs - Selected page refs to hydrate.
 * @returns Populated page records for all found pages.
 */
export async function loadSelectedRefs(
  root: string,
  refs: SelectedPageRef[],
  source?: RegistryPageSource,
): Promise<PageRecord[]> {
  const profile = await loadProfile(root);
  const namespaceDirs = buildNamespaceDirs(profile.profile);
  return loadSelectedPagesByPageId(root, refs.map((r) => r.pageId), namespaceDirs, source);
}

/**
 * Like {@link loadSelectedRefs}, but pair each hydrated record with the qualified
 * `pageId` it came from (same confined read, same absent/out-of-tree dropping).
 * Used by the answer-grounding path so each page renders under its namespaced id
 * (a `concepts/foo` and a `papers/foo` stay distinguishable to the answer LLM).
 *
 * @param root - Absolute path to the wiki workspace root.
 * @param refs - Selected page refs to hydrate.
 * @returns `{pageId, record}` pairs for all found pages.
 */
export async function loadSelectedRefRecords(
  root: string,
  refs: SelectedPageRef[],
  source?: RegistryPageSource,
): Promise<PageRecordWithId[]> {
  const profile = await loadProfile(root);
  const namespaceDirs = buildNamespaceDirs(profile.profile);
  return loadPageRecordPairsByPageId(root, refs.map((r) => r.pageId), namespaceDirs, source);
}
