/**
 * @file packages/wiki/src/utils/block-chunk-embeddings.ts
 * @description The embeddings pass that fills `wiki.fenced_block_chunks.vector`.
 *
 * ## Why the column is NULL after capture, and who fills it
 *
 * `captureSourceBlocks` (`utils/fenced-blocks-store.ts`) runs INSIDE the caller's
 * transaction -- the one that wrote the source row -- so it may not acquire a model call: a
 * provider request is unbounded in time and is allowed to fail, and either would take the
 * capture down with it. It therefore writes `vector` NULL, and this module fills it later.
 * NULL is the honest "not embedded yet": a zero vector is a real value with a wrong distance
 * to every query, while a NULL is not indexed by HNSW at all and is absent from similarity
 * search rather than ranked badly.
 *
 * That is the same split the page path already has: the compile writes pages, and
 * `refreshEmbeddingsDrainingPending` embeds them afterwards (`utils/embeddings-refresh.ts`).
 * The blocks live in their own table, so they need their own pass, but the boundary is the
 * same one and it is not negotiable.
 *
 * ## The three steps, and the boundary between them
 *
 * 1. {@link readPendingBlockChunks} opens a SHORT read-only transaction and returns the rows
 *    whose `vector` IS NULL. Every tenant-scoped reader binds the Stack here because the
 *    binding is TRANSACTION-LOCAL (`set_config(..., true)`): issued on the bare handle it
 *    would be discarded, the row-level policy would match nothing, and the pass would find
 *    no work for a Stack that genuinely holds blocks.
 * 2. The model call happens with NO transaction open. This is the property this module
 *    exists for, and it is what makes a failed embed a retry rather than a rollback.
 * 3. {@link writeBlockChunkVectors} opens a second transaction and writes the vectors.
 *
 * A pass that embedded inside the capture or the compile transaction would satisfy every
 * happy path and fail exactly the case this exists to keep: a provider failure would lose
 * the captured rows with it.
 *
 * ## Why this is idempotent, and how that is stated rather than assumed
 *
 * The read filters on `vector is null`, so a run after a successful one finds no work: it
 * makes no provider request and writes nothing. The write is an UPDATE keyed by the row's
 * full primary key -- never an INSERT -- so a run cannot duplicate a chunk row, and the
 * number of rows is always exactly what capture produced. A second run is therefore a no-op
 * in the strong sense: same rows, same bytes, zero requests.
 *
 * ## Why the UPDATE also matches the text it embedded
 *
 * The read and the write are separated by an unbounded provider call, and a capture may
 * commit in between: it can rewrite a chunk's text and null its vector in one upsert
 * (`utils/fenced-blocks-store.ts`). Writing the vector computed from the OLD text onto the
 * NEW text would store a vector of a sentence the row no longer holds -- a stale answer that
 * ranks correctly and means nothing. Matching `text` too makes that write a no-op, leaving
 * the row NULL for the next pass to embed from its current bytes.
 */
import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";

import { embeddingsDisabled } from "./embeddings-config.js";
import {
  embedWorkItems,
  handleSafeEmbeddingFailure,
  makeCountingProvider,
  resolveEmbedBatchSize,
} from "./embeddings-batch.js";
import { toVectorLiteral } from "./embeddings-database-write.js";
import { getActiveEmbeddingProviderName, getEmbeddingProvider } from "./embedding-provider.js";
import { bindStack } from "./embeddings-tenant.js";
import { verbose } from "./output.js";

/**
 * The width `wiki.fenced_block_chunks.vector` declares.
 *
 * Checked here, before the database sees a value, for the reason the page writer checks its
 * own column: `vector(N)` rejects a mismatched vector with a Postgres error naming neither
 * the provider nor the schema, and this pass degrades to a warning -- so a misconfigured
 * provider would look like "similarity search quietly finds nothing".
 */
const BLOCK_CHUNK_VECTOR_WIDTH = 768;

/** Where the pass reads its pending rows from and writes its vectors to. */
export interface BlockChunkEmbeddingTarget {
  /** The run's database handle. */
  readonly db: DatabaseHandle;
  /** Stack whose block chunks are filled. */
  readonly stackId: string;
}

/** What one pass did, in the units an operator can compare against its own corpus. */
export interface BlockChunkEmbeddingReport {
  /** Block chunks this pass embedded. Zero for a run with nothing pending. */
  readonly chunks: number;
  /** Provider requests those embeddings cost. Zero when nothing was attempted. */
  readonly requests: number;
}

/** One chunk row awaiting a vector, with the identity the write is keyed on. */
interface PendingBlockChunkRow extends Record<string, unknown> {
  source_identity: string;
  content_hash: string;
  occurrence: number;
  chunk_index: number;
  text: string;
}

/** The report of a pass that had nothing to do. */
const NOTHING_TO_DO: BlockChunkEmbeddingReport = { chunks: 0, requests: 0 };

/**
 * Read the block chunk rows of one Stack that have no vector yet.
 *
 * @param db - The database handle.
 * @param stackId - Tenant whose block chunks to read.
 * @returns The pending rows in a stable order, so a run is reproducible.
 */
async function readPendingBlockChunks(
  db: DatabaseHandle,
  stackId: string,
): Promise<PendingBlockChunkRow[]> {
  return db.transaction(async (tx) => {
    await bindStack(tx, stackId);
    return tx.execute<PendingBlockChunkRow>(sql`
      select source_identity, content_hash, occurrence, chunk_index, text
      from wiki.fenced_block_chunks
      where stack_id = ${stackId} and vector is null
      order by source_identity asc, content_hash asc, occurrence asc, chunk_index asc
    `);
  });
}

/**
 * Write one vector per pending row, keyed by the row's primary key, in ONE transaction.
 *
 * @param db - The database handle.
 * @param stackId - Tenant whose block chunks are filled.
 * @param rows - The rows the vectors were computed for, in order.
 * @param vectors - The vectors, positionally matched to `rows`.
 */
async function writeBlockChunkVectors(
  db: DatabaseHandle,
  stackId: string,
  rows: readonly PendingBlockChunkRow[],
  vectors: readonly number[][],
): Promise<void> {
  if (rows.length !== vectors.length) {
    throw new Error(
      `block chunk embedding count ${vectors.length} does not match ${rows.length} pending rows`,
    );
  }
  await db.transaction(async (tx) => {
    await bindStack(tx, stackId);
    for (const [index, row] of rows.entries()) {
      const vector = vectors[index] ?? [];
      await tx.execute(sql`
        update wiki.fenced_block_chunks
        set vector = ${toVectorLiteral(vector)}::vector, updated_at = now()
        where stack_id = ${stackId} and source_identity = ${row.source_identity}
          and content_hash = ${row.content_hash} and occurrence = ${row.occurrence}
          and chunk_index = ${row.chunk_index} and text = ${row.text}
      `);
    }
  });
}

/**
 * Embed every pending block chunk of one Stack and write the vectors back.
 *
 * @param target - The database handle and the Stack whose blocks are filled.
 * @returns What this pass embedded and what it cost.
 */
export async function refreshBlockChunkEmbeddings(
  target: BlockChunkEmbeddingTarget,
): Promise<BlockChunkEmbeddingReport> {
  if (embeddingsDisabled()) {
    verbose("embeddings: block chunk pass skipped because embeddings are disabled");
    return NOTHING_TO_DO;
  }
  const rows = await readPendingBlockChunks(target.db, target.stackId);
  if (rows.length === 0) return NOTHING_TO_DO;
  const { provider, requestCount } = makeCountingProvider(getEmbeddingProvider());
  // NO transaction is open across this call. That is the property, not an accident of
  // composition: the read above committed, the write below has not started, and a throw here
  // leaves the captured rows exactly as capture wrote them.
  const vectors = await embedWorkItems(
    provider, rows, (row) => row.text, (index) => labelFor(rows[index]), "chunk",
    resolveEmbedBatchSize(getActiveEmbeddingProviderName()), BLOCK_CHUNK_VECTOR_WIDTH,
  );
  await writeBlockChunkVectors(target.db, target.stackId, rows, vectors);
  return { chunks: rows.length, requests: requestCount() };
}

/**
 * Name the row a failed batch stopped on, so the warning points at a block rather than at an index.
 *
 * @param row - The row at the failing position, when there is one.
 * @returns A source-and-ordinal label, or undefined for an index past the work list.
 */
function labelFor(row: PendingBlockChunkRow | undefined): string | undefined {
  return row === undefined ? undefined : `${row.source_identity} chunk ${row.chunk_index}`;
}

/**
 * Run {@link refreshBlockChunkEmbeddings} without failing the compile that called it.
 *
 * Semantic search is a non-critical enhancement, and the page path already treats it that
 * way: a missing key or a transient provider error warns and leaves the retry to the next
 * run. Strict embedding mode rethrows so automation can detect a broken provider.
 *
 * @param target - The database handle and the Stack whose blocks are filled.
 * @returns The pass's report, or the empty report when it failed.
 */
export async function safelyRefreshBlockChunkEmbeddings(
  target: BlockChunkEmbeddingTarget,
): Promise<BlockChunkEmbeddingReport> {
  try {
    const report = await refreshBlockChunkEmbeddings(target);
    if (report.chunks > 0) verbose(`embeddings: filled ${report.chunks} block chunk(s)`);
    return report;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    handleSafeEmbeddingFailure(err, `Skipped block embeddings update: ${message}`);
    return NOTHING_TO_DO;
  }
}
