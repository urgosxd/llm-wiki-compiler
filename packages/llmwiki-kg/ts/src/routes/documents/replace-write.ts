/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-write.ts
 * @description Step 4: the replacement's single write transaction — chunks in place, surplus chunk
 * rows deleted, the source's chunk-reuse ledger forgotten, the new content's subjects declared, the
 * stale ones reconciled, the row's content-derived columns updated and, for a Class I upload
 * document ONLY, the bytes written to the path it already owned.
 *
 * ## Why Class II never writes bytes to `storage_path`
 *
 * A Class II (source/text) document's `storage_path` is a source identity, not a file: writing the
 * replacement bytes there would create a stray file beside a value that must stay byte-identical
 * (`wiki.source_documents.source_identity = stack_documents.storage_path`). Its bytes are used in
 * memory for the chunk, extraction and reconciliation steps above, and persisted into the live wiki
 * corpus row by `wikiSourceUpdate`. If that update reports `false` (the row vanished after the read
 * transaction's probe), the typed error thrown below rolls the WHOLE transaction back so the route
 * answers the same `409 source_not_updatable` and nothing changes.
 *
 * ## Why one transaction for all of it
 *
 * A replacement is one act. Committing the chunks and the graph in separate transactions would leave
 * a window in which the served graph states facts the stored chunks no longer support, and a refusal
 * half-way through would leave the document neither its old self nor its new one. Everything below
 * runs on the caller's transaction, so a failure anywhere rolls the whole act back.
 *
 * ## Why the Class I bytes are written LAST
 *
 * The filesystem is not part of the transaction. Writing the file last (and ONLY for `"upload"`)
 * means a database failure cannot leave new bytes behind on disk with the old row beside them; the
 * one window that remains is a COMMIT that fails after the file landed, which no ordering removes
 * without a rename dance and which the risk line of this task records rather than hides.
 *
 * ## Why the ledger is forgotten whole for this source
 *
 * `wiki.kg_extracted_chunks` is keyed `(stack_id, source, content_hash)` and `source` IS the stored
 * `storage_path`. Every hash it holds for this source describes bytes this act replaced, so the
 * shipped invalidation (`forgetExtractedChunkLedger`) is the one statement that leaves no stale mark
 * — and it is the same statement the delete and retraction doors use, so a removal and a replacement
 * cannot disagree about what a stale ledger entry is.
 */
import { sql } from "drizzle-orm";

import { forgetExtractedChunkLedger } from "../../core/chunk-ledger-invalidation.js";
import { checkTruncation, tryDecodeAsText, writeBytesToStorage } from "../../core/files.js";
import { reconcileDocumentAttributions } from "../../core/document-reconciliation.js";
import type { ReconciliationAct, RetiredEdgeRef } from "../../core/document-reconciliation.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import type { Database } from "../../db.js";
import { persistChunks } from "../ingest/compile-chunks.js";
import type { ReplacementExtraction } from "../ingest/replace-extraction.js";
import { declareReplacement } from "../ingest/replace-extraction.js";
import type { ReplacementDeclaration } from "../ingest/replace-extraction.js";
import { SourceNotUpdatableError } from "./replace-error.js";
import type { ReplacementTarget } from "./replace-target.js";
import type { WikiSourceOutcome, WikiSourceUpdate } from "./replace-wiki-source.js";

/**
 * The act every retirement of a replacement states, verbatim in the log.
 *
 * The reason is the stable token a reader filters on; the actor is the surface itself, because the
 * KG API carries one Stack API key and no per-user identity to name instead. A caller that supplies
 * its own `reason`/`actor` (the MCP tool) overrides it per call; the HTTP route keeps these values.
 */
export const REPLACE_ACT: ReconciliationAct = {
  reason: "source_replaced",
  actor: "documents-api",
};

/** Everything the write transaction needs: the checked target, the bytes and the extraction. */
export interface ReplacementWrite {
  readonly target: ReplacementTarget;
  readonly file: { readonly data: Uint8Array; readonly contentType: string | null };
  readonly extracted: ReplacementExtraction;
  /**
   * The replacement's FULL decoded text, which is what the wiki corpus row receives.
   *
   * Not the extraction text: that one is cut at the ingest limit before the provider sees it, while
   * the corpus keeps the whole document a compile reads back.
   */
  readonly content: string;
  /** The wiki-corpus collaborator the router resolved for this deployment. */
  readonly wikiSourceUpdate: WikiSourceUpdate;
  /** The act the reconciliation records; absent keeps {@link REPLACE_ACT}. */
  readonly act?: ReconciliationAct;
}

/** What the write answered: the stored chunk count, the retired relationships and the corpus link. */
export interface ReplacementOutcome {
  readonly chunks: number;
  readonly retiredEdges: readonly RetiredEdgeRef[];
  readonly wikiSource: WikiSourceOutcome;
  /**
   * What the declaration wrote, for the assessment and classification that run after this commit.
   *
   * Carried on the outcome because the write transaction is GONE by the time those phases run, and
   * the rows it named are the change set the assessment judges: a second query answering "which
   * rows exist now" would be a different snapshot of a table other writers share.
   */
  readonly declaration: ReplacementDeclaration;
}

/**
 * Deletes every chunk row of this document past the count the new content produced (S3).
 *
 * `chunk_index >= keep` is the whole surplus: the upsert above rewrote `0..keep-1`, so any row from
 * `keep` on is content this replacement no longer has. When the new content produced no chunk at all
 * every row goes, which is what makes a whitespace-only replacement a document with no chunks rather
 * than one still carrying the old text.
 *
 * @param tx - The replacement's write transaction.
 * @param target - The document being replaced.
 * @param keep - How many chunk rows the new content produced.
 */
async function deleteSurplusChunks(
  tx: Database,
  target: ReplacementTarget,
  keep: number,
): Promise<void> {
  await tx.execute(sql`
    delete from document_chunks
    where document_id = ${target.documentId}::uuid
      and stack_id = ${target.stackId}
      and chunk_index >= ${keep}
  `);
}

/**
 * Updates the content-derived columns, leaving the identity and the ingest record alone.
 *
 * The truncation pair is derived exactly as the upload route derives it (UTF-8 text only), so a
 * replaced document's `truncated` / `original_length` mean what an uploaded one's mean.
 *
 * @param tx - The replacement's write transaction.
 * @param write - The target, the bytes and the content hash.
 */
async function updateDocumentContent(tx: Database, write: ReplacementWrite): Promise<void> {
  const { target, file } = write;
  const text = tryDecodeAsText(file.data);
  const truncation =
    text === null ? { truncated: false, originalLength: null } : checkTruncation(text);
  const rows = await tx.execute<{ id: string }>(sql`
    update stack_documents
    set source_hash = ${target.sourceHash},
        size_bytes = ${file.data.length},
        content_type = ${file.contentType},
        truncated = ${truncation.truncated},
        original_length = ${truncation.originalLength}
    where id = ${target.documentId}::uuid
      and stack_id = ${target.stackId}
      and forgotten_at is null
      and superseded_at is null
    returning id
  `);
  if (rows.length === 0) {
    throw new Error(`document ${target.documentId} left the Stack during the replacement`);
  }
}

/**
 * Finishes the act after the corpus update: Class I writes the file and keeps the tri-state true;
 * Class II writes NO file and requires the corpus update to have landed.
 *
 * @param write - The checked target, the replacement bytes and the corpus update's answer.
 * @param wikiUpdated - Whether a live wiki corpus row was rewritten.
 * @returns The `wikiSource` the 200 body publishes.
 * @throws SourceNotUpdatableError when a Class II corpus row vanished before the write.
 */
async function finishReplacement(
  write: ReplacementWrite,
  wikiUpdated: boolean,
): Promise<WikiSourceOutcome> {
  if (write.target.documentClass === "upload") {
    await writeBytesToStorage(write.file.data, write.target.storagePath);
    return wikiUpdated ? "updated" : "not_linked";
  }
  if (!wikiUpdated) throw new SourceNotUpdatableError(write.target.documentId);
  return "updated";
}

/**
 * The write stage: one transaction, one act.
 *
 * @param tx - Transaction the runner opened for the write.
 * @param write - The checked target, the replacement bytes and the new content's extraction.
 * @returns The stored chunk count and the relationships this replacement retired.
 * @throws When the target document is no longer replaceable by the time the write runs, or when a
 *   Class II document's live wiki corpus row vanished between the read probe and the write.
 */
export async function writeReplacement(
  tx: Database,
  write: ReplacementWrite,
): Promise<ReplacementOutcome> {
  const { target, extracted } = write;
  const chunks = extracted.chunks;
  await bindCallerStack(tx, target.stackId, null);
  await persistChunks(tx, chunks);
  await deleteSurplusChunks(tx, target, chunks.length);
  await forgetExtractedChunkLedger(tx, target.stackId, target.storagePath);
  const declaration = await declareReplacement(
    tx,
    target.stackId,
    target.documentId,
    extracted.extraction,
  );
  const reconciled = await reconcileDocumentAttributions(
    tx,
    target.stackId,
    target.documentId,
    declaration.supported,
    write.act ?? REPLACE_ACT,
  );
  await updateDocumentContent(tx, write);
  const wikiUpdated = await write.wikiSourceUpdate(
    tx,
    target.stackId,
    target.storagePath,
    write.content,
  );
  const wikiSource = await finishReplacement(write, wikiUpdated);
  return { chunks: chunks.length, retiredEdges: reconciled.retiredEdges, wikiSource, declaration };
}
