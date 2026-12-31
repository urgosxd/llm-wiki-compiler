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
 * ## Why the extension check reads the stored path's shape (two classes, S2 as amended)
 *
 * `stack_documents.storage_path` distinguishes two classes of document, and this route treats them
 * differently from the extension refusal onward. Class I is an upload document whose path is
 * `<UPLOAD_DIR>/<stackId>/<documentId>` plus at most one `.<suffix>` segment: its extensions are
 * compared by `normalizeExtension` (lowercase, `md` == `markdown`), an extensionless upload document
 * accepts `.md`/`.markdown`, and `storage_path` is never rewritten. Class II is a source/text
 * document whose path is the source identity (never under `UPLOAD_DIR`): only `.md`/`.markdown`
 * (lowercase, `md` == `markdown`) is accepted, any other extension answers `409 extension_mismatch`
 * with a class-specific detail, and its content lives in the live `wiki.source_documents` row — so
 * an accepted write additionally requires a live matching row (the injected read-only probe), or
 * it is refused `409 source_not_updatable` before any provider call. Any path that fits neither
 * class falls into Class II, never into an upload this route may write bytes to.
 *
 * ## Why the Class II live-row probe runs here and only for an accepted write
 *
 * The probe reads the wiki corpus inside this writes-nothing transaction and only AFTER the
 * extension and hash checks: a same-hash replacement is a 200 no-op with nothing to persist (the
 * probe does not apply), a hash collision is still `hash_conflict`, and a missing live row is the
 * last refusal before `ready` — so a refused Class II replacement never reaches the provider.
 *
 * ## Why the hash conflict reads rows a forgotten document still holds
 *
 * `unique_hash_per_stack` is `unique (stack_id, source_hash)` over the whole table, forgotten rows
 * included. A collision check that skipped forgotten rows would let the write below violate the
 * constraint and answer a 500, so every OTHER row of the Stack counts — the one exclusion is this
 * document itself, which is the row being replaced.
 */
import { sql } from "drizzle-orm";

import {
  MAX_UPLOAD_BYTES,
  classifyStoragePath,
  computeSha256,
  fileExtension,
  normalizeExtension,
} from "../../core/files.js";
import type { DocumentClass, StorageClassification } from "../../core/files.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import type { Database } from "../../db.js";
import type { ReplacementPreparation } from "./replace-request.js";
import { sourceNotUpdatableRefusal } from "./replace-error.js";
import type { ReplaceRefusal } from "./replace-error.js";
import type { WikiSourceProbe } from "./replace-wiki-source.js";

/** A replacement that passed every check and may now cost a provider call. */
export interface ReplacementTarget {
  readonly stackId: string;
  readonly documentId: string;
  /** The path the document already stores its bytes at; never recomposed. */
  readonly storagePath: string;
  /** The stored filename, the chunk header's `document:` value. */
  readonly filename: string;
  /** The Stack's name, the extraction prompt's input. */
  readonly stackName: string;
  /** The Stack's declared ontology column, resolved by the extraction stage. */
  readonly ontology: unknown;
  /** The SHA-256 of the replacement bytes, computed once here. */
  readonly sourceHash: string;
  /** Which document class the stored path shape identifies: Class I `"upload"`, otherwise `"source"`. */
  readonly documentClass: DocumentClass;
  /** The canonical stored extension of a Class I row; empty for an extensionless upload or Class II. */
  readonly storedExtension: string;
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
  readonly filename: string;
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
    select sd.id, sd.stack_id, sd.filename, sd.storage_path, sd.source_hash,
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

/** The fixed 409 sentence a Class I upload's incompatible extension answers. */
const EXTENSION_MISMATCH_DETAIL =
  "Replacement file extension does not match the stored document extension";

/** The fixed 409 sentence a Class II source replacement's incompatible extension answers. */
const SOURCE_EXTENSION_MISMATCH_DETAIL =
  "A source document holds no upload path: only a .md or .markdown replacement can be applied";

/** The `409 extension_mismatch` both document classes answer for an incompatible replacement. */
function extensionRefusal(detail: string): TargetResolution {
  return { kind: "refusal", refusal: { status: 409, code: "extension_mismatch", detail } };
}

/** The `409 already_superseded` a frozen target answers. */
function supersededRefusal(documentId: string): TargetResolution {
  return {
    kind: "refusal",
    refusal: {
      status: 409,
      code: "already_superseded",
      detail: `Document ${documentId} is already superseded`,
    },
  };
}

/**
 * The extension rule: Class I compares canonical extensions (with markdown accepted against an
 * extensionless upload); Class II accepts markdown only (both `.md`/`.markdown` normalise to `md`)
 * and refuses every other extension with its own detail.
 *
 * @param classification - The target row's class and canonical stored extension.
 * @param file - The uploaded replacement, for its filename's extension.
 * @returns The refusal, or `undefined` when the extension is compatible.
 */
function extensionRefusalFor(
  classification: StorageClassification,
  file: { readonly filename: string },
): TargetResolution | undefined {
  const filename = file.filename === "" ? "unknown" : file.filename;
  const uploadExtension = normalizeExtension(fileExtension(filename));
  if (classification.documentClass === "source") {
    return uploadExtension === "md" ? undefined : extensionRefusal(SOURCE_EXTENSION_MISMATCH_DETAIL);
  }
  if (uploadExtension === classification.storedExtension) return undefined;
  if (classification.storedExtension === "" && uploadExtension === "md") return undefined;
  return extensionRefusal(EXTENSION_MISMATCH_DETAIL);
}

/** Builds the ready target carrying the row's class and canonical stored extension. */
function replacementTarget(
  row: TargetRow,
  sourceHash: string,
  classification: StorageClassification,
): ReplacementTarget {
  return {
    stackId: row.stack_id,
    documentId: row.id,
    storagePath: row.storage_path,
    filename: row.filename,
    stackName: row.stack_name,
    ontology: row.stack_ontology,
    sourceHash,
    documentClass: classification.documentClass,
    storedExtension: classification.storedExtension,
  };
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
  classification: StorageClassification,
  probe: WikiSourceProbe,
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
  // Class II persists its content in the wiki corpus, never at `storage_path`. The same-hash no-op
  // above returned first (nothing to persist), so only an accepted write consults the probe.
  if (classification.documentClass === "source") {
    if (!(await probe(tx, row.stack_id, row.storage_path))) {
      return { kind: "refusal", refusal: sourceNotUpdatableRefusal(row.id) };
    }
  }
  return { kind: "ready", target: replacementTarget(row, sourceHash, classification) };
}

/**
 * Runs every refusal check and resolves the target, writing nothing.
 *
 * Order, matching the upload route's measured order where the two overlap: the Stack first (an
 * oversized upload to an unknown Stack is a 404), then the byte bounds, then the document, then the
 * supersession mark, then the extension, then the content hash — where an identical hash is a no-op
 * and a hash another document holds is a refusal naming that document — and, last, the Class II
 * live-wiki-row probe for an accepted write.
 *
 * @param tx - A read transaction on the request's own path.
 * @param prepared - The parsed request.
 * @param probe - The read-only wiki-corpus probe injected for Class II targets.
 * @returns The refusal, the no-op answer, or the target to replace.
 */
export async function resolveTarget(
  tx: Database,
  prepared: ReplacementPreparation & { readonly kind: "ready" },
  probe: WikiSourceProbe,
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
  if (row === undefined || row.forgotten) return documentMissing(stackId, documentId);
  if (row.superseded) return supersededRefusal(documentId);
  const classification = classifyStoragePath(row.storage_path, stackId, documentId);
  const extensionRefused = extensionRefusalFor(classification, file);
  if (extensionRefused !== undefined) return extensionRefused;
  return await hashOutcome(tx, row, file, classification, probe);
}
