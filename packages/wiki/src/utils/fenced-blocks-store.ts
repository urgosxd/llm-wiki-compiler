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
 * ## The occurrence rule, and the one hole it cannot close
 *
 * A live occurrence is reused; a block with no live row of the same content takes
 * `max(live occurrences of that hash) + 1`, and a removal is a DELETE, so nothing is ever
 * renumbered. There is one case the store cannot honour on its own: the table keeps no
 * tombstone, so an occurrence that was the HIGHEST live one and is then removed leaves no
 * trace, and a later identical block is assigned that number again. The design's "a hole
 * is never refilled" therefore holds while a higher live occurrence exists (its max+1
 * skips the hole) and cannot hold for the trailing hole without recording removal history,
 * which is not a column this phase has. Recorded as a finding rather than papered over:
 * the alternative would be renumbering survivors or inventing a tombstone row, and both
 * change the identity contract.
 */
import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";
import { extractFencedBlocks, planBlockWrites } from "./fenced-blocks.js";
import type { LiveBlockRow, PlannedBlockWrite } from "./fenced-blocks.js";

/** A live row as the driver returns it. */
interface LiveBlockQueryRow extends Record<string, unknown> {
  content_hash: string;
  occurrence: number;
  position: number;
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
  const plan = planBlockWrites({ blocks: extractFencedBlocks(body), liveRows });
  for (const write of plan.writes) await applyWrite(tx, stackId, sourceIdentity, write);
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
 * Apply one planned write: update the row it reuses, or insert the occurrence it was given.
 *
 * A reused occurrence must NOT change -- it is part of the key -- so the update moves the
 * position and the text only. A fresh occurrence is inserted with the number the planner
 * assigned, and no `on conflict` clause is added: a collision here is the invariant
 * failing, and the constraint is meant to say so loudly.
 *
 * @param tx - Bound transaction handle.
 * @param stackId - Stack that owns the source.
 * @param sourceIdentity - Source identity the block rows hang off.
 * @param write - The block, its occurrence, and whether the row already exists.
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
      set position = ${write.position}, block = ${write.block}, updated_at = now()
      where stack_id = ${stackId} and source_identity = ${sourceIdentity}
        and content_hash = ${write.contentHash} and occurrence = ${write.occurrence}
    `);
    return;
  }
  await tx.execute(sql`
    insert into wiki.fenced_blocks
      (stack_id, source_identity, content_hash, occurrence, position, block)
    values (${stackId}, ${sourceIdentity}, ${write.contentHash},
            ${write.occurrence}, ${write.position}, ${write.block})
  `);
}

/**
 * Remove one block row the body no longer states.
 *
 * The row is deleted rather than flagged, and nothing is renumbered: the survivors keep
 * the occurrences they already have, which is what keeps their keys. The hole left behind
 * is the reason the next identical block takes max+1 of the remaining live numbers instead
 * of the freed one.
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
