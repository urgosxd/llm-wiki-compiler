/**
 * @file packages/api/src/host/compile-jobs/compile-job-kg-steps.ts
 * @description The KG-owned compile-job steps: `kg` (the whole-stack `compile-kg` phase) and
 * `lintKg` (the Stack lint), invoked in-process without changing the KG routes.
 *
 * ## Why the KG whole-stack compile is reached through its route handler
 *
 * `compile-kg`'s pipeline is private to the KG package, which this task may not edit. Its
 * Express handler is the exported in-process entry point, so this module calls it with a
 * minimal request/response shim and maps the answered envelope onto a step outcome. The
 * handler's own lock acquisition is wrapped: the outer compile job already holds the Stack
 * compile key for the whole detached run (`acceptAsyncCompile`), so only the per-document
 * keys are delegated to the shared lock, keeping document-level exclusion intact without
 * re-taking the Stack key on a second session.
 *
 * ## Why `lintKg` runs inside a tenant-bound transaction
 *
 * `POST /stacks/:stackId/lint` calls `lintKg({ stackId }, { database: tx })` from inside the
 * request's transaction, where the route bound `app.stack_id`. This module mirrors that
 * exact call shape through `withTenant`, so the tool reads the same rows under the same
 * tenant binding and no second lint composer is introduced.
 */
import type { DatabaseHandle } from "@repo/foundation";
import type { Database as KgDatabase, TransactionRunner } from "@repo/kg/db";
import type { CompileMode } from "@repo/wiki/utils-types";
import { createCompileKgHandler } from "../../../../llmwiki-kg/ts/src/routes/ingest/compile-kg.js";
import { lintKg } from "../../../../llmwiki-kg/ts/src/mcp/lint-kg.js";
import { withTenant } from "../../../../wiki/src/dimensions/wiki/page-store.js";
import {
  defaultCompileLock,
  stackCompileLockKey,
  type CompileLock,
} from "../../../../llmwiki-kg/ts/src/core/compile-lock.js";
import { mapKgLintPayload } from "./compile-job-kg-lint.js";
import type { CompileJobStep, CompileStepOutcome } from "./compile-job-seams.js";

/** The handler `createCompileKgHandler` builds; its parameter types name req/res. */
type KgHandler = ReturnType<typeof createCompileKgHandler>;

/** The `lintKg` tool result shape, derived so no MCP SDK import is added here. */
type LintKgResult = Awaited<ReturnType<typeof lintKg>>;

/** What the `kg` step may inject. */
export interface KgStepDeps {
  /** Database handle the handler's short transactions run on. */
  readonly db?: DatabaseHandle;
  /** Shared lock for the per-document keys; defaults to the process compile lock. */
  readonly compileLock?: CompileLock;
  /** Handler factory override (deterministic suites); defaults to `createCompileKgHandler`. */
  readonly compileKg?: typeof createCompileKgHandler;
}

/** What the `lintKg` step may inject. */
export interface LintKgStepDeps {
  /** Database handle the lint reads through. */
  readonly db?: DatabaseHandle;
}

/** The HTTP status and parsed body one in-process `compile-kg` call answered with. */
interface KgStepAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** True when `value` is a non-null, non-array object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The failure outcome for a step whose required database handle was not supplied. */
function unavailableStep(name: string): CompileStepOutcome {
  return {
    status: "failed",
    summary: `no database handle configured for the ${name} step`,
    counts: {},
    reasons: [`the ${name} step needs a database handle`],
  };
}

/** Bind every short transaction to the accepted job's Stack tenant. */
function transactionRunnerFor(db: DatabaseHandle, stackId: string): TransactionRunner {
  return async <T,>(fn: (tx: KgDatabase) => Promise<T>): Promise<T> =>
    withTenant(db, stackId, (tx) => fn(tx as unknown as KgDatabase));
}

/** Delegate only the per-document keys: the outer run already holds the Stack key. */
function lockForKgStep(stackId: string, base: CompileLock): CompileLock {
  const stackKey = stackCompileLockKey(stackId);
  return {
    tryAcquire: async (keys) => {
      const documentKeys = keys.filter((key) => key !== stackKey);
      if (documentKeys.length === 0) return { release: async () => undefined };
      return base.tryAcquire(documentKeys);
    },
  };
}

/** A response shim that resolves when the handler writes its JSON body. */
function responseShim(resolve: (answer: KgStepAnswer) => void): Parameters<KgHandler>[1] {
  const shim: {
    statusCode: number;
    headersSent: boolean;
    status: (code: number) => unknown;
    json: (body: unknown) => unknown;
  } = {
    statusCode: 500,
    headersSent: false,
    status(code) {
      shim.statusCode = code;
      return shim;
    },
    json(body) {
      resolve({ status: shim.statusCode, body });
      return shim;
    },
  };
  return shim as unknown as Parameters<KgHandler>[1];
}

/**
 * Invoke the exported `compile-kg` handler in-process and await its answered JSON body.
 *
 * @param handler - Handler built by `createCompileKgHandler`.
 * @param stackId - Stack the path segment names.
 * @param mode - Compile mode the synthetic request carries as `query.mode`.
 * @returns The HTTP status and body the handler wrote.
 */
function invokeCompileKgHandler(
  handler: KgHandler,
  stackId: string,
  mode: CompileMode,
): Promise<KgStepAnswer> {
  return new Promise((resolve) => {
    const req = { params: { stackId }, query: { mode } } as unknown as Parameters<KgHandler>[0];
    handler(req, responseShim(resolve), () => undefined);
  });
}

/** Read a numeric field from a record, defaulting to zero when absent or non-numeric. */
function numberOf(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** The aggregate counters a 200 compile-kg envelope carries, reduced to the numbers we keep. */
function totalsOf(totals: Record<string, unknown>): Readonly<Record<string, number>> {
  return {
    documents: numberOf(totals, "documents"),
    compiled: numberOf(totals, "compiled"),
    skipped: numberOf(totals, "skipped"),
    failed: numberOf(totals, "failed"),
    findingsCreated: numberOf(totals, "findingsCreated"),
  };
}

/** The error strings of the failed document entries, in entry order. */
function failedDocumentReasons(documents: readonly unknown[]): readonly string[] {
  const reasons: string[] = [];
  for (const entry of documents) {
    if (!isRecord(entry) || entry["status"] !== "failed") continue;
    const error = entry["error"];
    reasons.push(typeof error === "string" ? error : `document ${String(entry["documentId"])} failed`);
  }
  return reasons.length > 0 ? reasons : ["kg compile reported failed documents"];
}

/** The error sentence a non-200 envelope carries, or a status-derived fallback. */
function errorMessageOf(body: Record<string, unknown>, status: number): string {
  const error = body["error"];
  if (isRecord(error) && typeof error["message"] === "string") return error["message"];
  return `kg compile answered HTTP ${status}`;
}

/** The refusal outcome for a non-200 answer, or `undefined` when the answer is a 200. */
function refusalOutcome(answer: KgStepAnswer, body: Record<string, unknown>): CompileStepOutcome | undefined {
  if (answer.status === 409) {
    return {
      status: "busy",
      summary: "kg compile did not start: another compile is in progress",
      counts: {},
      reasons: [errorMessageOf(body, answer.status)],
    };
  }
  if (answer.status === 200) return undefined;
  const message = errorMessageOf(body, answer.status);
  return { status: "failed", summary: `kg compile failed: ${message}`, counts: {}, reasons: [message] };
}

/** The outcome for a 200 envelope whose documents ran. */
function compileKgSuccessOutcome(
  body: Record<string, unknown>,
  counts: Readonly<Record<string, number>>,
): CompileStepOutcome {
  const documents = Array.isArray(body["documents"]) ? body["documents"] : [];
  const failed = counts["failed"] ?? 0;
  if (failed > 0) {
    return {
      status: "failed",
      summary: `kg compile failed on ${failed} of ${counts["documents"]} document(s)`,
      counts,
      reasons: failedDocumentReasons(documents),
    };
  }
  const skipped = counts["skipped"] ?? 0;
  if (skipped > 0) {
    return {
      status: "warning",
      summary: `kg compiled ${counts["compiled"]} document(s), skipped ${skipped}`,
      counts,
      reasons: [`${skipped} kg document(s) skipped`],
    };
  }
  return {
    status: "ok",
    summary: `kg compiled ${counts["compiled"]} of ${counts["documents"]} document(s)`,
    counts,
    reasons: [],
  };
}

/**
 * Map a `compile-kg` answer onto the `kg` step outcome.
 *
 * @param answer - Status and parsed body the handler answered with.
 * @returns The settled step outcome.
 */
function outcomeFromKgAnswer(answer: KgStepAnswer): CompileStepOutcome {
  const body = isRecord(answer.body) ? answer.body : {};
  const refusal = refusalOutcome(answer, body);
  if (refusal !== undefined) return refusal;
  const totals = isRecord(body["totals"]) ? body["totals"] : {};
  return compileKgSuccessOutcome(body, totalsOf(totals));
}

/** Build the `kg` step: run the exported `compile-kg` handler in-process. */
export function createKgStep(deps: KgStepDeps = {}): CompileJobStep {
  return async (context) => {
    const db = deps.db;
    if (db === undefined) return unavailableStep("kg");
    const buildHandler = deps.compileKg ?? createCompileKgHandler;
    const handler = buildHandler({
      run: transactionRunnerFor(db, context.stackId),
      compileLocks: lockForKgStep(context.stackId, deps.compileLock ?? defaultCompileLock),
    });
    return outcomeFromKgAnswer(await invokeCompileKgHandler(handler, context.stackId, context.mode));
  };
}

/** The first text block of a tool result, or `undefined` when it carries none. */
function firstText(result: LintKgResult): string | undefined {
  for (const item of result.content) {
    if (item.type === "text") return item.text;
  }
  return undefined;
}

/** Parse a JSON object from tool text, declining anything that is not an object. */
function parseRecord(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Map the `lintKg` tool result onto the `lintKg` step outcome.
 *
 * @param result - Tool result `lintKg` answered with.
 * @returns The settled step outcome with finding and axis counts and the KG lint snapshot.
 */
function outcomeFromLintKgResult(result: LintKgResult): CompileStepOutcome {
  const text = firstText(result);
  if (result.isError === true) {
    return {
      status: "failed",
      summary: "kg lint returned an error",
      counts: {},
      reasons: [text ?? "kg lint failed without a message"],
    };
  }
  const parsed = parseRecord(text);
  const mapped = mapKgLintPayload(parsed?.["findings"]);
  const axes = Array.isArray(parsed?.["axes"]) ? parsed["axes"] : [];
  const counts = { findings: mapped.findings.length, axes: axes.length };
  const lint = mapped.lint;
  if (lint.verdict === "review") {
    return {
      status: "warning",
      summary: `kg lint flagged ${mapped.findings.length} finding(s), verdict review`,
      counts,
      reasons: ["kg lint verdict: review"],
      lint,
    };
  }
  return {
    status: "ok",
    summary: `kg lint reported ${mapped.findings.length} finding(s) over ${axes.length} axis record(s)`,
    counts,
    reasons: [],
    lint,
  };
}

/** Build the `lintKg` step: run the `lintKg` tool inside a tenant-bound transaction. */
export function createLintKgStep(deps: LintKgStepDeps = {}): CompileJobStep {
  return async (context) => {
    const db = deps.db;
    if (db === undefined) return unavailableStep("lintKg");
    const result = await withTenant(db, context.stackId, (tx) =>
      lintKg({ stackId: context.stackId }, { database: tx as unknown as KgDatabase }),
    );
    return outcomeFromLintKgResult(result);
  };
}
