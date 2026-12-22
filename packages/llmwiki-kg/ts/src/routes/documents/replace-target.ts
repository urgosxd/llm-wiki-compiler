/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-target.ts
 * @description Step 2: every check that can refuse a replacement, in its own read transaction and
 * WITHOUT a single write — the Stack, the byte bounds, the document, its supersession mark, its
 * extension, the same-hash no-op and the hash collision.
 *
 * ## Why the whole refusal set is decided here
 *
 * S2 says every refusal leaves the stored bytes, the row, the chunks, the projection and
 * `graph_events` unchanged. That is only true if no refusal is decided after a write started, so
 * the checks run in a transaction that writes nothing and the handler stops before the provider is
 * called. A refused replacement therefore costs no embedding, no extraction call and no disk write.
 *
 * ## Why the extension check is the storage path itself
 *
 * The kept path is `<UPLOAD_DIR>/<stackId>/<documentId><ext>` and `getStoragePath` is the one
 * derivation that produced the stored value at upload. Re-deriving the path for the replacement's
 * filename and comparing it to `storage_path` is therefore the exact question S2 asks — "would this
 * filename move the path?" — with no second definition of what an extension is. A filename whose
 * extension differs answers `409 extension_mismatch`; the stored bytes are never written at a new
 * path and the old path is never moved.
 *
 * ## Why the hash conflict reads rows a forgotten document still holds
 *
 * `unique_hash_per_stack` is `unique (stack_id, source_hash)` over the whole table, forgotten rows
 * included. A collision check that skipped forgotten rows would let the write below violate the
 * constraint and answer a 500, so every OTHER row of the Stack counts — the one exclusion is this
 * document itself, which is the row being replaced.
 */
import { sql } from "drizzle-orm";

import { MAX_UPLOAD_BYTES, computeSha256, getStoragePath } from "../../core/files.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import type { Database } from "../../db.js";
import type { ReplacementPreparation } from "./replace-request.js";
import type { ReplaceRefusal } from "./replace-error.js";

/** A replacement that passed every check and may now cost a provider call. */
export interface ReplacementTarget {
  readonly stackId: string;
  readonly documentId: string;
  /** The path the document already stores its bytes at; never recomposed. */
  readonly storagePath: string;
  /** The Stack's name, the extraction prompt's input. */
  readonly stackName: string;
  /** The Stack's declared ontology column, resolved by the extraction stage. */
  readonly ontology: unknown;
  /** The SHA-256 of the replacement bytes, computed once here. */
  readonly sourceHash: string;
}

/** What step 2 answered: a refusal, the same-hash no-op, or the target to replace. */
export type TargetResolution =
  | { readonly kind: "refusal"; readonly refusal: ReplaceRefusal }
  | { readonly kind: "noop"; readonly chunks: number; readonly sourceHash: string }
  | { readonly kind: "ready"; readonly target: ReplacementTarget };

/** One `stack_documents` row as this route reads it, joined to the Stack it belongs to. */
type TargetRow = {
  readonly id: string;
  readonly stack_id: string;
  readonly storage_path: string;
  readonly source_hash: string;
  readonly forgotten: boolean;
  readonly superseded: boolean;
  readonly stack_name: string;
  readonly stack_ontology: unknown;
};

/** The Stack's existence, the measured `404 stack_not_found` the upload route also answers. */
async function stackMissing(tx: Database, stackId: string): Promise<boolean> {
  const rows = await tx.execute<{ id: string }>(
    sql`select id from stacks where id = ${stackId}`,
  );
  return rows.length === 0;
}

/** The byte bounds the upload route enforces, `413` above the cap and `400` when empty. */
function boundsRefusal(data: Uint8Array): ReplaceRefusal | undefined {
  if (data.length > MAX_UPLOAD_BYTES) {
    return {
      status: 413,
      code: "payload_too_large",
      detail: `File exceeds ${String(MAX_UPLOAD_BYTES)} byte limit`,
    };
  }
  if (data.length === 0) {
    return { status: 400, code: "invalid_file", detail: "Uploaded file is empty" };
  }
  return undefined;
}

/** The target document in this Stack, forgotten or superseded marks included. */
async function targetRow(
  tx: Database,
  stackId: string,
  documentId: string,
): Promise<TargetRow | undefined> {
  const rows = await tx.execute<TargetRow>(sql`
    select sd.id, sd.stack_id, sd.storage_path, sd.source_hash,
           (sd.forgotten_at is not null) as forgotten,
           (sd.superseded_at is not null) as superseded,
           s.name as stack_name, s.ontology as stack_ontology
    from stack_documents sd
    join stacks s on s.id = sd.stack_id
    where sd.id = ${documentId}::uuid and sd.stack_id = ${stackId}
  `);
  return rows[0];
}

/** The 404 both "no such document" and "a forgotten document" answer in this Stack. */
function documentMissing(stackId: string, documentId: string): TargetResolution {
  return {
    kind: "refusal",
    refusal: {
      status: 404,
      code: "document_not_found",
      detail: `Document ${documentId} not found in Stack ${stackId}`,
    },
  };
}

/** How many chunk rows the document currently stores, the no-op answer's `chunks`. */
async function storedChunkCount(
  tx: Database,
  stackId: string,
  documentId: string,
): Promise<number> {
  const rows = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from document_chunks
    where document_id = ${documentId}::uuid and stack_id = ${stackId}
  `);
  return rows[0]?.n ?? 0;
}

/** The other document holding these bytes, if the Stack holds one. */
async function hashHolder(
  tx: Database,
  stackId: string,
  documentId: string,
  sourceHash: string,
): Promise<string | undefined> {
  const rows = await tx.execute<{ id: string }>(sql`
    select id from stack_documents
    where stack_id = ${stackId} and source_hash = ${sourceHash}
      and id <> ${documentId}::uuid
    limit 1
  `);
  return rows[0]?.id;
}

/**
 * The refusals the document's own state answers, in the order S2 lists them.
 *
 * @param row - The target row, or `undefined` when this Stack holds none.
 * @param stackId - The Stack the path named.
 * @param documentId - The document the path named.
 * @param file - The uploaded replacement, for its filename's extension.
 * @returns The refusal, or `undefined` when the document may be replaced.
 */
function documentRefusal(
  row: TargetRow | undefined,
  stackId: string,
  documentId: string,
  file: { readonly filename: string },
): TargetResolution | undefined {
  if (row === undefined || row.forgotten) return documentMissing(stackId, documentId);
  if (row.superseded) {
    return {
      kind: "refusal",
      refusal: {
        status: 409,
        code: "already_superseded",
        detail: `Document ${documentId} is already superseded`,
      },
    };
  }
  const filename = file.filename === "" ? "unknown" : file.filename;
  if (getStoragePath(stackId, documentId, filename) !== row.storage_path) {
    return {
      kind: "refusal",
      refusal: {
        status: 409,
        code: "extension_mismatch",
        detail: "Replacement file extension does not match the stored document extension",
      },
    };
  }
  return undefined;
}

/**
 * The content-hash decisions: the same-hash no-op, the collision naming the rival row, or `ready`.
 *
 * @param tx - The read transaction.
 * @param row - The target document's row.
 * @param file - The replacement bytes.
 * @returns The no-op, the collision, or the target to write.
 */
async function hashOutcome(
  tx: Database,
  row: TargetRow,
  file: { readonly data: Uint8Array },
): Promise<TargetResolution> {
  const sourceHash = computeSha256(file.data);
  if (sourceHash === row.source_hash) {
    return {
      kind: "noop",
      chunks: await storedChunkCount(tx, row.stack_id, row.id),
      sourceHash,
    };
  }
  const holder = await hashHolder(tx, row.stack_id, row.id, sourceHash);
  if (holder !== undefined) {
    return {
      kind: "refusal",
      refusal: {
        status: 409,
        code: "hash_conflict",
        detail: `Replacement content already belongs to document ${holder}`,
        existingDocumentId: holder,
      },
    };
  }
  return {
    kind: "ready",
    target: {
      stackId: row.stack_id,
      documentId: row.id,
      storagePath: row.storage_path,
      stackName: row.stack_name,
      ontology: row.stack_ontology,
      sourceHash,
    },
  };
}

/**
 * Runs every refusal check and resolves the target, writing nothing.
 *
 * Order, matching the upload route's measured order where the two overlap: the Stack first (an
 * oversized upload to an unknown Stack is a 404), then the byte bounds, then the document, then the
 * supersession mark, then the extension, then the content hash — where an identical hash is a no-op
 * and a hash another document holds is a refusal naming that document.
 *
 * @param tx - A read transaction on the request's own path.
 * @param prepared - The parsed request.
 * @returns The refusal, the no-op answer, or the target to replace.
 */
export async function resolveTarget(
  tx: Database,
  prepared: ReplacementPreparation & { readonly kind: "ready" },
): Promise<TargetResolution> {
  const { stackId, documentId, file } = prepared.prepared;
  if (await stackMissing(tx, stackId)) {
    return {
      kind: "refusal",
      refusal: { status: 404, code: "stack_not_found", detail: `Stack ${stackId} not found` },
    };
  }
  const bounds = boundsRefusal(file.data);
  if (bounds !== undefined) return { kind: "refusal", refusal: bounds };
  await bindCallerStack(tx, stackId, null);
  const row = await targetRow(tx, stackId, documentId);
  return documentRefusal(row, stackId, documentId, file) ?? (await hashOutcome(tx, row as TargetRow, file));
}
