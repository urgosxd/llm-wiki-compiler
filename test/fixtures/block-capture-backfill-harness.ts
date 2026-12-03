/**
 * @file test/fixtures/block-capture-backfill-harness.ts
 * @description The raw-SQL readers the block-capture backfill suite compares before and after a run.
 *
 * ## Why a second harness instead of `fenced-blocks-store-harness.ts`
 *
 * That fixture is pinned to ONE identity (`SOURCE`) because the store's contract is about
 * what one source's rows become, and its `capturedAt`/`storedBlocks` take no identity. The
 * backfill suite needs the opposite shape: S4 compares TWO sources holding the SAME document
 * -- one written by the save path, one written by raw SQL and then backfilled -- so every
 * reader here takes the identity as an argument. Editing the store's fixture to widen it is
 * not available (no existing fixture may be edited here) and would make one fixture carry two
 * suites' shapes.
 *
 * ## Why every reader is raw SQL
 *
 * The rules the suite pins are about what the TABLE ends after the run -- a marker set, a
 * block row that did not exist, a `content` column whose bytes are unchanged -- not about
 * what the backfill returned. Only {@link seedUncapturedSource} writes, and it writes with
 * SQL on purpose: that is the historical state (a row from before the capture existed), which
 * the save path can no longer produce.
 *
 * ## Why the frontmatter lives in the seeded text
 *
 * S4 says the backfill passes the SAME frontmatter-stripped body the save path passes. A
 * fixture that seeded a bare body would make the two agree by accident; the two documents
 * here carry frontmatter so agreement is a fact about the strip, not about its absence.
 *
 * Nothing production-side lives here beyond the two hash helpers whose values the table
 * itself stores, so a seeded row is the row the save path would have written.
 */
import { sql } from "drizzle-orm";

import { hashSourceContent } from "../../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import type { KgPostgresHarness } from "./kg-postgres.js";

/**
 * One block row as the table keeps it: every column except the identity and the timestamps.
 *
 * A type alias, not an interface, for the reason `fenced-blocks-store-harness.ts` gives: the
 * driver's `execute` demands `Record<string, unknown>` and only an alias of an object type
 * carries the implicit index signature that satisfies it.
 */
export type StoredBlockColumn = {
  content_hash: string;
  occurrence: number;
  position: number;
  block: string;
  kind: "code" | "diagram";
  lang: string | null;
};

/** The fence the only-block cases write, and the bytes that must survive unchanged. */
export const FENCED_BLOCK = "```js\nconst answer = 42;\n```";

/**
 * The body a case states, stated SEPARATELY from the document that carries it.
 *
 * `position` is an offset INTO THIS BODY, and the backfill must find it by stripping the
 * frontmatter exactly as the save path does. Keeping the body as its own constant is what
 * lets a case name the expected offset without running the same stripper the code under test
 * runs -- an expectation derived from the implementation would agree with it by construction.
 */
export const FENCED_BODY = `lead\n\n${FENCED_BLOCK}\n\ntail`;

/** A document with frontmatter and one fence: what a pre-existing source row holds. */
export const FENCED_DOCUMENT = `---\ntitle: Fenced\n---\n${FENCED_BODY}`;

/** A document with frontmatter and NO fence: the measured-zero case. */
export const UNFENCED_DOCUMENT = "---\ntitle: Unfenced\n---\nprose only, no fence at all\n";

/**
 * Insert a source row with NO capture step, the state every pre-existing document is in.
 *
 * Deliberately not `saveSourceDocument`: that path captures, so it can no longer produce the
 * state this suite is about. The hash and the byte length are computed the way the save path
 * computes them, so the only difference from a real row is the marker and the block rows.
 *
 * @param harness - The provisioned Stack.
 * @param sourceIdentity - Identity the row is keyed by.
 * @param content - Full markdown, frontmatter included.
 */
export async function seedUncapturedSource(
  harness: KgPostgresHarness,
  sourceIdentity: string,
  content: string,
): Promise<void> {
  await harness.db.execute(sql`
    insert into wiki.source_documents
      (stack_id, source_identity, title, filename, content, content_hash, size_bytes)
    values (${harness.stackId}, ${sourceIdentity}, 'Seeded', 'seeded.md', ${content},
            ${hashSourceContent(content)}, ${Buffer.byteLength(content, "utf-8")})
  `);
}

/**
 * The source's stored text, as the table holds it.
 *
 * @param harness - The provisioned Stack.
 * @param sourceIdentity - Identity to read.
 * @returns The `content` column, byte for byte.
 */
export async function storedContent(
  harness: KgPostgresHarness,
  sourceIdentity: string,
): Promise<string | undefined> {
  const rows = await harness.db.execute<{ content: string }>(sql`
    select content from wiki.source_documents
    where stack_id = ${harness.stackId} and source_identity = ${sourceIdentity}
  `);
  return rows[0]?.content;
}

/**
 * The capture marker as text, so a case can tell "measured" from "nobody looked".
 *
 * @param harness - The provisioned Stack.
 * @param sourceIdentity - Identity to read.
 * @returns The marker, or null when nobody has looked.
 */
export async function captureMarker(
  harness: KgPostgresHarness,
  sourceIdentity: string,
): Promise<string | null> {
  const rows = await harness.db.execute<{ at: string | null }>(sql`
    select fenced_blocks_captured_at::text as at from wiki.source_documents
    where stack_id = ${harness.stackId} and source_identity = ${sourceIdentity}
  `);
  return rows[0]?.at ?? null;
}

/**
 * Every block row this source holds, ordered so a comparison is a fact about the rows.
 *
 * @param harness - The provisioned Stack.
 * @param sourceIdentity - Identity to read.
 * @returns One entry per live row, ordered by the key the table defines.
 */
export async function blockRows(
  harness: KgPostgresHarness,
  sourceIdentity: string,
): Promise<StoredBlockColumn[]> {
  const rows = await harness.db.execute<StoredBlockColumn>(sql`
    select content_hash, occurrence, position, block, kind, lang
    from wiki.fenced_blocks
    where stack_id = ${harness.stackId} and source_identity = ${sourceIdentity}
    order by content_hash asc, occurrence asc
  `);
  return rows.map((row) => ({ ...row }));
}

/**
 * How many block rows this source holds, without reading what they contain.
 *
 * @param harness - The provisioned Stack.
 * @param sourceIdentity - Identity to count.
 * @returns The live row count.
 */
export async function blockRowCount(
  harness: KgPostgresHarness,
  sourceIdentity: string,
): Promise<number> {
  const rows = await harness.db.execute<{ rows: number }>(sql`
    select count(*)::int as rows from wiki.fenced_blocks
    where stack_id = ${harness.stackId} and source_identity = ${sourceIdentity}
  `);
  return rows[0]!.rows;
}
