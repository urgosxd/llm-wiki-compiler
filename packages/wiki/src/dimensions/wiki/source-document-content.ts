/**
 * @file src/dimensions/wiki/source-document-content.ts
 * @description The wiki corpus's in-place content update: the ONE write the source-replacement
 * bridge makes to `wiki.source_documents` when a document's bytes change under it.
 *
 * ## Why this lives in the wiki dimension and is exported by subpath
 *
 * `wiki.source_documents` is the wiki's own corpus: its hash formula, its `size_bytes` rule and its
 * retraction mark are all the wiki store's vocabulary. A knowledge-graph route that wrote those
 * columns itself would be a second writer of the corpus, guessing at a formula it does not own --
 * and `kg -> wiki` is forbidden in every shape, so the update crosses the boundary as an injected
 * collaborator (`packages/api/src/host/server.ts` composes it) instead of an import.
 *
 * ## Why it takes ONLY the caller's transaction
 *
 * The replacement's row, its chunks and its graph commit in ONE transaction. A function that opened
 * a transaction of its own would take a different pooled connection, so the corpus row could commit
 * while the rest rolled back -- exactly the half state the bridge exists to prevent. Taking the
 * caller's `tx` is therefore the contract: the call is part of the caller's act, not a sibling of it.
 *
 * ## Why the hash is recomputed here and never copied from the caller
 *
 * The two corpora hash different things: `stack_documents.source_hash` is over the KG registration,
 * while `wiki.source_documents.content_hash` is `hashSourceContent(stableSourceContent(content))`
 * -- the value the compiler's change detector compares to decide a page needs recompiling
 * (`source-documents-store.ts`). Copying the KG hash would make every replacement look like a
 * changed document to one detector and an unchanged one to the other; this file calls the store's
 * own two exported functions, so there is one formula in the tree.
 */
import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";

import { bindStack } from "../../utils/embeddings-tenant.js";
import { captureSourceBlocks } from "../../utils/fenced-blocks-store.js";
import { parseFrontmatterStatus } from "../../utils/markdown.js";
import { hashSourceContent, stableSourceContent } from "./source-documents-store.js";

/**
 * Whether a LIVE corpus row matches one document's identity, the read-only half of the bridge.
 *
 * A Class II (source/text) replacement has nowhere but this corpus row to persist its bytes, so the
 * KG replacement route probes here inside its READ transaction — before any provider call or write
 * — and refuses `409 source_not_updatable` when no live row matches. The predicate is the same one
 * the update below uses: `stack_id` plus `source_identity = the document's storage_path`, with
 * `retracted_at is null` so a retracted row is NOT a live place to persist a replacement (reviving
 * it is the ingest door's job). The tenant binding is issued on the caller's transaction for the
 * same reason it is below: the table carries forced row-level security and `bindStack` sets a
 * transaction-LOCAL GUC.
 *
 * @param tx - The caller's read transaction; the probe writes nothing.
 * @param stackId - The Stack that owns the document and its corpus row.
 * @param sourceIdentity - The document's `storage_path`, which IS the corpus `source_identity`.
 * @returns `true` when a live matching row exists, `false` otherwise.
 */
export async function hasLiveSourceDocument(
  tx: DatabaseHandle,
  stackId: string,
  sourceIdentity: string,
): Promise<boolean> {
  await bindStack(tx, stackId);
  const rows = await tx.execute<{ source_identity: string }>(sql`
    select source_identity from wiki.source_documents
    where stack_id = ${stackId} and source_identity = ${sourceIdentity}
      and retracted_at is null
    limit 1
  `);
  return rows.length > 0;
}

/**
 * Rewrites a LIVE corpus row's content, in the caller's transaction, and reports whether it did.
 *
 * The predicate is the correspondence the API already publishes: `stack_id` plus
 * `source_identity = the document's storage_path`, and `retracted_at is null` so a retracted row is
 * NOT resurrected by a replacement -- reviving it is the ingest door's job (`saveSourceDocument`
 * clears the mark), and a replacement of bytes is not a re-ingest. `title` and `filename` are left
 * alone: the document kept both, so its corpus row must keep naming the same source.
 *
 * The tenant binding is issued on the same transaction as the statement, the way every write in
 * `source-documents-store.ts` does it: `bindStack` sets a transaction-LOCAL GUC (`app.stack_id`)
 * and the table carries forced row-level security, so a binding on any other connection would be
 * discarded and the update would silently touch nothing under a policied role.
 *
 * ## Why the derived block index is re-captured here
 *
 * `wiki.fenced_blocks` is a DERIVED index of the body, and the only other writer of this table,
 * `saveSourceDocument`, always re-captures it on the same transaction (`captureSourceBlocks`).
 * Updating the four content columns alone would leave the OLD blocks live and servable — block
 * search joins only `retracted_at is null`, and the KG reader builds entities from those rows — so
 * a replacement that skipped capture would be wrong exactly where a reader looks. The marker cannot
 * repair it either: a stamp with rows present is a MEASURED state, not a pending one. So the
 * capture runs here, on this transaction, from the same frontmatter-stripped body the ingest door
 * hands it, and only when a live row actually matched.
 *
 * @param tx - The caller's transaction; the update commits or rolls back with it.
 * @param stackId - The Stack that owns the document and its corpus row.
 * @param sourceIdentity - The document's `storage_path`, which IS the corpus `source_identity`.
 * @param content - The full replacement text, never a truncated extraction.
 * @returns `true` when a live matching row was rewritten, `false` when none matched.
 */
export async function updateSourceDocumentContent(
  tx: DatabaseHandle,
  stackId: string,
  sourceIdentity: string,
  content: string,
): Promise<boolean> {
  await bindStack(tx, stackId);
  const rows = await tx.execute<{ source_identity: string }>(sql`
    update wiki.source_documents
    set content = ${content},
        content_hash = ${hashSourceContent(stableSourceContent(content))},
        size_bytes = ${Buffer.byteLength(content, "utf-8")},
        changed_at = now()
    where stack_id = ${stackId} and source_identity = ${sourceIdentity}
      and retracted_at is null
    returning source_identity
  `);
  if (rows.length === 0) return false;
  const body = parseFrontmatterStatus(content).body;
  await captureSourceBlocks(tx, stackId, sourceIdentity, body);
  return true;
}
