/**
 * @file packages/llmwiki-kg/ts/src/mcp/compile-kg.ts
 * @description `compile_kg`: the MCP face of `POST /stacks/:stackId/compile-kg` (with only
 * `stackId`) and of `POST /stacks/:stackId/documents/:doc_id/compile` (with `documentId`), calling
 * each route's OWN exported handler (`createCompileKgHandler` / `createCompileHandler`) through a
 * minimal capturing request/response adapter.
 *
 * ## Why the exported handlers are adapted rather than the compile copied
 *
 * Every rule of the compile — Stack validation, liveness lookup, lock keys, provider availability,
 * the sequential document loop, the per-document read/heal/spend-brake/verdict stages, the 200
 * bodies and the refusal envelopes — belongs to `routes/ingest/compile-kg.ts` and
 * `routes/ingest/compile.ts`. Re-implementing any of it here would be a second contract free to
 * disagree with the first. The adapter supplies the fields each handler reads (`req.params.stackId`
 * for both, the `mode` query on both branches, plus `req.params.doc_id` and the `dry_run` query on
 * the per-document branch) and captures the status and JSON body it writes, the same shape
 * `kg-maintenance.ts` uses for the synthesize route.
 *
 * ## How the answers map
 *
 *  - a 200 is the route's body serialized UNMODIFIED (`CompileKgResultDto`, `CompileResultDto` or
 *    `CompilePlan`, no wrapper and no discriminator), including a Stack-level withheld
 *    contradiction, which is a `status: "failed"` entry on a 200 rather than a refusal;
 *  - the routes' `{error:{code,message}}` envelope is a JSON payload with `isError` unset:
 *    `{ outcome: "refused", reason: <code>, message: <message> }` on the Stack-level branch and
 *    `{ outcome: "refused", documentId, reason: <code>, message: <message> }` on the per-document
 *    one, keys in that order;
 *  - the per-document route's `{code:"compile_withheld_by_contradiction",message,pending}` becomes
 *    `{ outcome: "refused", documentId, reason, message, pending }` with `pending` kept whole;
 *  - any tokenless `{detail}` or non-JSON body is an `isError` result carrying `Error: <detail>`
 *    verbatim, inventing no token;
 *  - argument errors (missing, non-string or blank `stackId`; non-string, blank or non-UUID
 *    `documentId`; non-boolean `dryRun`; non-string or unknown `mode`) are `isError` results in the
 *    established sentence idiom, while a non-blank `stackId` that is not a UUID is forwarded so the
 *    route's own refusal answers it;
 *  - `dryRun: true` without `documentId` is refused with the route's existing `invalid_request`
 *    token and `isError` unset, because the Stack-level route accepts no dry run; `dryRun: false`
 *    without `documentId` behaves as absent.
 */
import type { NextFunction, Request, Response } from "express";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { defaultCompileLock } from "../core/compile-lock.js";
import { createTransactionRunner, db } from "../db.js";
import type { TransactionRunner } from "../db.js";
import { classificationRuntime } from "../routes/ingest/classify-stage.js";
import { createCompileHandler } from "../routes/ingest/compile.js";
import type { CompileRouterDependencies } from "../routes/ingest/compile.js";
import { createCompileKgHandler } from "../routes/ingest/compile-kg.js";
import type { CompileKgRouterDependencies } from "../routes/ingest/compile-kg.js";
import { COMPILE_MODES } from "../routes/ingest/models.js";
import type { CompileMode } from "../routes/ingest/models.js";
import { readStackFindings } from "../routes/ingest/verdict-gate.js";
import { isStackId } from "../stack-id.js";
import type { McpDependencies } from "./handlers.js";
import { errorResult, textResult } from "./handlers.js";

/** The status and body one in-process compile handler call answered with. */
export interface CompileKgAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** The MCP-only guard sentence for `dryRun: true` without a `documentId`. */
const DRY_RUN_REQUIRES_DOCUMENT_MESSAGE =
  "`dryRun` requires `documentId`: the Stack-level compile-kg route has no dry run," +
  " so only the per-document compile route can plan one.";

/** True for a non-null, non-array object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The route's `{error:{code,message}}` envelope, when the body carries a complete one. */
function errorEnvelopeOf(
  body: unknown,
): { readonly code: string; readonly message: string } | undefined {
  if (!isRecord(body) || !isRecord(body["error"])) return undefined;
  const code = body["error"]["code"];
  const message = body["error"]["message"];
  return typeof code === "string" && typeof message === "string"
    ? { code, message }
    : undefined;
}

/** The per-document withheld refusal body, when it carries the token and a `pending` object. */
function withheldEnvelopeOf(
  body: unknown,
): { readonly code: string; readonly message: string; readonly pending: unknown } | undefined {
  if (!isRecord(body)) return undefined;
  const { code, message, pending } = body;
  if (code !== "compile_withheld_by_contradiction" || typeof message !== "string") {
    return undefined;
  }
  return pending === undefined ? undefined : { code, message, pending };
}

/** The detail sentence of a tokenless body, or its serialized form when it carries none. */
function detailSentenceOf(body: unknown): string {
  const detail = isRecord(body) ? body["detail"] : undefined;
  if (typeof detail === "string") return detail;
  if (typeof body === "string") return body;
  return JSON.stringify(body) ?? "";
}

/**
 * Map one answered Stack-level route status/body onto the MCP result contract.
 *
 * @param answer - The status and body the exported handler wrote.
 * @returns The 200 body unchanged, a refused payload with `isError` unset, or a tokenless
 *   `isError` result preserving the HTTP sentence.
 */
export function compileKgResult(answer: CompileKgAnswer): CallToolResult {
  const shared = answeredOrRefusal(answer);
  if (shared !== undefined) return shared;
  return errorResult(`Error: ${detailSentenceOf(answer.body)}`);
}

/**
 * The 200 answer and the tokenised-envelope answer both result mappers share.
 *
 * @param answer - The status and body the exported handler wrote.
 * @param documentId - The document a refused payload names, or `undefined` for the Stack-level
 *   payload shape.
 * @returns The shared result, or `undefined` when the body needs the caller's own mapping.
 */
function answeredOrRefusal(
  answer: CompileKgAnswer,
  documentId?: string,
): CallToolResult | undefined {
  if (answer.status === 200) return textResult(JSON.stringify(answer.body));
  const refusal = errorEnvelopeOf(answer.body);
  if (refusal === undefined) return undefined;
  const payload =
    documentId === undefined
      ? { outcome: "refused", reason: refusal.code, message: refusal.message }
      : { outcome: "refused", documentId, reason: refusal.code, message: refusal.message };
  return textResult(JSON.stringify(payload));
}

/**
 * Map one answered per-document route status/body onto the MCP result contract.
 *
 * @param answer - The status and body the exported handler wrote.
 * @param documentId - The document the refused payload names.
 * @returns The 200 body unchanged (`CompileResultDto` or `CompilePlan`), a refused payload
 *   carrying `documentId` and `isError` unset, or a tokenless `isError` result preserving the HTTP
 *   sentence.
 */
export function compileDocumentResult(
  answer: CompileKgAnswer,
  documentId: string,
): CallToolResult {
  const shared = answeredOrRefusal(answer, documentId);
  if (shared !== undefined) return shared;
  const withheld = withheldEnvelopeOf(answer.body);
  if (withheld !== undefined) {
    return textResult(
      JSON.stringify({
        outcome: "refused",
        documentId,
        reason: withheld.code,
        message: withheld.message,
        pending: withheld.pending,
      }),
    );
  }
  return errorResult(`Error: ${detailSentenceOf(answer.body)}`);
}

/** The refused payload the MCP-only `dryRun` guard answers with, `isError` unset. */
function invalidRequestResult(message: string): CallToolResult {
  return textResult(JSON.stringify({ outcome: "refused", reason: "invalid_request", message }));
}

/** What {@link checkedStackArg} answers: the raw string argument, or the refusal to return. */
type CheckedStackArg =
  | { readonly stackId: string; readonly refusal?: undefined }
  | { readonly stackId?: undefined; readonly refusal: CallToolResult };

/**
 * Validate the required `stackId` argument.
 *
 * Absent, non-string and blank are argument errors in the established sentence idiom. A non-blank
 * string that is not a UUID is forwarded so the route's own refusal answers it.
 *
 * @param args - The tool arguments.
 * @returns The raw stackId, or the refusal result to answer with.
 */
function checkedStackArg(args: Record<string, unknown>): CheckedStackArg {
  if (!Object.hasOwn(args, "stackId")) {
    return { refusal: errorResult("Error: 'stackId' must be provided.") };
  }
  const value = args["stackId"];
  if (typeof value !== "string") {
    return { refusal: errorResult("Error: 'stackId' must be a string.") };
  }
  if (value.trim() === "") {
    return { refusal: errorResult("Error: 'stackId' must not be blank.") };
  }
  return { stackId: value };
}

/** What {@link checkedDocumentArg} answers: the document id if given, or the refusal to return. */
type CheckedDocumentArg =
  | { readonly documentId?: string; readonly refusal?: undefined }
  | { readonly documentId?: undefined; readonly refusal: CallToolResult };

/**
 * Validate the optional `documentId` argument.
 *
 * Absent selects the whole-Stack branch. Present must be a non-blank canonical UUID: a malformed
 * id names no row, so it is an argument error rather than a route refusal token.
 *
 * @param args - The tool arguments.
 * @returns The document id, or the refusal result to answer with.
 */
function checkedDocumentArg(args: Record<string, unknown>): CheckedDocumentArg {
  if (!Object.hasOwn(args, "documentId")) return {};
  const value = args["documentId"];
  if (typeof value !== "string") {
    return { refusal: errorResult("Error: 'documentId' must be a string.") };
  }
  if (value.trim() === "") {
    return { refusal: errorResult("Error: 'documentId' must not be blank.") };
  }
  if (!isStackId(value)) {
    return { refusal: errorResult("Error: 'documentId' must be a UUID.") };
  }
  return { documentId: value };
}

/** What {@link checkedDryRunArg} answers: the boolean flag if given, or the refusal to return. */
type CheckedDryRunArg =
  | { readonly dryRun?: boolean; readonly refusal?: undefined }
  | { readonly dryRun?: undefined; readonly refusal: CallToolResult };

/**
 * Validate the optional `dryRun` argument against the strict-boolean rule.
 *
 * The argument channel enforces nothing, so a string such as `"false"` is refused rather than
 * coerced: a truthiness test on that text is the defect this flag must not have.
 *
 * @param args - The tool arguments.
 * @returns The boolean flag, or the refusal result to answer with.
 */
function checkedDryRunArg(args: Record<string, unknown>): CheckedDryRunArg {
  if (!Object.hasOwn(args, "dryRun")) return {};
  const value = args["dryRun"];
  if (typeof value !== "boolean") {
    return { refusal: errorResult("Error: 'dryRun' must be a boolean.") };
  }
  return { dryRun: value };
}

/** What {@link checkedModeArg} answers: the compile mode if given, or the refusal to return. */
type CheckedModeArg =
  | { readonly mode?: CompileMode; readonly refusal?: undefined }
  | { readonly mode?: undefined; readonly refusal: CallToolResult };

/**
 * Validate the optional `mode` argument against the shared compile-mode set.
 *
 * Absent leaves the route's own default (`changed`). A non-string is refused in the established
 * argument-error idiom, and a string outside {@link COMPILE_MODES} names no compile mode.
 *
 * @param args - The tool arguments.
 * @returns The compile mode, or the refusal result to answer with.
 */
function checkedModeArg(args: Record<string, unknown>): CheckedModeArg {
  if (!Object.hasOwn(args, "mode")) return {};
  const value = args["mode"];
  if (typeof value !== "string") {
    return { refusal: errorResult("Error: 'mode' must be a string.") };
  }
  const mode = COMPILE_MODES.find((candidate) => candidate === value);
  if (mode === undefined) {
    return {
      refusal: errorResult(`Error: 'mode' must be one of ${COMPILE_MODES.join(", ")}.`),
    };
  }
  return { mode };
}

/** The route collaborators both compile routes take, structurally the same four fields. */
type CompileRouteDependencies = CompileKgRouterDependencies & CompileRouterDependencies;

/** The transaction runner for one compile: the caller's, or one bound to the caller's handle. */
function runnerFor(dependencies: McpDependencies): TransactionRunner {
  return dependencies.compile?.run ?? createTransactionRunner(dependencies.database ?? db);
}

/**
 * The route collaborators the tool runs either exported handler with.
 *
 * Both `CompileKgRouterDependencies` and `CompileRouterDependencies` declare the same four optional
 * fields, so the one object satisfies whichever handler is invoked.
 *
 * @param dependencies - The caller's injected collaborators, if any.
 * @returns The collaborators for the exported route handler.
 */
function routeDependencies(dependencies: McpDependencies): CompileRouteDependencies {
  const injected = dependencies.compile;
  return {
    run: runnerFor(dependencies),
    decisions: injected?.decisions ?? classificationRuntime,
    findings: injected?.findings ?? readStackFindings,
    compileLocks: injected?.compileLocks ?? defaultCompileLock,
  };
}

/** A response that resolves the answer when the exported handler writes its JSON body. */
function responseFor(resolve: (answer: CompileKgAnswer) => void): Response {
  const shim = {
    statusCode: 200,
    headersSent: false,
    status(code: number): unknown {
      shim.statusCode = code;
      return shim;
    },
    json(body: unknown): unknown {
      shim.headersSent = true;
      resolve({ status: shim.statusCode, body });
      return shim;
    },
  };
  return shim as unknown as Response;
}

/** A `next` that turns an uncaught handler fault into the 500 answer Express would have sent. */
function nextFor(resolve: (answer: CompileKgAnswer) => void): NextFunction {
  return ((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    resolve({ status: 500, body: { detail } });
  }) as unknown as NextFunction;
}

/** Invoke the exported whole-stack compile handler in-process and await its answered body. */
function invokeCompileKg(
  dependencies: McpDependencies,
  stackId: string,
  mode: CompileMode | undefined,
): Promise<CompileKgAnswer> {
  const handler = createCompileKgHandler(routeDependencies(dependencies));
  return new Promise((resolve) => {
    const request = {
      params: { stackId },
      query: mode === undefined ? {} : { mode },
    } as unknown as Request;
    handler(request, responseFor(resolve), nextFor(resolve));
  });
}

/** Invoke the exported per-document compile handler in-process and await its answered body. */
function invokeCompileDocument(
  dependencies: McpDependencies,
  stackId: string,
  documentId: string,
  dryRun: boolean,
  mode: CompileMode | undefined,
): Promise<CompileKgAnswer> {
  const handler = createCompileHandler(routeDependencies(dependencies));
  return new Promise((resolve) => {
    const request = {
      params: { stackId, doc_id: documentId },
      query: {
        ...(dryRun ? { dry_run: "true" } : {}),
        ...(mode === undefined ? {} : { mode }),
      },
    } as unknown as Request;
    handler(request, responseFor(resolve), nextFor(resolve));
  });
}

/**
 * Compile one Stack's or one document's knowledge graph through the exported route handlers.
 *
 * @param args - The tool arguments: required `stackId`, optional `documentId`, `dryRun` and
 *   `mode`.
 * @param dependencies - Where the compile's transactions and locks go, and the optional
 *   `compile` collaborators mirroring both compile routes' own dependencies.
 * @returns The route's 200 body as JSON (`CompileKgResultDto`, `CompileResultDto` or
 *   `CompilePlan`), a refused payload with `isError` unset, or an `isError` argument/judgement
 *   result.
 */
export async function compileKgTool(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const stack = checkedStackArg(args);
  if (stack.refusal !== undefined) return stack.refusal;
  const document = checkedDocumentArg(args);
  if (document.refusal !== undefined) return document.refusal;
  const dryRun = checkedDryRunArg(args);
  if (dryRun.refusal !== undefined) return dryRun.refusal;
  const mode = checkedModeArg(args);
  if (mode.refusal !== undefined) return mode.refusal;
  if (dryRun.dryRun === true && document.documentId === undefined) {
    return invalidRequestResult(DRY_RUN_REQUIRES_DOCUMENT_MESSAGE);
  }
  if (document.documentId !== undefined) {
    const answer = await invokeCompileDocument(
      dependencies,
      stack.stackId,
      document.documentId,
      dryRun.dryRun === true,
      mode.mode,
    );
    return compileDocumentResult(answer, document.documentId);
  }
  return compileKgResult(await invokeCompileKg(dependencies, stack.stackId, mode.mode));
}
