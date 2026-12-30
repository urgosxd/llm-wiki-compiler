/**
 * @file packages/llmwiki-kg/ts/src/mcp/compile-kg.ts
 * @description `compile_kg`: the MCP face of `POST /stacks/:stackId/compile-kg`, calling the
 * route's OWN exported handler (`createCompileKgHandler`) through a minimal capturing
 * request/response adapter.
 *
 * ## Why the exported handler is adapted rather than the compile copied
 *
 * Every rule of the whole-stack compile — Stack validation, liveness lookup, lock keys, provider
 * availability, the sequential document loop, the withheld-contradiction entry and the 200
 * `CompileKgResultDto` body — belongs to `routes/ingest/compile-kg.ts`. Re-implementing any of it
 * here would be a second contract free to disagree with the first. The adapter supplies the one
 * field the handler reads (`req.params.stackId`) and captures the status and JSON body it writes,
 * the same shape `kg-maintenance.ts` uses for the synthesize route.
 *
 * ## How the answers map
 *
 *  - a 200 is the route's body serialized UNMODIFIED (`CompileKgResultDto`, no wrapper and no
 *    discriminator), including a withheld contradiction, which is a `status: "failed"` entry on a
 *    200 rather than a refusal;
 *  - the route's `{error:{code,message}}` envelope is a JSON payload with `isError` unset:
 *    `{ outcome: "refused", reason: <code>, message: <message> }`, keys in that order;
 *  - any tokenless `{detail}` or non-JSON body is an `isError` result carrying `Error: <detail>`
 *    verbatim, inventing no token;
 *  - argument errors (missing, non-string or blank `stackId`) are `isError` results in the
 *    established sentence idiom, while a non-blank string that is not a UUID is forwarded so the
 *    route's own `invalid_request` token answers it.
 */
import type { NextFunction, Request, Response } from "express";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { defaultCompileLock } from "../core/compile-lock.js";
import { createTransactionRunner, db } from "../db.js";
import { classificationRuntime } from "../routes/ingest/classify-stage.js";
import { createCompileKgHandler } from "../routes/ingest/compile-kg.js";
import type { CompileKgRouterDependencies } from "../routes/ingest/compile-kg.js";
import { readStackFindings } from "../routes/ingest/verdict-gate.js";
import type { McpDependencies } from "./handlers.js";
import { errorResult, textResult } from "./handlers.js";

/** The status and body one in-process compile-kg handler call answered with. */
export interface CompileKgAnswer {
  readonly status: number;
  readonly body: unknown;
}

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

/** The detail sentence of a tokenless body, or its serialized form when it carries none. */
function detailSentenceOf(body: unknown): string {
  const detail = isRecord(body) ? body["detail"] : undefined;
  if (typeof detail === "string") return detail;
  if (typeof body === "string") return body;
  return JSON.stringify(body) ?? "";
}

/**
 * Map one answered route status/body onto the MCP result contract.
 *
 * @param answer - The status and body the exported handler wrote.
 * @returns The 200 body unchanged, a refused payload with `isError` unset, or a tokenless
 *   `isError` result preserving the HTTP sentence.
 */
export function compileKgResult(answer: CompileKgAnswer): CallToolResult {
  if (answer.status === 200) return textResult(JSON.stringify(answer.body));
  const refusal = errorEnvelopeOf(answer.body);
  if (refusal !== undefined) {
    return textResult(
      JSON.stringify({ outcome: "refused", reason: refusal.code, message: refusal.message }),
    );
  }
  return errorResult(`Error: ${detailSentenceOf(answer.body)}`);
}

/** What {@link checkedStackArg} answers: the raw string argument, or the refusal to return. */
type CheckedStackArg =
  | { readonly stackId: string; readonly refusal?: undefined }
  | { readonly stackId?: undefined; readonly refusal: CallToolResult };

/**
 * Validate the one argument `compile_kg` takes.
 *
 * Absent, non-string and blank are argument errors in the established sentence idiom. A
 * non-blank string that is not a UUID is forwarded to the route, so the route's own
 * `invalid_request` token and sentence answer it through the refused payload.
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

/** The route collaborators the tool runs the exported handler with. */
function routeDependencies(dependencies: McpDependencies): CompileKgRouterDependencies {
  const injected = dependencies.compile;
  return {
    run: injected?.run ?? createTransactionRunner(dependencies.database ?? db),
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

/** Invoke the exported whole-stack compile handler in-process and await its answered body. */
function invokeCompileKg(dependencies: McpDependencies, stackId: string): Promise<CompileKgAnswer> {
  const handler = createCompileKgHandler(routeDependencies(dependencies));
  return new Promise((resolve) => {
    const request = { params: { stackId } } as unknown as Request;
    handler(request, responseFor(resolve), (() => undefined) as unknown as NextFunction);
  });
}

/**
 * Compile one Stack's knowledge graph through the exported whole-stack route handler.
 *
 * @param args - The tool arguments; only `stackId` is read.
 * @param dependencies - Where the compile's transactions and locks go, and the optional
 *   `compile` collaborators mirroring the route's own dependencies.
 * @returns The route's 200 `CompileKgResultDto` as JSON, a refused payload with `isError` unset,
 *   or an `isError` argument/judgement result.
 */
export async function compileKgTool(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const checked = checkedStackArg(args);
  if (checked.refusal !== undefined) return checked.refusal;
  return compileKgResult(await invokeCompileKg(dependencies, checked.stackId));
}
