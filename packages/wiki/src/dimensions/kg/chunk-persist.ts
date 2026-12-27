/**
 * @file packages/wiki/src/dimensions/kg/chunk-persist.ts
 * @description Option B: persists the chunks the host kg dimension already computed into
 * `public.document_chunks`, inside the caller's transaction (the same one that registered the
 * document row).
 *
 * ## Why this write exists now (the reversal)
 *
 * `chunk-reuse.ts` recorded a rejection of writing `document_chunks` from this path: rows
 * appearing in a table the graph readers found empty would change their behaviour as a side
 * effect of a speed change. The Chief explicitly authorized reversing that rejection: the host
 * persists the exact rows it already computed in `prepare`, because the compile read paths
 * (`compile-kg`, doc compile via `readDocumentForCompile`) read `document_chunks` and could not
 * compile anything the vendored HTTP route had not written first. The ledger in
 * `wiki.kg_extracted_chunks` stays as the source-scoped skip and is unaffected.
 *
 * ## Why the module takes an injected handle and declares its own chunk shape
 *
 * The lint boundary forbids `wiki -> kg` imports, so this file cannot name `@repo/kg`'s
 * `ChunkResult` or its SQL helpers. It receives the caller's `DatabaseHandle` and a local
 * structural shape ({@link HostDocumentChunk}) that the handle's `chunks` already satisfies, and
 * issues raw SQL on that same transactional handle so the tenant binding `registerDocumentRow`
 * set (`app.stack_id`, transaction-local) applies to every row-level-security check here too.
 *
 * ## Why `embedding` is written NULL and conflict updates mirror the vendored upsert
 *
 * The host path has never stored a vector, and storing one would change the embedding space the
 * vector readers see; `NULL` keeps `where embedding is not null` readers on their current view.
 * `on conflict (document_id, chunk_index) do update` is the same idiom the vendored
 * `persistChunks` uses (`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:934`), which
 * makes a re-ingest of the same document rewrite its rows in place rather than fail the unique
 * key. That vendored writer deletes no surplus higher-index rows on re-chunk, so neither does
 * this one.
 */

import { sql } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";

/**
 * The chunk fields this writer persists.
 *
 * A minimal structural shape, not an import: the kg dimension's `ChunkResult` is assignable to
 * it, so the caller passes `handle.chunks` unchanged. `embedding` rides along for that
 * assignability and is deliberately NOT written — the column is stored `NULL` (see the header).
 */
export interface HostDocumentChunk {
  readonly chunkIndex: number;
  readonly content: string;
  readonly contentHash: string;
  readonly tokenCount: number;
  readonly chunkerStrategy: string;
  readonly embedding: readonly number[];
}

/**
 * Write one document's host-computed chunks into `public.document_chunks`.
 *
 * Runs on the caller's transaction handle, AFTER `registerDocumentRow` returned the real
 * document id and bound the tenant: the foreign key from `document_id` to `stack_documents` and
 * the row-level-security policy on `stack_id` both depend on that ordering, and a rolled-back
 * compile leaves no chunk row behind.
 *
 * @param tx - The compile transaction that just registered the document row.
 * @param documentId - The row id `registerDocumentRow` assigned (never the prepare placeholder).
 * @param stackId - The Stack the document and its chunks belong to.
 * @param chunks - The host chunker's output, in chunk-index order.
 */
export async function persistHostChunks(
  tx: DatabaseHandle,
  documentId: string,
  stackId: string,
  chunks: readonly HostDocumentChunk[],
): Promise<void> {
  for (const chunk of chunks) {
    // One statement per chunk, the same house idiom `persistChunks` and
    // `recordExtractedChunkHashes` use: a single multi-row insert would need the driver's array
    // binding, which is a second convention for the same job.
    await tx.execute(sql`
      insert into document_chunks (
        document_id, stack_id, chunk_index, content,
        content_hash, token_count, embedding, chunker_strategy
      )
      values (
        ${documentId}, ${stackId}, ${chunk.chunkIndex}, ${chunk.content},
        ${chunk.contentHash}, ${chunk.tokenCount}, null, ${chunk.chunkerStrategy}
      )
      on conflict (document_id, chunk_index) do update set
        content = excluded.content,
        content_hash = excluded.content_hash,
        token_count = excluded.token_count,
        chunker_strategy = excluded.chunker_strategy
    `);
  }
}
