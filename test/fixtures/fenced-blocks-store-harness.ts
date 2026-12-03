/**
 * @file test/fixtures/fenced-blocks-store-harness.ts
 * @description The raw-SQL harness the fenced-block store suite reads its rows with.
 *
 * ## Why this is a fixture module and not part of a test file
 *
 * The store's contract is about what a LATER reader finds, not about what the store's own
 * call returned, and the two can disagree in exactly the ways that matter here: a write
 * that lands under a different occurrence, a removal that renumbers its neighbour, a
 * marker only set in a return value. So every case queries `wiki.fenced_blocks` (and
 * `wiki.source_documents`) directly instead of reading the store's answer back.
 *
 * Those queries and the bodies they run against are the same for every case, so they live
 * here rather than repeated in each suite: a second copy of the SQL would be a second
 * definition of what the table keeps. This file is NOT a `.test.ts`, so the suite collector
 * never treats it as a suite, and the repository's 400-line rule applies to it exactly as it
 * does to the suites that import it.
 *
 * Nothing production-side lives here: no store, no planner, no extraction. Only seeding,
 * reading, and the bodies the cases are written against.
 */
import { sql } from "drizzle-orm";
import { expect } from "vitest";

import {
  hashSourceContent,
} from "../../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import { hashBlockBytes } from "../../packages/wiki/src/utils/fenced-blocks.js";
import { captureSourceBlocks } from "../../packages/wiki/src/utils/fenced-blocks-store.js";
import type { KgPostgresHarness } from "./kg-postgres.js";

/** The source identity every case starts from. */
export const SOURCE = "https://fenced.test/1";

/** A fence whose bytes must survive storage unchanged. */
export const JS_BLOCK = "```js\nconst answer = 42;\n```";

/** A second, different fence, for cases that need two keys. */
export const SH_BLOCK = "```sh\npnpm test\n```";

/** Three identical fences split by TWO distinguishable gaps, so a deletion names one block. */
export const THREE_COPIES = `${JS_BLOCK}\n\nfirst gap\n\n${JS_BLOCK}\n\nsecond gap\n\n${JS_BLOCK}`;

/** The same body with its LAST block removed: occurrence 3 goes away, leaving a trailing hole. */
export const LAST_REMOVED = `${JS_BLOCK}\n\nfirst gap\n\n${JS_BLOCK}\n\nsecond gap`;

/** `LAST_REMOVED` plus one NEW identical block: the reissue a recorded removal alone prevents. */
export const REAPPENDED = `${LAST_REMOVED}\n\nthird gap\n\n${JS_BLOCK}`;

/**
 * One row as the table keeps it.
 *
 * A type alias rather than an interface on purpose: the driver's `execute` demands
 * `Record<string, unknown>`, and only an alias of an object type gets the implicit index
 * signature that satisfies it. An interface would need a hand-written index signature that
 * then also admits keys this table does not have.
 */
export type StoredBlock = {
  content_hash: string;
  occurrence: number;
  position: number;
  block: string;
};

/** One row's classification, as the table keeps it: the stored kind and the stored tag. */
export type StoredClassification = {
  content_hash: string;
  occurrence: number;
  kind: "code" | "diagram";
  lang: string | null;
};

/** One recorded removal as the removals table keeps it. */
export type RecordedRemoval = { content_hash: string; occurrence: number; removed_at: string };

/** Write the source row the block rows hang off, so the foreign key holds. */
export async function seedSource(harness: KgPostgresHarness, body: string): Promise<void> {
  await harness.db.execute(sql`
    insert into wiki.source_documents
      (stack_id, source_identity, title, filename, content, content_hash, size_bytes)
    values (${harness.stackId}, ${SOURCE}, 'Fenced', 'fenced.md', ${body}, ${hashSourceContent(body)}, ${body.length})
  `);
}

/**
 * Seed the source and capture one body in the same order ingest would.
 *
 * @param harness - The provisioned Stack.
 * @param body - Source body to store and capture.
 */
export async function capture(harness: KgPostgresHarness, body: string): Promise<void> {
  await seedSource(harness, body);
  await captureSourceBlocks(harness.db, harness.stackId, SOURCE, body);
}

/** Every block row this source holds, ordered so a comparison is a fact about the rows. */
export async function storedBlocks(harness: KgPostgresHarness): Promise<StoredBlock[]> {
  const rows = await harness.db.execute<StoredBlock>(sql`
    select content_hash, occurrence, position, block
    from wiki.fenced_blocks
    where stack_id = ${harness.stackId} and source_identity = ${SOURCE}
    order by content_hash asc, occurrence asc
  `);
  return rows.map((row) => ({ ...row }));
}

/** Every row's classification for this source, ordered so a comparison is about rows. */
async function storedClassifications(harness: KgPostgresHarness): Promise<StoredClassification[]> {
  const rows = await harness.db.execute<StoredClassification>(sql`
    select content_hash, occurrence, kind, lang
    from wiki.fenced_blocks
    where stack_id = ${harness.stackId} and source_identity = ${SOURCE}
    order by content_hash asc, occurrence asc
  `);
  return rows.map((row) => ({ ...row }));
}

/** How many of this source's rows the table itself counts as `code`. */
export async function countCodeRows(harness: KgPostgresHarness): Promise<number> {
  const rows = await harness.db.execute<{ code_rows: number }>(sql`
    select count(*)::int as code_rows
    from wiki.fenced_blocks
    where stack_id = ${harness.stackId} and source_identity = ${SOURCE}
      and kind = 'code'
  `);
  return rows[0]!.code_rows;
}

/**
 * Capture one body and assert the SINGLE row it leaves is classified as `kind`.
 *
 * ## Why this is one helper and not four copies
 *
 * The classification pins differ only in the fence they write and the classification the
 * rule must give it; the scaffold around that -- capture, read the row back with raw SQL,
 * exactly one row, the content hash it was stored under, the kind -- is one fact, and four
 * copies of it are four places for the next pin to drift from. It is stated here once.
 *
 * What stays in each pin is the part that makes it discriminating: the body it writes, its
 * own subject line, and its own tag expectation (`NULL` and not the empty string; a diagram
 * absent from the code count; a mixed-case tag kept verbatim).
 *
 * @param harness - The provisioned Stack.
 * @param body - Source body holding exactly one fence.
 * @param kind - The kind the rule must store for that fence.
 * @returns The stored row, so the caller asserts its own tag and occurrence facts.
 */
export async function captureAndClassify(
  harness: KgPostgresHarness,
  body: string,
  kind: StoredClassification["kind"],
): Promise<StoredClassification> {
  await capture(harness, body);
  const rows = await storedClassifications(harness);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.content_hash).toBe(hashBlockBytes(body));
  expect(rows[0]!.kind).toBe(kind);
  return rows[0]!;
}

/** The row id one key currently holds, so a case can tell an UPDATE from a delete+insert. */
export async function rowId(
  harness: KgPostgresHarness,
  contentHash: string,
  occurrence: number,
): Promise<string> {
  const rows = await harness.db.execute<{ id: string }>(sql`
    select id from wiki.fenced_blocks
    where stack_id = ${harness.stackId} and source_identity = ${SOURCE}
      and content_hash = ${contentHash} and occurrence = ${occurrence}
  `);
  return rows[0]!.id;
}

/** The capture marker as text, so a case can tell "measured" from "nobody looked". */
export async function capturedAt(harness: KgPostgresHarness): Promise<string | null> {
  const rows = await harness.db.execute<{ at: string | null }>(sql`
    select fenced_blocks_captured_at::text as at
    from wiki.source_documents
    where stack_id = ${harness.stackId} and source_identity = ${SOURCE}
  `);
  return rows[0]?.at ?? null;
}

/** Every removal this source has recorded, ordered so a comparison is a fact about rows. */
export async function storedRemovals(harness: KgPostgresHarness): Promise<RecordedRemoval[]> {
  const rows = await harness.db.execute<RecordedRemoval>(sql`
    select content_hash, occurrence, removed_at::text as removed_at
    from wiki.removed_fenced_blocks
    where stack_id = ${harness.stackId} and source_identity = ${SOURCE}
    order by content_hash asc, occurrence asc
  `);
  return rows.map((row) => ({ ...row }));
}

/** The keys that are BOTH live and recorded -- the state the record must make impossible. */
export async function liveAndRecorded(harness: KgPostgresHarness): Promise<string[]> {
  const rows = await harness.db.execute<{ content_hash: string; occurrence: number }>(sql`
    select live.content_hash, live.occurrence
    from wiki.fenced_blocks live
    join wiki.removed_fenced_blocks gone
      on gone.stack_id = live.stack_id and gone.source_identity = live.source_identity
     and gone.content_hash = live.content_hash and gone.occurrence = live.occurrence
    where live.stack_id = ${harness.stackId} and live.source_identity = ${SOURCE}
  `);
  return rows.map((row) => `${row.content_hash}:${row.occurrence}`);
}
