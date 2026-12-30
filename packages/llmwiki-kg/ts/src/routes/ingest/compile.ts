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
 * ## The legacy heal, and where it stops
 *
 * A live document with zero chunk rows is healed before the refusal: when a live
 * `wiki.source_documents` row matches its stored identity, the rows the host ingest would have
 * written are re-created deterministically, with no provider call and no embedding, and the compile
 * proceeds on them (see `./heal-chunks.ts`). With no live corpus row the route keeps the EXISTING
 * `409` prose `detail` body unchanged — there is no machine-readable reason on this route. A
 * `?dry_run=true` request heals nothing: a dry run writes no stored row, so a legacy document it
 * cannot plan without writing keeps the same refusal it always had.
 *
 * ## A refused request writes nothing (S3, S8)
 *
 * Two stages sit AHEAD of the heal for a real run: the document's compile lock, taken before the
 * read (a held key answers `409 busy` with nothing read or healed), and the extraction-request
 * budget, judged on the planned chunk count BEFORE the heal writes its rows (an over-cap request
 * answers `413` with zero `document_chunks` rows created). The heal is planned, the budget is
 * asked, and only then are the rows written — in the same read transaction that then re-reads them.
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
 * `document_chunks` rows this run would extract from. In `mode:"changed"` it is instead the
 * L2 cache misses read through the read-only preflight (`planExtraction`), always consulted
 * (an all-warm unchanged document yields `0`; missing or corrupt L2 rows yield their misses),
 * so the brake bounds what would really be sent. Nothing is tokenised or modelled to obtain
 * it, and no second estimate of cost is invented.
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

import type { NextFunction, Request, RequestHandler, Response } from "express";
import { z } from "zod";

import {
  ExtractionRequestCapError,
  assertWithinExtractionRequestCap,
  resolveExtractionRequestCap,
} from "@repo/foundation/extraction-request-cap";
import type { ExtractionRequestCapResolution } from "@repo/foundation/extraction-request-cap";

import { preflightChunkExtractionsOnTransaction } from "../../core/chunk-extraction-cache.js";
import type { ChunkExtractionCacheSettings } from "../../core/chunk-extraction-cache.js";
import { defaultCompileLock, documentCompileLockKey } from "../../core/compile-lock.js";
import type { CompileLock } from "../../core/compile-lock.js";
import type { Database } from "../../db.js";
import { apiError, toFastApiValidationError } from "../../errors.js";
import type { ValidationFailure } from "../../errors.js";
import { WITHHELD_STATUS, withheldCompileRefusal } from "./compile-block-refusal.js";
import { classificationRuntime } from "./classify-stage.js";
import type { ClassificationRuntime } from "./classify-stage.js";
import type { CompiledChunks, TransactionRunner } from "./compile-chunks.js";
import {
  compileResponse,
  extractedChunksOf,
  incrementalCompileState,
  readDocumentForCompile,
  runDocumentCompile,
  unchangedCompileResponse,
} from "./compile-document-core.js";
import type {
  CompileRead,
  DocumentCompileRead,
  IncrementalCompileState,
} from "./compile-document-core.js";
import { sendCompileBusy } from "./compile-error-envelope.js";
import { planChunkHeal, writeChunkHeal } from "./heal-chunks.js";
import { COMPILE_MODES, CompilePlan, CompileQuery, DEFAULT_COMPILE_MODE } from "./models.js";
import type { CompileCoreDto, CompileMode } from "./models.js";
import {
  parseIngestRequest,
  queryValue,
  sendApiError,
  sendDocumentNotFound,
} from "./request.js";
import type { IngestParams } from "./request.js";
import { sendValidationFailure } from "./response.js";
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
  readonly findings?: FindingReader;
  /**
   * The non-blocking compile lock; absent means the production lock over the graph DSN.
   *
   * The document compile takes its own document's key, so a held key answers `409 busy` with the
   * contract body instead of compiling concurrently.
   */
  readonly compileLocks?: CompileLock;
}

/**
 * Reads a legacy document for a REAL run, healing it only when the extraction budget allows it.
 *
 * The budget is judged on the planned chunk count BEFORE the heal writes anything, so a `413`
 * refusal leaves zero `document_chunks` rows behind. `undefined` means a refusal was already sent.
 *
 * @param tx - The read transaction the runner opened.
 * @param params - The validated request.
 * @param res - Response, written when the budget refuses the heal's cost.
 * @returns The read answer, or `undefined` once the refusal was sent.
 */
async function readHealingLegacy(
  tx: Database,
  params: IngestParams,
  res: Response,
): Promise<DocumentCompileRead | undefined> {
  const read = await readDocumentForCompile(tx, params);
  if (read.kind !== "no-chunks") return read;
  const plan = await planChunkHeal(tx, params.stackId, params.docId);
  if (plan.kind !== "plan") return read;
  if (
    sendPlanOrRefusal(
      res,
      { plannedChunks: plan.chunks.length, reusedChunks: 0 },
      false,
      resolveExtractionRequestCap(),
    )
  ) {
    return undefined;
  }
  await writeChunkHeal(tx, params.stackId, params.docId, plan.chunks);
  return await readDocumentForCompile(tx, params);
}

/**
 * The read stage: the document row, its stored chunks and the Stack's vocabulary.
 *
 * Sends the refusal itself and returns `undefined` when the request cannot be compiled,
 * so the caller just stops — the same shape ingest's read stage has. A real run reads through
 * {@link readHealingLegacy}, which heals a legacy document only once the budget allows it; a
 * `dry_run` reads plainly and writes nothing.
 *
 * @param tx - The read transaction the runner opened.
 * @param params - The validated request.
 * @param res - Response, used for the 404, the 409, the 413 and the 500.
 * @param dryRun - True for a `dry_run` request, which heals nothing.
 * @returns What phase two needs, or `undefined` when a response was already sent.
 */
async function loadCompileRead(
  tx: Database,
  params: IngestParams,
  res: Response,
  dryRun: boolean,
): Promise<CompileRead | undefined> {
  const read = dryRun
    ? await readDocumentForCompile(tx, params)
    : await readHealingLegacy(tx, params, res);
  if (read === undefined) return undefined;
  if (read.kind === "document-missing") {
    sendDocumentNotFound(res, params);
    return undefined;
  }
  if (read.kind === "no-chunks") {
    sendApiError(
      res,
      apiError(NO_STORED_CHUNKS_STATUS, noStoredChunksDetail(params.stackId, params.docId)),
    );
    return undefined;
  }
  return { input: read.input, chunks: read.chunks };
}

/** The compile route's own `mode` validator, parsed after `dry_run`. */
const CompileModeQuery = z.object({
  mode: z.enum(COMPILE_MODES).optional(),
});

/** The compile route's own query override, or the FastAPI query entry refusing it. */
type DryRunParse =
  | { readonly ok: true; readonly value: boolean | undefined }
  | { readonly ok: false; readonly detail: ValidationFailure["body"]["detail"] };

/** The compile route's parsed `mode`, or the query entry refusing it. */
type ModeParse =
  | { readonly ok: true; readonly value: CompileMode }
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
 * Reads `?mode=` for this route: absent resolves to the default `changed`.
 *
 * Parsed by this route's own schema against the shared {@link COMPILE_MODES} constant so the
 * error is the Pydantic `literal_error` at `["query","mode"]`, reported AFTER `dry_run`.
 *
 * @param req - The request.
 * @returns The mode, or the query entry refusing the value.
 */
function parseMode(req: Request): ModeParse {
  const raw = { mode: queryValue(req, "mode") };
  const parsed = CompileModeQuery.safeParse(raw);
  if (parsed.success) return { ok: true, value: parsed.data.mode ?? DEFAULT_COMPILE_MODE };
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
  readonly mode: CompileMode;
}

/**
 * Validates the compile request and sends the ONE `422` it may earn.
 *
 * The shared entries come first, `dry_run` after them and `mode` last, which preserves the order
 * the endpoint has reported since `dry_run` existed, so a request that fails several entries still
 * receives a single response carrying all of them.
 *
 * @param req - The request.
 * @param res - The response, used when validation fails.
 * @returns What the stages below need, or `undefined` when the `422` was already sent.
 */
function readCompileRequest(req: Request, res: Response): CompileRequest | undefined {
  const params = parseIngestRequest(req);
  const dryRun = parseDryRun(req);
  const mode = parseMode(req);
  if (params.ok && dryRun.ok && mode.ok) {
    return { params, dryRun: dryRun.value, mode: mode.value };
  }
  sendValidationFailure(res, [
    ...(params.ok ? [] : params.detail),
    ...(dryRun.ok ? [] : dryRun.detail),
    ...(mode.ok ? [] : mode.detail),
  ]);
  return undefined;
}

/** What the spend brake plans: extraction requests to send and chunks reused from L1/L2. */
interface ExtractionPlan {
  readonly plannedChunks: number;
  readonly reusedChunks: number;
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
 * @param plan - The planned extraction requests and reused chunk count.
 * @param dryRun - The request's flag, `undefined` when it did not say.
 * @param capRun - The resolved cap, or the reason none can be.
 * @returns True when a response was already sent and the caller must stop.
 */
function sendPlanOrRefusal(
  res: Response,
  plan: ExtractionPlan,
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
        planned_chunks: plan.plannedChunks,
        planned_chat_requests: plan.plannedChunks,
        cap: capRun.cap,
        would_refuse: wouldRefuse(plan.plannedChunks, capRun.cap),
        reused_chunks: plan.reusedChunks,
      }),
    );
    return true;
  }
  try {
    assertWithinExtractionRequestCap(plan.plannedChunks, capRun.cap);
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
  readonly chunks: CompileRead["chunks"];
  /** What the read stage resolved about the document and its Stack. */
  readonly input: CompileRead["input"];
  /** The validated request. */
  readonly params: IngestParams;
  /** How this deployment opens a short transaction. */
  readonly run: TransactionRunner;
  /** How the gate reads the Stack's lint findings, on the transaction the graph write uses. */
  readonly readFindings: FindingReader;
  /** The decision runtime, or `undefined` when classification is unconfigured. */
  readonly classification: ClassificationRuntime | undefined;
  /** The changed-mode ledger key, unchanged verdict and opt-in L2 cache settings. */
  readonly incremental: IncrementalCompileState;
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
  const { chunks, input, params, run, readFindings, classification, incremental, res } = stages;
  try {
    return await runDocumentCompile({
      read: { input, chunks },
      params,
      run,
      readFindings,
      ...(classification === undefined ? {} : { classification }),
      ...(incremental.chunkCache === undefined ? {} : { chunkCache: incremental.chunkCache }),
      ...(incremental.ledger === undefined || incremental.unchanged
        ? {}
        : { ledger: incremental.ledger }),
      unchanged: incremental.unchanged,
    });
  } catch (error) {
    // A block is a question for a human, never a fault: it answers the router's own `detail`
    // envelope, carrying the sentence the typed refusal already built.
    if (!(error instanceof IngestBlockedByVerdict)) throw error;
    sendApiError(res, apiError(VERDICT_REFUSED_STATUS, error.message));
    return undefined;
  }
}

/** Everything one validated request needs to run its read, budget and compile stages. */
interface CompileAttempt {
  readonly request: CompileRequest;
  readonly res: Response;
  readonly run: TransactionRunner;
  readonly readFindings: FindingReader;
  readonly classification: ClassificationRuntime | undefined;
}

/**
 * What one run is judged against by the spend brake: every chunk in `mode:"all"`, only the chunks
 * the read-only L2 preflight finds missing in `mode:"changed"` — always consulted, including for
 * a document the L1 ledger marks unchanged, because its L2 rows can be missing or corrupt.
 *
 * @param read - The stored chunks.
 * @param params - The validated request.
 * @param run - How this deployment opens a short read transaction.
 * @param chunkCache - The changed-mode cache settings, or `undefined` in `mode:"all"`.
 * @returns The planned extraction requests and reused chunk count.
 */
async function planExtraction(
  read: CompileRead,
  params: IngestParams,
  run: TransactionRunner,
  chunkCache: ChunkExtractionCacheSettings | undefined,
): Promise<ExtractionPlan> {
  if (chunkCache === undefined) {
    return { plannedChunks: read.chunks.length, reusedChunks: 0 };
  }
  const plan = await run((tx) =>
    preflightChunkExtractionsOnTransaction(tx, {
      stackId: params.stackId,
      chunks: read.chunks,
      versions: chunkCache.versions,
    }),
  );
  return { plannedChunks: plan.extractedChunks, reusedChunks: plan.reusedChunks };
}

/** Answers a committed compile: withheld refusal, unchanged skip, or the compiled payload. */
async function answerCompiled(
  attempt: CompileAttempt,
  read: CompileRead,
  compiled: CompiledChunks<CompileCoreDto>,
  unchanged: boolean,
): Promise<void> {
  const { request, res, run } = attempt;
  // The COMMIT above has landed, so no client can see pre-commit state after it. A grave judgement
  // is answered HERE and not inside the seam, because the seam's transaction has already committed:
  // this refusal withholds the run and leaves every row of it stored, which its body says out loud.
  const withheld = withheldCompileRefusal(request.params.stackId, compiled.contradictions);
  if (withheld !== undefined) {
    res.status(WITHHELD_STATUS).json(withheld);
    return;
  }
  if (unchanged && extractedChunksOf(compiled) === 0) {
    const unchangedBody = await run((tx) => unchangedCompileResponse(tx, read, request.params));
    res.status(200).json(unchangedBody);
    return;
  }
  res.status(200).json(compileResponse(compiled));
}

/** Runs the read, budget and compile stages of one validated request and writes its response. */
async function runCompileStages(attempt: CompileAttempt): Promise<void> {
  const { request, res, run } = attempt;
  const read = await run((tx) => loadCompileRead(tx, request.params, res, request.dryRun === true));
  if (read === undefined) return;
  const incremental = await incrementalCompileState(read, request.params, run, request.mode);
  const plan = await planExtraction(read, request.params, run, incremental.chunkCache);
  if (sendPlanOrRefusal(res, plan, request.dryRun, resolveExtractionRequestCap())) {
    return;
  }
  const compiled = await compiledOrRefused({
    chunks: read.chunks,
    input: read.input,
    params: request.params,
    run,
    readFindings: attempt.readFindings,
    classification: attempt.classification,
    incremental,
    res,
  });
  // A refusal already answered for itself and wrote nothing.
  if (compiled === undefined) return;
  await answerCompiled(attempt, read, compiled, incremental.unchanged);
}

/**
 * `POST /stacks/:stackId/documents/:doc_id/compile`.
 *
 * The stages run in the order documented at the top of this module, split across
 * transactions by the injected runner so that NO transaction is open while the
 * extraction model — or the classifier — is being called (S44). A real run takes the
 * document's compile lock BEFORE its read; a `dry_run` takes none and writes nothing.
 *
 * @param req - The request.
 * @param res - The response.
 * @param run - How this deployment opens a short transaction.
 * @param readFindings - How the gate reads the Stack's lint findings, on the transaction the graph
 *   write uses.
 * @param locks - The compile lock; a taken document key answers `409 busy` before reading.
 * @param classification - The decision runtime, or `undefined` when unconfigured.
 */
async function compileDocument(
  req: Request,
  res: Response,
  run: TransactionRunner,
  readFindings: FindingReader,
  locks: CompileLock,
  classification?: ClassificationRuntime,
): Promise<void> {
  const request = readCompileRequest(req, res);
  if (request === undefined) return;
  const held = request.dryRun === true
    ? undefined
    : await locks.tryAcquire([documentCompileLockKey(request.params.docId)]);
  if (request.dryRun !== true && held === undefined) {
    sendCompileBusy(res);
    return;
  }
  try {
    await runCompileStages({ request, res, run, readFindings, classification });
  } finally {
    await held?.release();
  }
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
  const locks = deps.compileLocks ?? defaultCompileLock;
  return (req: Request, res: Response, next: NextFunction) => {
    if (runner === undefined) {
      next(new IngestWiringError(COMPILE_MISSING_RUNNER_MESSAGE));
      return;
    }
    const runtime = (decisions ?? classificationRuntime)();
    void compileDocument(req, res, runner, readFindings, locks, runtime).catch((error: unknown) => {
      // A handler that already sent a response cannot be re-reported.
      if (!res.headersSent) next(error);
    });
  };
}
