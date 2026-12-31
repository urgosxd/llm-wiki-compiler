/**
 * @file packages/llmwiki-kg/ts/src/core/embedding.ts
 * @description Chunk-and-embed, the step that turns a document into the rows
 * `document_chunks` holds.
 *
 * An empty or whitespace-only document yields no chunks and therefore no
 * embedding request — which is what makes ingesting a whitespace-only file free,
 * and why the oracle answers such a document with `chunks_created: 0` and every
 * extraction count at zero.
 */

import { createHash } from "node:crypto";

import { embedQuery as embedQueryVector, embedTexts } from "./llm_clients.js";
import { composeSectionChunks } from "./section-chunking.js";
import type { ChunkContext } from "./section-chunking.js";
import { countTokens } from "./tokenizer.js";
import type { ChunkResult } from "./extraction-types.js";

// ===========================================================================
// STEP 4: CHUNK AND EMBED
// ===========================================================================

/**
 * Splits `text` into chunks and embeds them in one batched call.
 *
 * Mirrors `chunk_and_embed`. An empty or whitespace-only document yields no
 * chunks and therefore no embedding request — which is what makes ingesting a
 * whitespace-only file free, and is why the oracle answers such a document with
 * `chunks_created: 0` and every extraction count at zero.
 *
 * The chunk context is REQUIRED so no caller can silently emit header-less
 * chunks: every chunk content is `document:`/`section:`/`context:` header plus
 * the section body, composed before hashing and embedding.
 *
 * `content_hash` is the hex SHA-256 of the composed chunk text (header
 * included), matching `hashlib.sha256(content.encode("utf-8")).hexdigest()`.
 */
export async function chunkAndEmbed(
  text: string,
  stackId: string,
  documentId: string,
  context: ChunkContext,
): Promise<ChunkResult[]> {
  if (text.trim() === "") {
    return [];
  }

  const embeddable = composeSectionChunks(text, context);
  if (embeddable.length === 0) {
    return [];
  }

  const embeddings = await embedTexts(embeddable);

  return embeddable.map((content, index) => ({
    documentId,
    stackId,
    chunkIndex: index,
    content,
    contentHash: createHash("sha256").update(content, "utf8").digest("hex"),
    tokenCount: countTokens(content),
    embedding: embeddings[index] ?? [],
    chunkerStrategy: "sentence",
  }));
}

/**
 * Embeds a single query string for the `/context` endpoint.
 *
 * Same model as document chunks, so cosine distances are comparable.
 */
export async function embedQuery(text: string): Promise<number[]> {
  return embedQueryVector(text);
}
