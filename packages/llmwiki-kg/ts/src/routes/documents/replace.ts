/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace.ts
 * @description `PUT /stacks/:stackId/documents/:documentId` (S2, S3, S4): the HTTP face of the
 * shared replacement core (`replace-core.ts`), replacing a source in place while keeping the
 * `documentId`, the stored filename and the storage path.
 *
 * ## Why the pipeline lives in `replace-core.ts`
 *
 * The MCP `replace_document` tool exposes the same operation over JSON. Keeping the refusal order,
 * the provider stage, the write transaction, the post-commit assessment and the response shape in
 * one transport-neutral core is what keeps the two transports from disagreeing; this file keeps
 * only what is HTTP's own — the multipart parse and the Express response encoding.
 */
import type { NextFunction, Request, Response } from "express";

import { sendValidationError } from "./params.js";
import { replaceDocumentCore } from "./replace-core.js";
import type { ReplaceDocumentDependencies } from "./replace-core.js";
import { sendReplaceRefusal } from "./replace-error.js";
import { prepareReplacement } from "./replace-request.js";

export type { ReplaceDocumentDependencies } from "./replace-core.js";

/**
 * The handler body: parse the multipart request, run the shared core, answer.
 *
 * @param req - The replacement request.
 * @param res - The response.
 * @param deps - The injected runner and wiki-corpus collaborators.
 */
async function replaceDocument(
  req: Request,
  res: Response,
  deps: ReplaceDocumentDependencies,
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
  const result = await replaceDocumentCore(
    {
      stackId: prepared.prepared.stackId,
      documentId: prepared.prepared.documentId,
      file: prepared.prepared.file,
    },
    deps,
  );
  if (result.kind === "refused") {
    sendReplaceRefusal(res, result.refusal);
    return;
  }
  res.status(200).json(result.body);
}

/**
 * Builds the handler.
 *
 * Errors that are not refusals reach Express's error handler (`next`), the same way the compile
 * route reports them, and only when nothing has been sent yet.
 *
 * @param deps - The injected runner and wiki-corpus collaborators.
 * @returns The Express handler for `PUT /stacks/:stackId/documents/:documentId`.
 */
export function createReplaceHandler(deps: ReplaceDocumentDependencies): (
  req: Request,
  res: Response,
  next: NextFunction,
) => void {
  return (req, res, next) => {
    void replaceDocument(req, res, deps).catch((error: unknown) => {
      if (!res.headersSent) next(error);
    });
  };
}
