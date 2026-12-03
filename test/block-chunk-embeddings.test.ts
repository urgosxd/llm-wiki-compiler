/**
 * @file test/block-chunk-embeddings.test.ts
 * @description T8 of the fenced-block feature (S1, S4): the embeddings pass that fills
 * `wiki.fenced_block_chunks.vector`, and the transaction boundary it must not cross.
 *
 * ## The property, and why it is observed this way
 *
 * T1 wrote the block index inside the ingest transaction and left `vector` NULL. The pass
 * that fills it makes a MODEL CALL, and a model call must never run inside a transaction
 * that writes rows: it is unbounded in time and it is allowed to fail. So the pass is three
 * steps -- read the pending rows, embed them, write the vectors -- and only the outer two
 * touch the database.
 *
 * A test of the happy path alone would pass for an implementation that embedded inside the
 * ingest or the compile transaction, so the boundary is pinned by its CONSEQUENCE: when the
 * embedder throws, the captured rows are still there with NULL vectors and the compile still
 * succeeds. An in-transaction implementation loses the rows to the rollback (or fails the
 * compile) instead.
 *
 * ## Why each case reads the TABLE, never the pass's answer
 *
 * The contract is about what a later similarity read finds. A pass that returned
 * `{ chunks: 1 }` without writing, or wrote a vector onto the wrong row, reports the same
 * object; the rows are what disagree.
 *
 * ## Why the vectors are seeded instead of random
 *
 * The double maps a text to a vector whose FIRST component is a known seed, so cosine order
 * over the corpus is stated in the case rather than compared between two black boxes. The
 * similarity read then has one correct answer, and a NULL or mis-assigned vector changes it.
 */
import { sql, type SQL } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { compileAndReport } from "../packages/wiki/src/compiler/index.js";
import { saveSourceDocument } from "../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import { refreshBlockChunkEmbeddings } from "../packages/wiki/src/utils/block-chunk-embeddings.js";
import * as embeddingProvider from "../packages/wiki/src/utils/embedding-provider.js";
import { toVectorLiteral } from "../packages/wiki/src/utils/embeddings-database-write.js";
import { bindStack } from "../packages/wiki/src/utils/embeddings-tenant.js";
import { extractionAnswer, stubCompileProvider } from "./fixtures/compile-provider.js";
import type { KgPostgresHarness } from "./fixtures/kg-postgres.js";
import { provisionStack, wikiReachable } from "./fixtures/stack-harness.js";
import { useManagedTempRoots } from "./fixtures/temp-root.js";
import { testDatabaseUrl } from "./fixtures/test-database.js";

/** The table must exist for these cases to mean anything. */
const harnessReachable = await wikiReachable("block-embeddings");

/** A throwaway project root per case, removed by the fixture. */
const { tempRoot } = useManagedTempRoots();

/** The Stack each case seeds but does not share: `provisionStack` runs per case. */
let harness: KgPostgresHarness;

/** Dimensions of every vector here; the shipped column width. */
const DIMS = 768;

/** Cosine seed the double assigns to the block the similarity read must find first. */
const NEIGHBOUR_SEED = 0.95;

/** Cosine seed of the block that must NOT come first, far enough to be unambiguous. */
const FAR_SEED = 0.3;

/** First source identity, whose block is the expected neighbour of a {@link NEIGHBOUR_SEED} query. */
const SOURCE_ONE = "https://block-embeddings.test/one";

/** Second source identity, whose block is the far one. */
const SOURCE_TWO = "https://block-embeddings.test/two";

/** The block whose text carries the neighbour marker, and therefore the neighbour seed. */
const NEIGHBOUR_BLOCK = "```js\n// NEIGHBOUR\nconst alpha = 1;\n```";

/** The block whose text carries the far marker. */
const FAR_BLOCK = "```js\n// FAR\nconst beta = 2;\n```";

/** A 768-dimension vector whose cosine angle is decided by `seed`. */
function vectorWithSeed(seed: number): number[] {
  const values = new Array<number>(DIMS).fill(0.5);
  values[0] = seed;
  return values;
}

/** The seed a text is embedded at: the marker in the block decides, everything else is neutral. */
function seedFor(text: string): number {
  if (text.includes("NEIGHBOUR")) return NEIGHBOUR_SEED;
  if (text.includes("FAR")) return FAR_SEED;
  return 0.5;
}

/** The scripted embedder: what it was asked for, and a switch to make it fail. */
interface ScriptedEmbedder {
  /** Every text the provider was asked to embed, in order, INCLUDING a failing call's. */
  readonly texts: string[];
  /** Make every later call throw, the way an unreachable provider does. */
  fail(): void;
}

/**
 * Replace the embedding transport with a scripted one; no network, no key, no timing.
 *
 * Both entry points are provided because the batch primitive prefers `embedBatch` and
 * falls back to `embed`; a double with only one of them would exercise a different path
 * than production does.
 *
 * @returns The double, so a case can count and fail it.
 */
function installEmbedder(): ScriptedEmbedder {
  const texts: string[] = [];
  let failing = false;
  const batch = async (batchTexts: string[]): Promise<number[][]> => {
    texts.push(...batchTexts);
    if (failing) throw new Error("embedding provider unavailable");
    return batchTexts.map((text) => vectorWithSeed(seedFor(text)));
  };
  vi.spyOn(embeddingProvider, "getEmbeddingProvider").mockReturnValue({
    embed: async (text: string) => (await batch([text]))[0],
    embedBatch: batch,
  } as unknown as ReturnType<typeof embeddingProvider.getEmbeddingProvider>);
  return { texts, fail: () => { failing = true; } };
}

/** The environment the run gets: this case's database and this case's Stack, by name. */
function runEnv(): NodeJS.ProcessEnv {
  return { ...process.env, AKS_STACK_ID: harness.stackId, AKS_DATABASE_URL: testDatabaseUrl() };
}

/** One source document body holding exactly one fenced block. */
function documentFor(block: string): string {
  return `# Block Embeddings Topic\n\nProse before the block.\n\n${block}\n`;
}

/** Ingest one source: the production write path that captures blocks. */
async function ingest(identity: string, block: string): Promise<void> {
  await saveSourceDocument(harness.db, harness.stackId, {
    title: "Block Embeddings Topic",
    source: identity,
    document: documentFor(block),
  });
}

/** One stored block chunk row, as the table keeps it. */
type StoredChunk = {
  source_identity: string;
  occurrence: number;
  chunk_index: number;
  text: string;
  vector: string | null;
};

/** Read through a bound transaction, the way every tenant-scoped reader does. */
async function readRows<T extends Record<string, unknown>>(query: SQL): Promise<T[]> {
  return harness.db.transaction(async (tx) => {
    await bindStack(tx, harness.stackId);
    // The driver types a generic `execute` by its CONSTRAINT rather than by the requested
    // row type, so the narrowing has to be stated here, once, instead of at every call site.
    return (await tx.execute(query)) as unknown as T[];
  });
}

/** Every block chunk row this Stack holds, ordered so a comparison is a fact about rows. */
async function chunkRows(): Promise<StoredChunk[]> {
  return readRows<StoredChunk>(sql`
    select source_identity, occurrence, chunk_index, text, vector::text as vector
    from wiki.fenced_block_chunks
    where stack_id = ${harness.stackId}
    order by source_identity asc, content_hash asc, occurrence asc, chunk_index asc
  `);
}

/** The whole compile, with the scripted chat provider answering its three calls. */
async function compile(root: string, embeddings = true): Promise<unknown> {
  stubCompileProvider({
    extraction: () => extractionAnswer(["Block Embeddings Topic"]),
    body: () => "Body of the page.\n",
  });
  return compileAndReport(root, { env: runEnv(), embeddings });
}

/** The plan Postgres gives the similarity read, with sequential scans refused. */
async function similarityPlan(): Promise<string> {
  const query = toVectorLiteral(vectorWithSeed(NEIGHBOUR_SEED));
  const rows = await harness.db.transaction(async (tx) => {
    await bindStack(tx, harness.stackId);
    await tx.execute(sql`set local enable_seqscan = off`);
    return tx.execute(sql`
      explain (format json)
      select text from wiki.fenced_block_chunks
      order by vector <=> ${query}::vector
      limit 1
    `);
  });
  return JSON.stringify(rows);
}

/** Ingest both sources and compile, so the block index is filled and comparable. */
async function seedAndCompile(root: string): Promise<void> {
  await ingest(SOURCE_ONE, NEIGHBOUR_BLOCK);
  await ingest(SOURCE_TWO, FAR_BLOCK);
  expect(await compile(root)).toMatchObject({ errors: [] });
}

/** The capture write: NULL vectors, and not one model call inside the ingest transaction. */
function captureLeavesNullCase(): void {
  it("captures the rows with NULL vectors, and the ingest's own write asks the model nothing", async () => {
    const embedder = installEmbedder();

    await ingest(SOURCE_ONE, NEIGHBOUR_BLOCK);
    await ingest(SOURCE_TWO, FAR_BLOCK);

    // The capture transaction wrote both rows and acquired no model call: the embedding is
    // what a LATER pass adds, so a pass wired into this write fails the second assertion.
    expect(await chunkRows()).toEqual([
      { source_identity: SOURCE_ONE, occurrence: 1, chunk_index: 0, text: NEIGHBOUR_BLOCK, vector: null },
      { source_identity: SOURCE_TWO, occurrence: 1, chunk_index: 0, text: FAR_BLOCK, vector: null },
    ]);
    expect(embedder.texts).toEqual([]);
  });
}

/** The pass, on the happy path: the compile AFTER the ingest fills what capture left NULL. */
function fillOnCompileCase(): void {
  it("fills every captured block chunk's vector in the compile that follows the ingest", async () => {
    const embedder = installEmbedder();
    const root = await tempRoot("block-emb-fill-");

    await seedAndCompile(root);

    const rows = await chunkRows();
    expect(rows.map((row) => ({ text: row.text, embedded: row.vector !== null }))).toEqual([
      { text: NEIGHBOUR_BLOCK, embedded: true },
      { text: FAR_BLOCK, embedded: true },
    ]);
    // The model saw the block texts, so the vectors came from the pass and not from a default.
    expect(embedder.texts).toContain(NEIGHBOUR_BLOCK);
    expect(embedder.texts).toContain(FAR_BLOCK);
  });
}

/**
 * The transaction boundary, pinned by its consequence.
 *
 * A pass that embedded INSIDE the transaction that captured the rows cannot satisfy this: the
 * provider throws, the transaction rolls back, and the rows this case finds are gone (or the
 * compile fails with them). Only an implementation whose model call sits between two committed
 * transactions leaves the capture standing and NULL.
 */
function survivesProviderFailureCase(): void {
  it("keeps the captured rows at NULL vectors when the embedder fails, and the compile still succeeds", async () => {
    const embedder = installEmbedder();
    const root = await tempRoot("block-emb-fail-");
    await ingest(SOURCE_ONE, NEIGHBOUR_BLOCK);
    embedder.fail();

    expect(await compile(root)).toMatchObject({ errors: [] });

    // The pass RAN and was refused by the provider...
    expect(embedder.texts).toContain(NEIGHBOUR_BLOCK);
    // ...and the capture survived it. In-transaction embedding rolls these rows away instead.
    expect(await chunkRows()).toEqual([
      { source_identity: SOURCE_ONE, occurrence: 1, chunk_index: 0, text: NEIGHBOUR_BLOCK, vector: null },
    ]);
  });
}

/** The point of filling the column: the index answers a similarity read, not just stores a value. */
function similarityReadCase(): void {
  it("answers a cosine similarity read over the block index with the expected neighbour", async () => {
    installEmbedder();
    const root = await tempRoot("block-emb-similarity-");
    await seedAndCompile(root);

    const nearest = await readRows<{ source_identity: string; text: string; embedded: boolean }>(sql`
      select source_identity, text, vector is not null as embedded
      from wiki.fenced_block_chunks
      where stack_id = ${harness.stackId}
      order by vector <=> ${toVectorLiteral(vectorWithSeed(NEIGHBOUR_SEED))}::vector
      limit 1
    `);

    expect(nearest).toEqual([
      { source_identity: SOURCE_ONE, text: NEIGHBOUR_BLOCK, embedded: true },
    ]);
    // The read has to be served by the cosine HNSW index T1 declared, not by an exact scan that
    // would make the column similarity-comparable but not searchable. The assertion names the
    // SCAN node, so an index merely mentioned in a filter is not enough.
    expect(await similarityPlan()).toContain('"Index Name":"idx_fenced_block_chunks_vector"');
  });
}

/** Idempotence: a second run embeds nothing, writes nothing and duplicates nothing. */
function secondRunIsNoOpCase(): void {
  it("is idempotent: a second run of the pass embeds nothing and leaves every row byte-identical", async () => {
    const embedder = installEmbedder();
    const root = await tempRoot("block-emb-again-");
    await seedAndCompile(root);
    const before = await chunkRows();
    const asked = embedder.texts.length;

    const report = await refreshBlockChunkEmbeddings({ db: harness.db, stackId: harness.stackId });

    expect(before).toHaveLength(2);
    expect(report).toEqual({ chunks: 0, requests: 0 });
    expect(embedder.texts).toHaveLength(asked);
    expect(await chunkRows()).toEqual(before);
  });
}

/** The existing `embeddings: false` switch still means what it meant: no model call at all. */
function embeddingsOffCase(): void {
  it("stays out of a compile that switched embeddings off, leaving every block row unembedded", async () => {
    const embedder = installEmbedder();
    const root = await tempRoot("block-emb-off-");
    await ingest(SOURCE_ONE, NEIGHBOUR_BLOCK);

    expect(await compile(root, false)).toMatchObject({ errors: [] });

    // The switch that turns the page path off turns this pass off too: a caller keeping its
    // own semantic index must not be charged for one behind its back.
    expect(embedder.texts).toEqual([]);
    expect((await chunkRows()).map((row) => row.vector)).toEqual([null]);
  });
}

describe.skipIf(!harnessReachable)("the block chunk embeddings pass", () => {
  beforeEach(async () => {
    harness = (await provisionStack("block-embeddings")).harness;
    // A chat provider the compile stub can reach, and NO embedding override: the scripted
    // double replaces the embedding transport for every case here.
    process.env.LLMWIKI_PROVIDER = "anthropic";
    process.env.ANTHROPIC_API_KEY = "offline-key";
    delete process.env.LLMWIKI_EMBEDDINGS;
    delete process.env.LLMWIKI_EMBEDDING_PROVIDER;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.cleanup();
  });

  captureLeavesNullCase();
  fillOnCompileCase();
  survivesProviderFailureCase();
  similarityReadCase();
  secondRunIsNoOpCase();
  embeddingsOffCase();
});
