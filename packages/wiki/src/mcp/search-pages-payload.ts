/**
 * @file packages/wiki/src/mcp/search-pages-payload.ts
 * @description What `search_pages` returns, built in one place so the tool body stays a body.
 *
 * ## Why this is its own module
 *
 * The composition is three sources deep -- the fenced-block index, the embedding store, and the
 * page registry -- and each answers a different question that none of the others can substitute
 * for. Kept inside the tool registration it pushed that file past the line ceiling and the
 * handler past the function ceiling, and the ceilings exist so a registrations module stays
 * reviewable. The split is BY SHAPE: this module decides what a search result is, and
 * `wiki-read-tools.ts` decides which tools exist and how a refusal is reported.
 *
 * ## Why the three sources and not two
 *
 * The embedding store says which page VECTORS exist (a Stack keeps them in
 * `wiki.page_embeddings` / `wiki.page_chunk_embeddings` and has no `embeddings.json` to find), the
 * registry says which of their pages are still live, and the block source is the fenced-block
 * index -- the one hit source with no file form, so a project without a Stack supplies none and
 * answers `blocks: []`. Dropping any one of them answers a different question than the caller
 * asked: ranking nothing, hydrating against files a Stack does not have, or losing the blocks.
 */
import type { Refusal } from "./tenant-db.js";
import { withRequestEnv } from "./tenant-db.js";
import {
  withBlockSearchSource,
} from "../dimensions/wiki/block-search-source.js";
import {
  withEmbeddingStoreSource,
  withRegistrySource,
} from "../dimensions/wiki/page-source-seam.js";
import { pickSearchRefs, loadSelectedRefs } from "../search/retrieval.js";
import type { BlockHit } from "../search/block-search.js";
import type { SelectedPageRef, SearchWarning } from "../search/retrieval.js";
import type { SearchDiscardCounts, SearchStorePopulations } from "../utils/search-discards.js";
import type { PageRecord } from "../pages/read.js";

/** The envelope `search_pages` returns: `blocks` and `population` are ADDED beside the original `pages`, `refs`, `warnings` and `discards`. */
export interface SearchPagesPayload {
  /** The full page records the refs resolved to. */
  pages: PageRecord[];
  /** The ranked page references. */
  refs: SelectedPageRef[];
  /** Fenced-block hits for the same query, nearest first (S1, S2). */
  blocks: BlockHit[];
  /** Degrade signals a caller must be able to see (S6). */
  warnings: SearchWarning[];
  /** What the read threw away, per store and reason (S2). */
  discards: SearchDiscardCounts;
  /**
   * The rows each store held and returned, a SIBLING of `discards` and never nested inside it (S2,
   * S4).
   *
   * `discards` alone cannot report a denominator, so `{ ...zero }` over a store that was never
   * read looks exactly like `{ ...zero }` over one that was read and held nothing. This key is
   * what makes those two payloads differ: `population.block_chunks` is `{ considered: 0, returned:
   * 0 }` for a store that was read and is empty, `{ considered: n, returned: 0 }` for one whose
   * rows were all attributed away, and `{ considered: null, returned: null }` for one that was not
   * measured — which is the read having failed (`block-search-unavailable` in `warnings`) or
   * never having run (no warning).
   *
   * Kept OUT of `discards` on purpose: a consumer already reads `discards` bucket by bucket, and
   * re-nesting anything under it would break that read for a field that is not a discard count.
   */
  population: SearchStorePopulations;
}

/**
 * Run one search against one Stack and return the payload a client reads.
 *
 * @param root - Project root the server was registered against.
 * @param question - The query to rank pages and blocks for.
 * @param stackId - Stack the call names; required, and never inherited from the environment.
 * @returns The payload, or the refusal that says why this Stack cannot be served.
 */
export async function searchPagesPayload(
  root: string,
  question: string,
  stackId: string,
): Promise<SearchPagesPayload | Refusal> {
  return await withRequestEnv(stackId, (env) =>
    withBlockSearchSource(env, (blockSource) =>
      withEmbeddingStoreSource(env, (embeddingStoreSource) =>
        withRegistrySource(env, async (registrySource): Promise<SearchPagesPayload> => {
          const selected = await pickSearchRefs(root, question, {
            registrySource,
            embeddingStoreSource,
            blockSource,
          });
          return {
            pages: await loadSelectedRefs(root, selected.refs, registrySource),
            refs: selected.refs,
            blocks: selected.blocks,
            warnings: selected.warnings,
            discards: selected.discards,
            population: selected.population,
          };
        }),
      ),
    ),
  );
}
