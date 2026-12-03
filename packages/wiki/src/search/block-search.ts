/**
 * @file packages/wiki/src/search/block-search.ts
 * @description The block-path read seam: which block chunks a search may serve, and what it withheld.
 *
 * ## What this reads
 *
 * It enumerates the block chunk rows of ONE Stack -- `wiki.fenced_block_chunks`, cut by capture
 * from the blocks `wiki.fenced_blocks` holds -- and answers the subset a block search may serve,
 * plus the per-`(store, reason)` attribution of the rows it did not serve (S2). It performs no
 * ranking: `vector` is still NULL on this branch, so similarity search over block chunks is a
 * later pass's job, and this seam is what that pass reads its candidates from.
 *
 * ## Why exclusion is keyed on `source_identity`, and on nothing else
 *
 * Every chunk row names its source, because the block index's key is the BLOCK's identity --
 * `(stack_id, source_identity, content_hash, occurrence)`, extended by the chunk ordinal (S5).
 * The live/retracted state of a source lives on `wiki.source_documents`, joined here on
 * `(stack_id, source_identity)`: exactly the columns the row already carries.
 *
 * The two implementations this one exists to reject, and why each is wrong:
 *
 * - **On `content_hash`.** The hash is sha256 of the block BYTES, so two sources quoting the same
 *   snippet share it. Excluding every row whose hash matched a withdrawn source's hash would hide
 *   a LIVE source's identical block. The key names the source too, so that collapse never happens
 *   here.
 * - **On the `wiki.removed_fenced_blocks` tombstone.** A tombstone records an occurrence the body
 *   stopped stating; a retraction writes none, and the table cascades away with its source row. A
 *   reader that leans on it answers neither the ordinary retracted case nor the colliding one.
 *
 * Retraction on this base is the `retracted_at` mark, not a delete: the source row and its block
 * rows survive it, which is precisely why this reader is load-bearing today rather than a
 * formality. If a later lifecycle task removes the rows inside the retraction transaction, this
 * exclusion becomes the second line of defence and its count an honest zero -- a row already gone
 * is not a row this read discarded.
 *
 * ## Why the withheld count lands in `search_index` / `source_retracted`
 *
 * The discarded rows are index rows, not page bodies, so `search_index` -- the store S4 names as
 * "search index" and the bucket the page path already uses for the embedding store -- is their
 * home; `page_body` would claim a page store dropped them, and nothing here reads a page body.
 * `source_retracted` is the reason, and this reader is its producer: the page path cannot attribute
 * it, because a retracted source's pages and index rows are already gone before a page read runs,
 * so that path sees "no such key" and cannot tell it apart from a key that never existed. Here the
 * rows are still present and the mark is still readable, so the reason is observed rather than
 * guessed. No store or reason key is added: the pinned set is complete for this read.
 *
 * The unit is the ROW, matching `stale_entry` on the page path: one withheld chunk of text is one
 * discard, while a per-source count would hide how much text the read actually dropped.
 */
import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";

import { bindStack } from "../utils/embeddings-tenant.js";
import { countSearchDiscards, mergeSearchDiscards, type SearchDiscardCounts } from "../utils/search-discards.js";

/** One block chunk a block search may serve, identified by its block's key plus its ordinal. */
export interface ServableBlockChunk {
  /** Source that stated the block; the column the exclusion is keyed on. */
  sourceIdentity: string;
  /** SHA-256 of the WHOLE block, not of this chunk: the block's identity, not a chunk's. */
  contentHash: string;
  /** Which occurrence of those bytes within that source, from 1. */
  occurrence: number;
  /** This piece's ordinal within the block, from 0. */
  chunkIndex: number;
  /** The piece's bytes, cut on the block's own line boundaries. */
  text: string;
}

/** What one block-path read serves, and what it discarded on the way (S2). */
export interface BlockSearchRead {
  /** Rows a block search may serve, in a stable order. */
  chunks: ServableBlockChunk[];
  /** What this read withheld, keyed by store and then by reason; always present and FULL. */
  discards: SearchDiscardCounts;
}

/** One candidate as the join returns it, with its source's live/retracted state beside it. */
interface CandidateRow extends Record<string, unknown> {
  source_identity: string;
  content_hash: string;
  occurrence: number;
  chunk_index: number;
  text: string;
  /** `true` when the source row exists and is not retracted; `null` when it does not exist. */
  source_live: boolean | null;
}

/**
 * Read the block chunks this Stack may serve, excluding every withdrawn source.
 *
 * Runs on its own transaction because the tenant binding is TRANSACTION-LOCAL
 * (`set_config(..., true)`): issued on the bare handle it would be discarded, the row-level
 * policy would match nothing, and the read would come back empty for a Stack that genuinely
 * holds blocks. `stack_id` is also stated explicitly, as a second guard rather than a substitute.
 *
 * @param db - The database handle.
 * @param stackId - Tenant whose block chunks to read.
 * @returns The servable rows plus the attribution of everything withheld.
 */
export async function readServableBlockChunks(db: DatabaseHandle, stackId: string): Promise<BlockSearchRead> {
  return db.transaction(async (tx): Promise<BlockSearchRead> => {
    await bindStack(tx, stackId);
    const rows = await tx.execute<CandidateRow>(sql`
      select c.source_identity, c.content_hash, c.occurrence, c.chunk_index, c.text,
             sd.retracted_at is null as source_live
      from wiki.fenced_block_chunks c
      left join wiki.source_documents sd
        on sd.stack_id = c.stack_id
       and sd.source_identity = c.source_identity
      where c.stack_id = ${stackId}
      order by c.source_identity asc, c.content_hash asc, c.occurrence asc, c.chunk_index asc
    `);
    return classifyCandidates(rows);
  });
}

/**
 * Split the join's rows into the servable ones and the attributed reasons they did not make it.
 *
 * The LEFT JOIN is deliberate over an inner one. A chunk row's source always exists -- the chunk's
 * foreign key to `wiki.fenced_blocks` and that table's to `wiki.source_documents` see to it, with
 * cascade -- so the `null` branch is unreachable by database rule. It is still counted, under
 * `unknown_key`, because the alternative is a total partition with a silent hole in it: a row that
 * appears in neither the answer nor a count is exactly the unattributed discard S2 forbids.
 *
 * @param rows - Candidate rows, source state included.
 * @returns Servable rows, and the full discard record.
 */
function classifyCandidates(rows: readonly CandidateRow[]): BlockSearchRead {
  const chunks: ServableBlockChunk[] = [];
  let retracted = 0;
  let unknownSource = 0;
  for (const row of rows) {
    if (row.source_live === null) unknownSource += 1;
    else if (row.source_live) chunks.push(toServable(row));
    else retracted += 1;
  }
  const discards = mergeSearchDiscards(
    countSearchDiscards("search_index", "source_retracted", retracted),
    countSearchDiscards("search_index", "unknown_key", unknownSource),
  );
  return { chunks, discards };
}

/**
 * Project one database row onto the served shape.
 *
 * @param row - Candidate row whose source is live.
 * @returns The row as a block search consumes it.
 */
function toServable(row: CandidateRow): ServableBlockChunk {
  return {
    sourceIdentity: row.source_identity,
    contentHash: row.content_hash,
    occurrence: row.occurrence,
    chunkIndex: row.chunk_index,
    text: row.text,
  };
}
