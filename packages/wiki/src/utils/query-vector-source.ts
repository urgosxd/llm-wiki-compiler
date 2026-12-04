/**
 * @file packages/wiki/src/utils/query-vector-source.ts
 * @description How ONE search embeds its query: at most once per width, shared by every store.
 *
 * ## Why this is a source and not a value
 *
 * More than one store can be ranked against the SAME query. The page index and the fenced-block
 * index are separate tables holding separate vectors, and a search asks both -- so embedding the
 * question once per store would bill two provider requests, and with a provider that is not
 * deterministic it would rank the two stores against slightly different vectors. Then "which of
 * these is nearer the question" would no longer be one question.
 *
 * Handing every reader the same SOURCE makes that structural: the first reader to need a vector
 * pays for it, every other reader gets the same one, and no call site has to know which came
 * first.
 *
 * ## Why it is LAZY
 *
 * Both ranking paths return before embedding when they have no candidate to score -- "Skips a
 * billed provider round-trip whose result could only be scored against an empty pool". A source
 * that embedded up front, at the top of a search, would spend that request anyway. So the
 * embedding is deferred until a reader actually has something to rank, which is also what keeps a
 * corpus whose block vectors have not been filled yet at zero provider requests.
 *
 * ## Why the vector is keyed by WIDTH
 *
 * The page store declares its dimensions in its header; a block chunk's width is the schema's. Two
 * widths are two vectors, and returning one width's vector for another would be a vector compared
 * against numbers it does not describe -- the confidently-wrong answer the integrity check exists
 * to prevent. So a width is asked for and a width is cached, and `assertVectorValid` still runs on
 * every answer, exactly as a direct call did.
 */

import { getEmbeddingProvider } from "./embedding-provider.js";
import { assertVectorValid } from "./embeddings-validate.js";

/** One search's query embedding, computed at most once per width. */
export interface QueryVectorSource {
  /**
   * The query embedding at the width asked for, computed at most once per width.
   *
   * @param dimensions - Vector width the caller is about to compare against.
   * @returns The embedded query, dimension-checked exactly as a direct call is.
   */
  get(dimensions: number): Promise<number[]>;
}

/**
 * Embed the query string and assert the returned vector matches the store dim.
 *
 * A non-positive `dimensions` means the store declares none — an empty store written by a rebuild
 * that had nothing to embed carries 0. Passing that through would assert `vector.length === 0` and
 * throw on every query, permanently: nothing rewrites the store, so it never recovers. Treat it as
 * UNKNOWN instead and let the vector's own integrity check stand alone.
 *
 * @param question - The query text.
 * @param dimensions - Width the caller's store declares, or 0 when it declares none.
 * @returns The embedded query.
 */
async function embedQuery(question: string, dimensions: number): Promise<number[]> {
  const vec = await getEmbeddingProvider().embed(question, "query");
  assertVectorValid(vec, dimensions > 0 ? dimensions : undefined);
  return vec;
}

/**
 * One query's embedding, computed at most once per width, shared by every reader.
 *
 * @param question - The query text to embed.
 * @returns A source the ranking paths and the block read share.
 */
export function createQueryVectorSource(question: string): QueryVectorSource {
  const embedded = new Map<number, Promise<number[]>>();
  return {
    get: (dimensions: number): Promise<number[]> => {
      const known = embedded.get(dimensions);
      if (known !== undefined) return known;
      // Stored BEFORE it settles, so two readers that ask at once share one request instead of
      // racing two.
      const pending = embedQuery(question, dimensions);
      embedded.set(dimensions, pending);
      return pending;
    },
  };
}

/**
 * The query vector a ranking level scores against.
 *
 * @param question - The query text, used when the caller supplied no shared source.
 * @param dimensions - Width the level's store declares.
 * @param shared - The source a caller handed down, when it has one.
 * @returns The query embedding.
 */
export async function rankQueryVector(
  question: string,
  dimensions: number,
  shared?: QueryVectorSource,
): Promise<number[]> {
  return shared === undefined ? await embedQuery(question, dimensions) : await shared.get(dimensions);
}
