/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg.ts
 * @description `POST /stacks/:stackId/compile-kg` — the whole-stack KG compile phase: run the
 * existing per-document compile for every LIVE document of the Stack, sequentially, under a
 * non-blocking compile lock.
 *
 * ## Order of stages
 *
 * validate `:stackId` (`400 invalid_request`) -> validate `?mode` (`400 invalid_request` when it is
 * neither absent nor one of `COMPILE_MODES`) -> KG-local Stack liveness lookup and live-document
 * listing (`404 unknown_stack` / `404 stack_inactive` / `503 stack_lookup_failed`) -> take the Stack
 * lock and every live document's lock (`409 busy` before compiling anything) -> generation-provider
 * availability (`503 provider_unavailable`) -> compile each live document in order -> release every
 * lock in `finally` -> `200` with the validated contract body.
 *
 * ## Liveness and reuse
 *
 * A document is live when `forgotten_at is null` and `superseded_at is null`; superseded and
 * forgotten documents are not part of the run. Each live document runs the same compile phase the
 * single-document route runs (`readDocumentForCompile` + `runDocumentCompile`, both over
 * `compileChunks`): extraction, verdict/write, contradiction assessment, classification and audit.
 * A document the read stage cannot compile is `skipped`, never failed, and carries the additive
 * `reason` that explains it: `no_chunks` when it has no stored chunk rows, `no_document_row` when its
 * document row was not found (mapped from `document-missing`, unreachable for a listed live
 * document). A `no-chunks` read attempts the provider-free HEAL first (`readForCompileWithHeal`): when a
 * live wiki corpus row matches the document's stored identity, its chunk rows are re-created with
 * the host chunker and the compile continues as if they had always been there. Any other document
 * failure is caught, reported as `failed` with its error, and the loop continues with the remaining
 * documents. A Stack with zero live `stack_documents` rows answers `200` with `documents: []` and
 * zero totals — there is no separate empty mode.
 *
 * ## Envelope
 *
 * This route answers the contract envelope `{error:{code,message}}` — the one deliberate divergence
 * from the sibling KG routes' `{detail}` envelope (recorded in `odd/tasks/recompile-all-kg.md` L2).
 * The body carries exactly `{stackId, documents:[{documentId, filename, status, findingsCreated?,
 * edgesRetired?, concepts?, durationMs?, error?, reason?}], totals:{documents, compiled, skipped,
 * failed, findingsCreated, durationMs, reusedChunks, extractedChunks, skippedDocuments}}` in the
 * declared key order. `reason` is present only on a skipped entry; `totals.skipped` counts every
 * skip reason while `totals.skippedDocuments` names the `unchanged` subset, and the two chunk
 * counters come from the compile seam's cache tally (`reusedChunks` 0 and `skippedDocuments` 0 in
 * `mode:"all"`).
 */
import { sql } from "drizzle-orm";
import type { NextFunction, Request, RequestHandler, Response } from "express";

import { defaultCompileLock, documentCompileLockKey, stackCompileLockKey } from "../../core/compile-lock.js";
import type { CompileLock } from "../../core/compile-lock.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import type { Database } from "../../db.js";
import { classificationRuntime } from "./classify-stage.js";
import type { ClassificationRuntime } from "./classify-stage.js";
import { withheldCompileRefusal } from "./compile-block-refusal.js";
import type { TransactionRunner } from "./compile-chunks.js";
import {
  chunkCacheFor,
  documentCompileKey,
  extractedChunksOf,
  isDocumentUnchanged,
  persistedFindingCount,
  reusedChunksOf,
  runDocumentCompile,
} from "./compile-document-core.js";
import type { DocumentCompileRead } from "./compile-document-core.js";
import { sendCompileBusy, sendCompileError } from "./compile-error-envelope.js";
import { generationProviderRefusal } from "./generation-provider.js";
import { readForCompileWithHeal } from "./heal-chunks.js";
import {
  CompileKgDocument,
  CompileKgResult,
} from "./compile-kg-models.js";
import type {
  CompileKgDocumentDto,
  CompileKgResultDto,
  CompileKgSkipReason,
  CompileKgTotalsDto,
} from "./compile-kg-models.js";
import { COMPILE_MISSING_RUNNER_MESSAGE } from "./compile.js";
import { COMPILE_MODES } from "./models.js";
import type { CompileMode } from "./models.js";
import { parseStackId, queryValue } from "./request.js";
import type { IngestParams } from "./request.js";
import { readStackFindings } from "./verdict-gate.js";
import type { FindingReader } from "./verdict-gate.js";

/** The one malformed-id sentence this route answers `400 invalid_request` with. */
const STACK_ID_REFUSAL =
  "`stackId` must be a Stack UUID; any other segment names no Stack, so nothing was read.";

/** The refusal a `mode` query value outside {@link COMPILE_MODES} earns on this route. */
const COMPILE_MODE_REFUSAL =
  "`mode` must be one of all, changed; any other value names no compile mode, so nothing was read.";

/** The error message of whatever was thrown. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The request's compile mode, `undefined` when it named none and `null` when it named an invalid
 * one. A synthetic request built without `query` (the compile job's in-process call) names no mode
 * and therefore keeps the default; repeated parameters take the last value through
 * {@link queryValue}.
 *
 * @param req - The request.
 * @returns The mode, `undefined` for absent, or `null` for invalid.
 */
function compileModeOf(req: Request): CompileMode | undefined | null {
  const query = req.query as Record<string, unknown> | undefined;
  if (query === undefined) return undefined;
  const mode = queryValue(req, "mode");
  if (mode === undefined) return undefined;
  return (COMPILE_MODES as readonly unknown[]).includes(mode) ? (mode as CompileMode) : null;
}

/** A live document as the Stack lookup returned it. */
export interface LiveDocument {
  readonly id: string;
  readonly filename: string;
}

/** What the Stack lookup found. */
type StackLookup =
  | { readonly kind: "unknown" }
  | { readonly kind: "inactive" }
  | { readonly kind: "active"; readonly stackId: string; readonly documents: readonly LiveDocument[] };

/** Injectable collaborators, a subset of the ingest router's dependencies. */
export interface CompileKgRouterDependencies {
  /** How each step opens its short transaction; absent is refused as an unexpected fault. */
  readonly run?: TransactionRunner;
  /** The decision runtime factory; absent falls back to the environment. */
  readonly decisions?: () => ClassificationRuntime | undefined;
  /** How the route reads the Stack's lint findings, or absent for the production read. */
  readonly findings?: FindingReader;
  /** The compile lock; absent means the production lock over the graph DSN. */
  readonly compileLocks?: CompileLock;
}

/** Everything one request needs after its dependencies were resolved. */
interface CompileKgContext {
  readonly run: TransactionRunner;
  readonly readFindings: FindingReader;
  readonly classification: ClassificationRuntime | undefined;
  readonly locks: CompileLock;
}

/** One live document's compile, after the Stack lookup. */
interface DocumentCompileContext {
  readonly run: TransactionRunner;
  readonly readFindings: FindingReader;
  readonly classification: ClassificationRuntime | undefined;
  readonly mode: CompileMode;
}

/** Milliseconds since `started`. */
function elapsed(started: number): number {
  return Date.now() - started;
}

/**
 * Reads the Stack's liveness flag and its live documents in one short transaction.
 *
 * KG-local on purpose: the KG package may not import the wiki viewer's stack lookup, so the query
 * is its own against `stacks.active` plus `stack_documents` filtered by the two liveness axes.
 *
 * @param tx - The read transaction; the tenant is bound from the path's `:stackId`.
 * @param stackId - The validated Stack id.
 * @returns The liveness answer with its live documents, or which refusal applies.
 */
async function loadStackWorld(tx: Database, stackId: string): Promise<StackLookup> {
  await bindCallerStack(tx, stackId, null);
  const stackRows = await tx.execute<{ active: boolean }>(
    sql`select active from stacks where id = ${stackId}`,
  );
  const stack = stackRows[0];
  if (stack === undefined) return { kind: "unknown" };
  if (stack.active !== true) return { kind: "inactive" };
  const documents = await tx.execute<{ id: string; filename: string }>(sql`
    select id, filename from stack_documents
    where stack_id = ${stackId} and forgotten_at is null and superseded_at is null
    order by ingested_at, id
  `);
  return { kind: "active", stackId, documents };
}

/**
 * Runs the Stack lookup and answers whichever refusal it earns.
 *
 * @param res - The response, written when the lookup refuses.
 * @param run - How this deployment opens a short transaction.
 * @param stackId - The validated Stack id.
 * @returns The active Stack world, or `undefined` once a refusal was sent.
 */
async function lookupStack(
  res: Response,
  run: TransactionRunner,
  stackId: string,
): Promise<Extract<StackLookup, { kind: "active" }> | undefined> {
  let lookup: StackLookup;
  try {
    lookup = await run((tx) => loadStackWorld(tx, stackId));
  } catch (error) {
    sendCompileError(
      res,
      503,
      "stack_lookup_failed",
      `Could not verify Stack '${stackId}': ${errorMessage(error)}`,
    );
    return undefined;
  }
  if (lookup.kind === "unknown") {
    sendCompileError(res, 404, "unknown_stack", `No Stack '${stackId}' exists.`);
    return undefined;
  }
  if (lookup.kind === "inactive") {
    sendCompileError(
      res,
      404,
      "stack_inactive",
      `Stack '${stackId}' exists but is inactive, so it cannot serve this request.`,
    );
    return undefined;
  }
  return lookup;
}

/** The lock keys one whole-stack run takes: the Stack key and every live document's key. */
function lockKeysFor(stackId: string, documents: readonly LiveDocument[]): readonly string[] {
  return [stackCompileLockKey(stackId), ...documents.map((doc) => documentCompileLockKey(doc.id))];
}

/** The chunk and unchanged-skip counts one document contributes to the run totals. */
interface DocumentTally {
  readonly reusedChunks: number;
  readonly extractedChunks: number;
  readonly skippedDocuments: number;
}

/** One document's contract entry paired with the counts it contributes to `totals`. */
interface DocumentOutcome {
  readonly entry: CompileKgDocumentDto;
  readonly tally: DocumentTally;
}

/** A document that contributed no chunk counts (read-stage skip or failed compile). */
const NO_TALLY: DocumentTally = { reusedChunks: 0, extractedChunks: 0, skippedDocuments: 0 };

/** The entry for a document the run could not compile. */
function failedEntry(
  doc: LiveDocument,
  started: number,
  error: string,
): CompileKgDocumentDto {
  return CompileKgDocument.parse({
    documentId: doc.id,
    filename: doc.filename,
    status: "failed",
    durationMs: elapsed(started),
    error,
  });
}

/** The entry for a document the read stage could not compile, carrying its skip reason. */
function skippedEntry(
  doc: LiveDocument,
  reason: CompileKgSkipReason,
  durationMs: number,
): CompileKgDocumentDto {
  return CompileKgDocument.parse({
    documentId: doc.id,
    filename: doc.filename,
    status: "skipped",
    durationMs,
    reason,
  });
}

/**
 * The skip reason one non-ready compile read earns.
 *
 * `document-missing` is mapped to `skipped` with `no_document_row` rather than `failed`: a listed
 * live document always has its row, so the answer is exact for a caller holding a stale id.
 *
 * @param read - The read stage's answer when it is not ready to compile.
 * @returns The additive `reason` the skipped entry carries.
 */
function skipReasonOf(read: Exclude<DocumentCompileRead, { kind: "ready" }>): CompileKgSkipReason {
  return read.kind === "no-chunks" ? "no_chunks" : "no_document_row";
}

/**
 * The skipped entry one non-ready compile read earns, with its additive `reason` and no `error`.
 *
 * Exported as the pure seam the skip mapping is pinned through: an HTTP listing never yields a
 * `document-missing` read, so that branch has no wire path of its own.
 *
 * @param doc - The live document the entry names.
 * @param read - The read stage's answer when it is not ready to compile.
 * @param durationMs - The entry's own elapsed milliseconds.
 * @returns The validated skipped entry.
 */
export function skippedEntryFor(
  doc: LiveDocument,
  read: Exclude<DocumentCompileRead, { kind: "ready" }>,
  durationMs: number,
): CompileKgDocumentDto {
  return skippedEntry(doc, skipReasonOf(read), durationMs);
}

/**
 * Compiles one live document and returns its entry plus tally, catching every failure so the loop
 * continues.
 *
 * @param stackId - The Stack being compiled.
 * @param doc - The live document.
 * @param context - The compile collaborators.
 * @returns The document's validated contract entry and its chunk/unchanged counts.
 */
async function compileOneDocument(
  stackId: string,
  doc: LiveDocument,
  context: DocumentCompileContext,
): Promise<DocumentOutcome> {
  const started = Date.now();
  const params: IngestParams = {
    ok: true,
    stackId,
    docId: doc.id,
    synthesizeDescriptions: null,
  };
  try {
    const read = await context.run((tx) => readForCompileWithHeal(tx, params));
    if (read.kind !== "ready") {
      return { entry: skippedEntryFor(doc, read, elapsed(started)), tally: NO_TALLY };
    }
    const ledger = context.mode === "changed" ? documentCompileKey(read, params) : undefined;
    const unchanged = ledger !== undefined &&
      await context.run((tx) => isDocumentUnchanged(tx, params, ledger));
    const chunkCache = ledger === undefined ? undefined : chunkCacheFor(context.run, ledger);
    const compiled = await runDocumentCompile({
      read,
      params,
      run: context.run,
      readFindings: context.readFindings,
      ...(context.classification === undefined ? {} : { classification: context.classification }),
      ...(chunkCache === undefined ? {} : { chunkCache }),
      ...(ledger === undefined || unchanged ? {} : { ledger }),
    });
    return compiledOutcome(stackId, doc, compiled, started, unchanged);
  } catch (error) {
    return { entry: failedEntry(doc, started, errorMessage(error)), tally: NO_TALLY };
  }
}

/**
 * The outcome of a document the compile seam ran over: skipped as unchanged when the L1 ledger
 * marked it so and zero chunks were extracted, otherwise compiled with its seam cache tally.
 *
 * @param stackId - The Stack being compiled.
 * @param doc - The live document.
 * @param compiled - What the compile seam produced.
 * @param started - When this document's compile started.
 * @param unchanged - Whether the L1 ledger marked the document unchanged.
 * @returns The validated entry and its chunk/unchanged counts.
 */
function compiledOutcome(
  stackId: string,
  doc: LiveDocument,
  compiled: Awaited<ReturnType<typeof runDocumentCompile>>,
  started: number,
  unchanged: boolean,
): DocumentOutcome {
  const extractedChunks = extractedChunksOf(compiled);
  const reusedChunks = reusedChunksOf(compiled);
  if (unchanged && extractedChunks === 0) {
    return {
      entry: skippedEntry(doc, "unchanged", elapsed(started)),
      tally: { reusedChunks, extractedChunks: 0, skippedDocuments: 1 },
    };
  }
  return {
    entry: compiledEntry(stackId, doc, compiled, started),
    tally: { reusedChunks, extractedChunks, skippedDocuments: 0 },
  };
}

/** The entry for a document the compile seam ran over. */
function compiledEntry(
  stackId: string,
  doc: LiveDocument,
  compiled: Awaited<ReturnType<typeof runDocumentCompile>>,
  started: number,
): CompileKgDocumentDto {
  const withheld = withheldCompileRefusal(stackId, compiled.contradictions);
  const entry = {
    documentId: doc.id,
    filename: doc.filename,
    status: withheld === undefined ? "compiled" : "failed",
    findingsCreated: persistedFindingCount(compiled.contradictions),
    edgesRetired: 0,
    concepts: compiled.committed.entities_extracted,
    durationMs: elapsed(started),
    ...(withheld === undefined ? {} : { error: withheld.message }),
  };
  return CompileKgDocument.parse(entry);
}

/**
 * Compiles every live document of the Stack sequentially.
 *
 * @param stackId - The Stack being compiled.
 * @param documents - The live documents, in the listing order.
 * @param context - The compile collaborators.
 * @returns One outcome (entry and tally) per live document, in the same order.
 */
async function compileLiveDocuments(
  stackId: string,
  documents: readonly LiveDocument[],
  context: DocumentCompileContext,
): Promise<DocumentOutcome[]> {
  const outcomes: DocumentOutcome[] = [];
  for (const doc of documents) {
    outcomes.push(await compileOneDocument(stackId, doc, context));
  }
  return outcomes;
}

/** The run's aggregate counters, computed from the outcomes it produced. */
function totalsOf(
  outcomes: readonly DocumentOutcome[],
  durationMs: number,
): CompileKgTotalsDto {
  const entries = outcomes.map((outcome) => outcome.entry);
  const countOf = (status: string): number =>
    entries.filter((entry) => entry.status === status).length;
  const findingsCreated = entries.reduce(
    (total, entry) => total + (entry.findingsCreated ?? 0),
    0,
  );
  const sum = (pick: (tally: DocumentTally) => number): number =>
    outcomes.reduce((total, outcome) => total + pick(outcome.tally), 0);
  return {
    documents: entries.length,
    compiled: countOf("compiled"),
    skipped: countOf("skipped"),
    failed: countOf("failed"),
    findingsCreated,
    durationMs,
    reusedChunks: sum((tally) => tally.reusedChunks),
    extractedChunks: sum((tally) => tally.extractedChunks),
    skippedDocuments: sum((tally) => tally.skippedDocuments),
  };
}

/** The response for a missing generation provider, or `undefined` when it is configured. */
function providerRefusal(): string | undefined {
  return generationProviderRefusal();
}

/**
 * The request pipeline: validate -> lookup -> locks -> provider -> compile loop -> release.
 *
 * @param req - The request.
 * @param res - The response.
 * @param context - The resolved collaborators.
 */
async function compileStackKg(
  req: Request,
  res: Response,
  context: CompileKgContext,
): Promise<void> {
  const parsed = parseStackId(req.params["stackId"]);
  if (!parsed.ok) {
    sendCompileError(res, 400, "invalid_request", STACK_ID_REFUSAL);
    return;
  }
  const mode = compileModeOf(req);
  if (mode === null) {
    sendCompileError(res, 400, "invalid_request", COMPILE_MODE_REFUSAL);
    return;
  }
  const stackId = parsed.value;
  const world = await lookupStack(res, context.run, stackId);
  if (world === undefined) return;
  const held = await context.locks.tryAcquire(lockKeysFor(stackId, world.documents));
  if (held === undefined) {
    sendCompileBusy(res);
    return;
  }
  try {
    await compileUnderLock(res, stackId, world.documents, { ...context, mode: mode ?? "all" });
  } finally {
    await held.release();
  }
}

/** The locked half of the pipeline: provider availability, the sequential loop and the 200 body. */
async function compileUnderLock(
  res: Response,
  stackId: string,
  documents: readonly LiveDocument[],
  context: DocumentCompileContext,
): Promise<void> {
  const missing = providerRefusal();
  if (missing !== undefined) {
    sendCompileError(res, 503, "provider_unavailable", missing);
    return;
  }
  const started = Date.now();
  const outcomes = await compileLiveDocuments(stackId, documents, context);
  const body: CompileKgResultDto = CompileKgResult.parse({
    stackId,
    documents: outcomes.map((outcome) => outcome.entry),
    totals: totalsOf(outcomes, elapsed(started)),
  });
  res.status(200).json(body);
}

/**
 * Builds the whole-stack compile handler.
 *
 * An absent bounded runner answers `500 internal_error` in this route's own envelope instead of
 * letting Express produce its HTML 500.
 *
 * @param deps - Injected collaborators.
 * @returns The Express handler for `POST /stacks/:stackId/compile-kg`.
 */
export function createCompileKgHandler(deps: CompileKgRouterDependencies): RequestHandler {
  const runner = deps.run;
  const decisions = deps.decisions ?? classificationRuntime;
  const readFindings = deps.findings ?? readStackFindings;
  const locks = deps.compileLocks ?? defaultCompileLock;
  return (req: Request, res: Response, _next: NextFunction) => {
    if (runner === undefined) {
      sendCompileError(res, 500, "internal_error", COMPILE_MISSING_RUNNER_MESSAGE);
      return;
    }
    const context: CompileKgContext = { run: runner, readFindings, classification: decisions(), locks };
    void compileStackKg(req, res, context).catch((error: unknown) => {
      if (!res.headersSent) sendCompileError(res, 500, "internal_error", errorMessage(error));
    });
  };
}
