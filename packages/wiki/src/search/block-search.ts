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
 * ## Why the withheld count lands in `block_chunks`
 *
 * The discarded rows are block-index rows, so the store named for them is `block_chunks` --
 * the third bucket beside `page_body` (the live page store) and `search_index` (the embedding
 * store). Attributing them to `search_index` reported a drop from a store this read never
 * touches, which is the kind of number a caller cannot act on. `source_retracted` is the
 * reason, and this reader is its producer: the page path cannot attribute it, because a
 * retracted source's pages and index rows are already gone before a page read runs, so that
 * path sees "no such key" and cannot tell it apart from a key that never existed. Here the
 * rows are still present and the mark is still readable, so the reason is observed rather
 * than guessed.
 *
 * The unit is the ROW, matching `stale_entry` on the page path: one withheld chunk of text is
 * one discard, while a per-source count would hide how much text the read actually dropped.
 *
 * ## What a block SEARCH adds on top of the candidate read
 *
 * {@link readServableBlockChunks} answers "which rows may be served" and ranks nothing: the
 * block index's `vector` is filled by a later pass, and on a corpus that pass has not run
 * every row is NULL. {@link searchBlockChunks} is the ranking read the tools call, and it is
 * additive to the candidate read rather than a second exclusion query: the same statement
 * decides which rows are servable, and the ranking statement is intersected with that answer.
 * A row the candidate read withheld therefore cannot come back through it, whatever the
 * similarity numbers say.
 */
import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";

import { bindStack } from "../utils/embeddings-tenant.js";
import { toVectorLiteral } from "../utils/embeddings-database-write.js";
import {
  countSearchDiscards,
  measuredPopulation,
  mergeSearchDiscards,
  type SearchDiscardCounts,
  type StorePopulation,
} from "../utils/search-discards.js";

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

/** What one block-path read discards, the rows it may serve, and the rows it read. */
interface ClassifiedRead {
  /** Candidate rows whose source is live, in the read's stable order. */
  served: CandidateRow[];
  /** What this read withheld, keyed by store and then by reason; always present and FULL. */
  discards: SearchDiscardCounts;
  /** Every candidate row the query returned for this Stack, served or attributed away. */
  considered: number;
}

/** One candidate as the join returns it, with its source's live/retracted state beside it. */
interface CandidateRow extends Record<string, unknown> {
  source_identity: string;
  content_hash: string;
  occurrence: number;
  chunk_index: number;
  text: string;
  /** What the block IS, from the block row: `code` or `diagram`. */
  kind: string;
  /** The fence's language tag, or null when the opening line named none. */
  lang: string | null;
  /** `true` when this chunk has a vector the similarity read can rank. */
  has_vector: boolean;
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
 * The join to `wiki.fenced_blocks` is what makes a hit READABLE: `kind` and `lang` are the
 * block's, not the chunk's, and a model that is handed a piece of text without them cannot
 * tell a `ts` snippet from a prose page. The join is on the FULL block key, which is the
 * chunk table's own foreign key target, so it is one row per chunk by database rule.
 *
 * @param db - The database handle.
 * @param stackId - Tenant whose block chunks to read.
 * @returns The servable rows plus the attribution of everything withheld.
 */
export async function readServableBlockChunks(db: DatabaseHandle, stackId: string): Promise<BlockSearchRead> {
  const read = await readClassifiedCandidates(db, stackId);
  return { chunks: read.served.map(toServable), discards: read.discards };
}

/**
 * Enumerate this Stack's block chunks and split them into servable rows and attributed drops.
 *
 * The ONE exclusion statement: both the candidate read and the ranking read take their rows
 * from here, so no second query can disagree with it about which rows a search may serve.
 *
 * @param db - The database handle.
 * @param stackId - Tenant whose block chunks to read.
 * @returns Servable rows plus the full discard record.
 */
async function readClassifiedCandidates(db: DatabaseHandle, stackId: string): Promise<ClassifiedRead> {
  return db.transaction(async (tx): Promise<ClassifiedRead> => {
    await bindStack(tx, stackId);
    const rows = await tx.execute<CandidateRow>(sql`
      select c.source_identity, c.content_hash, c.occurrence, c.chunk_index, c.text,
             b.kind, b.lang, c.vector is not null as has_vector,
             sd.retracted_at is null as source_live
      from wiki.fenced_block_chunks c
      join wiki.fenced_blocks b
        on b.stack_id = c.stack_id
       and b.source_identity = c.source_identity
       and b.content_hash = c.content_hash
       and b.occurrence = c.occurrence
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
 * `considered` is counted HERE, from the rows the query returned, rather than derived from the
 * discards afterwards: a denominator reconstructed from the buckets would be a number no read ever
 * measured, and the buckets are exactly what a bug in this split would corrupt.
 *
 * @param rows - Candidate rows, source state included.
 * @returns Servable rows, the full discard record, and how many rows were read.
 */
function classifyCandidates(rows: readonly CandidateRow[]): ClassifiedRead {
  const served: CandidateRow[] = [];
  let retracted = 0;
  let unknownSource = 0;
  for (const row of rows) {
    if (row.source_live === null) unknownSource += 1;
    else if (row.source_live) served.push(row);
    else retracted += 1;
  }
  const discards = mergeSearchDiscards(
    countSearchDiscards("block_chunks", "source_retracted", retracted),
    countSearchDiscards("block_chunks", "unknown_key", unknownSource),
  );
  return { served, discards, considered: rows.length };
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

/** One ranked block hit: a block chunk a search may serve, and how near the query it sat. */
export interface BlockHit {
  /** Source that stated the block. */
  sourceIdentity: string;
  /** SHA-256 of the WHOLE block this chunk is a piece of. */
  contentHash: string;
  /** Which occurrence of those bytes within that source, from 1. */
  occurrence: number;
  /** This piece's ordinal within the block, from 0. */
  chunkIndex: number;
  /** The piece's bytes. */
  text: string;
  /**
   * What the block IS: `code` or `diagram`, from the block row.
   *
   * Carried because the text alone cannot be read: a model that receives a fragment with no
   * kind cannot tell a `ts` snippet from a prose page, which is the difference between a hit
   * it can cite as code and one it will paraphrase as prose.
   */
  kind: string;
  /** The fence's language tag exactly as the source wrote it, or null when it named none. */
  lang: string | null;
  /** Cosine similarity between the query embedding and this chunk's, -1..1, higher nearer. */
  score: number;
}

/** What one block search returns: ranked hits, what the read withheld, and what it read (S2, S4). */
export interface BlockSearchResult {
  /** Ranked hits, nearest first. Empty when nothing could be ranked. */
  blocks: BlockHit[];
  /** What this read withheld, keyed by store and then by reason; always present and FULL. */
  discards: SearchDiscardCounts;
  /**
   * The block store's rows: how many this read enumerated, and how many it could serve.
   *
   * `considered` is every chunk row the store held for this Stack; `returned` is the rows that
   * survived every attribution rule, which is what the similarity read was allowed to rank. The
   * per-reason discards partition `considered - returned` exactly:
   *
   *     considered - returned
   *       === discards.block_chunks.source_retracted
   *         + discards.block_chunks.unknown_key
   *         + discards.block_chunks.vector_missing
   *
   * `returned` is NOT `blocks.length`, for two reasons. The ranking ends in `slice(0, limit)` with
   * the limit its caller supplies, so `blocks` may hold fewer entries than `returned`: truncating
   * a ranking is a policy decision, not a row this store discarded. And a rankable row the
   * similarity read does not answer -- a write landing between the two statements -- is dropped by
   * the ranking without a bucket of its own, so `returned` counts rows ADMITTED TO RANKING, never
   * rows answered in `blocks`. Counting hits as `returned` would make the partition close at one
   * limit and break at another, which is the defect one level down from the one this field exists
   * to fix (`stale_entry` is always 0 on this path: a chunk row's hash is not compared with live
   * text here, so it is reported rather than implied).
   */
  population: StorePopulation;
}

/** How one block search gets the query embedding, and how many hits it may return. */
export interface BlockSearchQuery {
  /**
   * Resolve the query embedding at the given width -- ONCE, and only when a row can be ranked.
   *
   * A callback rather than a vector because the block index writes NULL at capture and an
   * embedding pass fills it later: on a corpus that pass has not run, every row is a
   * `vector_missing` discard and there is nothing to score, so a caller that embedded up front
   * would buy a provider request it can never use.
   */
  resolveQueryVector: (dimensions: number) => Promise<number[]>;
  /** Maximum hits to return. */
  limit: number;
}

/**
 * The block index as a search reaches it.
 *
 * Declared here, beside the read it wraps, so a caller that supplies one never has to import
 * the dimensions graph -- and a caller with no Stack supplies none at all.
 */
export interface BlockSearchSource {
  /**
   * Rank this Stack's servable block chunks against one query.
   *
   * @param query - How to obtain the query embedding, and how many hits to return.
   * @returns The ranked hits plus the discard record for the block store.
   */
  search(query: BlockSearchQuery): Promise<BlockSearchResult>;
}

/** The width the block index's vector column declares; the schema's, not a store header's. */
const BLOCK_CHUNK_VECTOR_WIDTH = 768;

/** One similarity row as Postgres answers it. */
interface SimilarityRow extends Record<string, unknown> {
  source_identity: string;
  content_hash: string;
  occurrence: number;
  chunk_index: number;
  similarity: string | number;
}

/**
 * Rank this Stack's servable block chunks against one query embedding (S1, S2, S4).
 *
 * ## Why the candidates and the similarities are two reads
 *
 * The exclusion read decides WHICH rows may be served and this one decides how near the query
 * they sit, and they cannot be one statement: the query vector is a model call, and a model
 * call must never run inside a transaction that reads rows (`utils/block-chunk-embeddings.ts`
 * states the same boundary for the pass that fills the column). So the ranked pool is
 * INTERSECTED with the servable set afterwards -- a row the exclusion withheld cannot come
 * back through the similarity numbers, whatever they say.
 *
 * ## Why a NULL vector is counted rather than dropped
 *
 * A servable row with no vector yet is not rankable, and returning only the embedded rows
 * would leave it in neither the answer nor a count. It lands in
 * `block_chunks` / `vector_missing`, one count per row, which is the state an operator can act
 * on: run the embedding pass.
 *
 * ## Why the population rides EVERY return path
 *
 * A read that ranked nothing still READ the store, and saying so is the whole point of the
 * field: `{ considered: 0, returned: 0 }` is "read, holds nothing" and `{ considered: n,
 * returned: 0 }` is "read, everything attributed away", while only a read that never ran -- or
 * threw -- reports nulls. So the early return carries it too, and `returned` counts the rows
 * that survived attribution, never the hits the caller's limit left standing.
 *
 * @param db - The database handle.
 * @param stackId - Tenant whose block chunks to rank.
 * @param query - How to obtain the query embedding, and the hit limit.
 * @returns The ranked hits, the full discard record, and the rows the store held.
 */
async function searchBlockChunks(
  db: DatabaseHandle,
  stackId: string,
  query: BlockSearchQuery,
): Promise<BlockSearchResult> {
  const read = await readClassifiedCandidates(db, stackId);
  const rankable = read.served.filter((row) => row.has_vector);
  const discards = mergeSearchDiscards(
    read.discards,
    countSearchDiscards("block_chunks", "vector_missing", read.served.length - rankable.length),
  );
  const population = measuredPopulation(read.considered, rankable.length);
  // Nothing to score, so nothing is embedded: an unembedded corpus costs no provider request.
  if (rankable.length === 0) return { blocks: [], discards, population };
  const queryVector = await query.resolveQueryVector(BLOCK_CHUNK_VECTOR_WIDTH);
  const similarities = await readSimilarities(db, stackId, queryVector);
  return { blocks: rankServableRows(rankable, similarities, query.limit), discards, population };
}

/**
 * Build the block search a reader calls for one Stack.
 *
 * @param db - The database handle.
 * @param stackId - Tenant whose block chunks to search.
 * @returns The source a search supplies to the selection path.
 */
export function createBlockSearchSource(db: DatabaseHandle, stackId: string): BlockSearchSource {
  return { search: async (query) => await searchBlockChunks(db, stackId, query) };
}

/**
 * Read the cosine similarity of every EMBEDDED block chunk to the query vector.
 *
 * The vectors stay in the database: `embeddings-rank-sql.ts` measured the alternative --
 * fetching a Stack's vectors back to score them in Node -- at more than the whole query, and
 * a block index is no cheaper per row than a page index.
 *
 * @param db - The database handle.
 * @param stackId - Tenant whose block chunks to rank.
 * @param queryVector - The embedded query, width-checked by the caller.
 * @returns One row per embedded block chunk, its block key and its similarity.
 */
async function readSimilarities(
  db: DatabaseHandle,
  stackId: string,
  queryVector: readonly number[],
): Promise<SimilarityRow[]> {
  const literal = toVectorLiteral(queryVector);
  return db.transaction(async (tx) => {
    await bindStack(tx, stackId);
    return tx.execute<SimilarityRow>(sql`
      select c.source_identity, c.content_hash, c.occurrence, c.chunk_index,
             1 - (c.vector <=> ${literal}::vector) as similarity
      from wiki.fenced_block_chunks c
      where c.stack_id = ${stackId} and c.vector is not null
    `);
  });
}

/**
 * Join the servable rows to their similarities and keep the nearest `limit`.
 *
 * Only rows present in BOTH answers become hits, which is what makes the exclusion binding:
 * a row can be withheld there and present here, never the reverse. Ties break on the block key
 * so the same query returns the same order twice.
 *
 * @param rankable - Servable rows that carry a vector.
 * @param similarities - The similarity read's rows.
 * @param limit - Maximum hits to return.
 * @returns Ranked hits, nearest first.
 */
function rankServableRows(
  rankable: readonly CandidateRow[],
  similarities: readonly SimilarityRow[],
  limit: number,
): BlockHit[] {
  const byKey = new Map(similarities.map((row) => [blockKey(row), Number(row.similarity)]));
  const scored = rankable
    .map((row) => ({ row, score: byKey.get(blockKey(row)) }))
    .filter((entry): entry is { row: CandidateRow; score: number } => entry.score !== undefined)
    .sort((left, right) => right.score - left.score || blockKey(left.row).localeCompare(blockKey(right.row)));
  return scored.slice(0, Math.max(limit, 0)).map((entry) => toBlockHit(entry.row, entry.score));
}

/**
 * The identity one candidate row is keyed by, for joining two reads of the same table.
 *
 * `content_hash` is hex, so the separator cannot occur inside a component.
 *
 * @param row - A row carrying the block's key and the chunk's ordinal.
 * @returns The composite key.
 */
function blockKey(row: SimilarityRow | CandidateRow): string {
  return `${row.source_identity}|${row.content_hash}|${row.occurrence}|${row.chunk_index}`;
}

/**
 * Project one ranked row onto the shape a caller reads.
 *
 * @param row - Candidate row whose source is live and whose vector was ranked.
 * @param score - The cosine similarity the ranking produced.
 * @returns The block hit.
 */
function toBlockHit(row: CandidateRow, score: number): BlockHit {
  return { ...toServable(row), kind: row.kind, lang: row.lang, score };
}
