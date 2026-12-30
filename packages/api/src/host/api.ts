/**
 * @file src/host/api.ts
 * @description The official mutation endpoints: `POST /api/ingest`,
 * `POST /api/compile`, the lint read `POST /api/lint`, the two job-recovery routes
 * `DELETE /api/ingest/jobs/:jobId` and `POST /api/ingest/jobs/:jobId/retry`, and the
 * pending-resolution surface —
 * `GET /api/ingest/resolutions`, `POST /api/ingest/resolutions/:token/justify` and
 * `POST /api/ingest/resolutions/:token/reject` — which is dispatched here and implemented in
 * `./api-resolutions.ts`.
 *
 * ## Why these are the official surface
 *
 * This compiler was merged with a knowledge-graph service, so `ingest` writes
 * across a markdown file and Postgres, which share no transaction manager. The
 * project lock and the dimension coordinator are the only things keeping the two
 * in sync, and the ONLY way a client can preserve that guarantee is to reach the
 * same service the CLI reaches. These endpoints are that path over HTTP; they hold
 * no logic of their own beyond mapping a service outcome onto a status code.
 *
 * ## Why they live beside the viewer rather than in the graph app
 *
 * The graph app carries fail-open authentication because the vendored AKS server
 * had none. These endpoints MUTATE the project, so they belong on the fail-closed
 * side. Mounting them in the graph app would have inherited the wrong trust
 * boundary — the split is per-mount for exactly this reason.
 *
 * ## "Beside" the viewer is NOT "inside" it
 *
 * This mount runs BEFORE the viewer (`src/host/server.ts`), so it does not inherit
 * the origin policy the viewer applies to the paths it dispatches. An earlier
 * revision of this comment claimed the check "already applies" here, and it did
 * not: a cross-origin `POST` with a non-JSON content type reached the mutation
 * unauthenticated. {@link passesOriginPolicy} now applies the same headers and the
 * same Host/Origin/Sec-Fetch-Site rules on this side, which is what makes the claim
 * true rather than merely intended.
 *
 * ## Synchronous by default, busy-answerable, optionally asynchronous
 *
 * A request without `async` runs the work to completion rather than queueing it. A
 * client that triggers a long compile is not a reason to block OTHER clients: the
 * lock makes contention visible instead of hiding it, and a second caller gets 409
 * straight away rather than waiting behind an invisible queue.
 *
 * `{"async": true}` is the opt-in escape from that wait: it answers 202 with a job
 * identity and runs the work detached, so a caller that cannot hold a connection
 * open still gets progress. The synchronous contract is untouched for every
 * existing client.
 *
 * ## And a job that will never move again can be cleared or re-run
 *
 * The reporter's second complaint was "no hay manera de eliminarlo o que reintente": a
 * tracked job that never settles stayed in the table forever, and the only surface that
 * mentioned it was a read. Both verbs live HERE because both MUTATE — `GET` on the same
 * prefix stays on the viewer, where its origin policy and security headers already run.
 *
 * Neither route invents a policy: `@repo/wiki/job-delete` owns which rows may be cleared,
 * and the retry gate asks that same question, so a job that may not be deleted may not be
 * re-run either. A retry never writes the row it was asked about — it starts a NEW job
 * through the accepted-ingest path, because marking the old row retried would erase what
 * actually happened and make the reporting complaint permanent.
 *
 * ## Every request names its own Stack
 *
 * Both routes settle the Stack the REQUEST names and refuse by name when it names none
 * while a database is configured. Neither reads the host's environment for it: that
 * inheritance is the ambient authority S3 deletes, and it made a compile of one tenant
 * indistinguishable from a compile of another.
 */

import type { IncomingMessage, ServerResponse } from "http";
import { writeJson, writeJsonError } from "@repo/wiki/viewer-respond";
import { namedStackRefusal, stackLookupFailedRefusal, unnamedStackRefusal, writeStackRefusal } from "@repo/wiki/viewer-respond";
import type { StackRefusal } from "@repo/wiki/viewer-respond";
import { INGEST_DIMENSIONS, ingestSource } from "@repo/wiki/ingest-service";
import { compileAndReport } from "@repo/wiki/compiler";
import { applySecurityHeaders, validateOriginHeaders } from "@repo/wiki/viewer-server";
import type { ViewerServerConfig } from "@repo/wiki/viewer-server";
import type { JobRegistry, RecoverableJobRegistry } from "@repo/wiki/job-registry";
import { runIngestJob } from "@repo/wiki/job-run";
import { deletabilityOf, deleteRecoverableJob } from "@repo/wiki/job-delete";
import type { DeleteRefusalReason } from "@repo/wiki/job-delete";
import { readIngestJob } from "@repo/wiki/job-store";
import { resolveIngestJobStuckAfterMs } from "@repo/wiki/job-status";
import type { JobStatusOptions } from "@repo/wiki/job-status";
import { resolveMirrorFlushTimeoutMs } from "@repo/wiki/job-durable-registry";
import type { IngestJobMirrorQueue } from "@repo/wiki/job-durable-registry";
import type { IngestJob, IngestJobAccepted, IngestOntologyContract } from "@repo/wiki/job-types";
import type { CompileResult, IngestResult } from "@repo/wiki/utils-types";
import { requireDimensionsPort, stackIdProblem } from "@repo/foundation";
import { buildIngestEnv } from "@repo/wiki/ingest-env";
import { createDimensionsDatabase, isDatabaseConfigured } from "@repo/wiki/dimensions-activation";
import { stackResolution } from "@repo/wiki/stack-store";
import { lint } from "../../../wiki/src/linter/index.js";
import type { createDimensionsPort } from "../dimensions/port.js";
import { compileReportOf } from "./compile-report.js";
import { handleResolutionRequest, isResolutionRequest, readJsonBody, respondToThrow } from "./api-resolutions.js";
import { handleRetractionRequest } from "./api-retraction.js";
import { claimCompileJobRoutes, type CompileJobRouteHostDeps } from "./compile-jobs/compile-job-routes.js";
import { DEFAULT_ONTOLOGY_CONTRACT, retryRequestOf, settleOntologyContract } from "./api-ontology-contract.js";
import { settleCompileMode } from "./api-compile-mode.js";

/**
 * The dimensions port this mount threads to the ingest service.
 *
 * Derived from the factory rather than named: `@repo/api` is the only package that
 * may implement the seam, and deriving keeps this file from restating wiki's
 * dimension type.
 */
export type IngestDimensionsPort = ReturnType<typeof createDimensionsPort>;

/** What the ingest endpoint accepts. */
export interface IngestRequest {
  readonly source: string;
  /** Set false to ingest without compiling; defaults to compiling. */
  readonly compile?: boolean;
  /**
   * Answer 202 with a job id immediately, and run the work in the background.
   *
   * Opt-in rather than the default: the synchronous contract is what the MCP
   * server, the SDK and every existing test already rely on, and silently turning
   * a 200 into a 202 would break all of them to serve one new client.
   */
  readonly async?: boolean;
  /**
   * Stack the ingest should write into, when it is not the bound one.
   *
   * On the request rather than the process because a single host now serves several
   * Stacks: without it, every ingest from this endpoint landed in whichever Stack the
   * process was started with, so a caller reading Stack A could only ever write to A's
   * sibling. Validated before it reaches the database -- see `stackIdProblem`.
   */
  readonly stackId?: string;
  /**
   * Retract an already-ingested source: see the removal branch of `handleIngest`.
   *
   * Typed `unknown` on purpose: the HANDLER validates it, one level down in
   * `./api-retraction.ts`, because a retraction REFUSES input it cannot apply rather than
   * rebuilding it the way `compile` and `async` rebuild a request. Only the boolean `true`
   * retracts; `undefined` and `false` select the ordinary ingest, any other value is a `400`.
   */
  readonly retract?: unknown;
  /**
   * The EFFECTIVE ontology contract this run's graph extraction obeys.
   *
   * Settled from the `ontology_contract` query parameter (`./api-ontology-contract.ts`) and
   * carried here so both the async and the sync path read one value. Optional because a caller
   * that constructs a request without one — the retry of a legacy row — takes the default, which
   * is today's persist-equivalent behaviour.
   */
  readonly ontologyContract?: IngestOntologyContract;
}

/**
 * Dependencies the mutation mount may be given.
 *
 * Both optional, and both absent means "behave exactly as before": no job
 * registry means the async route answers 503 and the synchronous one is
 * untouched, and no config means the origin check cannot be evaluated.
 */
export interface ApiDeps {
  /** Registry the async route creates jobs in. */
  readonly ingestJobs?: JobRegistry;
  /**
   * The configured dimensions every ingest on this mount writes through.
   *
   * REQUIRED whenever an ingest runs, and refused loudly when absent: both routes
   * call `requireDimensionsPort` before any work starts, so a mount wired without
   * one answers 500 with `MissingDimensionsPortError`'s message instead of ingesting
   * into an empty dimension set. `HostOptions.dimensionsPort` is what fills this in
   * for every host `startHost` builds, which is why the container cannot ship
   * dimension-less.
   */
  readonly dimensionsPort?: IngestDimensionsPort;
  /**
   * Bind config the origin policy compares against.
   *
   * Supplied by the host, which is the only layer that knows the address it
   * actually bound. Absent means the check is skipped rather than silently
   * guessed, because a wrong config would reject every legitimate request.
   */
  readonly viewerConfig?: ViewerServerConfig;
  /**
   * Mirror write queue the delete route drains before it touches a row.
   *
   * The host passes the SAME queue its registry mirrors through. This is not an optimisation:
   * `saveIngestJob` is an upsert, so a write still queued for a job commits after that job's
   * row is removed and re-inserts it. Absent means no ordering is enforced, which is only
   * honest for a mount whose jobs are written directly.
   */
  readonly jobMirrorQueue?: IngestJobMirrorQueue;
  readonly compileJobs?: CompileJobRouteHostDeps["compileJobs"];
  /**
   * Clock the recovery routes measure the stuck bound against.
   *
   * Injected so a case can pin the instant, exactly as the viewer's status route does: a
   * deletability decision is a comparison against a bound, and a case that reads the wall
   * clock is a case that changes its answer at midnight.
   */
  readonly now?: () => Date;
}

/**
 * Create a job and answer 202, then run it detached from the response.
 *
 * The work is started with `void` on purpose: the response must not wait for it,
 * which is the entire point of the async contract. `runIngestJob` resolves rather
 * than rejecting and records every failure on the job, so there is no unhandled
 * rejection to attach here.
 *
 * If no registry is mounted the request is refused BEFORE any work starts, so a
 * caller that asked to be tracked is never quietly processed untracked.
 *
 * @param root - Project root the job mutates.
 * @param source - Source identity to ingest.
 * @param compile - Whether to compile after ingesting.
 * @param res - Response to answer 202 on.
 * @param deps - Mount dependencies, carrying the registry when one is mounted.
 */
function acceptAsyncIngest(
  root: string,
  request: IngestRequest,
  res: ServerResponse,
  deps: ApiDeps,
): void {
  const { source, stackId } = request;
  const compile = request.compile !== false;
  const ontologyContract = request.ontologyContract ?? DEFAULT_ONTOLOGY_CONTRACT;
  const registry = deps.ingestJobs;
  if (registry === undefined) {
    writeJsonError(res, 503, "jobs_unavailable", "this host does not track ingest jobs");
    return;
  }
  // REFUSED BEFORE A JOB EXISTS. The check comes before `create` on purpose: a 202
  // for work that cannot resolve its dimensions would leave a tracked job that is
  // guaranteed to fail, which reads to a client like an accepted upload. Rejected
  // input therefore leaves the registry exactly as it was.
  let dimensionsPort: IngestDimensionsPort;
  try {
    dimensionsPort = requireDimensionsPort(deps.dimensionsPort, INGEST_DIMENSIONS);
  } catch (error) {
    respondToThrow(res, root, error);
    return;
  }
  // The Stack travels into the MIRROR, not only into the pipeline: the durable row is
  // what a client reads back by id, so a job named in B must be findable under B. The contract
  // rides the same call for the same reason: the run starts after this response is answered, so
  // the record is what carries it to the runner and to a client polling the snapshot.
  const job = registry.create(source, new Date(), stackId, ontologyContract);
  const accepted: IngestJobAccepted = {
    jobId: job.id,
    status: job.ingest.status,
    stage: "queued",
    ingest: job.ingest,
    compile: job.compile,
    ontologyContract,
  };
  writeJson(res, 202, accepted);
  // The Stack travels ON the job: the work starts after this response is answered, so
  // the request is gone by then, and the job is the only thing that can carry it. The
  // dimensions ride with it for the same reason.
  void runIngestJob({ root, registry, job, compile, stackId, dimensionsPort });
}

/**
 * `POST /api/ingest` -- ingest one source AND compile the wiki in one call.
 *
 * The endpoint used to stop after ingesting, leaving the caller to discover that
 * a second request to `/api/compile` was required before the source became a page
 * anything could query. Two commands for one intent is a trap: the source is on
 * disk, `ingest` reported success, and the wiki is still empty.
 *
 * Compilation is reported alongside ingestion rather than replacing it. A compile
 * that fails (no provider, lock contention) still leaves the source ingested, and
 * the caller needs to see BOTH outcomes to decide whether to retry -- collapsing
 * them into one status would hide which half succeeded.
 *
 * `{ "compile": false }` opts out for a caller that wants to batch several ingests
 * and compile once at the end.
 */
async function handleIngest(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
  deps: ApiDeps,
): Promise<void> {
  const request = await readIngestRequest(req, res);
  if (request === undefined) return;
  // FIRST, before the async branch: `retract` + `async` must be REFUSED (400), not accepted as a
  // job, because the compile IS the deletion and a job would answer before it exists. ABSENT and
  // `false` both take the ordinary ingest (`false` means the same thing there), while every OTHER
  // value reaches the removal branch, which refuses it by name rather than ingesting it back.
  if (request.retract !== undefined && request.retract !== false) {
    await handleRetractionRequest(root, request, res);
    return;
  }
  if (request.async === true) {
    acceptAsyncIngest(root, request, res, deps);
    return;
  }
  await runSyncIngest(root, request, res, deps);
}

/**
 * Read and validate the ingest body, answering the request itself on a bad one.
 *
 * Returns `undefined` when it already wrote a response, so the caller has one place
 * to branch on and no second error path to keep in step with this one.
 *
 * @param req - Incoming request.
 * @param res - Response to answer a validation failure on.
 * @returns The valid request, or `undefined` when a response was already sent.
 */
async function readIngestRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<IngestRequest | undefined> {
  const body = await readJsonBody(req);
  if (!body.ok) {
    writeJsonError(res, body.status, "invalid_request", body.message);
    return undefined;
  }
  const request = body.value as IngestRequest | undefined;
  const source = request?.source;
  if (typeof source !== "string" || source.trim() === "") {
    writeJsonError(res, 400, "invalid_request", "body must be {\"source\": \"<url-or-path>\"}");
    return undefined;
  }
  // BEFORE any Stack lookup, job or row: a value outside the enum is refused with KG's own
  // 422, so nothing can be accepted under a contract the caller did not ask for.
  const ontologyContract = settleOntologyContract(req, res);
  if (ontologyContract === undefined) return undefined;
  const named = namedStackOf(req, request, res);
  if (named === undefined) return undefined;
  const stackId = named.value;
  // The Stack is settled for EVERY request, not only for one that named an id. A well-formed
  // id naming no Stack is refused before any work starts (a 202 for work that cannot be
  // recorded was b202e249's bug), and a request that names NONE is refused by name too: the
  // alternative is `buildIngestEnv(undefined)`, which hands the pipelines `process.env` and
  // silently runs the work under whichever Stack the HOST was started with. That inheritance
  // is the ambient authority S3 forbids, and it is exactly why the refusal comes first.
  const refusal = await stackRefusalFor(stackId);
  if (refusal !== undefined) {
    writeStackRefusal(res, refusal);
    return undefined;
  }
  return { ...request, source, ontologyContract, ...(stackId === undefined ? {} : { stackId }) };
}

/**
 * The Stack a request names, shape-validated, with the 400 already written when it is malformed.
 *
 * One function because THREE routes settle the same request fact and must not each spell it
 * differently: a 400 for a malformed id, from one place, on every mutation the mount serves.
 *
 * @param req - Incoming request, for its query string.
 * @param body - Parsed ingest body, when the route carries one.
 * @param res - Response a malformed id is reported on.
 * @returns The id the request named (possibly `undefined`), or `undefined` when a 400 was sent.
 */
function namedStackOf(
  req: IncomingMessage,
  body: IngestRequest | undefined,
  res: ServerResponse,
): { value: string | undefined } | undefined {
  const stackId = resolveRequestStack(req, body);
  if (stackId === undefined) return { value: undefined };
  const problem = stackIdProblem(stackId);
  if (problem === undefined) return { value: stackId };
  writeJsonError(res, 400, "invalid_request", problem);
  return undefined;
}

/**
 * Settle, and VALIDATE, the Stack this request is about.
 *
 * Two questions, one answer, and the file-backed deployment is deliberately not asked either:
 * with no database configured there are no Stacks to look up, and refusing there would break a
 * supported deployment (S7). "Is a database configured" is asked through
 * {@link isDatabaseConfigured}, which is the ONE answer to that question — the Stack authority
 * reads the same predicate, so "is this run file-backed" has one derivation instead of a copy
 * here and another there.
 *
 * A FAILED lookup is still a refusal, because an unreachable database must not read as a valid
 * Stack, and it is a DIFFERENT refusal (503) from "you named nothing" (409) and "that id is
 * not there" (404) — three facts a client acts on differently.
 *
 * @param stackId - The Stack the request named, or `undefined` when it named none.
 * @returns The refusal to send, or `undefined` when this request may proceed.
 */
async function stackRefusalFor(stackId: string | undefined): Promise<StackRefusal | undefined> {
  if (!isDatabaseConfigured()) return undefined;
  if (stackId === undefined) return unnamedStackRefusal();
  const dimensionsDb = createDimensionsDatabase();
  try {
    return namedStackRefusal(stackId, await stackResolution(dimensionsDb.db, stackId));
  } catch (error) {
    return stackLookupFailedRefusal(stackId, error);
  } finally {
    await dimensionsDb.close();
  }
}

/**
 * The Stack an ingest request names, from the query string or the body.
 *
 * Query first because the routes that READ jobs take `?stackId=`. A client that writes
 * and reads with one shape would otherwise have to know that create alone wants it in
 * the body -- and silently writing to the host's Stack looks like success until the
 * read 404s with the row somewhere else.
 *
 * @param req - The incoming request, for its query string.
 * @param request - The parsed body, when it parsed.
 * @returns The id the request named, or `undefined` when it named none. `undefined` is
 *   never "use the host's binding": this host has no binding and no default to fall
 *   back to, so a request that named no Stack is refused by name at that caller.
 */
function resolveRequestStack(
  req: IncomingMessage,
  request: IngestRequest | undefined,
): string | undefined {
  const fromQuery = new URL(req.url ?? "/", "http://localhost").searchParams.get("stackId");
  return fromQuery ?? request?.stackId;
}

/**
 * Run the original synchronous ingest-and-compile and answer 200.
 *
 * Unchanged in behaviour: this is the contract the MCP server, the SDK and every
 * existing test rely on, and the async route is an addition beside it rather than a
 * replacement for it.
 *
 * @param root - Project root to mutate.
 * @param request - A validated ingest request.
 * @param res - Response to answer on.
 * @param deps - Mount dependencies, carrying the dimensions port.
 */
async function runSyncIngest(
  root: string,
  request: IngestRequest,
  res: ServerResponse,
  deps: ApiDeps,
): Promise<void> {
  try {
    // REQUIRED here, inside the try so the refusal answers the request instead of
    // rejecting it: a caller that built this mount without a port is a wiring
    // mistake, and the honest answer is 500 with the reason before any work starts.
    const dimensionsPort = requireDimensionsPort(deps.dimensionsPort, INGEST_DIMENSIONS);
    // The Stack is passed down as an ENVIRONMENT, not assigned into `process.env`.
    // One env for the whole request means ingest and compile cannot disagree about the
    // tenant, and two concurrent requests cannot see each other's Stack -- which the
    // previous assign-and-restore could not promise.
    const env = buildIngestEnv(request.stackId);
    const ingested: IngestResult = await ingestSource(
      root, request.source, undefined, env, {}, dimensionsPort,
      { ontologyContract: request.ontologyContract ?? DEFAULT_ONTOLOGY_CONTRACT },
    );
    const compiled: CompileResult | null =
      request.compile === false
        ? null
        : await compileAndReport(root, { env });
    if (compiled === null) {
      writeJson(res, 200, { ...ingested, compiled: null });
      return;
    }
    // `busy` means the compile never started (another holds the lock). The source
    // IS ingested, so this is a retryable compile outcome, not a failed request.
    writeJson(res, 200, { ...ingested, compiled, compileBusy: compiled.busy === true });
  } catch (error) {
    respondToThrow(res, root, error);
  }
}

/**
 * Apply the viewer's security headers and origin policy to a mutation request.
 *
 * This mount runs BEFORE the viewer, so it never inherited the checks the viewer
 * performs — which contradicts the assumption its own header used to state. Applying
 * them here is what makes the claim true on the paths this module actually serves.
 *
 * When no config was supplied there is nothing to compare a Host against, so the
 * headers are still stamped and the comparison is skipped. Refusing every request
 * would break callers whose host never passes a config, and guessing a config would
 * reject legitimate ones.
 *
 * @param req - Incoming request.
 * @param res - Response the rejection would be written to.
 * @param deps - Mount dependencies, carrying the config when the host supplied one.
 * @returns False when the request was rejected and a response was already written.
 */
export function passesOriginPolicy(req: IncomingMessage, res: ServerResponse, deps: ApiDeps): boolean {
  applySecurityHeaders(res);
  if (deps.viewerConfig === undefined) return true;
  if (validateOriginHeaders(req, deps.viewerConfig)) return true;
  writeJsonError(res, 403, "forbidden", "rejected by origin policy");
  return false;
}

/**
 * `POST /api/compile` — compile sources/ into the wiki.
 *
 * ## The Stack is settled HERE, for the same reason `/api/ingest` settles it
 *
 * A compile reads and writes ONE Stack's pages, so a request that names none must be refused
 * by name instead of compiling under whichever Stack the process was started with (S3 of
 * `odd/tasks/stack-authority-per-request.md`). This route used to call `compileAndReport(root)`
 * with no options at all, which meant the run resolved its own Stack from the HOST's
 * environment -- and a host that named none answered 500 out of the resolver instead of naming
 * what the request was missing.
 *
 * The refusal comes BEFORE the compile, and {@link stackRefusalFor} is the same settlement the
 * ingest route uses, so one request fact has one spelling across the mount. That ordering is
 * the promise: a refused compile takes no lock, passes no journal gate, reads no page and
 * writes no artifact -- the project is untouched, not partly compiled.
 *
 * @param root - Project root to compile.
 * @param req - Incoming request, for the Stack it names.
 * @param res - Response to answer on.
 */
async function handleCompile(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  // Query string only: a compile carries no body to put a Stack or a mode in, and
  // `POST /api/ingest` accepts `?stackId=` for exactly this reason -- a client that writes
  // and reads with one shape must not have to learn a second one here. The mode settles
  // BEFORE the Stack so an invalid value answers 400 even when the request also names none.
  const settled = settleCompileMode(req, res);
  if (settled === undefined) return;
  const named = await queryStackOf(req, res);
  if (named === undefined) return;
  const stackId = named.value;
  try {
    // The Stack travels down as the RUN's environment, never into `process.env`: one env for
    // the whole compile is what lets a per-request host compile two Stacks at once. With no
    // database configured the request named nothing, there is no Stack to publish, and the run
    // keeps `process.env` exactly as it always did (S7). An absent mode stays absent so the
    // options object keeps its pre-mode shape and the compiler resolves its own default.
    const options = {
      ...(stackId === undefined ? {} : { env: buildIngestEnv(stackId) }),
      ...settled,
    };
    const result: CompileResult = await compileAndReport(root, options);
    // `busy` means the service returned without doing the work; the request never
    // started rather than failing, so it is a conflict a client can retry.
    if (result.busy === true) {
      writeJsonError(res, 409, "busy", "another compile is in progress");
      return;
    }
    // ADDITIVE, on the precedent `runSyncIngest` set for `compiled`/`compileBusy`: every
    // existing key keeps its name and its meaning, and the report is one more key a
    // consumer may ignore. The busy path above is untouched -- a report of a run that never
    // started would be a second answer to a question the 409 already answers.
    writeJson(res, 200, { ...result, dimensions: compileReportOf(result) });
  } catch (error) {
    respondToThrow(res, root, error);
  }
}

/**
 * The Stack a body-less, query-only route names, settled the one way this mount settles it.
 *
 * Two routes ask the same question: `POST /api/compile` and `POST /api/lint` take no body, so the
 * Stack can only arrive as `?stackId=`, and both must answer a malformed id with the same 400 and
 * a Stack this deployment cannot serve with the same refusal. Spelling that prologue twice is two
 * places for one request fact to drift, which is why `namedStackOf` exists for the routes that
 * carry a body next door.
 *
 * @param req - Incoming request, for its query string.
 * @param res - Response a 400 or a refusal is written to.
 * @returns The id the request named (possibly none), or `undefined` when a response was sent.
 */
async function queryStackOf(req: IncomingMessage, res: ServerResponse): Promise<{ readonly value?: string } | undefined> {
  const named = namedStackOf(req, undefined, res);
  if (named === undefined) return undefined;
  const refusal = await stackRefusalFor(named.value);
  if (refusal === undefined) return named;
  writeStackRefusal(res, refusal);
  return undefined;
}

/**
 * Claim `POST /api/lint` and answer it, or report that the request is not ours.
 *
 * ## Why this route exists at all
 *
 * `odd/tasks/flow-surface-parity.md` S0 is the human's requirement verbatim: the whole flow must be
 * reachable "vía api y también vía mcp", "el linter también vía api" included. Ingest and compile
 * had a route and a tool; the lint had only the tool, so the one step a caller runs after a compile
 * was the one step HTTP could not reach.
 *
 * ## Why it composes nothing
 *
 * `lint(root, env)` is the entry point the `lint_wiki` tool calls, so this route CALLS it and
 * answers what it answers: `errors`, `warnings`, `info`, `results` and the eight-axis `health`
 * report, unwrapped, with no second envelope and no second opinion about which rules judged this
 * wiki. The env is the same per-request env the tool builds — {@link buildIngestEnv} on the Stack
 * this request named — because a run against the wrong Stack's sources reports findings about a
 * corpus the caller never asked about. It reads no body and writes nothing: the lint is report-only
 * and `.llmwiki/last-lint.json` is written by the CLI command through `writeLintCache` and by
 * nothing else, which `api-lint.test.ts` pins against the project root instead of promising here.
 *
 * ## Why it is a claim function rather than four lines inline
 *
 * `handleApiRequest` is the one function in this file sitting at the complexity gate, so a claim
 * that keeps its own guards together ADDS one decision to the dispatcher instead of four. The
 * claim is also why `/api/lint` is a POST: the wiki dimension's parity declaration
 * (`packages/wiki/src/mcp/flow-surface.ts`) already states this operation as that verb and path.
 *
 * @param root - Project root to lint.
 * @param req - Incoming request.
 * @param res - Response to answer on.
 * @param pathname - Request path, already parsed.
 * @param deps - Mount dependencies, for the origin policy.
 * @returns True when this module owned the request.
 */
async function claimLintRoute(root: string, req: IncomingMessage, res: ServerResponse, pathname: string, deps: ApiDeps): Promise<boolean> {
  if (req.method !== "POST" || pathname !== "/api/lint") return false;
  if (!passesOriginPolicy(req, res, deps)) return true;
  const named = await queryStackOf(req, res);
  if (named === undefined) return true;
  try {
    writeJson(res, 200, await lint(root, buildIngestEnv(named.value)));
  } catch (error) {
    respondToThrow(res, root, error);
  }
  return true;
}

/**
 * Prefix under which this mount addresses ONE job.
 *
 * `GET` on it is a read and belongs to the viewer's route table; removing and re-running are
 * mutations and belong beside the mount that already checks the origin policy per request.
 */
const JOB_PATH_PREFIX = "/api/ingest/jobs/";

/** Suffix the retry route appends to a job id. */
const RETRY_PATH_SUFFIX = "/retry";

/** Status and error code each delete refusal answers with. */
const DELETE_REFUSAL_HTTP: Record<DeleteRefusalReason, { status: number; code: string }> = {
  "unknown-job": { status: 404, code: "job_not_found" },
  "still-live": { status: 409, code: "job_still_working" },
  changed: { status: 409, code: "job_changed" },
};

/**
 * The job id a recovery path addresses, or `undefined` when the path is not ours.
 *
 * @param pathname - Request path, already parsed.
 * @param suffix - Sub-path the route requires after the id; `""` for the job itself.
 * @returns The id, or `undefined` for a path this mount does not serve.
 */
function jobIdFromPath(pathname: string, suffix: string = ""): string | undefined {
  if (!pathname.startsWith(JOB_PATH_PREFIX) || !pathname.endsWith(suffix)) return undefined;
  const raw = pathname.slice(JOB_PATH_PREFIX.length, pathname.length - suffix.length);
  // A job id is `ing_<ULID>`: no separator and nothing to decode. Anything else — a nested
  // path, an empty id, a percent-escape — is another mount's request, not a job this serves.
  if (raw === "" || raw.includes("/") || raw.includes("%")) return undefined;
  return raw;
}

/** The database and Stack a recovery request works against. */
interface RecoveryTarget {
  /** Opened for this request; the handler closes it. */
  readonly dimensionsDb: ReturnType<typeof createDimensionsDatabase>;
  /** The Stack the request named, already confirmed to exist and be active. */
  readonly stackId: string;
}

/** What a host with no database answers: there is no stored job to recover. */
const NO_STORE_MESSAGE =
  "this host tracks ingest jobs in memory only, so there is no stored job to recover";

/**
 * Settle what a recovery request needs, answering the refusal itself.
 *
 * The order is this mount's existing order — shape (400), then the shared tri-state Stack
 * lookup (404/409/503) — behind one addition: a host with NO database keeps its jobs in
 * process memory only, so there is no durable row to remove or re-run and recovery answers
 * 503 rather than inventing a file-mode policy of its own.
 *
 * @param req - Incoming request, for the Stack it names.
 * @param res - Response a refusal is written to.
 * @returns The target, or `undefined` when a response was already sent.
 */
async function recoveryTarget(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<RecoveryTarget | undefined> {
  if (!isDatabaseConfigured()) {
    writeJsonError(res, 503, "jobs_unavailable", NO_STORE_MESSAGE);
    return undefined;
  }
  const named = namedStackOf(req, undefined, res);
  if (named === undefined) return undefined;
  const stackId = named.value;
  const refusal = await stackRefusalFor(stackId);
  if (refusal !== undefined) {
    writeStackRefusal(res, refusal);
    return undefined;
  }
  // With a database configured `stackRefusalFor` refuses an unnamed Stack, so this branch
  // cannot answer anything else; it keeps the narrowing explicit instead of asserted away.
  if (stackId === undefined) {
    writeStackRefusal(res, unnamedStackRefusal());
    return undefined;
  }
  return { dimensionsDb: createDimensionsDatabase(), stackId };
}

/**
 * The clock and the stuck bound a recovery decision is taken against.
 *
 * @param deps - Mount dependencies, carrying an injected clock when a case pinned one.
 * @returns The options the delete policy reads.
 */
function recoveryStatusOptions(deps: ApiDeps): JobStatusOptions {
  return { now: (deps.now ?? (() => new Date()))(), stuckAfterMs: resolveIngestJobStuckAfterMs() };
}

/**
 * The live-drop capability of the mounted registry, when it offers one.
 *
 * Checked rather than assumed because the capability is separate from `JobRegistry` on purpose
 * (see `registry.ts`): a host may build its registry as a delegating object, and a delete must
 * know the answer BEFORE it removes the durable row — otherwise it leaves the live entry behind
 * and the status route keeps answering for a job that no longer exists.
 *
 * @param registry - The mounted registry, when one is mounted.
 * @returns The capability, or `undefined` when this registry cannot drop a job.
 */
function liveDropOf(registry: JobRegistry | undefined): RecoverableJobRegistry | undefined {
  if (registry === undefined) return undefined;
  if (typeof (registry as { delete?: unknown }).delete !== "function") return undefined;
  return registry as RecoverableJobRegistry;
}

/**
 * Wait for the mirror writes queued for ONE job, bounded, before its row is touched.
 *
 * The bound is the shutdown-flush bound (`resolveMirrorFlushTimeoutMs`), which is this
 * codebase's one answer to "how long may a caller wait for the mirror". A second number here
 * would answer the same question twice and have to be documented in step with the first.
 *
 * @param queue - The mirror queue, when the mount was given one.
 * @param jobId - The job whose queued writes must land first.
 * @returns True when everything queued for that job had landed.
 */
function drainJobMirror(queue: IngestJobMirrorQueue | undefined, jobId: string): Promise<boolean> {
  if (queue === undefined) return Promise.resolve(true);
  return queue.drainJob(jobId, resolveMirrorFlushTimeoutMs());
}

/**
 * What a caller is told when a retry was refused because the job may be running.
 *
 * @param job - The stored snapshot, named so the caller can look it up.
 * @returns The refusal message.
 */
function retryRefusalMessage(job: IngestJob): string {
  return (
    `Ingest job '${job.id}' is still working (ingest '${job.ingest.status}', ` +
    `compile '${job.compile.status}'), so it was not retried. A job that has made no ` +
    "progress for longer than the stuck bound can be retried."
  );
}

/**
 * `DELETE /api/ingest/jobs/:jobId` — clear one job row.
 *
 * The policy is NOT reimplemented here: `deleteRecoverableJob` decides what may be removed and
 * deletes at the version it decided on, so a job that resumed in between is left alone. This
 * handler adds transport and one thing the policy cannot see — the mirror write queue, whose
 * pending write for THIS job would otherwise re-insert the row after it was removed.
 *
 * @param root - Project root, for the mount's error envelope.
 * @param jobId - The job the request addresses.
 * @param req - Incoming request, for the Stack it names.
 * @param res - Response to write.
 * @param deps - Mount dependencies.
 */
async function handleJobDelete(
  root: string,
  jobId: string,
  req: IncomingMessage,
  res: ServerResponse,
  deps: ApiDeps,
): Promise<void> {
  const target = await recoveryTarget(req, res);
  if (target === undefined) return;
  try {
    const live = liveDropOf(deps.ingestJobs);
    // Refused BEFORE any write: a registry that cannot drop the live entry would have the row
    // removed and the status route still serving the job, which is a worse state than refusing.
    if (deps.ingestJobs !== undefined && live === undefined) {
      throw new Error("this host's job registry cannot drop a live job, so it was not deleted");
    }
    if (!(await drainJobMirror(deps.jobMirrorQueue, jobId))) {
      const message = `a write for ingest job '${jobId}' is still landing, so it was not deleted. Retry the delete.`;
      writeJsonError(res, 409, "mirror_pending", message);
      return;
    }
    const outcome = await deleteRecoverableJob(target.dimensionsDb.db, target.stackId, jobId, {
      ...recoveryStatusOptions(deps),
      ...(live === undefined ? {} : { registry: live }),
    });
    if (outcome.deleted) {
      writeJson(res, 200, { deleted: true, jobId });
      return;
    }
    const http = DELETE_REFUSAL_HTTP[outcome.reason];
    writeJsonError(res, http.status, http.code, outcome.message);
  } catch (error) {
    respondToThrow(res, root, error);
  } finally {
    await target.dimensionsDb.close();
  }
}

/**
 * `POST /api/ingest/jobs/:jobId/retry` — run the same source again, as a NEW job.
 *
 * The row this request names is READ and never written: no status is rewritten and no counter
 * is bumped, because a retry that marked the old row retried would erase what happened. The
 * work goes through {@link acceptAsyncIngest}, so a retry answers exactly what starting an
 * ingest answers — 202 with the new job id — and inherits that path's refusals.
 *
 * @param root - Project root the new job mutates.
 * @param jobId - The job the request addresses.
 * @param req - Incoming request, for the Stack it names.
 * @param res - Response to write.
 * @param deps - Mount dependencies.
 */
async function handleJobRetry(
  root: string,
  jobId: string,
  req: IncomingMessage,
  res: ServerResponse,
  deps: ApiDeps,
): Promise<void> {
  const target = await recoveryTarget(req, res);
  if (target === undefined) return;
  try {
    const job = await readIngestJob(target.dimensionsDb.db, target.stackId, jobId);
    if (job === undefined) {
      writeJsonError(res, 404, "job_not_found", `No ingest job '${jobId}' for this Stack.`);
      return;
    }
    // The SAME policy the delete asks: a row may be re-run exactly when it may be cleared. A
    // job inside the bound may be running right now, and a second ingest of it is how the
    // reported hang was produced in the first place.
    if (deletabilityOf(job, recoveryStatusOptions(deps)) === "working") {
      writeJsonError(res, 409, "job_still_working", retryRefusalMessage(job));
      return;
    }
    // The stored snapshot's own contract travels with the retry; see `retryRequestOf`.
    acceptAsyncIngest(root, retryRequestOf(job, target.stackId), res, deps);
  } catch (error) {
    respondToThrow(res, root, error);
  } finally {
    await target.dimensionsDb.close();
  }
}

/**
 * Route a job-recovery request, or report that this method and path are not ours.
 *
 * `DELETE` addresses the job itself and `POST` its `/retry` sub-path. A `GET` on the same
 * prefix stays the viewer's read, which is why nothing here claims any other method.
 *
 * @param root - Project root the mutations apply to.
 * @param req - Incoming request.
 * @param res - Response to write when handled.
 * @param pathname - Request path, already parsed.
 * @param deps - Mount dependencies.
 * @returns True when this module owned the request.
 */
async function handleRecoveryRoute(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  deps: ApiDeps,
): Promise<boolean> {
  const jobId = req.method === "DELETE" ? jobIdFromPath(pathname) : req.method === "POST" ? jobIdFromPath(pathname, RETRY_PATH_SUFFIX) : undefined;
  if (jobId === undefined) return false;
  if (!passesOriginPolicy(req, res, deps)) return true;
  if (req.method === "DELETE") await handleJobDelete(root, jobId, req, res, deps);
  else await handleJobRetry(root, jobId, req, res, deps);
  return true;
}

/**
 * Route an API request, or report that this path is not ours.
 *
 * Returning `false` lets the caller fall through to the viewer, so the two mounts
 * stay independent instead of one having to know the other's route table.
 *
 * @param root - Project root the mutations apply to.
 * @param req - Incoming request.
 * @param res - Response to write when handled.
 * @returns True when this module owned the request.
 */
export async function handleApiRequest(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
  deps: ApiDeps = {},
): Promise<boolean> {
  const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
  if (req.method === "POST" && pathname === "/api/ingest") {
    if (!passesOriginPolicy(req, res, deps)) return true;
    await handleIngest(root, req, res, deps);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/compile") {
    if (!passesOriginPolicy(req, res, deps)) return true;
    await handleCompile(root, req, res);
    return true;
  }
  // The lint belongs on this mount for the same reason compile does: it reads ONE Stack's corpus,
  // and the mutation mount is where a request's Stack is settled. It writes nothing, and it is
  // claimed before the resolution surface so the dispatcher stays one ordered list of paths.
  if (await claimLintRoute(root, req, res, pathname, deps)) return true;
  if (await claimCompileJobRoutes(root, req, res, pathname, deps, passesOriginPolicy, queryStackOf)) return true;
  // @cite-anchor: resolution-dispatch
  // The pending-resolution surface is its own module: it is claimed here so this file stays the
  // single dispatch point for the mount, and the origin policy runs before any of its routes.
  if (isResolutionRequest(req, pathname)) {
    if (!passesOriginPolicy(req, res, deps)) return true;
    await handleResolutionRequest(root, req, res, pathname);
    return true;
  }
  return handleRecoveryRoute(root, req, res, pathname, deps);
}
