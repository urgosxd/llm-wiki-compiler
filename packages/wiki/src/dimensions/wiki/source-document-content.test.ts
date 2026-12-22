/**
 * @file src/dimensions/wiki/source-document-content.test.ts
 * @description S3: the wiki-corpus write the source-replacement bridge makes, and the derived
 * fenced-block index it has to keep in step with it.
 *
 * ## Why the row is created by the INGEST door and not by an insert
 *
 * `saveSourceDocument` is what stamps `fenced_blocks_captured_at` and writes the block rows, so
 * seeding through it is the only way the starting state is a real captured corpus row. The
 * replacement is then measured against what an INGEST of the same bytes would have stored: a second
 * source is ingested with the new content, and the replaced row's `content_hash` must equal that
 * one — so the expected digest is the store's own formula rather than a copy of it.
 *
 * ## Why the block rows are the point
 *
 * The four content columns could be right while the block index still pointed at the OLD blocks,
 * and a stale block stays servable: block search joins only `retracted_at is null`, and the KG
 * reader builds entities from whatever blocks the row holds. A replacement that skipped capture
 * would therefore be wrong in the one place a reader looks.
 *
 * ## Why the predicate is measured on neighbours
 *
 * `(stack_id, source_identity)` is the row's primary key and the tenant is bound by a
 * transaction-local GUC, so the two ways a rewrite could reach the WRONG corpus are a predicate
 * missing `source_identity` and one missing the tenant. Both neighbours — another identity in the
 * same Stack, and the SAME identity in another Stack — are asserted unchanged, rows and blocks.
 */
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import { provisionStack } from "../../../../../test/fixtures/stack-harness.js";
import { updateSourceDocumentContent } from "./source-document-content.js";
import { markSourceRetracted, saveSourceDocument } from "./source-documents-store.js";

/** The identity the replaced source is stored under. */
const SOURCE = "https://bridge.test/original";

/** A second identity in the SAME Stack, which the replacement must never reach. */
const OTHER_SOURCE = "https://bridge.test/other";

/** An identity in ANOTHER Stack, carrying the SAME identity string as {@link SOURCE}. */
const SOURCE_PEER_STACK = SOURCE;

/** A same-Stack identity that receives the NEW content through the ingest door, for the hash pin. */
const PEER = "https://bridge.test/peer";

/** An identity no Stack holds, for the unmatched case. */
const ABSENT = "https://bridge.test/absent";

/** The corpus row as the bridge's predictions read it. */
type CorpusRow = {
  content: string;
  content_hash: string;
  size_bytes: number;
  changed_at: string;
  captured_at: string | null;
};

/** One stored block row, as `wiki.fenced_blocks` keeps it. */
type BlockRow = { block: string; kind: string; lang: string | null; occurrence: number };

/** The document an ingest starts from: frontmatter plus ONE fenced block. */
const OLD_DOC = "---\ntitle: Alpha\n---\n\nintro\n\n```js\nconst old = 1;\n```\n";

/** A neighbour document in the same Stack: a DIFFERENT block the replacement must not touch. */
const NEIGHBOUR_DOC = "---\ntitle: Neighbour\n---\n\nintro\n\n```js\nconst neighbour = 1;\n```\n";

/** The replacement bytes: the same frontmatter, a DIFFERENT block. */
const NEW_DOC = "---\ntitle: Alpha\n---\n\nintro\n\n```ts\nconst fresh = 2;\n```\n";

/** The block the replacement states, verbatim. */
const NEW_BLOCK = "```ts\nconst fresh = 2;\n```";

/** The block the replaced document used to state. */
const OLD_BLOCK = "```js\nconst old = 1;\n```";

/** Every Stack a case provisioned, released after it. */
const cleanups: (() => Promise<void>)[] = [];

/** Refuse to run against a database this worker never reached. */
function requireDatabase(harness: KgPostgresHarness): void {
  expect(harness.reachable, "no database reached this worker: the bridge's wiki-corpus write is void").toBe(true);
}

/** Provisions one Stack, registers its release, and refuses to run without a live database. */
async function stack(label: string): Promise<KgPostgresHarness> {
  const harness = (await provisionStack(label)).harness;
  cleanups.push(() => harness.cleanup());
  requireDatabase(harness);
  return harness;
}

/** Ingests one source with a document, through the shipped writer. */
async function ingest(harness: KgPostgresHarness, source: string, document: string): Promise<void> {
  await saveSourceDocument(harness.db, harness.stackId, {
    title: "Alpha",
    document,
    source,
  });
}

/** The corpus row of one source, or `undefined` when the Stack holds none. */
async function corpusRow(
  harness: KgPostgresHarness,
  source: string,
): Promise<CorpusRow | undefined> {
  const rows = await harness.db.execute<CorpusRow>(sql`
    select content, content_hash, size_bytes, changed_at::text as changed_at,
           fenced_blocks_captured_at::text as captured_at
    from wiki.source_documents
    where stack_id = ${harness.stackId} and source_identity = ${source}
  `);
  return rows[0];
}

/** Every block row of one source, ordered by occurrence. */
async function blockRows(harness: KgPostgresHarness, source: string): Promise<BlockRow[]> {
  const rows = await harness.db.execute<BlockRow>(sql`
    select block, kind, lang, occurrence from wiki.fenced_blocks
    where stack_id = ${harness.stackId} and source_identity = ${source}
    order by occurrence
  `);
  return rows.map((row) => ({ ...row }));
}

/** The corpus row of one source, throwing when the Stack holds none. */
async function requireRow(harness: KgPostgresHarness, source: string): Promise<CorpusRow> {
  const row = await corpusRow(harness, source);
  if (row === undefined) throw new Error(`no corpus row for ${source}`);
  return row;
}

/** The row AND its blocks, as the neighbour and no-op cases compare them. */
async function state(harness: KgPostgresHarness, source: string): Promise<Record<string, unknown>> {
  return { row: await corpusRow(harness, source), blocks: await blockRows(harness, source) };
}

/** Calls the bridge's wiki write inside a transaction, the way the replacement route does. */
async function replaceContent(
  harness: KgPostgresHarness,
  source: string,
  content: string,
): Promise<boolean> {
  return await harness.db.transaction((tx) =>
    updateSourceDocumentContent(tx as unknown as DatabaseHandle, harness.stackId, source, content),
  );
}

/** Moves the stored `changed_at` back to a fixed instant, so advancement is observable. */
async function seedChangedAt(harness: KgPostgresHarness, source: string): Promise<void> {
  await harness.db.execute(sql`
    update wiki.source_documents set changed_at = '2020-01-01T00:00:00Z'::timestamptz
    where stack_id = ${harness.stackId} and source_identity = ${source}
  `);
}

afterEach(async () => {
  for (const cleanup of cleanups) await cleanup();
  cleanups.length = 0;
});

/** The replacement rewrites the content columns AND the derived block index in one transaction. */
function recaptureCase(): void {
  it("updates the content columns and re-captures the derived block index", async () => {
    const harness = await stack("src-doc-content-update");
    await ingest(harness, SOURCE, OLD_DOC);
    await ingest(harness, PEER, NEW_DOC);
    await seedChangedAt(harness, SOURCE);
    const before = await requireRow(harness, SOURCE);
    const peer = await requireRow(harness, PEER);

    expect(await replaceContent(harness, SOURCE, NEW_DOC)).toBe(true);

    const after = await requireRow(harness, SOURCE);
    expect(after.content).toBe(NEW_DOC);
    expect(after.content_hash).toBe(peer.content_hash);
    expect(after.size_bytes).toBe(peer.size_bytes);
    expect(after.size_bytes).toBe(Buffer.byteLength(NEW_DOC, "utf-8"));
    expect(after.changed_at > before.changed_at).toBe(true);
    expect(after.captured_at).not.toBeNull();
    const blocks = await blockRows(harness, SOURCE);
    expect(blocks).toEqual(await blockRows(harness, PEER));
    expect(blocks).toEqual([{ block: NEW_BLOCK, kind: "code", lang: "ts", occurrence: 1 }]);
    expect(blocks).not.toContainEqual(expect.objectContaining({ block: OLD_BLOCK }));
  });
}

/** The predicate reaches neither another identity in the Stack nor the same one in another Stack. */
function isolationCase(): void {
  it("leaves another identity in the same Stack and the same identity in another Stack alone", async () => {
    const origin = await stack("src-doc-content-origin");
    const other = await stack("src-doc-content-other");
    await ingest(origin, SOURCE, OLD_DOC);
    await ingest(origin, OTHER_SOURCE, NEIGHBOUR_DOC);
    await ingest(other, SOURCE_PEER_STACK, OLD_DOC);
    const neighbourBefore = await state(origin, OTHER_SOURCE);
    const otherStackBefore = await state(other, SOURCE_PEER_STACK);

    expect(await replaceContent(origin, SOURCE, NEW_DOC)).toBe(true);

    expect((await corpusRow(origin, SOURCE))?.content).toBe(NEW_DOC);
    expect(await state(origin, OTHER_SOURCE)).toEqual(neighbourBefore);
    expect(await state(other, SOURCE_PEER_STACK)).toEqual(otherStackBefore);
  });
}

/** An identity no live row matches, and a retracted row that matches but must not come back. */
function unmatchedAndRetractedCases(): void {
  it("answers false and writes nothing when no live row matches the identity", async () => {
    const harness = await stack("src-doc-content-miss");
    await ingest(harness, SOURCE, OLD_DOC);
    const before = await state(harness, SOURCE);

    expect(await replaceContent(harness, ABSENT, NEW_DOC)).toBe(false);

    expect(await state(harness, SOURCE)).toEqual(before);
  });

  it("leaves a retracted row, and its blocks, untouched and answers false", async () => {
    const harness = await stack("src-doc-content-retracted");
    await ingest(harness, SOURCE, OLD_DOC);
    await markSourceRetracted(harness.db, harness.stackId, SOURCE);
    const before = await state(harness, SOURCE);

    expect(await replaceContent(harness, SOURCE, NEW_DOC)).toBe(false);

    expect(await state(harness, SOURCE)).toEqual(before);
  });
}

describe("the bridge's wiki-corpus write", () => {
  recaptureCase();
  isolationCase();
  unmatchedAndRetractedCases();
});
