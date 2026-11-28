/**
 * @file packages/llmwiki-kg/ts/src/core/files/text-signal.ts
 * @description Whether the ingest surface can extract text from these bytes.
 *
 * ## Why this exists as its own module
 *
 * `POST /stacks/:stackId/documents` and `POST /stacks/:stackId/documents/:doc_id/ingest`
 * answer two different questions about the same bytes, and before this module they
 * answered them from two places. Upload probed the bytes with `tryDecodeAsText`, got
 * `null` for anything that was not UTF-8, and threw that result away: the caller was
 * told `201` and the record was stored, so the fact that this surface could not read
 * the file survived nowhere. Ingest then re-derived the same fact and refused with
 * `415`. A caller therefore learned at the SECOND request what the FIRST one already
 * knew, which is the defect this predicate reports.
 *
 * The two answers must never disagree, so the question is asked in exactly one place
 * and both routes call it. A second copy of `tryDecodeAsText(data) !== null` at either
 * call site is a defect: the two would drift the first time one of them learned a new
 * format.
 *
 * ## The DOCX arm belongs here, and nowhere else
 *
 * This surface currently reads UTF-8 text only. When a binary format becomes
 * extractable here — DOCX is the one under consideration — the arm is added to THIS
 * function, so upload starts reporting `text_extractable: true` for it and ingest
 * starts accepting it in the same commit, by construction rather than by review.
 * Adding a format check at one call site instead is the drift this module exists to
 * prevent.
 *
 * ## What this predicate is NOT
 *
 * It is a report, not a gate. Upload stores a file whose bytes it cannot read and
 * still answers `201`, because the record is a legitimate record: the bytes are kept
 * on disk, the hash makes the upload idempotent, and a later release that learns the
 * format can extract from them without a re-upload. Refusing at upload time would
 * delete that possibility and change a measured status code, which is a contract
 * change nobody asked for.
 */

import { tryDecodeAsText } from "./truncation.js";

/**
 * Whether the ingest surface can extract text from these bytes.
 *
 * @param data - The uploaded bytes, exactly as received.
 * @returns `true` when {@link tryDecodeAsText} decodes them, `false` otherwise.
 */
export function hasExtractableText(data: Uint8Array): boolean {
  return tryDecodeAsText(data) !== null;
}
