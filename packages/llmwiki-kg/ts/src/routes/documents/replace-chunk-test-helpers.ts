/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-chunk-test-helpers.ts
 * @description Shared chunk-row oracle for the replacement suites (S1): every stored chunk carries
 * the composed `document:`/`section:`/`context:` header, so a single-chunk replacement's row is
 * derived from the production composer instead of being restated in each suite.
 *
 * Extracted rather than duplicated: the replacement suites each assert the stored
 * `document_chunks` row of one accepted PUT, and a second copy per file drifts the moment the
 * header shape changes. The helper is read-only test support — it writes nothing, reaches no
 * provider, and takes its rows through the same `chunkRows` reader the suites already use.
 */
import { expect } from "vitest";

import { composeSectionChunks } from "../../core/section-chunking.js";
import { chunkRows } from "./replace-harness.js";

/**
 * Asserts a replaced document stores exactly one chunk row equal to the composed chunk.
 *
 * The expected content comes from `composeSectionChunks` with the document's stored title, so the
 * header bytes are pinned through the production composer and the assertion also proves the
 * replacement produced a single chunk.
 *
 * @param stackId - The Stack that owns the replaced document.
 * @param documentId - The replaced document's id.
 * @param body - The replacement body the route chunked.
 * @param title - The stored document title placed on the `document:` header line.
 * @returns Resolves once the stored row matches the single composed chunk.
 */
export async function expectComposedChunkRow(
  stackId: string,
  documentId: string,
  body: string,
  title: string,
): Promise<void> {
  const chunks = composeSectionChunks(body, { title });
  expect(chunks).toHaveLength(1);
  expect(await chunkRows(stackId, documentId)).toEqual([
    { chunk_index: 0, content: chunks[0] ?? "" },
  ]);
}
