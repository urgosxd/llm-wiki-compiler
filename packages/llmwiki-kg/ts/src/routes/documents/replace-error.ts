/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-error.ts
 * @description The refusal envelope of `PUT /stacks/:stackId/documents/:documentId` (S2): the
 * existing FastAPI-shaped `{"detail": "<message>"}` extended ADDITIVELY with the machine token a
 * caller branches on, and with `existingDocumentId` on the one refusal that names another row.
 *
 * ## Why the addition and not a new shape
 *
 * Every other KG route answers `{"detail": "<message>"}` (or the Pydantic array). A consumer that
 * already reads `detail` keeps reading it; the extra `code` is what lets a UI branch without
 * matching prose, and it is stated on THIS route only — the siblings' envelopes are untouched, so
 * nothing that already consumes them moves.
 *
 * `existingDocumentId` rides only on `hash_conflict`, and only there: it names the document that
 * already holds the content hash, which is the one fact that turns a refusal into an action.
 *
 * `source_not_updatable` is the Class II refusal: a source/text document's bytes live in its live
 * `wiki.source_documents` row, so a deployment with no live row (or no wiki corpus at all) has
 * nowhere to persist the replacement and the route refuses instead of accepting bytes it drops.
 */
import type { Response } from "express";

/** The refusal tokens S2 fixes, one per refusal kind. */
export type ReplaceRefusalCode =
  | "stack_not_found"
  | "document_not_found"
  | "already_superseded"
  | "extension_mismatch"
  | "source_not_updatable"
  | "hash_conflict"
  | "invalid_file"
  | "payload_too_large"
  | "provider_unavailable";

/** One refusal: the HTTP status, the machine token, the sentence and, on one code, the rival row. */
export interface ReplaceRefusal {
  readonly status: number;
  readonly code: ReplaceRefusalCode;
  readonly detail: string;
  /** The document already holding the content hash; present on `hash_conflict` alone. */
  readonly existingDocumentId?: string;
}

/**
 * The `409 source_not_updatable` sentence S2 fixes, naming the document that cannot be persisted.
 *
 * @param documentId - The Class II document whose replacement bytes have nowhere to be persisted.
 * @returns The exact refusal detail.
 */
function sourceNotUpdatableDetail(documentId: string): string {
  return `Source document ${documentId} has no live wiki corpus row: the replacement bytes have nowhere to be persisted`;
}

/**
 * The `409 source_not_updatable` refusal: the Class II document has no live wiki corpus row.
 *
 * @param documentId - The Class II document whose replacement bytes have nowhere to be persisted.
 * @returns The refusal.
 */
export function sourceNotUpdatableRefusal(documentId: string): ReplaceRefusal {
  return {
    status: 409,
    code: "source_not_updatable",
    detail: sourceNotUpdatableDetail(documentId),
  };
}

/**
 * The typed failure the WRITE transaction raises when a Class II target's wiki corpus row vanished
 * between the read-transaction probe and the write (belt-and-braces).
 *
 * Thrown INSIDE the transaction so the whole replacement rolls back, then mapped back to the same
 * `409 source_not_updatable` in the route: the caller sees one refusal and nothing changes.
 */
export class SourceNotUpdatableError extends Error {
  readonly documentId: string;

  constructor(documentId: string) {
    super(`source_not_updatable: ${documentId}`);
    this.name = "SourceNotUpdatableError";
    this.documentId = documentId;
  }
}

/**
 * Sends one refusal in the extended envelope.
 *
 * @param res - The response to write.
 * @param refusal - The refusal, already decided.
 */
export function sendReplaceRefusal(res: Response, refusal: ReplaceRefusal): void {
  res.status(refusal.status).json({
    detail: refusal.detail,
    code: refusal.code,
    ...(refusal.existingDocumentId === undefined
      ? {}
      : { existingDocumentId: refusal.existingDocumentId }),
  });
}
