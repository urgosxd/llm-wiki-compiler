/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-request.ts
 * @description Step 1 of the replacement pipeline: the multipart form, the two path parameters and
 * the `file` field — the same parsing the upload route runs, in the same order.
 *
 * ## Why the file failures carry the `invalid_file` token
 *
 * The upload route answers the `file: UploadFile = File(...)` failures with FastAPI's Pydantic
 * array, because a Pydantic model never sees a multipart file. S2 fixes this route's refusals as
 * `{"detail": "<message>", "code": "invalid_file"}`, so the SAME entries the shared resolver builds
 * are reduced to their sentence here: the status stays what upload answers (400 for a body the form
 * parser refused, 422 for an absent or non-file field), and the token is what the new contract adds.
 *
 * The path parameters keep the Pydantic 422 array untouched: they are the same shared validators
 * `POST /stacks/:stackId/documents` runs, and S2 gives the coded envelope to the refusals it names.
 */
import type { Request } from "express";
import { z } from "zod";

import type { UploadedFile } from "../../core/files.js";
import { parseUploadForm } from "../../core/files.js";
import { pydanticUuid, toFastApiValidationError } from "../../errors.js";
import type { ValidationFailure } from "../../errors.js";
import { readRawBody, resolveFileField } from "./params.js";
import type { ReplaceRefusal } from "./replace-error.js";

/** `:stackId` — the same validator the sibling routes run. */
const StackIdParams = z.object({ stackId: pydanticUuid() });

/** `:documentId` validated the way the sibling `:doc_id` route validates its own id. */
const DocumentIdParams = z.object({ documentId: pydanticUuid() });

/** A replacement request that passed every parse-level check. */
export interface PreparedReplacement {
  readonly stackId: string;
  readonly documentId: string;
  readonly file: UploadedFile;
}

/** What step 1 produced: a prepared request, a coded refusal, or the Pydantic 422. */
export type ReplacementPreparation =
  | { readonly kind: "ready"; readonly prepared: PreparedReplacement }
  | { readonly kind: "refusal"; readonly refusal: ReplaceRefusal }
  | { readonly kind: "validation"; readonly failure: ValidationFailure };

/** The 400 body for a form the multipart parser refused, carrying the parser's own sentence. */
function formRefusal(detail: string): ReplacementPreparation {
  return { kind: "refusal", refusal: { status: 400, code: "invalid_file", detail } };
}

/**
 * The `file` field's 422 as the coded envelope.
 *
 * The entry is the shared resolver's, so the sentence a caller reads is byte-identical to the one
 * the upload route answers for the same malformed request.
 */
function fileRefusal(msg: string): ReplacementPreparation {
  return { kind: "refusal", refusal: { status: 422, code: "invalid_file", detail: msg } };
}

/** The two path parameters, reported together in the Pydantic array, or their values. */
function pathParams(req: Request):
  | { readonly ok: true; readonly stackId: string; readonly documentId: string }
  | { readonly ok: false; readonly failure: ValidationFailure } {
  const stackParsed = StackIdParams.safeParse({ stackId: req.params["stackId"] });
  const docParsed = DocumentIdParams.safeParse({ documentId: req.params["documentId"] });
  if (stackParsed.success && docParsed.success) {
    return { ok: true, stackId: stackParsed.data.stackId, documentId: docParsed.data.documentId };
  }
  const detail = [
    ...(stackParsed.success
      ? []
      : toFastApiValidationError(stackParsed.error, "path", {
          stackId: req.params["stackId"],
        }).body.detail),
    ...(docParsed.success
      ? []
      : toFastApiValidationError(docParsed.error, "path", {
          documentId: req.params["documentId"],
        }).body.detail),
  ];
  return { ok: false, failure: { status: 422, body: { detail } } };
}

/**
 * Parses the request: body, path parameters and the `file` field.
 *
 * The order is the upload route's, measured on the oracle: the form parser first (its 400 wins over
 * a bad path parameter), then the two path parameters together, then the `file` field. The Stack
 * lookup and the byte bounds are the read transaction's business — they need the database — so they
 * happen after this step, not here.
 *
 * @param req - The request, with its body still unread.
 * @returns What to send back, or the prepared replacement to take forward.
 */
export async function prepareReplacement(req: Request): Promise<ReplacementPreparation> {
  const rawBody = await readRawBody(req);
  const form = parseUploadForm(rawBody, req.headers["content-type"]);
  if (form.kind === "invalid") return formRefusal(form.detail);
  const params = pathParams(req);
  if (!params.ok) return { kind: "validation", failure: params.failure };
  const file = resolveFileField(form);
  if (!file.ok) return fileRefusal(file.failure.body.detail[0]?.msg ?? "Field required");
  return {
    kind: "ready",
    prepared: { stackId: params.stackId, documentId: params.documentId, file: file.file },
  };
}
