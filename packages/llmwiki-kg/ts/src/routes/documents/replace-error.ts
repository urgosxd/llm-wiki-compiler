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
 */
import type { Response } from "express";

/** The refusal tokens S2 fixes, one per refusal kind. */
export type ReplaceRefusalCode =
  | "stack_not_found"
  | "document_not_found"
  | "already_superseded"
  | "extension_mismatch"
  | "hash_conflict"
  | "invalid_file"
  | "payload_too_large";

/** One refusal: the HTTP status, the machine token, the sentence and, on one code, the rival row. */
export interface ReplaceRefusal {
  readonly status: number;
  readonly code: ReplaceRefusalCode;
  readonly detail: string;
  /** The document already holding the content hash; present on `hash_conflict` alone. */
  readonly existingDocumentId?: string;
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
