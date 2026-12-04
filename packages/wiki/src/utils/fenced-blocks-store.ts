/**
 * @file packages/wiki/src/utils/fenced-blocks-store.ts
 * @description The database half of fenced-block capture: the rows, planned by the pure module.
 *
 * ## What it does, and what it deliberately does not
 *
 * {@link captureSourceBlocks} takes ONE source body and, inside the caller's transaction,
 * makes `wiki.fenced_blocks` agree with the blocks that body states. It reads the live
 * rows, asks {@link planBlockWrites} what to write and what to remove, applies the plan,
 * and then stamps `wiki.source_documents.fenced_blocks_captured_at` so a zero block count
 * is a MEASURED zero rather than "nobody looked" (the marker contract in
 * `docs/fenced-blocks.md`).
 *
 * It never touches the source row's text. The body is an INPUT; the bytes in
 * `wiki.source_documents.content` are written by the caller before this step runs and are
 * not read back here, so phase 1 remains invisible to every existing reader.
 *
 * ## Why the caller owns the transaction and the tenant binding
 *
 * The block rows hang off `(stack_id, source_identity)` by foreign key, which is what
 * makes "blocks die with their source" a database rule instead of a sweep. That rule only
 * holds if the capture commits with the ingest, so the caller passes the transaction it
 * wrote the source row on and this module joins it -- it never opens a nested one, for the
 * pooled-connection reason `runInScope` gives in `dimensions/wiki/source-documents-store.ts`.
 * The binding is the caller's for the same reason: `bindStack` sets a transaction-LOCAL
 * GUC, and a capture that re-bound would be issuing a second statement where one already
 * suffices. That module binds before it writes the row, so the transaction this module is
 * handed is bound.
 *
 * ## The occurrence rule, and why a removal is RECORDED
 *
 * A live occurrence is reused; a block with no live row of the same content takes
 * `max(ever assigned occurrence of that hash) + 1`, and a removal is a DELETE plus a record,
 * so nothing is ever renumbered and nothing is ever reissued. The "ever assigned" figure is
 * read from the live rows UNION the removals this store records, because `wiki.fenced_blocks`
 * alone forgets a number the moment its row goes away: a removal of the HIGHEST occurrence used
 * to leave no trace, so a later identical block was assigned that number again and a consumer
 * that had already labelled it found it pointing at different bytes. The record is what makes
 * the hole permanent, without a denormalized high-water column to keep in step with every write.
 *
 * The asymmetry is the rule: a record with no live row is NORMAL (that is what a hole is), and
 * a key that is both live and recorded is a DEFECT, since it would name two claims at once.
 *
 * ## The second table this writes, and why it joins the same transaction
 *
 * Every live block is also cut into `wiki.fenced_block_chunks`, so the retrieval index is a
 * consequence of capture rather than a pass someone has to remember to run afterwards. The rows
 * are written on the SAME transaction, right after the block they hang off, which is what the
 * foreign key to `wiki.fenced_blocks` requires and what makes retraction transactional by
 * construction (S6): a block that goes takes its chunks with it, and a rolled-back capture leaves
 * neither. The `vector` column is deliberately left NULL -- see {@link writeBlockChunks} for why
 * capture must not acquire a model call.
 *
 * ## The other end of that lifecycle
 *
 * {@link retractSourceBlocks} is the removal this module's cascade was built for: it deletes every
 * block its source still owns and records each occurrence it took away, on the transaction the
 * caller already has. It opens nothing. That is the whole contract, because the caller is a page
 * REMOVAL batch: the pages, the page-side index rows, the block rows and the tombstone have to be
 * one commit or S3's "blocks die with their source in the same transaction as its pages" is a
 * promise the block table keeps and the retraction does not.
 */
import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";
import { splitBlockIntoChunks } from "./block-chunks.js";
import { extractFencedBlocks, planBlockWrites } from "./fenced-blocks.js";
import type { LiveBlockRow, PlannedBlockWrite } from "./fenced-blocks.js";

/** A live row as the driver returns it. */
interface LiveBlockQueryRow extends Record<string, unknown> {
  content_hash: string;
  occurrence: number;
  position: number;
}

/** One content hash's highest occurrence ever assigned, as the union query returns it. */
interface HighestAssignedQueryRow extends Record<string, unknown> {
  content_hash: string;
  highest: number;
}

/**
 * Capture the fenced blocks one source states, inside the caller's transaction.
 *
 * @param tx - Transaction handle the caller already bound to `stackId`.
 * @param stackId - Stack that owns the source.
 * @param sourceIdentity - Source identity the block rows hang off.
 * @param body - Source body, with frontmatter already stripped.
 */
export async function captureSourceBlocks(
  tx: DatabaseHandle,
  stackId: string,
  sourceIdentity: string,
  body: string,
): Promise<void> {
  await lockSourceRow(tx, stackId, sourceIdentity);
  const liveRows = await readLiveBlocks(tx, stackId, sourceIdentity);
  const highestAssigned = await readHighestAssigned(tx, stackId, sourceIdentity);
  const plan = planBlockWrites({ blocks: extractFencedBlocks(body), liveRows, highestAssigned });
  for (const write of plan.writes) {
    await applyWrite(tx, stackId, sourceIdentity, write);
    await writeBlockChunks(tx, stackId, sourceIdentity, write);
  }
  for (const removal of plan.removals) await applyRemoval(tx, stackId, sourceIdentity, removal);
  await markCaptured(tx, stackId, sourceIdentity);
}

/**
 * Take this source's row lock before any occurrence is computed.
 *
 * ## Why a lock, and why this one
 *
 * Two ingests of ONE source can run concurrently, and both would otherwise read the same
 * live rows, both compute `max + 1`, and both decide on the same occurrence: one of them
 * wins the insert and the other gets a unique violation, or -- worse -- two blocks silently
 * collapse onto one key. Holding the source row for the rest of the transaction serializes
 * the read-plan-write sequence on the one row that identifies the source, so the second
 * ingest plans against what the first committed.
 *
 * The lock is a ROW lock, not a table lock: `(stack_id, source_identity)` is that table's
 * primary key, so the predicate names exactly one row. The unique constraint
 * `unique_fenced_block_per_source` remains the loud backstop -- this lock makes it
 * unnecessary in practice, not unnecessary in the schema.
 *
 * @param tx - Bound transaction handle.
 * @param stackId - Stack that owns the source.
 * @param sourceIdentity - Source identity the block rows hang off.
 */
async function lockSourceRow(tx: DatabaseHandle, stackId: string, sourceIdentity: string): Promise<void> {
  await tx.execute(sql`
    select 1 from wiki.source_documents
    where stack_id = ${stackId} and source_identity = ${sourceIdentity}
    for update
  `);
}

/**
 * Read the block rows this source currently holds, in a stable order.
 *
 * Ordered so the plan a case sees does not depend on physical row order; the planner picks
 * by position and occurrence, and this ordering only makes a failure readable.
 *
 * @param tx - Bound transaction handle.
 * @param stackId - Stack that owns the source.
 * @param sourceIdentity - Source identity the block rows hang off.
 * @returns One entry per live block row.
 */
async function readLiveBlocks(
  tx: DatabaseHandle,
  stackId: string,
  sourceIdentity: string,
): Promise<LiveBlockRow[]> {
  const rows = await tx.execute<LiveBlockQueryRow>(sql`
    select content_hash, occurrence, position
    from wiki.fenced_blocks
    where stack_id = ${stackId} and source_identity = ${sourceIdentity}
    order by content_hash asc, occurrence asc
  `);
  return rows.map((row) => ({
    contentHash: row.content_hash,
    occurrence: row.occurrence,
    position: row.position,
  }));
}

/**
 * Read the highest occurrence ever assigned per content hash: live rows UNION recorded removals.
 *
 * The two row sets are the two halves of one fact. A live row says a number is in use; a record
 * says a number was used and must never be used again. `max` over their union is therefore the
 * high-water mark, derived on read instead of maintained on write -- so there is no second
 * counter that a path could forget to bump, and a removal is enough to move the figure forward.
 *
 * @param tx - Bound transaction handle.
 * @param stackId - Stack that owns the source.
 * @param sourceIdentity - Source identity the block rows hang off.
 * @returns Highest assigned occurrence per content hash; a hash absent here was never assigned.
 */
async function readHighestAssigned(
  tx: DatabaseHandle,
  stackId: string,
  sourceIdentity: string,
): Promise<Record<string, number>> {
  const rows = await tx.execute<HighestAssignedQueryRow>(sql`
    select content_hash, max(occurrence) as highest
    from (
      select content_hash, occurrence from wiki.fenced_blocks
      where stack_id = ${stackId} and source_identity = ${sourceIdentity}
      union all
      select content_hash, occurrence from wiki.removed_fenced_blocks
      where stack_id = ${stackId} and source_identity = ${sourceIdentity}
    ) as ever_assigned
    group by content_hash
  `);
  const highestAssigned: Record<string, number> = {};
  for (const row of rows) highestAssigned[row.content_hash] = row.highest;
  return highestAssigned;
}

/**
 * Apply one planned write: update the row it reuses, or insert the occurrence it was given.
 *
 * A reused occurrence must NOT change -- it is part of the key -- so the update moves the
 * position and the text only. `kind` and `lang` are written on the update as well, which is
 * belt and braces rather than a behaviour change: a reused row matched this block by content
 * hash, so its bytes are identical and its opening fence states the same tag, which means the
 * classification it already holds IS the one this write sets. Writing both keeps a row whose
 * classification somehow drifted from keeping a stale one behind byte-identical text.
 *
 * A fresh occurrence is inserted with the number the planner assigned, and no `on conflict`
 * clause is added: a collision here is the invariant failing, and the constraint is meant to
 * say so loudly.
 *
 * @param tx - Bound transaction handle.
 * @param stackId - Stack that owns the source.
 * @param sourceIdentity - Source identity the block rows hang off.
 * @param write - The block, its occurrence, its classification, and whether the row exists.
 */
async function applyWrite(
  tx: DatabaseHandle,
  stackId: string,
  sourceIdentity: string,
  write: PlannedBlockWrite,
): Promise<void> {
  if (write.reused) {
    await tx.execute(sql`
      update wiki.fenced_blocks
      set position = ${write.position}, block = ${write.block},
          kind = ${write.kind}, lang = ${write.lang}, updated_at = now()
      where stack_id = ${stackId} and source_identity = ${sourceIdentity}
        and content_hash = ${write.contentHash} and occurrence = ${write.occurrence}
    `);
    return;
  }
  await tx.execute(sql`
    insert into wiki.fenced_blocks
      (stack_id, source_identity, content_hash, occurrence, position, block, kind, lang)
    values (${stackId}, ${sourceIdentity}, ${write.contentHash},
            ${write.occurrence}, ${write.position}, ${write.block},
            ${write.kind}, ${write.lang})
  `);
}

/**
 * Write this block's chunk rows into the retrieval index, in the caller's transaction.
 *
 * ## The chunking is the block's, not the page chunker's
 *
 * {@link splitBlockIntoChunks} cuts on the block's own line boundaries, so the pieces of one block
 * join back with a single newline to the block byte for byte. `splitIntoChunks` cannot be used
 * here: it trims every paragraph, collapsing interior blank-line runs, and `hardCut` slices
 * mid-fence -- the damage `wiki.fenced_blocks` exists to escape, applied a second time.
 *
 * ## Why `vector` is written NULL
 *
 * Capture is a pure database path inside the compile transaction, so it must not acquire a model
 * call. The column is filled by a later embedding pass keyed by the same identity. NULL is the
 * honest "not embedded yet": a zero vector would be a real value with a wrong distance to every
 * query, while a NULL is not indexed by HNSW at all and so is absent from similarity search.
 *
 * ## Why the upsert is written this way
 *
 * A capture of UNCHANGED bytes produces the same key (the key contains the block's own hash) and
 * therefore the same chunk texts, so the ordinary repeated capture is a no-op that must not erase
 * a vector the embedding pass already wrote. The `text = excluded.text` half keeps the row honest
 * if the chunking RULE ever changes: the new text wins, and the vector is nulled only when the text
 * actually changed, because a vector of the old text is a stale answer rather than a saved round
 * trip. The trailing delete drops an ordinal a shortening rule no longer produces, so the row set
 * is always exactly the current chunking -- never a stale tail a reader would rank.
 *
 * @param tx - Bound transaction handle.
 * @param stackId - Stack that owns the source.
 * @param sourceIdentity - Source identity the block rows hang off.
 * @param write - The block, which the caller has already written to `wiki.fenced_blocks`.
 */
async function writeBlockChunks(
  tx: DatabaseHandle,
  stackId: string,
  sourceIdentity: string,
  write: PlannedBlockWrite,
): Promise<void> {
  const chunks = splitBlockIntoChunks(write.block);
  for (const [chunkIndex, text] of chunks.entries()) {
    await tx.execute(sql`
      insert into wiki.fenced_block_chunks
        (stack_id, source_identity, content_hash, occurrence, chunk_index, text, vector)
      values (${stackId}, ${sourceIdentity}, ${write.contentHash}, ${write.occurrence},
              ${chunkIndex}, ${text}, null)
      on conflict (stack_id, source_identity, content_hash, occurrence, chunk_index) do update
        set text = excluded.text,
            vector = case when wiki.fenced_block_chunks.text = excluded.text
                          then wiki.fenced_block_chunks.vector else null end,
            updated_at = now()
    `);
  }
  await tx.execute(sql`
    delete from wiki.fenced_block_chunks
    where stack_id = ${stackId} and source_identity = ${sourceIdentity}
      and content_hash = ${write.contentHash} and occurrence = ${write.occurrence}
      and chunk_index >= ${chunks.length}
  `);
}

/**
 * Remove one block row the body no longer states, and RECORD the occurrence it held.
 *
 * Two statements, one transaction: the caller's. The delete is what makes the block stop being
 * live; the insert is what makes its number unavailable for the rest of the source's life, which
 * is the half a bare delete was missing. Both run on the transaction the capture was handed, so
 * a rolled-back capture leaves neither a live row nor a record -- and a record without its
 * delete would claim a number a live row still holds, which is the defect the pair exists to
 * keep empty.
 *
 * `on conflict ... do nothing` makes the record idempotent: re-applying the same plan (a retried
 * transaction across a caller's own reconnect) must not duplicate it, and the conflict target is
 * exactly the identity, so a second attempt is provably the same claim rather than a new one.
 *
 * Nothing is renumbered: the survivors keep the occurrences they already have, which is what
 * keeps their keys.
 *
 * @param tx - Bound transaction handle.
 * @param stackId - Stack that owns the source.
 * @param sourceIdentity - Source identity the block rows hang off.
 * @param removal - The live row no captured block claimed.
 */
async function applyRemoval(
  tx: DatabaseHandle,
  stackId: string,
  sourceIdentity: string,
  removal: LiveBlockRow,
): Promise<void> {
  await tx.execute(sql`
    delete from wiki.fenced_blocks
    where stack_id = ${stackId} and source_identity = ${sourceIdentity}
      and content_hash = ${removal.contentHash} and occurrence = ${removal.occurrence}
  `);
  await recordRemoval(tx, stackId, sourceIdentity, removal);
}

/**
 * Record one occurrence as gone, so its number is never reissued.
 *
 * ONE home for the tombstone insert, because two callers need the same statement for the same
 * reason: a block whose body stopped stating it (`applyRemoval`) and a block whose whole source
 * was retracted (`retractSourceBlocks`) leave the same hole, and a hole is only a hole if the
 * number it held is still readable afterwards. Writing the pair twice is how one of them ends up
 * with a plain `insert` and takes a removal batch down on a re-run.
 *
 * @param tx - Bound transaction handle.
 * @param stackId - Stack that owns the source.
 * @param sourceIdentity - Source identity the block rows hang off.
 * @param removal - The row that was just deleted.
 */
async function recordRemoval(
  tx: DatabaseHandle,
  stackId: string,
  sourceIdentity: string,
  removal: LiveBlockRow,
): Promise<void> {
  await tx.execute(sql`
    insert into wiki.removed_fenced_blocks
      (stack_id, source_identity, content_hash, occurrence)
    values (${stackId}, ${sourceIdentity}, ${removal.contentHash}, ${removal.occurrence})
    on conflict (stack_id, source_identity, content_hash, occurrence) do nothing
  `);
}

/**
 * Delete every block a RETRACTED source still owns, recording each occurrence, in the caller's
 * transaction.
 *
 * ## Why this exists, and why it opens nothing
 *
 * The block rows hang off their source by foreign key, but a retraction is a MARK, not a delete of
 * the `wiki.source_documents` row -- that row is what keeps "removed" distinguishable from "never
 * ingested". So nothing cascades here: the rows have to go explicitly, and the tombstone has to be
 * written beside them, or occurrence numbering reissues the numbers they held.
 *
 * It runs on the transaction the caller hands it, which is the page-removal batch's own. A version
 * that opened its own would satisfy every happy path and split the retraction into two commits, so
 * the pages could be gone while the blocks came back -- the exact hole S3 names.
 *
 * The source row lock is the one capture takes ({@link lockSourceRow}), for the same reason: a
 * concurrent re-ingest of this source plans its occurrences against what it commits, and a
 * retraction that ran beside it must not delete rows the capture just wrote.
 *
 * @param tx - Bound transaction handle the removal batch is already running on.
 * @param stackId - Stack that owns the source.
 * @param sourceIdentity - Source identity being retracted.
 */
export async function retractSourceBlocks(
  tx: DatabaseHandle,
  stackId: string,
  sourceIdentity: string,
): Promise<void> {
  await lockSourceRow(tx, stackId, sourceIdentity);
  const liveRows = await readLiveBlocks(tx, stackId, sourceIdentity);
  for (const removal of liveRows) await applyRemoval(tx, stackId, sourceIdentity, removal);
}

/**
 * Record that this source's blocks were MEASURED, whatever the count turned out to be.
 *
 * Stamped even when the body held no fence, because that is the distinction the marker
 * exists for: a timestamp with zero rows is a measured zero, while a null marker means
 * nobody looked. The update targets the row the lock above already holds.
 *
 * @param tx - Bound transaction handle.
 * @param stackId - Stack that owns the source.
 * @param sourceIdentity - Source identity the block rows hang off.
 */
async function markCaptured(tx: DatabaseHandle, stackId: string, sourceIdentity: string): Promise<void> {
  await tx.execute(sql`
    update wiki.source_documents
    set fenced_blocks_captured_at = now()
    where stack_id = ${stackId} and source_identity = ${sourceIdentity}
  `);
}
