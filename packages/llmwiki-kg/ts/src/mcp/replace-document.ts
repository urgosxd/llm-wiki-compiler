/**
 * @file packages/llmwiki-kg/ts/src/mcp/replace-document.ts
 * @description `replace_document`: the MCP face of `PUT /stacks/:stackId/documents/:documentId`,
 * calling the SAME transport-neutral core (`routes/documents/replace-core.ts`) the HTTP route calls.
 *
 * ## Why this tool adds only a translation layer
 *
 * Every domain rule — the refusal order, the byte bounds, the extension classification, the Class
 * I/II split, the same-hash no-op, the provider stage, the write transaction, the reconciliation,
 * the wiki-corpus bridge and the post-commit assessment — belongs to the shared core. This module
 * turns the JSON arguments into the core's input, applies the one bound the BFF applies to the HTTP
 * route (25 MiB, S11), and maps the core's answer onto the existing MCP mutation-tool shapes:
 *
 *  - ARGUMENT errors are `errorResult` with the established sentence idiom;
 *  - a DOMAIN refusal is a JSON payload with `isError` unset, the same idiom `supersede_document`
 *    and `retire_relationship` established, carrying the PUT refusal token in `reason`, its
 *    sentence in `message`, and `existingDocumentId` on `hash_conflict`;
 *  - an accepted replacement is the complete `DocumentReplaceResponse` document as JSON.
 *
 * ## Why no auto-compile
 *
 * The HTTP UX does not compile inside the replacement act either: the UI shows "updated; recompile
 * the page" and compiles from a separate action. The tool mirrors that contract and tells the
 * caller to run `compile_wiki` (wiki MCP) or the compile-kg route afterwards.
 *
 * ## Why the content is capped here
 *
 * The engine's own upload limit is 50 MiB, while the UI's BFF refuses anything above 25 MiB with
 * `payload_too_large`. The MCP tool has no BFF in front of it, so it enforces the same 25 MiB cap
 * itself over the UTF-8 BYTES of `content` and answers the same token.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { ReconciliationAct } from "../core/document-reconciliation.js";
import { createTransactionRunner, db } from "../db.js";
import type { ReplaceCoreInput, ReplaceDocumentDependencies } from "../routes/documents/replace-core.js";
import { replaceDocumentCore } from "../routes/documents/replace-core.js";
import type { ReplaceRefusal } from "../routes/documents/replace-error.js";
import { noWikiCorpus, noWikiCorpusRow } from "../routes/documents/replace-wiki-source.js";
import { REPLACE_ACT } from "../routes/documents/replace-write.js";
import { isStackId } from "../stack-id.js";
import type { McpDependencies } from "./handlers.js";
import { errorResult, stackAuthorityRequest, textResult } from "./handlers.js";

/** The BFF's upload cap (`document-routes.ts:66`), enforced here because MCP has no BFF (S11). */
export const MCP_REPLACE_MAX_BYTES = 25 * 1024 * 1024;

/** The filename used when the caller omits `filename`: its extension classifies as `.md`. */
const DEFAULT_FILENAME = "doc.md";

/** The required text arguments, in the order they are checked. */
const REQUIRED_FIELDS = ["documentId", "content"] as const;

/** The optional text arguments, in the order they are checked when present. */
const OPTIONAL_FIELDS = ["filename", "reason", "actor"] as const;

/** The validated text values one call carries. */
interface ReplaceFields {
  readonly documentId: string;
  readonly content: string;
  readonly filename: string;
  readonly reason: string | undefined;
  readonly actor: string | undefined;
}

/**
 * The refusal one REQUIRED text argument earns, or `undefined` when it is acceptable.
 *
 * `content` is allowed to be empty on purpose: an empty body is a valid request shape whose refusal
 * is the shared core's own `invalid_file` ("Uploaded file is empty"), so the same token and sentence
 * the PUT answers reach an MCP caller too.
 */
function requiredProblem(args: Record<string, unknown>, field: "documentId" | "content"): string | undefined {
  if (!Object.hasOwn(args, field)) return `Error: '${field}' must be provided.`;
  const value = args[field];
  if (typeof value !== "string") return `Error: '${field}' must be a string.`;
  return field === "documentId" && value.trim() === ""
    ? `Error: '${field}' must not be blank.`
    : undefined;
}

/** The refusal one OPTIONAL text argument earns when present, or `undefined` when usable/absent. */
function optionalProblem(
  args: Record<string, unknown>,
  field: "filename" | "reason" | "actor",
): string | undefined {
  if (!Object.hasOwn(args, field)) return undefined;
  const value = args[field];
  if (typeof value !== "string") return `Error: '${field}' must be a string.`;
  return value.trim() === "" ? `Error: '${field}' must not be blank.` : undefined;
}

/** The first argument refusal in field order, or `undefined` when every field passed. */
function argumentRefusal(args: Record<string, unknown>): string | undefined {
  for (const field of REQUIRED_FIELDS) {
    const problem = requiredProblem(args, field);
    if (problem !== undefined) return problem;
  }
  for (const field of OPTIONAL_FIELDS) {
    const problem = optionalProblem(args, field);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/** The validated arguments, only call once {@link argumentRefusal} answered `undefined`. */
function fieldsOf(args: Record<string, unknown>): ReplaceFields {
  const filename = args["filename"];
  const reason = args["reason"];
  const actor = args["actor"];
  return {
    documentId: args["documentId"] as string,
    content: args["content"] as string,
    filename: typeof filename === "string" ? filename : DEFAULT_FILENAME,
    reason: typeof reason === "string" ? reason : undefined,
    actor: typeof actor === "string" ? actor : undefined,
  };
}

/** The act this call records, keeping the route's defaults for whichever value was omitted. */
function actOf(fields: ReplaceFields): ReconciliationAct {
  return {
    reason: fields.reason ?? REPLACE_ACT.reason,
    actor: fields.actor ?? REPLACE_ACT.actor,
  };
}

/** One domain refusal in the established MCP mutation-tool payload shape, `isError` unset. */
function refusalResult(refusal: ReplaceRefusal, documentId: string): CallToolResult {
  return textResult(
    JSON.stringify({
      outcome: "refused",
      documentId,
      reason: refusal.code,
      message: refusal.detail,
      ...(refusal.existingDocumentId === undefined
        ? {}
        : { existingDocumentId: refusal.existingDocumentId }),
    }),
  );
}

/** The `payload_too_large` refusal for content above the BFF's 25 MiB cap (S11). */
function sizeRefusal(documentId: string): CallToolResult {
  return refusalResult(
    {
      status: 413,
      code: "payload_too_large",
      detail: `File exceeds ${String(MCP_REPLACE_MAX_BYTES)} byte limit`,
    },
    documentId,
  );
}

/** Whether the content's UTF-8 byte length exceeds the 25 MiB cap. */
function exceedsCap(content: string): boolean {
  return Buffer.byteLength(content, "utf-8") > MCP_REPLACE_MAX_BYTES;
}

/** The core collaborators this call runs with: the caller's database and structural wiki ports. */
function coreDepsOf(dependencies: McpDependencies): ReplaceDocumentDependencies {
  return {
    run: createTransactionRunner(dependencies.database ?? db),
    wikiSourceUpdate: dependencies.wikiSourceUpdate ?? noWikiCorpus,
    wikiSourceProbe: dependencies.wikiSourceProbe ?? noWikiCorpusRow,
  };
}

/** The core input for one validated call: JSON content becomes the replacement file's bytes. */
function coreInputOf(stackId: string, fields: ReplaceFields): ReplaceCoreInput {
  return {
    stackId,
    documentId: fields.documentId,
    file: {
      filename: fields.filename,
      contentType: null,
      data: Buffer.from(fields.content, "utf-8"),
    },
    act: actOf(fields),
  };
}

/**
 * Replace one document's content in place through the PUT's own shared core.
 *
 * The argument checks run in the graph tools' order: the Stack first (absent or malformed), then
 * the required fields, then the optional ones, then the 25 MiB content cap before any query. A
 * non-UUID `documentId` names no row, so it is the same `document_not_found` domain refusal
 * `supersede_document` answers, decided before raw SQL could see it.
 *
 * @param args - The tool arguments: `stackId`, `documentId`, `content`; optional `filename`,
 *   `reason`, `actor`.
 * @param dependencies - Where transactions go and which wiki-corpus ports to use.
 * @returns The complete `DocumentReplaceResponse` as JSON, a domain refusal payload with `isError`
 *   unset, or an argument refusal marked `isError`.
 */
export async function replaceDocumentTool(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const authority = stackAuthorityRequest(args);
  if (authority.refusal !== undefined) return authority.refusal;
  const problem = argumentRefusal(args);
  if (problem !== undefined) return errorResult(problem);
  const fields = fieldsOf(args);
  if (exceedsCap(fields.content)) return sizeRefusal(fields.documentId);
  if (!isStackId(fields.documentId)) {
    const refusal: ReplaceRefusal = {
      status: 404,
      code: "document_not_found",
      detail: `Document ${fields.documentId} not found in Stack ${authority.request.stackId}`,
    };
    return refusalResult(refusal, fields.documentId);
  }
  const result = await replaceDocumentCore(
    coreInputOf(authority.request.stackId, fields),
    coreDepsOf(dependencies),
  );
  if (result.kind === "refused") return refusalResult(result.refusal, fields.documentId);
  return textResult(JSON.stringify(result.body));
}
