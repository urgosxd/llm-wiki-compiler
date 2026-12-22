/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace.ts
 * @description `PUT /stacks/:stackId/documents/:documentId` (S2, S3, S4): replace a source in place,
 * keeping the `documentId`, the stored filename and the storage path.
 *
 * ## The stages, and why the two transactions are separated by the provider stage
 *
 * 1. PARSE — the multipart form, the path parameters and the `file` field (no database).
 * 2. READ — every refusal check in a transaction that writes nothing: the Stack, the byte bounds,
 *    the document, its supersession mark, the extension, the same-hash no-op and the hash collision.
 * 3. PROVIDER — the replacement bytes are decoded the way the ingest route decodes a stored file and
 *    then embedded and extracted with NO transaction open (S44).
 * 4. WRITE — one transaction: chunks in place, surplus chunk rows deleted, the source's ledger
 *    forgotten, the new content's subjects declared, the stale ones reconciled, the row updated, the
 *    bytes written to the stored path.
 *
 * ## Why the route opens its own transactions instead of taking `wrap`
 *
 * Stage 3 calls a provider. A request-scoped transaction would sit open across it for the whole
 * handler, which is the one shape S44 forbids and the reason the compile route — the other route in
 * this app that always calls a provider — takes a bounded runner instead of `wrap`. Every refusal is
 * still decided before any write, so nothing a refusal touches is ever written.
 *
 * ## The same-hash no-op
 *
 * If the replacement bytes hash to the document's current `source_hash`, the request is not a
 * replacement at all: nothing is written, no chunk is touched, no provider is called, and the answer
 * is the current stored chunk count with an empty `retiredEdges`. A client that retries a PUT it is
 * unsure about therefore cannot re-extract, re-retire or re-embed anything.
 */
import type { NextFunction, Request, Response } from "express";

import type { UploadedFile } from "../../core/files.js";
import { truncateForExtraction, textOfBytes } from "../ingest/request.js";
import type { ReplacementExtraction } from "../ingest/replace-extraction.js";
import { extractReplacement } from "../ingest/replace-extraction.js";
import type { TransactionRunner } from "../../db.js";
import { DocumentReplaceResponse } from "../../dto.js";
import type { RetiredEdgeRef } from "../../core/document-reconciliation.js";
import { sendValidationError } from "./params.js";
import { sendReplaceRefusal } from "./replace-error.js";
import { prepareReplacement } from "./replace-request.js";
import { resolveTarget } from "./replace-target.js";
import type { ReplacementTarget } from "./replace-target.js";
import { writeReplacement } from "./replace-write.js";

/**
 * Decodes the replacement bytes the way the ingest route decodes a stored file.
 *
 * A body that is neither UTF-8 text nor a readable DOCX cannot be chunked or extracted, so it is
 * refused as `invalid_file` (422) with the ingest route's own sentence, before any provider call or
 * write. The on-disk bytes keep every byte; only the extraction text is cut at the ingest limit.
 *
 * @param res - The response a refusal is written to.
 * @param data - The replacement bytes.
 * @returns The text to extract and whether it was cut, or `undefined` once the refusal went out.
 */
async function extractionText(res: Response, data: Uint8Array): Promise<string | undefined> {
  const decoded = await textOfBytes(data);
  if (!decoded.ok) {
    sendReplaceRefusal(res, { status: 422, code: "invalid_file", detail: decoded.detail });
    return undefined;
  }
  return truncateForExtraction(decoded.text).text;
}

/** The provider stage, with no transaction open: chunk, embed and extract the new bytes (S44). */
async function extractFor(target: ReplacementTarget, text: string): Promise<ReplacementExtraction> {
  return await extractReplacement({
    stackId: target.stackId,
    documentId: target.documentId,
    text,
    stackName: target.stackName,
    ontology: target.ontology,
  });
}

/**
 * The 200 body: the DTO validated at the boundary, in its declared key order.
 *
 * @param res - The response to write.
 * @param documentId - The document that was replaced (or was already identical).
 * @param sourceHash - The SHA-256 of the stored bytes.
 * @param chunks - The stored chunk count the body reports.
 * @param retiredEdges - The relationships this act retired, in the reconciliation's order.
 */
function sendReplaced(
  res: Response,
  documentId: string,
  sourceHash: string,
  chunks: number,
  retiredEdges: readonly RetiredEdgeRef[],
): void {
  res.status(200).json(
    DocumentReplaceResponse.parse({ documentId, sourceHash, chunks, retiredEdges }),
  );
}

/**
 * The accepted replacement: decode the bytes, run the provider stage, then the write transaction.
 *
 * @param res - The response.
 * @param file - The validated replacement file.
 * @param target - What the read transaction resolved.
 * @param run - How this deployment opens the write transaction.
 */
async function acceptedReplacement(
  res: Response,
  file: UploadedFile,
  target: ReplacementTarget,
  run: TransactionRunner,
): Promise<void> {
  const text = await extractionText(res, file.data);
  if (text === undefined) return;
  const extracted = await extractFor(target, text);
  const outcome = await run((tx) => writeReplacement(tx, { target, file, extracted }));
  sendReplaced(res, target.documentId, target.sourceHash, outcome.chunks, outcome.retiredEdges);
}

/**
 * The handler body: parse, check, extract, write, answer.
 *
 * @param req - The replacement request.
 * @param res - The response.
 * @param run - How this deployment opens a short transaction.
 */
async function replaceDocument(
  req: Request,
  res: Response,
  run: TransactionRunner,
): Promise<void> {
  const prepared = await prepareReplacement(req);
  if (prepared.kind === "validation") {
    sendValidationError(res, prepared.failure);
    return;
  }
  if (prepared.kind === "refusal") {
    sendReplaceRefusal(res, prepared.refusal);
    return;
  }
  const resolution = await run((tx) => resolveTarget(tx, prepared));
  if (resolution.kind === "refusal") {
    sendReplaceRefusal(res, resolution.refusal);
    return;
  }
  if (resolution.kind === "noop") {
    sendReplaced(res, prepared.prepared.documentId, resolution.sourceHash, resolution.chunks, []);
    return;
  }
  await acceptedReplacement(res, prepared.prepared.file, resolution.target, run);
}

/** The injected collaborators the replacement route needs. */
export interface ReplaceDocumentDependencies {
  /** How the route opens its two bounded transactions. */
  readonly run: TransactionRunner;
}

/**
 * Builds the handler.
 *
 * Errors that are not refusals reach Express's error handler (`next`), the same way the compile
 * route reports them, and only when nothing has been sent yet.
 *
 * @param deps - The injected runner.
 * @returns The Express handler for `PUT /stacks/:stackId/documents/:documentId`.
 */
export function createReplaceHandler(deps: ReplaceDocumentDependencies): (
  req: Request,
  res: Response,
  next: NextFunction,
) => void {
  return (req, res, next) => {
    void replaceDocument(req, res, deps.run).catch((error: unknown) => {
      if (!res.headersSent) next(error);
    });
  };
}
