/**
 * @file packages/wiki/src/dimensions/kg/block-source-read.ts
 * @description The WIKI statements one block write needs: the page that holds a source's blocks, and
 * the blocks themselves.
 *
 * ## Why these two statements are not in `index.ts`
 *
 * Measured, not assumed: `packages/wiki/src/dimensions/kg/index.ts` sits exactly AT the `max-lines`
 * ceiling this repository enforces (399 counted code lines, `eslint.config.mjs`), so the adapter has
 * no room for a reader of its own. The statements therefore live beside it, which is the same split
 * `./chunk-reuse.ts` already documents for the ledger: the dimension knows how to SKIP a chunk, not how
 * to read a set, and the CONNECTION stays in `index.ts` because opening the graph database is a
 * `@repo/kg` import the adapter already holds.
 *
 * ## Why this file imports no `@repo/kg`
 *
 * It is a NEW file under `packages/wiki`, and `scripts/lint-ratchet.ts` counts every `@repo/kg` import a
 * wiki file holds — a new file holding one would be a new violation and the gate allows none. The
 * descriptor shape is therefore stated here as {@link CapturedBlock}: it is the contract's own five
 * fields, and TypeScript's structural typing carries it into the KG module's `FencedBlockDescriptor` at
 * the call site, so no second declaration of the SHAPE is needed and no boundary is crossed.
 *
 * ## What it does not do
 *
 * It writes nothing, opens no transaction and binds no tenant: it runs on the handle the graph write
 * already bound (`registerDocumentRow` sets `app.stack_id` on it), which is what makes the row-level
 * policies on `wiki.pages` and `wiki.fenced_blocks` admit these rows.
 */

import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

/**
 * One live block, as `wiki.fenced_blocks` stores it: the block's own key, its kind, and its bytes.
 *
 * No page and no slug: the page is an ATTRIBUTE of the block, so a block identity never depends on one
 * (S2), and the parent link is a separate fact written against the entity.
 */
export interface CapturedBlock {
  /** `source_identity`: the source this block was captured from. */
  readonly sourceIdentity: string;
  /** `content_hash`: `SHA-256 (hex) of block`, as stored. */
  readonly contentHash: string;
  /** `occurrence`: 1-based position among identical blocks within the source. */
  readonly occurrence: number;
  /** `kind`: the fence's kind, lower case (`code` or `diagram`). */
  readonly kind: string;
  /** `block`: the block's bytes, verbatim. */
  readonly text: string;
}

/** What a block write reads from the wiki side. */
export interface BlockSourceRows {
  /** Slug of the compiled page that holds this source's blocks, or `null` when there is none. */
  readonly pageSlug: string | null;
  /** The source's live blocks, ordered by their own key. */
  readonly blocks: readonly CapturedBlock[];
}

/** One block row as the driver returns it. */
interface CapturedBlockRow extends Record<string, unknown> {
  content_hash: string;
  occurrence: number;
  kind: string;
  block: string;
}

/**
 * Read the holding page's slug and this source's live blocks.
 *
 * `wiki.pages.source_identity` is the one column joining a page to the source it was compiled from, and
 * `idx_wiki_pages_source` makes it unique inside the Stack — `page_directory` is constrained to
 * `concepts` (`schema.sql:78`), so a source compiles into at most ONE page and this lookup cannot be
 * ambiguous. `order by page_directory` states the tie-break anyway rather than leaving it to physical
 * row order, so a future second directory would answer the same way twice instead of at random.
 *
 * A source that produced no page answers `null`, and the caller writes no parent link rather than
 * inventing a slug no reader could open.
 *
 * Blocks are ordered by their own key so a failure reads the same way twice; nothing in the write
 * depends on the order, because the identity is the key and not the position.
 *
 * @param tx - Transaction bound to this dimension's Stack.
 * @param stackId - Stack that owns the source.
 * @param source - Source identity the blocks were captured from.
 * @returns The holding page's slug, and one descriptor per live block.
 */
export async function readBlockSource(
  tx: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<BlockSourceRows> {
  const pages = await tx.execute<{ slug: string }>(sql`
    select slug from wiki.pages
    where stack_id = ${stackId} and source_identity = ${source}
    order by page_directory asc
    limit 1
  `);
  const rows = await tx.execute<CapturedBlockRow>(sql`
    select content_hash, occurrence, kind, block from wiki.fenced_blocks
    where stack_id = ${stackId} and source_identity = ${source}
    order by content_hash asc, occurrence asc
  `);
  return {
    pageSlug: pages[0]?.slug ?? null,
    blocks: rows.map((row) => ({
      sourceIdentity: source,
      contentHash: row.content_hash,
      occurrence: row.occurrence,
      kind: row.kind,
      text: row.block,
    })),
  };
}
