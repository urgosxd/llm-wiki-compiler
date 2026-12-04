/**
 * @file test/retraction-three-stores.test.ts
 * @description T6 of the fenced-block feature (S3, S4, S6): a retraction is ONE transaction
 * over THREE stores -- page body, artifact, search index -- and it takes the source's block
 * rows and writes their tombstone with it.
 *
 * ## The property, and the implementation it must reject
 *
 * S3 says the blocks die "in the same transaction as its pages", S4 that all three stores are
 * cleaned, S6 that the retraction is transactional by construction because a row is not a file.
 * Written as one property: **if any step of the retraction fails, nothing is deleted and every
 * store still reads as it did before.** An implementation that deletes each store in a
 * transaction of its own satisfies every happy path and fails exactly that, which is why the
 * failure case below is the discriminator and the success case is the non-vacuity control.
 *
 * ## How the failure is made late and REAL
 *
 * The removal batch is given the PRODUCTION source cleanup wrapped so that it does its work and
 * then throws -- the block rows and their tombstone are really deleted inside the batch, and the
 * failure arrives after them. The row deletes, the ledger, the block rows, the tombstone and the
 * index cascade therefore either all commit or none do. Where the block cleanup opens a
 * transaction of its own, the page rows are already durable by the time it throws: the artifact
 * is unlinked and the page body, its chunks and its ledger row are gone while the block rows
 * survive. The snapshot comparison below is what catches that asymmetry, and it caught it in the
 * mutation run recorded with this commit.
 *
 * ## Why every read is a PUBLIC one
 *
 * The claim is about what a reader finds, so the cases compose the readers a product surface
 * composes: `getStoredPage` for the page body, `readEmbeddingStoreFromDb` for the page side of
 * the search index, `readServableBlockChunks` for the block side, and a filesystem probe for the
 * artifact a migrated project leaves behind. No case inspects a table, and the TOMBSTONE is
 * pinned behaviourally: re-ingesting the same body numbers the same bytes after the hole, which
 * is only true if the deletions recorded the occurrences they took away.
 */
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { compileAndReport } from "../packages/wiki/src/compiler/index.js";
import { CompileStateDraft } from "../packages/wiki/src/compiler/compile-state-draft.js";
import { removeRetractedSourcePages } from "../packages/wiki/src/compiler/orphan.js";
import { getStoredPage } from "../packages/wiki/src/dimensions/wiki/page-store.js";
import { resolvePageSeams } from "../packages/wiki/src/dimensions/wiki/page-source-seam.js";
import {
  markSourceRetracted,
  saveSourceDocument,
  sourceRetractionState,
} from "../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import { createWikiStateRowsBackend } from "../packages/wiki/src/dimensions/wiki/wiki-state-source.js";
import { readServableBlockChunks, type BlockSearchRead } from "../packages/wiki/src/search/block-search.js";
import { readEmbeddingStoreFromDb } from "../packages/wiki/src/utils/embeddings-database.js";
import { emptySearchDiscards } from "../packages/wiki/src/utils/search-discards.js";
import * as embeddingProvider from "../packages/wiki/src/utils/embedding-provider.js";
import { extractionAnswer, stubCompileProvider } from "./fixtures/compile-provider.js";
import type { KgPostgresHarness } from "./fixtures/kg-postgres.js";
import { provisionStack, wikiReachable } from "./fixtures/stack-harness.js";
import { useManagedTempRoots } from "./fixtures/temp-root.js";
import { testDatabaseUrl } from "./fixtures/test-database.js";

/** The page and block tables must exist for these cases to mean anything. */
const harnessReachable = await wikiReachable("retraction-three-stores");

/** A throwaway project root per case, removed by the fixture. */
const { tempRoot } = useManagedTempRoots();

/** The Stack each case seeds but does not share: `provisionStack` runs per case. */
let harness: KgPostgresHarness;

/** Width of every vector this file writes; the shipped column width. */
const VECTOR_WIDTH = 768;

/** The concept the retracted source alone owns, and therefore the page that goes with it. */
const SLUG = "retracted-topic";

/** The concept a LIVE source owns in the collision case; it must survive untouched. */
const TWIN_SLUG = "twin-topic";

/** Source identity that is retracted, and the concept title it alone produces. */
const RETRACTED = "https://retraction-three-stores.test/retracted";
const RETRACTED_TITLE = "Retracted Topic";

/** Live source identity in the collision case, and its own concept title. */
const TWIN = "https://retraction-three-stores.test/twin";
const TWIN_TITLE = "Twin Topic";

/** One block, quoted twice by the retracted source so the occurrence numbering has a hole. */
const REPEATED_BLOCK = "```js\nconst answer = 42;\n```";

/** The block both sources quote in the collision case: same bytes, same `content_hash`. */
const SHARED_BLOCK = "```ts\nconst shared = 7;\n```";

/** Markers the extraction stub routes on: the source TEXT, never the title index. */
const MARKER_RETRACTED = "MARKER-RETRACTED-SOURCE";
const MARKER_TWIN = "MARKER-TWIN-SOURCE";

/** A 768-dimension vector; the value is irrelevant to every assertion here. */
function vector(): number[] {
  return new Array<number>(VECTOR_WIDTH).fill(0.5);
}

/**
 * Replace the embedding transport, so the page path fills its index without a network call.
 *
 * The page side of the search index is part of what a retraction must clean, so a case that
 * could not fill it would be asserting about a store that was empty for the wrong reason.
 */
function installEmbedder(): void {
  vi.spyOn(embeddingProvider, "getEmbeddingProvider").mockReturnValue({
    embed: async () => vector(),
    embedBatch: async (texts: string[]) => texts.map(() => vector()),
  } as unknown as ReturnType<typeof embeddingProvider.getEmbeddingProvider>);
}

/** The environment a run gets: this case's database and this case's Stack, by name. */
function runEnv(): NodeJS.ProcessEnv {
  return { ...process.env, AKS_STACK_ID: harness.stackId, AKS_DATABASE_URL: testDatabaseUrl() };
}

/** A source body: a marker the extraction stub routes on, then the blocks given. */
function sourceBody(marker: string, blocks: readonly string[]): string {
  return `# ${marker}\n\nProse for ${marker}.\n\n${blocks.join("\n\nMore prose.\n\n")}\n`;
}

/**
 * Ingest one source through the production write path, which captures its blocks.
 *
 * @param identity - Source identity to ingest.
 * @param title - Title the document is stored under.
 * @param body - Source body, fences included.
 */
async function ingest(identity: string, title: string, body: string): Promise<void> {
  await saveSourceDocument(harness.db, harness.stackId, { title, source: identity, document: body });
}

/**
 * Run the whole compile, with the chat provider answering one concept per source.
 *
 * @param root - Project root the compile runs over.
 * @param extraction - Extraction tool-call answer, chosen from the system prompt.
 * @returns The compile's own report.
 */
async function compile(
  root: string,
  extraction: (system: string) => string,
): Promise<Awaited<ReturnType<typeof compileAndReport>>> {
  stubCompileProvider({ extraction, body: () => "Body of the page.\n" });
  return await compileAndReport(root, { env: runEnv() });
}

/** The page row, as the page store serves it. */
async function pageOf(slug: string): Promise<string | null> {
  return (await getStoredPage(harness.db, harness.stackId, "concepts", slug))?.body ?? null;
}

/** The page side of the index, as the production reader serves it. */
async function indexedPages(): Promise<readonly string[]> {
  const store = await readEmbeddingStoreFromDb(harness.db, harness.stackId);
  return (store?.entries ?? []).map((entry) => entry.pageId);
}

/** The block side of the index, as the block search reads it. */
async function blockRead(): Promise<BlockSearchRead> {
  return await readServableBlockChunks(harness.db, harness.stackId);
}

/** Whether a path exists, for the artifact store (which is a file, not a row). */
async function exists(target: string): Promise<boolean> {
  return await stat(target).then(() => true, () => false);
}

/** The artifact a Stack-backed compile never writes: planted, because a migrated project has one. */
function artifactPath(root: string, slug: string): string {
  return path.join(root, "wiki", "concepts", `${slug}.md`);
}

/**
 * Plant the leftover `.md` a project migrated off the file backend really has.
 *
 * @param root - Scratch project root.
 * @param slug - Concept slug whose artifact to plant.
 * @returns The absolute path written.
 */
async function plantArtifact(root: string, slug: string): Promise<string> {
  const target = artifactPath(root, slug);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `---\ntitle: ${slug}\n---\n\nLeft over from a migrated project.\n`, "utf8");
  return target;
}

/** Every store, read the way a product surface reads it, as ONE comparable value. */
interface StoreSnapshot {
  readonly pageBody: string | null;
  readonly artifact: boolean;
  readonly index: readonly string[];
  readonly blocks: BlockSearchRead;
}

/**
 * Read all three stores at one instant.
 *
 * A snapshot rather than a list of literals because the atomicity case asserts that the FAILED
 * retraction changed nothing, and "nothing" is only measurable against the whole of what it
 * would have changed.
 *
 * @param root - Scratch project root holding the artifact.
 * @param slug - Concept slug whose page and artifact to read.
 * @returns The stores as one value.
 */
async function snapshot(root: string, slug: string): Promise<StoreSnapshot> {
  return {
    pageBody: await pageOf(slug),
    artifact: await exists(artifactPath(root, slug)),
    index: await indexedPages(),
    blocks: await blockRead(),
  };
}

/** The texts the block index serves, sorted, so a comparison is about content and not order. */
function blockTexts(read: BlockSearchRead): string[] {
  return read.chunks.map((chunk) => chunk.text).sort();
}

/** The retracted source's body: the same block twice, so occurrences 1 and 2 are both recorded. */
function repeatedBlockBody(): string {
  return sourceBody(MARKER_RETRACTED, [REPEATED_BLOCK, REPEATED_BLOCK]);
}

/**
 * Plant the state every case starts from: one ingested source holding two block rows, and a
 * compile that stored its page and filled both sides of the index.
 *
 * @param root - Scratch project root.
 * @returns The planted artifact's path.
 */
async function seedCompiledSource(root: string): Promise<string> {
  installEmbedder();
  await ingest(RETRACTED, RETRACTED_TITLE, repeatedBlockBody());
  expect(await compile(root, () => extractionAnswer([RETRACTED_TITLE]))).toMatchObject({ errors: [] });
  const artifact = await plantArtifact(root, SLUG);

  // Non-vacuity: every store holds the source's rows BEFORE anything is retracted, so the
  // assertions after it cannot pass on a corpus that was empty to begin with.
  expect(await pageOf(SLUG)).not.toBeNull();
  expect(await indexedPages()).toEqual([`concepts/${SLUG}`]);
  expect(blockTexts(await blockRead())).toEqual([REPEATED_BLOCK, REPEATED_BLOCK]);
  return artifact;
}

/**
 * The happy path, and the whole of S4: one retraction empties all three stores and the tombstone
 * keeps the numbers the deletion took away.
 */
function cleansEveryStoreCase(): void {
  it("retracts page body, artifact, index and block rows with one commit, and remembers the occurrences", async () => {
    const root = await tempRoot("retraction-three-stores-");
    const artifact = await seedCompiledSource(root);

    expect(await markSourceRetracted(harness.db, harness.stackId, RETRACTED)).toBe(1);
    const applied = await compile(root, () => extractionAnswer([RETRACTED_TITLE]));

    // The compile applied the removal to this source and nobody else.
    expect(applied.orphanedPages).toEqual([SLUG]);
    // (a) page body
    expect(await pageOf(SLUG)).toBeNull();
    // (b) artifact
    expect(await exists(artifact)).toBe(false);
    // (c) page side of the search index
    expect(await indexedPages()).toEqual([]);
    // (c) block side of the search index
    const after = await blockRead();
    expect(after.chunks).toEqual([]);
    // An HONEST zero, not a withheld row: there is nothing left for the reader to exclude.
    expect(after.discards).toEqual(emptySearchDiscards());

    // (d) the TOMBSTONE, read behaviourally: re-ingesting the same body numbers the same bytes
    // AFTER the hole, which only holds if the removal recorded occurrences 1 and 2 on the way out.
    await ingest(RETRACTED, RETRACTED_TITLE, repeatedBlockBody());
    expect(await compile(root, () => extractionAnswer([RETRACTED_TITLE]))).toMatchObject({ errors: [] });
    expect((await blockRead()).chunks.map((chunk) => chunk.occurrence).sort()).toEqual([3, 4]);
  });
}

/**
 * The discriminator: a failure AFTER the block rows are deleted must take the whole retraction
 * with it.
 *
 * The cleanup handed to the removal is the PRODUCTION one, wrapped so it does its work and then
 * throws. Reading the state back is the whole assertion -- a per-store implementation leaves the
 * page rows, the ledger, the artifact unlink and the index cascade committed while the block rows
 * come back with the rollback.
 */
function failureLeavesNothingDeletedCase(): void {
  it("leaves every store and the source exactly as they were when the retraction fails late", async () => {
    const root = await tempRoot("retraction-three-stores-fail-");
    await seedCompiledSource(root);
    expect(await markSourceRetracted(harness.db, harness.stackId, RETRACTED)).toBe(1);
    const before = await snapshot(root, SLUG);
    // The mark alone deletes nothing: the pre-state still holds every row, and the block read
    // withholds them by the mark rather than by their absence.
    expect(before.pageBody).not.toBeNull();
    expect(before.blocks.chunks).toEqual([]);
    expect(before.blocks.discards.block_chunks.source_retracted).toBe(2);
    // Not the embedding store: these are block-index rows, and `search_index` reports a store
    // this read never touches.
    expect(before.blocks.discards.search_index.source_retracted).toBe(0);

    const seams = resolvePageSeams(harness.db, runEnv());
    const cleanup = seams.sourceCleanup;
    if (cleanup === undefined) throw new Error("no source cleanup resolved — is the Stack bound?");
    const draft = await CompileStateDraft.load(root, createWikiStateRowsBackend(harness.db, harness.stackId));

    await expect(
      removeRetractedSourcePages(
        root, RETRACTED, draft, seams.content, seams.sink, seams.remover,
        seams.transaction, seams.removalLedger, failLateCleanup(cleanup),
      ),
    ).rejects.toThrow(/synthetic late retraction failure/);

    expect(await snapshot(root, SLUG)).toEqual(before);
    expect(await sourceRetractionState(harness.db, harness.stackId, RETRACTED)).toBe("retracted");
  });
}

/**
 * The production cleanup, made to fail AFTER it has done its work.
 *
 * Doing the work first is what makes the failure late: the block rows and the tombstone are
 * really deleted, so a transaction that does not also hold the page deletions lets that deletion
 * stand while the pages come back.
 *
 * @param cleanup - The seam the compiler resolves for a real run.
 * @returns A cleanup that deletes and then throws.
 */
function failLateCleanup(
  cleanup: (sourceIdentity: string) => Promise<void>,
): (sourceIdentity: string) => Promise<void> {
  return async (sourceIdentity) => {
    await cleanup(sourceIdentity);
    throw new Error("synthetic late retraction failure");
  };
}

/**
 * The property T7 pinned, kept intact under the new lifecycle: the deletion is keyed on the
 * SOURCE, so a live source quoting the same bytes keeps its block and its page.
 */
function twinSurvivesCase(): void {
  it("keeps a live source's identical block servable when the source sharing its content_hash is retracted", async () => {
    const root = await tempRoot("retraction-three-stores-twin-");
    installEmbedder();
    await ingest(RETRACTED, RETRACTED_TITLE, sourceBody(MARKER_RETRACTED, [SHARED_BLOCK]));
    await ingest(TWIN, TWIN_TITLE, sourceBody(MARKER_TWIN, [SHARED_BLOCK]));
    expect(await compile(root, routeBySourceMarker)).toMatchObject({ errors: [] });

    // The collision is MEASURED before the retraction: two servable rows, one content hash.
    const before = await blockRead();
    expect(before.chunks.map((chunk) => chunk.sourceIdentity).sort()).toEqual([RETRACTED, TWIN]);
    expect(new Set(before.chunks.map((chunk) => chunk.contentHash)).size).toBe(1);

    expect(await markSourceRetracted(harness.db, harness.stackId, RETRACTED)).toBe(1);
    expect((await compile(root, routeBySourceMarker)).orphanedPages).toEqual([SLUG]);

    // THE PIN: the retracted source's row is gone and the live twin's identical row is not.
    const after = await blockRead();
    expect(after.chunks.map((chunk) => ({ source: chunk.sourceIdentity, hash: chunk.contentHash })))
      .toEqual([{ source: TWIN, hash: before.chunks[0]?.contentHash }]);
    expect(after.discards).toEqual(emptySearchDiscards());
    // And the shared bytes did not take the twin's page with them.
    expect(await pageOf(TWIN_SLUG)).not.toBeNull();
    expect(await pageOf(SLUG)).toBeNull();
    expect(await indexedPages()).toEqual([`concepts/${TWIN_SLUG}`]);
  });
}

/** The extraction answer for each source, routed on the source TEXT rather than the title index. */
function routeBySourceMarker(system: string): string {
  return system.includes(MARKER_TWIN) ? extractionAnswer([TWIN_TITLE]) : extractionAnswer([RETRACTED_TITLE]);
}

/**
 * The provider switches every case here runs under: a chat provider the stub replaces, and no
 * embedding override at all, because each case installs its own embedding transport.
 *
 * Named rather than inlined so the switch list has ONE home in this file: the compile stub and the
 * embedding double are two different seams, and a case that set half of either would reach a
 * vendor from a suite that says it does not.
 */
function useOfflineProviderEnv(): void {
  process.env.LLMWIKI_PROVIDER = "anthropic";
  process.env.ANTHROPIC_API_KEY = "offline-key";
  delete process.env.LLMWIKI_EMBEDDINGS;
  delete process.env.LLMWIKI_EMBEDDING_PROVIDER;
}

describe.skipIf(!harnessReachable)("a retraction is one transaction over three stores", () => {
  beforeEach(async () => {
    harness = (await provisionStack("retraction-three-stores")).harness;
    useOfflineProviderEnv();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.cleanup();
  });

  cleansEveryStoreCase();
  failureLeavesNothingDeletedCase();
  twinSurvivesCase();
});
