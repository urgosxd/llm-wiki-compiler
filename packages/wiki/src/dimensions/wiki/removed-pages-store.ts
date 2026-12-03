/**
 * @file src/dimensions/wiki/removed-pages-store.ts
 * @description The wiki's removed-pages LEDGER in Postgres: one row per page that
 * was removed because its last owning source was retracted.
 *
 * ## What this table answers that nothing else could
 *
 * Once a page is removed, `wiki.pages` holds no trace of it: the row is gone and
 * the artifact is gone. That is indistinguishable from a page that was never
 * compiled, which is the whole defect this ledger exists to close. A reader asks
 * this table one question -- "was this slug removed with its source?" -- and a row
 * is the only answer that survives the process.
 *
 * ## A ledger, not a claim of absence
 *
 * A row records a REMOVAL THAT HAPPENED, not that the slug is absent today. A page
 * compiled again afterwards is a live page whose row here still describes the
 * earlier removal; the primary key is `(stack_id, page_directory, slug)` so the
 * history cannot fork, and a second removal of the same slug rewrites the record
 * instead of appending one. Nothing here deletes history: a removal is a fact.
 *
 * ## Why raw SQL instead of a drizzle table definition
 *
 * The same reason `page-store.ts` gives: the drizzle `schema` object describes
 * `public` only, and a second table map in TypeScript would be a copy of the DDL's
 * column list that can drift from it. The migration stays the one description of
 * this table.
 *
 * Every statement runs inside `withTenant` (which binds `app.stack_id` for
 * row-level security) AND names `stack_id` explicitly, for the reason recorded at
 * length in `page-store.ts`: under a role with BYPASSRLS the policy is inert, so
 * the explicit predicate is the guarantee and RLS is the backstop.
 *
 * ## Timestamps are strings
 *
 * `removed_at` is `timestamptz`, which the shared client's custom parser returns as
 * the normalised ISO-8601 text form (`packages/llmwiki-kg/ts/src/db.ts`), matching
 * every other timestamp this product reads. The status payload therefore carries a
 * string, not a `Date`, and no reader has to know where the value came from.
 */

import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";
import type { PageDirectory } from "../../pages/list.js";
import { withTenant } from "./page-store.js";

/**
 * One removal as the status read publishes it.
 *
 * `sourceIdentity` is the retracted source's own identity (the `state.sources` key,
 * which a Stack-backed run stores as the document's `storage_path`), so a reader can
 * tell WHOSE retraction removed the page rather than only that something did.
 */
export interface RemovedPageEntry {
  /** The concept slug that was removed. */
  readonly slug: string;
  /** The source identity whose last-owner retraction removed it. */
  readonly sourceIdentity: string;
  /** When the removal happened, ISO-8601. */
  readonly removedAt: string;
}

/** One removal to record: the page's identity, whose retraction took it, and why. */
export interface RemovedPageRecord {
  /** The wiki namespace the page lived in; the CHECK constraint admits `concepts`. */
  readonly pageDirectory: PageDirectory;
  /** The concept slug that was removed. */
  readonly slug: string;
  /** The source identity whose last-owner retraction removed it. */
  readonly sourceIdentity: string;
  /** Why it went, matching the reason the compile logged. */
  readonly reason: string;
}

/** One row of `wiki.removed_pages`, in the table's own spelling. */
interface RemovedPageRow extends Record<string, unknown> {
  readonly slug: string;
  readonly source_identity: string;
  readonly removed_at: string;
}

/**
 * Record one removal.
 *
 * THE CALLER'S TRANSACTION IS WHAT MAKES THE RECORD TRUE. When the row delete and
 * this insert run in one transaction, there is no intermediate state in which the
 * page is gone and the removal is unwritten, so a crash either leaves both or
 * neither. The page batch supplies that handle through
 * `activePageBatchTransaction()` (`page-write-sink.ts`), exactly as
 * `deleteStoredPage` does one statement earlier.
 *
 * `on conflict ... do update` is not decoration: the primary key is the page's
 * identity, so a slug that is compiled again and removed again would otherwise make
 * this insert VIOLATE the key and take the whole removal batch down. The record is
 * rewritten -- latest removal wins -- rather than duplicated, because two rows for
 * one page would claim two removals of a page that can only be removed once per
 * lifetime as a live row.
 *
 * @param db - The database handle.
 * @param stackId - The tenant that owns the page.
 * @param record - The page, the retracted identity, and the reason.
 * @param callerTx - Batch transaction to join, when the caller owns one.
 */
export async function recordRemovedPage(
  db: DatabaseHandle,
  stackId: string,
  record: RemovedPageRecord,
  callerTx?: DatabaseHandle,
): Promise<void> {
  await withTenant(
    db,
    stackId,
    async (tx) => {
      await tx.execute(sql`
        insert into wiki.removed_pages
          (stack_id, page_directory, slug, source_identity, reason)
        values (
          ${stackId}, ${record.pageDirectory}, ${record.slug},
          ${record.sourceIdentity}, ${record.reason}
        )
        on conflict (stack_id, page_directory, slug) do update set
          source_identity = excluded.source_identity,
          reason = excluded.reason,
          removed_at = now()
      `);
    },
    callerTx,
  );
}

/**
 * Every removal this Stack has recorded.
 *
 * Unpaginated and unfiltered: the ledger holds at most one row per page identity,
 * so its size is bounded by the wiki's own slug space, and a caller that wanted the
 * newest few would silently report a count that disagrees with the rows it returned.
 * The status read caps what it PUBLISHES and reports the true total beside it.
 *
 * The order here is the page identity's, which is deterministic in Postgres but not
 * the payload's order: the status read sorts by code unit, so two hosts cannot
 * disagree about an arrangement that is part of the answer.
 *
 * @param db - The database handle.
 * @param stackId - The tenant whose ledger to read.
 * @returns One entry per recorded removal.
 */
export async function listRemovedPages(
  db: DatabaseHandle,
  stackId: string,
): Promise<RemovedPageEntry[]> {
  return await withTenant(db, stackId, async (tx) => {
    const rows = await tx.execute<RemovedPageRow>(sql`
      select slug, source_identity, removed_at
      from wiki.removed_pages
      where stack_id = ${stackId}
      order by slug
    `);
    return rows.map((row) => ({
      slug: row.slug,
      sourceIdentity: row.source_identity,
      removedAt: row.removed_at,
    }));
  });
}
