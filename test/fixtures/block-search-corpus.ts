/**
 * @file test/fixtures/block-search-corpus.ts
 * @description Fenced blocks with vectors, and the scripted embedder that puts them
 * there, shared by the MCP `search_pages` and SDK `search` block suites.
 *
 * ## Why a fixture and not two local copies
 *
 * Both suites need the identical corpus: sources ingested through the production write
 * path (so the block rows are CAPTURED, not hand-written) and then embedded by the pass
 * that fills `wiki.fenced_block_chunks.vector`. Written twice, the copies drift -- and
 * the copy that drifts keeps passing, because a corpus with no vectors answers with no
 * blocks and every assertion about "no blocks" stays green.
 *
 * ## Why the seeds are the numbers the shared search fixture already uses
 *
 * `seedFor` gives the block marked `NEIGHBOUR` the same seed as the query vector the
 * shared search fixture stubs (0.95), so a block's rank against that query is stated
 * here rather than compared between two black boxes. `FAR` sits at 0.3 so a case can
 * name a block that must NOT win.
 */

import { vi } from "vitest";
import * as embeddingProvider from "../../packages/wiki/src/utils/embedding-provider.js";
import { saveSourceDocument } from "../../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import { refreshBlockChunkEmbeddings } from "../../packages/wiki/src/utils/block-chunk-embeddings.js";
import { vector } from "./search-embedding-corpus.js";
import type { KgPostgresHarness } from "./kg-postgres.js";

/** Seed of the block whose text carries the `NEIGHBOUR` marker. */
export const NEIGHBOUR_SEED = 0.95;

/** Seed of the block whose text carries the `FAR` marker. Nothing near the query. */
export const FAR_SEED = 0.3;

/**
 * A `ts` block: the `lang` a hit must carry, and the `kind` a model reads it under.
 *
 * One chunk, because it is short: `splitBlockIntoChunks` only cuts on the block's own
 * line boundaries once it exceeds the chunk budget.
 */
export const TS_BLOCK = "```ts\n// NEIGHBOUR\nconst answer: number = 42;\n```";

/** A second block, embedded far from the query, so "which block won" is a real answer. */
export const FAR_BLOCK = "```js\n// FAR\nconsole.log('far');\n```";

/**
 * The seed a text is embedded at.
 *
 * The marker decides, and everything else is embedded at the QUERY seed on purpose: the
 * query string itself carries neither marker, so it lands on 0.95 -- the same vector the
 * shared fixture's stub returns -- and the page ranking those suites already assert is
 * untouched by installing this double.
 *
 * @param text - Text handed to the embedder.
 * @returns The first component of the vector it must answer with.
 */
function seedFor(text: string): number {
  if (text.includes("NEIGHBOUR")) return NEIGHBOUR_SEED;
  if (text.includes("FAR")) return FAR_SEED;
  return NEIGHBOUR_SEED;
}

/**
 * Replace the embedding transport with the scripted double above.
 *
 * Both entry points are provided because the embedding batch primitive prefers
 * `embedBatch` and falls back to `embed`; a double with only one of them would exercise
 * a different path than production does.
 *
 * @returns The texts the provider was asked to embed, in order. The array is the double's
 *   own log, so a caller reads it after the work it wants to measure.
 */
export function installScriptedEmbedder(): string[] {
  const texts: string[] = [];
  const batch = async (batchTexts: string[]): Promise<number[][]> => {
    texts.push(...batchTexts);
    return batchTexts.map((text) => vector(seedFor(text)));
  };
  vi.spyOn(embeddingProvider, "getEmbeddingProvider").mockReturnValue({
    embed: async (text: string) => {
      texts.push(text);
      return vector(seedFor(text));
    },
    embedBatch: batch,
  } as unknown as ReturnType<typeof embeddingProvider.getEmbeddingProvider>);
  return texts;
}

/**
 * Ingest one source holding one fenced block, through the production write path.
 *
 * `saveSourceDocument` is what captures the block rows and cuts them into chunks; seeding
 * the rows by hand would let this fixture's idea of a captured source drift from the
 * capture that actually runs.
 *
 * @param harness - Stack that owns the source.
 * @param identity - Source identity to ingest.
 * @param block - The fenced block, fences included.
 */
export async function ingestBlockSource(
  harness: KgPostgresHarness,
  identity: string,
  block: string,
): Promise<void> {
  await saveSourceDocument(harness.db, harness.stackId, {
    title: "Block corpus",
    document: `# Block corpus\n\nProse before the block.\n\n${block}\n`,
    source: identity,
  });
}

/**
 * Fill every pending block chunk vector with the scripted double's answers.
 *
 * This is the production pass (`refreshBlockChunkEmbeddings`), not a hand-written
 * UPDATE: the vectors a search ranks against are the ones the pass wrote, and a row it
 * did not embed stays NULL -- which is the state the `vector_missing` case needs.
 *
 * @param harness - Stack whose block chunks to embed.
 * @returns The texts the provider was asked to embed, so a case can count what a later
 *   SEARCH spends against the same double.
 */
export async function fillBlockVectors(harness: KgPostgresHarness): Promise<string[]> {
  const texts = installScriptedEmbedder();
  await refreshBlockChunkEmbeddings({ db: harness.db, stackId: harness.stackId });
  return texts;
}
