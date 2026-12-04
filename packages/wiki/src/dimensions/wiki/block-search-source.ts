/**
 * @file packages/wiki/src/dimensions/wiki/block-search-source.ts
 * @description The block index, resolved to the request's backend, as a search reads it.
 *
 * ## Why a seam of its own
 *
 * The fenced-block index is ROW-ONLY: `wiki.fenced_block_chunks` has no file form, so a project
 * with no Stack has no block index and nothing to read. That is not a degradation -- it is the
 * truthful answer for that deployment, and it is what `blocks: []` reports -- but the caller
 * cannot state it without holding a database handle, and the retrieval path deliberately holds
 * none (it takes sources, not handles, so a project on disk keeps working).
 *
 * So the decision lives HERE, beside `withEmbeddingStoreSource` and `withRegistrySource`, and for
 * the same reason: the backend a read uses is settled in one place, from one variable, by
 * `page-backend-resolution.ts`. A second opinion about "is this a Stack" is how two answers to
 * one question start disagreeing.
 *
 * ## Why it is NOT part of the embedding seam
 *
 * They answer different questions and fail differently: the embedding source says which VECTORS
 * exist for pages, and the block source says which block CHUNKS a search may serve. A corpus can
 * have fully embedded pages and an unembedded block index -- that is the normal state between two
 * embedding passes -- and it must still answer with pages.
 */
import { createBlockSearchSource, type BlockSearchSource } from "../../search/block-search.js";
import type { StackAuthority } from "../stack-authority.js";
import { withResolvedBackend } from "./page-backend-resolution.js";

/**
 * Run `fn` with the block search source for this environment, or `undefined` for files.
 *
 * `undefined` is the file backend's answer, not an empty source: a project with no Stack has no
 * block index, and a caller that cannot tell "nothing there" from "could not read" would be
 * unable to report either honestly.
 *
 * @param env - Environment carrying the Stack id, and the database to reach it in.
 * @param fn - Receives the source, or `undefined` when this project keeps no block index.
 * @param authority - The Stack this run already resolved; omitted, this call resolves one from
 *   `env`, exactly as the sibling seams do.
 * @returns Whatever `fn` returns.
 * @throws {StackAuthorityError} when a database is configured and no Stack resolves.
 */
export async function withBlockSearchSource<T>(
  env: NodeJS.ProcessEnv,
  fn: (source: BlockSearchSource | undefined) => Promise<T>,
  authority?: StackAuthority,
): Promise<T> {
  return await withResolvedBackend(env, authority, {
    file: async () => await fn(undefined),
    // The handle is narrowed at the call, the way every sibling seam narrows it: this module
    // must not name the pooled-handle type its DTS graph cannot resolve.
    stack: async (db, stack) => await fn(createBlockSearchSource(db as never, stack.stackId)),
  });
}
