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
 * This surface reads UTF-8 text and DOCX documents. A `.docx` is a zip container, so
 * its bytes never decode as text and it is recognised by its ZIP signature — which is
 * why {@link hasZipSignature} lives HERE beside the predicate rather than at either
 * call site. Upload reads it to report `text_extractable`, and the ingest decode seam
 * reads it to decide whether to attempt a conversion, so the two cannot drift.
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

/** The ZIP local-file-header signature every `.docx` (a zip archive) begins with. */
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04] as const;

/**
 * Whether these bytes begin with the ZIP local-file-header signature.
 *
 * A signature is a cheap, content-level answer and the ONE place the format is
 * recognised on this surface. It says "this is a zip container", not "this is a
 * readable Office Open XML document": only the converter can answer the second
 * question, and its answer arrives at ingest time.
 *
 * @param data - The bytes, exactly as received.
 * @returns `true` when the first four bytes are `PK\x03\x04`.
 */
export function hasZipSignature(data: Uint8Array): boolean {
  return ZIP_SIGNATURE.every((byte, index) => data[index] === byte);
}

/**
 * Whether the ingest surface can extract text from these bytes.
 *
 * `false` is DEFINITIVE: neither a UTF-8 decode nor a DOCX conversion can succeed on
 * these bytes, so a caller holding `false` needs no second opinion.
 *
 * `true` is exact for the UTF-8 arm and, for ZIP-signature bytes, reports that the
 * ingest surface WILL ATTEMPT a DOCX extraction — the content can only be confirmed
 * by the converter, so a corrupt archive that carries a valid signature is reported
 * `true` here and still refused at ingest with `415`. The alternative (extracting at
 * upload time) would convert every archive twice and spend the parse on a request
 * whose job is to store bytes.
 *
 * @param data - The uploaded bytes, exactly as received.
 * @returns `true` when the bytes decode as UTF-8 or carry a ZIP signature.
 */
export function hasExtractableText(data: Uint8Array): boolean {
  return tryDecodeAsText(data) !== null || hasZipSignature(data);
}
