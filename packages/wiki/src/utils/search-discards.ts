/**
 * Per-`(store, reason)` attribution of the rows and keys a search read DISCARDS (S2).
 *
 * ## Why a bucket map and not a count
 *
 * "Four rows did not make it" is not actionable: a withdrawn source's rows, a key the
 * selector invented, and an index entry whose text moved on all need different repairs,
 * and the first two are the same repair only if you already know which was which. So
 * every discard lands in a bucket named by the STORE it was addressed to and the REASON
 * it left, and there is no total anywhere: a total is the one shape that lets a caller
 * read "4" and stop asking why.
 *
 * ## Why the record is always FULL
 *
 * Every bucket is present on every search, at zero when nothing landed in it. An absent
 * key and a zero mean different things to a client — absent reads as "this build does
 * not attribute that store", zero reads as "attributed, nothing dropped" — and a sparse
 * map cannot tell them apart. The cost is three numbers a store, which is nothing next
 * to a caller that silently aggregates over a key that vanished.
 *
 * ## The stores
 *
 * `page_body` is the live page store a read enumerates and hydrates (the page records
 * the registry resolves, body included); `search_index` is the embedding store, whether
 * it lives in a file or in a Stack's rows; `block_chunks` is the fenced-block index
 * (`wiki.fenced_block_chunks`), which a search reads for block hits beside its pages.
 * These are the three stores a search read can drop FROM today. The rendered artifact is
 * not read by this path and so is not a bucket: a key for a store nothing reads would
 * report coverage that does not exist.
 *
 * ## The reasons
 *
 * - `unknown_key` — a key named nothing the store holds or the registry knows.
 * - `source_retracted` — the row's source was retracted, so the row is not servable.
 *   No producer on the page path yet: a retracted source's pages and their index rows
 *   are already gone by the time a search reads them, so this bucket is reported at
 *   zero rather than guessed at. The block-path reader is its producer.
 * - `stale_entry` — the row exists but its recorded hash no longer describes live text,
 *   which is the drop the `embedding-entry-stale` warning already reports.
 * - `vector_missing` — the row is servable but carries no vector yet (the block index
 *   writes NULL at capture and an embedding pass fills it later), so a similarity read
 *   cannot rank it. Reported instead of omitted: a row that appears in neither the
 *   answer nor a count is the unattributed discard this record forbids.
 */

/** The store a discarded row or key was addressed to. */
export type SearchDiscardStore = "page_body" | "search_index" | "block_chunks";

/** Why a row or key was discarded. */
export type SearchDiscardReason = "unknown_key" | "source_retracted" | "stale_entry" | "vector_missing";

/** Discards keyed by store, then by reason. Never a total: the split IS the report. */
export type SearchDiscardCounts = Record<SearchDiscardStore, Record<SearchDiscardReason, number>>;

/** Every store a bucket exists for, in report order. */
const SEARCH_DISCARD_STORES = ["page_body", "search_index", "block_chunks"] as const;

/** Every reason a bucket exists for, in report order. */
const SEARCH_DISCARD_REASONS = ["unknown_key", "source_retracted", "stale_entry", "vector_missing"] as const;

/**
 * The record a search that discarded nothing carries: every bucket, at zero.
 *
 * @returns A fresh full record, safe to mutate before it is returned to a caller.
 */
export function emptySearchDiscards(): SearchDiscardCounts {
  const counts = {} as SearchDiscardCounts;
  for (const store of SEARCH_DISCARD_STORES) {
    counts[store] = {} as Record<SearchDiscardReason, number>;
    for (const reason of SEARCH_DISCARD_REASONS) counts[store][reason] = 0;
  }
  return counts;
}

/**
 * A full record with exactly one bucket set, for a read that discarded one kind of row.
 *
 * @param store - Store the discarded rows were addressed to.
 * @param reason - Why they were discarded.
 * @param count - How many were discarded.
 * @returns The full record, every other bucket at zero.
 */
export function countSearchDiscards(
  store: SearchDiscardStore,
  reason: SearchDiscardReason,
  count: number,
): SearchDiscardCounts {
  const counts = emptySearchDiscards();
  counts[store][reason] = count;
  return counts;
}

/**
 * Add several reads' records bucket by bucket.
 *
 * Buckets are added, never collapsed: chunk-level and page-level reads of the SAME
 * store and reason are the same bucket by definition, and two stores keep two counts.
 *
 * @param parts - Records to add, in any order.
 * @returns The full record, every bucket the sum of its parts.
 */
export function mergeSearchDiscards(...parts: readonly SearchDiscardCounts[]): SearchDiscardCounts {
  const merged = emptySearchDiscards();
  for (const part of parts) {
    for (const store of SEARCH_DISCARD_STORES) {
      for (const reason of SEARCH_DISCARD_REASONS) merged[store][reason] += part[store][reason];
    }
  }
  return merged;
}
