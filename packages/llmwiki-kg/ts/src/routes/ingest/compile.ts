/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile.ts
 * @description `POST /stacks/:stackId/documents/:doc_id/compile` — phase two of the KG
 * pipeline: read a document's STORED chunks and run the LLM pipeline over them.
 *
 * ## What this route is for
 *
 * The KG pipeline used to be welded into ingestion: one request chunked a document and
 * extracted its graph. The wiki has always been two steps — `ingest` stores, `compile`
 * extracts — and this route gives the KG dimension the same shape (S1), so extraction can
 * be run when someone wants it rather than every time a document is stored (S2, S3).
 *
 * Nothing calls this route automatically: no compile-on-write, no scheduler, no
 * background watcher, and no lint that would decide a document needs one. An ingest
 * without a compile is the NORMAL state, not an error state (S3, S10).
 *
 * ## What it reads, and what it deliberately does not
 *
 * The body of the document is irrelevant to phase two. Extraction reads `content` and
 * `chunkIndex` from each chunk and nothing else (`core/graph-extraction.ts`), and the
 * ingest phase already persisted those columns in `document_chunks` under
 * `on conflict (document_id, chunk_index) do update` (`compile-chunks.ts`,
 * {@link persistChunks}), which is what phase one writes.
 * This route therefore:
 *
 * 1. loads the `stack_documents` row (`findDocument`) — no file read, no body;
 * 2. reads `document_id, stack_id, chunk_index, content` from `document_chunks`, ordered
 *    by `chunk_index`, and NOT the embedding: a compile has nothing to embed and must
 *    not fabricate a vector it never computed;
 * 3. resolves the Stack's catalog exactly as ingest does, before any provider call, so a
 *    broken catalog costs no request;
 * 4. hands those chunks to {@link compileChunks}, so the identical extraction, candidate,
 *    classification and consolidation code runs; the one step only ingest owns — writing
 *    the chunk rows — is not part of that seam at all, because these chunks are already
 *    stored and this route holds no embedding to write.
 *
 * ## The transaction shape
 *
 * One READ transaction, then the provider stage with nothing open, then the seam's own
 * two write transactions. That is why a bounded {@link TransactionRunner} is REQUIRED
 * here rather than optional: this route always makes provider calls, so there is no safe
 * shape in which it could run inside the request transaction (S44). An absent runner is
 * refused with {@link IngestWiringError}, never degraded quietly.
 *
 * ## The refusals (S5)
 *
 * Every read-stage and cost refusal answers before the provider stage and writes nothing. The
 * verdict refusal is the one exception, and it is stated as one: it needs the graph the compile
 * produced, so the extraction has already run, and the write it refuses is rolled back rather than
 * never made. Every refusal below leaves no stored row behind.
 *
 * - an unknown Stack, and a document that is not in it — the ingest route's own 404
 *   wording, since `findDocument` joins the two and cannot tell them apart;
 * - a document that exists but has no stored chunks — `409`, naming the precondition and
 *   both causes it cannot separate, since a document ingested from empty or
 *   whitespace-only text and a document never ingested are byte-identical in storage.
 *   `404` would conflate "has no chunks" with "not stored", which S10 forbids; and a 200
 *   with zero counts would be indistinguishable from a document that simply had nothing
 *   in it;
 * - a run whose planned extraction requests exceed the cap — `413`, carrying the cap
 *   module's own sentence verbatim. This is the one status in the list chosen by
 *   meaning rather than by convention, so the reasoning is written down:
 *   `413 Payload Too Large` is the status for a request larger than the limit the server
 *   will process, and the remedy the sentence names is exactly "raise the cap or ingest a
 *   smaller document". `404` and `409` above are STATE refusals about rows, and `422` is
 *   request validation; a cap breach is neither — the row exists, the chunks exist and
 *   the request is well-formed. Borrowing any of those would name the wrong problem, and
 *   a `500` would blame the server for a bound the caller can raise;
 * - a cap variable that cannot be resolved at all (non-numeric, zero, negative) — `500`,
 *   naming the variable. That one IS the deployment's fault and the caller cannot fix it,
 *   so it must not be reported as a request problem;
 * - the Stack's lint verdict is `review` — `409`, naming every finding that blocked this
 *   document. `409 Conflict` is the status this router already answers when the rows a
 *   request names are in a state the request cannot proceed from (the sibling
 *   `NO_STORED_CHUNKS_STATUS` below), and it is the status the API host answers a blocked
 *   ingest with, so a client that already understands the wiki's block understands this
 *   one. The verdict is evaluated INSIDE the transaction that writes the compile's graph rows,
 *   after those rows, so it judges what the compile produced rather than the graph as it stood
 *   before; a `review` rolls that whole transaction back. The refusal therefore costs the
 *   extraction it already ran and leaves no row behind — the spend is the price of judging the
 *   compiled graph, and `compile-verdict-refusal.test.ts` measures it instead of assuming it.
 *
 * ## What a contradiction does NOT do any more (decision C)
 *
 * A semantic contradiction does not refuse a compile. The engine bills one request per candidate
 * pair, so it is assessed after the graph transaction COMMITS and with no transaction held; the
 * findings it reports are persisted in the transaction that also persists the classification. The
 * document lands, the response says `contradiction_assessment: "assessed"` with
 * `contradiction_findings` — and a HIGH finding waits in `kg_contradiction_findings` for a human or
 * an agent to resolve. `409` therefore remains reachable only through the DETERMINISTIC lint above,
 * and the rule that reaches it is `kg.relationship-required-missing`, which DECLARES `HIGH`
 * (`odd/tasks/ontology-cardinality-requirements.md` S2) when a Stack does not meet a relationship
 * count its own ontology states. `kg.relationship-cycle` is `MEDIUM` and every other deterministic
 * rule derives `LOW`, and `kg.semantic-contradiction` is assessed after the commit, so no semantic
 * finding this route reports can block an ingest. An unconfigured engine answers `not-assessed` / `engine-unconfigured` explicitly, so a
 * deployment that runs no engine can tell that apart from a graph that was judged and cleared.
 *
 * ## What a GRAVE contradiction does now (S4)
 *
 * A `HIGH` provider judgement is the one thing whose refusal is NOT a rollback, and the difference
 * is the whole point of this route's second `409`. The verdict gate above judges rows inside the
 * transaction that wrote them, so its throw undoes them; the semantic assessment runs after that
 * transaction committed, so the rows it reports are already stored and cannot be taken back without
 * a second destructive write nobody asked for. The route therefore answers `409
 * compile_withheld_by_contradiction` carrying one `res_` token per open block — the same shape the
 * API host answers a blocked ingest with — and states in the body that the content WAS written and
 * is withheld pending resolution (see `./compile-block-refusal.ts`). Every other judgement answers
 * `200` with the four assessment fields, unchanged.
 *
 * ## The spend brake (S1, S2)
 *
 * Extraction sends one chat request per chunk, so the planned request count is already in
 * hand when the read stage returns: it is `read.chunks.length`, the number of
 * `document_chunks` rows this run would extract from. Nothing is tokenised or modelled to
 * obtain it, and no second estimate of cost is invented.
 *
 * The brake therefore runs between the read and {@link compileChunks}: over the cap the
 * request is REFUSED, never truncated. Extracting a prefix of the chunks and reporting
 * success is the silent partial result this repository keeps finding, and a graph built
 * from part of a document reads exactly like a graph built from all of it.
 *
 * ## The dry run (S3)
 *
 * `?dry_run=true` answers `200` with a {@link CompilePlan} and stops: no chat request, no
 * embedding request, no stored row. It is the same per-request override family as
 * `synthesize_descriptions` and `ontology_contract`, but it is read by this route's OWN
 * reader ({@link parseDryRun}) rather than by the shared query schema, because declaring
 * it there made the ingest route answer `422` to `?dry_run=maybe` where it had always
 * answered `200`.
 *
 * Two things about it are deliberate and would be wrong the other way round:
 *
 * 1. **A dry run is never refused for cost.** The flag exists to answer "what would this
 *    cost, and would it be allowed". Answering `413` to that question would deny the
 *    operator the only information the flag provides, so an over-cap dry run answers 200
 *    with `would_refuse: true` and the numbers that led there. The REAL run on the same
 *    document still refuses.
 * 2. **A dry run cannot plan a misconfiguration.** An unresolvable cap is answered `500`
 *    before the dry run is considered, because there is no cap to report and a plan
 *    around a broken variable would be a guess dressed as a measurement.
 *
 * ## Compiling twice is safe (S4)
 *
 * The seam is repeatable: consolidation inserts a contribution with
 * `on conflict (entity_id, document_id) do nothing`, so a second run over unchanged text
 * changes no graph value. The proof lives in its own test rather than in this comment.
 */

import { sql } from "drizzle-orm";
import type { NextFunction, Request, RequestHandler, Response } from "express";

import {
  ExtractionRequestCapError,
  assertWithinExtractionRequestCap,
  resolveExtractionRequestCap,
} from "@repo/foundation/extraction-request-cap";
import type { ExtractionRequestCapResolution } from "@repo/foundation/extraction-request-cap";

import { loadStackCatalog } from "../../core/catalog/stack-catalog.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import type { Database } from "../../db.js";
import { apiError, toFastApiValidationError } from "../../errors.js";
import type { ValidationFailure } from "../../errors.js";
import { writeIngestAudit } from "./audit.js";
import type { ClassificationAudit } from "./audit.js";
import { WITHHELD_STATUS, withheldCompileRefusal } from "./compile-block-refusal.js";
import { classificationRuntime } from "./classify-stage.js";
import type { ClassificationRuntime } from "./classify-stage.js";
import { compileChunks } from "./compile-chunks.js";
import type {
  CompileChunk,
  CompileInput,
  CompiledChunks,
  ContradictionOutcome,
  PreparedIngest,
  TransactionRunner,
} from "./compile-chunks.js";
import { CompileCore, CompilePlan, CompileQuery, CompileResult } from "./models.js";
import type { CompileCoreDto, CompileResultDto } from "./models.js";
import {
  findDocument,
  parseIngestRequest,
  queryValue,
  sendApiError,
  sendDocumentNotFound,
} from "./request.js";
import type { IngestParams } from "./request.js";
import { sendValidationFailure } from "./response.js";
import { stackTotals } from "./stack-totals.js";
import { readStackFindings } from "./verdict-gate.js";
import { IngestBlockedByVerdict } from "./verdict-gate.js";
import type { FindingReader } from "./verdict-gate.js";
import { IngestWiringError } from "./wiring.js";

/** The status a document with no stored chunks is refused with. */
const NO_STORED_CHUNKS_STATUS = 409;

/**
 * The status a run that would exceed the extraction request cap is refused with.
 *
 * `413 Payload Too Large` — see the module comment for why this is the honest status and
 * why `404`, `409`, `422` and `500` are all worse answers to the same situation.
 */
const OVER_CAP_STATUS = 413;

/**
 * The status an unresolvable cap VARIABLE is answered with.
 *
 * A cap that cannot be parsed is a deployment defect, not a property of this request: the
 * caller can neither see nor fix it, so it is not reported as a client error.
 */
const INVALID_CAP_STATUS = 500;

/**
 * The status a run the Stack's lint verdict refuses is answered with.
 *
 * See the module comment: `409` is this router's state-conflict refusal and the status the
 * API host already uses for a blocked ingest, so no new mapping is invented here.
 */
const VERDICT_REFUSED_STATUS = 409;

/**
 * The refusal a document with no stored chunks earns, spelled once so a caller (and a
 * test) reads the same sentence.
 *
 * ## Why it names TWO causes and asserts neither
 *
 * Storage cannot tell the two apart. A document that was ingested but produced no chunk
 * row looks exactly like one that was never ingested: `chunkAndEmbed` returns no chunks
 * for empty or whitespace-only text, so phase one persists nothing, and nothing else
 * records that an ingest ran. The refusal therefore states the precondition it really
 * has — no stored chunks — and names both causes, instead of claiming "never ingested"
 * about a document that WAS ingested, which S10 forbids.
 *
 * It also says why the route cannot proceed: a compile reads stored chunks and cannot
 * invent them. Either half alone leaves an operator guessing whether the document is
 * missing, the ingest failed, or the compile is broken.
 *
 * @param stackId - The Stack named in the path.
 * @param documentId - The document named in the path.
 * @returns The operator-facing sentence.
 */
export function noStoredChunksDetail(stackId: string, documentId: string): string {
  return (
    `Document ${documentId} has no stored chunks in Stack ${stackId}. Either it has not ` +
    `been ingested yet, or its ingested content produced no chunks — an empty or ` +
    `whitespace-only document persists no chunk rows. Compile reads the chunks the ingest ` +
    `route persists and cannot invent them.`
  );
}

/** The refusal a deployment with no bounded runner gets, naming this route's own defect. */
export const COMPILE_MISSING_RUNNER_MESSAGE =
  "compile requires a bounded transaction runner: pass `run: " +
  "createTransactionRunner(database)` over your pool. A compile always calls a provider, " +
  "so it cannot run inside the request transaction (S44).";

/** Everything the read stage resolved for one compile. */
interface CompileRead {
  /** What the seam needs about the document, and nothing about its body. */
  readonly input: CompileInput;
  /** The stored chunks, in `chunk_index` order. Never empty: an empty read is refused. */
  readonly chunks: readonly CompileChunk[];
}

/** Injectable collaborators, so a deployment and a test bind their own. */
export interface CompileRouterDependencies {
  /** How each step opens its short transaction; absent means the wiring is refused. */
  readonly run?: TransactionRunner;
  /** The decision runtime factory; absent falls back to the environment. */
  readonly decisions?: () => ClassificationRuntime | undefined;
  /**
   * How the route reads the Stack's lint findings, or absent for the production read.
   *
   * Defaults to {@link readStackFindings}, which IS the KG lint's own output
   * (`core/lint/lint-stack.ts`). It exists so a test can supply findings whose threat forces
   * the `review` decision, whether or not a shipped rule emits them; nothing in production sets
   * it, and it cannot switch off the accepted-filter or the refold that run below it.
   */
  readonly findings?: FindingReader;}

/**
 * Reads one document's stored chunks, in order.
 *
 * Only the four columns phase two actually consumes are selected. `embedding`,
 * `content_hash`, `token_count` and `chunker_strategy` stay in the table: a compile has
 * nothing to embed, and reading those columns would invite a later reader to depend on a
 * value this route never validated.
 *
 * @param tx - The read transaction; the tenant is bound from the path's `:stackId`.
 * @param params - The validated request, which names the Stack and the document.
 * @returns The chunks, ordered by `chunk_index`; empty when the document was never ingested.
 */
async function readStoredChunks(
  tx: Database,
  params: IngestParams,
): Promise<readonly CompileChunk[]> {
  await bindCallerStack(tx, params.stackId, null);
  const rows = await tx.execute<{
    document_id: string;
    stack_id: string;
    chunk_index: number;
    content: string;
  }>(sql`
    select document_id, stack_id, chunk_index, content
    from document_chunks
    where document_id = ${params.docId} and stack_id = ${params.stackId}
    order by chunk_index
  `);
  return rows.map((row) => ({
    documentId: row.document_id,
    stackId: row.stack_id,
    chunkIndex: row.chunk_index,
    content: row.content,
  }));
}

/**
 * The read stage: the document row, its stored chunks and the Stack's vocabulary.
 *
 * Sends the refusal itself and returns `undefined` when the request cannot be compiled,
 * so the caller just stops — the same shape ingest's read stage has. The catalog is
 * resolved LAST, after the refusals, because resolving it is the only step here that can
 * be affected by a broken Stack declaration and there is no reason to fail on it for a
 * request that is already refused.
 *
 * @param tx - The read transaction the runner opened.
 * @param params - The validated request.
 * @param res - Response, used for the 404 and the 409.
 * @returns What phase two needs, or `undefined` when a response was already sent.
 */
async function loadCompileRead(
  tx: Database,
  params: IngestParams,
  res: Response,
): Promise<CompileRead | undefined> {
  const document = await findDocument(tx, params.stackId, params.docId);
  if (document === undefined) {
    sendDocumentNotFound(res, params);
    return undefined;
  }
  const chunks = await readStoredChunks(tx, params);
  if (chunks.length === 0) {
    sendApiError(
      res,
      apiError(NO_STORED_CHUNKS_STATUS, noStoredChunksDetail(params.stackId, params.docId)),
    );
    return undefined;
  }
  const catalog = await loadStackCatalog(tx, params.stackId);
  return {
    // `truncated` is a read-stage fact this route never observes: no body is loaded, and
    // `CompileResult` does not report it.
    input: { document, catalog, truncated: false },
    chunks,
  };
}

/**
 * The compile's last step: the audit blob and the response payload.
 *
 * It runs inside the transaction that persists the classification, which is why
 * {@link compileChunks} takes it as a `commitWith` step: the audit cannot be committed
 * without the decisions it describes. The blob is the SAME one ingest writes, so a
 * document's `audit` reports the last run that touched it, whichever phase that was.
 *
 * @param tx - The transaction the classification persistence opened.
 * @param prepared - What the stages before it produced.
 * @param classification - The section for this run, or the unconfigured one.
 * @returns The validated 200 payload.
 */
async function finishCompile(
  tx: Database,
  prepared: PreparedIngest,
  classification: ClassificationAudit,
): Promise<CompileCoreDto> {
  const { params, processed } = prepared;
  // A fresh transaction, so the tenant binding has to be made again.
  await bindCallerStack(tx, params.stackId, null);
  await writeIngestAudit(tx, params.docId, {
    ontology: processed.ontologyAudit,
    ...(processed.extractionAudit === undefined ? {} : { extraction: processed.extractionAudit }),
    ...(processed.openAudit === undefined ? {} : { open: processed.openAudit }),
    classification,
  });
  const totals = await stackTotals(tx, params.stackId);
  return CompileCore.parse({
    document_id: params.docId,
    chunks_read: processed.chunks.length,
    entities_extracted: processed.extraction.entities.length,
    entities_in_stack: totals.entities,
    relationships_extracted: processed.extraction.relationships.length,
    relationships_written: prepared.writtenRelationships,
    relationships_in_stack: totals.relationships,
    descriptions_synthesized: processed.shouldSynthesize,
    // This run IS the extraction, so its counters are computed ones: a `0` above means the
    // document's stored chunks yielded nothing, not that nobody looked yet.
    extraction_pending: false,
  });
}

/** The compile route's own query override, or the FastAPI query entry refusing it. */
type DryRunParse =
  | { readonly ok: true; readonly value: boolean | undefined }
  | { readonly ok: false; readonly detail: ValidationFailure["body"]["detail"] };

/**
 * Reads `?dry_run=` for THIS route only, after the shared validation has passed.
 *
 * ## Why the compile route reads its own flag
 *
 * `dry_run` used to be declared in the shared `IngestQuery`, which meant the ingest route
 * answered `422` to `?dry_run=maybe` where it had always answered `200` — an unrequested
 * change to an existing public contract, on a route this feature is not supposed to touch.
 * Reading it here keeps ingest byte-identical to its baseline for EVERY value of the flag,
 * garbage included, while the compile route refuses a value it cannot interpret (new
 * surface on a new override, which is allowed) and treats an absent one as a real run.
 *
 * `undefined` rather than `false` for "absent", so "did not ask" stays distinct from
 * "asked not to plan"; a boolean default would erase a distinction for free.
 *
 * @param req - The request.
 * @returns The flag, or the query entry that refuses it, in the shape the 422 reports.
 */
function parseDryRun(req: Request): DryRunParse {
  const raw = { dry_run: queryValue(req, "dry_run") };
  const parsed = CompileQuery.safeParse(raw);
  if (parsed.success) return { ok: true, value: parsed.data.dry_run };
  return {
    ok: false,
    detail: toFastApiValidationError(parsed.error, "query", raw).body.detail,
  };
}

/**
 * Whether the cap module would refuse this run — asked, never recomputed.
 *
 * The plan used to restate the boundary as `planned > cap`, which is a SECOND copy of a
 * comparison that lives in `@repo/foundation/extraction-request-cap`. Two copies drift,
 * and the drift is invisible: the plan would answer `would_refuse: false` while the real
 * run answered `413` on the same numbers. So the module is asked by attempting its own
 * assertion and catching its own refusal, which makes disagreement impossible.
 *
 * @param plannedChunks - The chat requests this run would plan.
 * @param cap - The resolved cap in force.
 * @returns True when the real run would be refused for cost.
 */
function wouldRefuse(plannedChunks: number, cap: number): boolean {
  try {
    assertWithinExtractionRequestCap(plannedChunks, cap);
    return false;
  } catch (error) {
    // Only the cap's own refusal answers "yes"; anything else is a real failure.
    if (error instanceof ExtractionRequestCapError) return true;
    throw error;
  }
}

/**
 * The validated request: the shared parameters, plus this route's own flag.
 *
 * `dryRun` is `undefined` when the request did not mention it, which keeps "did not ask"
 * distinct from "asked not to plan".
 */
interface CompileRequest {
  readonly params: IngestParams;
  readonly dryRun: boolean | undefined;
}

/**
 * Validates the compile request and sends the ONE `422` it may earn.
 *
 * The shared entries come first and `dry_run` last, which is the order the endpoint has
 * reported since the flag existed, so a request that fails several entries still receives
 * a single response carrying all of them.
 *
 * @param req - The request.
 * @param res - The response, used when validation fails.
 * @returns What the stages below need, or `undefined` when the `422` was already sent.
 */
function readCompileRequest(req: Request, res: Response): CompileRequest | undefined {
  const params = parseIngestRequest(req);
  const dryRun = parseDryRun(req);
  if (params.ok && dryRun.ok) return { params, dryRun: dryRun.value };
  sendValidationFailure(res, [
    ...(params.ok ? [] : params.detail),
    ...(dryRun.ok ? [] : dryRun.detail),
  ]);
  return undefined;
}

/**
 * The answers that stop before the provider stage: `500` for an unusable cap, the plan a
 * dry run reports, and the `413` an over-cap run earns.
 *
 * ## Why the order is resolve, plan, refuse
 *
 * An unusable cap is answered first, because there is no cap to report and a plan around
 * a broken variable would be a guess dressed as a measurement. A dry run is then answered
 * `200` EVEN OVER THE CAP on purpose: the flag exists to answer "would this be refused",
 * and refusing the question is the one answer that carries no information. So a dry run is
 * never refused for cost, and the real run on the same document still is.
 *
 * @param res - The response, written when this returns `true`.
 * @param chunks - The stored chunks, which IS the planned extraction request count.
 * @param dryRun - The request's flag, `undefined` when it did not say.
 * @param capRun - The resolved cap, or the reason none can be.
 * @returns True when a response was already sent and the caller must stop.
 */
function sendPlanOrRefusal(
  res: Response,
  chunks: number,
  dryRun: boolean | undefined,
  capRun: ExtractionRequestCapResolution,
): boolean {
  if (capRun.kind === "invalid") {
    sendApiError(res, apiError(INVALID_CAP_STATUS, capRun.problem));
    return true;
  }
  if (dryRun === true) {
    res.status(200).json(
      CompilePlan.parse({
        dry_run: true,
        planned_chunks: chunks,
        planned_chat_requests: chunks,
        cap: capRun.cap,
        would_refuse: wouldRefuse(chunks, capRun.cap),
      }),
    );
    return true;
  }
  try {
    assertWithinExtractionRequestCap(chunks, capRun.cap);
    return false;
  } catch (error) {
    // Only the cap's own refusal is answered here; anything else is a real failure and
    // still reaches the harness's 500 handler.
    if (!(error instanceof ExtractionRequestCapError)) throw error;
    sendApiError(res, apiError(OVER_CAP_STATUS, error.message));
    return true;
  }
}

/** Everything one run hands the compile seam, gathered so the refusal has one home. */
interface CompileStages {
  /** The stored chunks, in `chunk_index` order. */
  readonly chunks: readonly CompileChunk[];
  /** What the read stage resolved about the document and its Stack. */
  readonly input: CompileInput;
  /** The validated request. */
  readonly params: IngestParams;
  /** How this deployment opens a short transaction. */
  readonly run: TransactionRunner;
  /** How the gate reads the Stack's lint findings, on the transaction the graph write uses. */
  readonly readFindings: FindingReader;
  /** The decision runtime, or `undefined` when classification is unconfigured. */
  readonly classification: ClassificationRuntime | undefined;
  /** The response, written only when the verdict refuses the run. */
  readonly res: Response;
}

/**
 * Runs the compile seam and answers the ONE refusal its gate can raise.
 *
 * The gate judges the graph this run wrote, inside the transaction that wrote it, so the throw it
 * raises is what rolls that transaction back: by the time the error arrives here every row of it is
 * gone and no classifier was asked anything. The only thing left to do with a block is translate it
 * into the status a caller acts on — there is nothing to undo, and nothing is retried. Every other
 * error propagates untouched, which is what keeps a real fault reading as a fault instead of as a
 * refusal.
 *
 * @param stages - What this run resolved and the collaborators it holds.
 * @returns What `commitWith` answered, or `undefined` when the refusal already responded.
 * @throws Whatever the seam threw that is not a verdict refusal.
 */
async function compiledOrRefused(
  stages: CompileStages,
): Promise<CompiledChunks<CompileCoreDto> | undefined> {
  const { chunks, input, params, run, readFindings, classification, res } = stages;
  try {
    return await compileChunks({
      chunks,
      input,
      params,
      run,
      readFindings,
      // The chunks are already stored, so this seam writes none of them: it reads them,
      // extracts, classifies and consolidates, which is the whole of phase two.
      ...(classification === undefined ? {} : { classification }),
      commitWith: (tx, prepared, report) => finishCompile(tx, prepared, report),
    });
  } catch (error) {
    // A block is a question for a human, never a fault: it answers the router's own `detail`
    // envelope, carrying the sentence the typed refusal already built.
    if (!(error instanceof IngestBlockedByVerdict)) throw error;
    sendApiError(res, apiError(VERDICT_REFUSED_STATUS, error.message));
    return undefined;
  }
}

/**
 * `POST /stacks/:stackId/documents/:doc_id/compile`.
 *
 * The stages run in the order documented at the top of this module, split across
 * transactions by the injected runner so that NO transaction is open while the
 * extraction model — or the classifier — is being called (S44).
 *
 * @param req - The request.
 * @param res - The response.
 * @param run - How this deployment opens a short transaction.
 * @param readFindings - How the gate reads the Stack's lint findings, on the transaction the graph
 *   write uses.
 * @param classification - The decision runtime, or `undefined` when unconfigured.
 */
async function compileDocument(
  req: Request,
  res: Response,
  run: TransactionRunner,
  readFindings: FindingReader,
  classification?: ClassificationRuntime,
): Promise<void> {
  const request = readCompileRequest(req, res);
  if (request === undefined) return;
  const read = await run((tx) => loadCompileRead(tx, request.params, res));
  if (read === undefined) return;
  // The brake (S1, S2): `read.chunks.length` IS the planned extraction request count,
  // because extraction sends one chat request per chunk and these chunks are already in
  // hand. Whatever the plan or the refusal decides, it decides it before a provider is
  // called and writes nothing.
  if (sendPlanOrRefusal(res, read.chunks.length, request.dryRun, resolveExtractionRequestCap())) {
    return;
  }
  const compiled = await compiledOrRefused({
    chunks: read.chunks,
    input: read.input,
    params: request.params,
    run,
    readFindings,
    classification,
    res,
  });
  // A refusal already answered for itself and wrote nothing.
  if (compiled === undefined) return;
  // The COMMIT above has landed, so no client can see pre-commit state after it. A grave judgement
  // is answered HERE and not inside the seam, because the seam's transaction has already committed:
  // this refusal withholds the run and leaves every row of it stored, which its body says out loud.
  const withheld = withheldCompileRefusal(request.params.stackId, compiled.contradictions);
  if (withheld !== undefined) {
    res.status(WITHHELD_STATUS).json(withheld);
    return;
  }
  res.status(200).json(compileResponse(compiled));
}

/**
 * The four additive fields one compile result carries about the semantic assessment.
 *
 * Named once here so {@link contradictionReport} cannot answer a subset: the response emits all four
 * on every real compile, and `null` is how "not applicable" is said.
 */
type ContradictionWireFields = Pick<
  CompileResultDto,
  | "contradiction_assessment"
  | "contradiction_findings"
  | "contradiction_reason"
  | "contradiction_detail"
>;

/**
 * The 200 payload: what `commitWith` produced, plus what the semantic assessment reported.
 *
 * ## Why the report is merged HERE and not inside the transaction
 *
 * `commitWith` runs inside tx2, which is what makes the audit blob and the stored findings atomic
 * with the classification, and tx2 does not yet know how many finding rows it wrote when it builds
 * the payload. The outcome is a value on {@link CompiledChunks}, so it is merged after the commit —
 * and the schema re-parses the merged object, which keeps one validator for the whole wire shape
 * instead of a hand-built object that could drift from it.
 *
 * The nine core fields are validated by `commitWith` itself ({@link CompileCore}), so this parse
 * cannot quietly lose one.
 *
 * @param compiled - What the seam produced, commit included.
 * @returns The validated payload, in `CompileResult`'s declaration order.
 */
function compileResponse(compiled: CompiledChunks<CompileCoreDto>): CompileResultDto {
  return CompileResult.parse({
    ...compiled.committed,
    ...contradictionReport(compiled.contradictions),
  });
}

/**
 * The additive fields one compile result carries about the semantic assessment.
 *
 * All four, UNCONDITIONALLY. The three outcomes are told apart by the body alone: `assessed` with a
 * count (zero or more), `not-assessed` with a reason, and `not-assessed`/`engine-unconfigured` for a
 * deployment that runs no engine. A failed assessment therefore never reaches the wire as "zero
 * findings", and no client has to infer a fact from a key's ABSENCE — which would make "this
 * deployment has no engine" indistinguishable from "this server changed its response shape".
 *
 * `null` states "not applicable": no reason for a run that ran, and no failure detail for a reason
 * that needs none.
 *
 * @param outcome - What the assessment reported, or why it reported nothing.
 * @returns The four fields to merge into the payload.
 */
function contradictionReport(outcome: ContradictionOutcome): ContradictionWireFields {
  if (outcome.kind === "not-assessed") {
    return {
      contradiction_assessment: "not-assessed",
      contradiction_findings: 0,
      contradiction_reason: outcome.reason,
      contradiction_detail: outcome.detail ?? null,
    };
  }
  return {
    contradiction_assessment: "assessed",
    contradiction_findings: outcome.persisted,
    contradiction_reason: null,
    contradiction_detail: null,
  };
}

/**
 * Builds the handler, refusing a wiring that could hold a transaction across a provider.
 *
 * Unlike the ingest route, whose refusal names the embeddings phase one makes, there is
 * no second shape to fall back to here: a compile ALWAYS extracts and classifies, so an
 * absent runner is a wiring defect and is answered as one, with a message that names the
 * fix rather than a transaction left open for the whole handler.
 *
 * @param deps - Injected collaborators.
 * @returns The Express handler for the compile route.
 */
export function createCompileHandler(deps: CompileRouterDependencies): RequestHandler {
  const runner = deps.run;
  const decisions = deps.decisions;
  const readFindings = deps.findings ?? readStackFindings;
  return (req: Request, res: Response, next: NextFunction) => {
    if (runner === undefined) {
      next(new IngestWiringError(COMPILE_MISSING_RUNNER_MESSAGE));
      return;
    }
    const runtime = (decisions ?? classificationRuntime)();
    void compileDocument(req, res, runner, readFindings, runtime).catch((error: unknown) => {
      // A handler that already sent a response cannot be re-reported.
      if (!res.headersSent) next(error);
    });
  };
}
