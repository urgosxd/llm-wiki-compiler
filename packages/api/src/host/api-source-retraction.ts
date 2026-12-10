/**
 * @file packages/api/src/host/api-source-retraction.ts
 * @description T4 of `odd/tasks/e7-source-retraction.md` (S1, S2, S3, S6): `DELETE
 * /stacks/:stackId/sources/:identity`, served by the wiki compiler's own mount.
 *
 * ## Why this path is claimed AHEAD of the graph hand-off
 *
 * `/stacks` is a graph prefix (`server.ts`'s `GRAPH_PATH_PREFIXES`), and the compiler listener hands
 * every `/stacks*` request to the KG Express app before the mutation mount sees it. This endpoint is
 * a compiler-surface mutation — it removes a source from both dimensions and enqueues the
 * reconciliation compile — so the listener claims it before that hand-off, by METHOD and PATH SHAPE
 * only. Every other `/stacks` request, and every other method on this same path, still reaches the
 * graph app untouched.
 *
 * ## What "remove the sources entry" means here
 *
 * The source identity IS `stack_documents.storage_path` on the compiler path, and the removal is the
 * repository's one forget routine, `forgetDocumentRows`: it deletes the graph rows the source alone
 * supported and then the document rows, whose chunk and support rows cascade away with them. This
 * module re-implements none of that. The graph side is a DELETION; the wiki side is a MARK — this
 * module retracts that dimension's own row on the SAME transaction, which is what stops the source
 * being listed while keeping "retracted" distinguishable from "never ingested".
 *
 * ## The segment takes TWO forms, and the value alone decides which
 *
 * A `storage_path` addresses every row that shares it; a `stack_documents.id` addresses exactly one.
 * Both are accepted, and `resolveSource` states the precedence and why it is decided by the value's
 * own shape rather than by trying one query and then the other. The id form exists because
 * `storage_path` is not unique: it is what makes the remedy the `409` recommends a real operation.
 *
 * ## TWO answers before the deletion, and neither of them deletes
 *
 * `storage_path` carries no unique constraint (only `unique_hash_per_stack` does), so one identity
 * can name several documents. A request that named two rows BY PATH is refused by name
 * (`ambiguous_source`) rather than served by picking one: a delete that guesses is a delete nobody
 * can predict. A document id never has that problem — it is the row's own primary key — so the id
 * form can never answer `409`, by construction rather than by a check. And a Stack with a job in
 * flight is refused `busy` before anything is written, because the compile this endpoint enqueues
 * could not run beside it.
 *
 * ## The chunk-reuse ledger: one case where the removal is LOUD instead of clean
 *
 * `wiki.kg_extracted_chunks` is keyed by `(stack_id, source, content_hash)` and holds no document
 * row id, so deleting one of SEVERAL rows that share a `storage_path` cannot narrow the ledger to
 * that row. In that one case the ledger is not touched at all, and the `202` body says so in an
 * additive `notCleaned` member; every other case — the locator form and a sole-row id form —
 * removes the path's ledger rows exactly as before. The guard's own comment states the schema gap
 * with its `path:line` evidence.
 *
 * ## Atomicity: one transaction, and the job store JOINS it
 *
 * The deletion and the job row commit together or not at all. `saveIngestJob` is handed the
 * transaction handle rather than the pool, and its own `withTenant` call then opens a drizzle
 * SAVEPOINT inside this transaction (`node-postgres/session.js`, `NodePgTransaction.transaction`),
 * so the row still commits or rolls back WITH the deletion. A host that answered 202 on the deletion
 * alone would be promising a reconcile it could lose.
 *
 * ## Why the job is created through the registry, and why `runIngestJob` is NOT the runner
 *
 * The registry mints `ing_<ULID>` and mirrors every transition into `wiki.ingest_job`
 * (`durable-registry.ts`), exactly as `acceptAsyncIngest` uses it. What this endpoint cannot do is
 * call `runIngestJob`: that runner always INGESTS the job's source first, and reaches its compile
 * half only after a successful ingest (`run.ts`), so running it here would re-ingest the source the
 * request just deleted. The reconciliation IS the compile half, so `runReconciliationCompile` below
 * drives the registry's own compile reporters around `compileAndReport` — the same call
 * `runCompileHalf` makes — and the job's ingest half is settled as `unchanged`, the vocabulary's own
 * word for a run that wrote nothing, with a message saying why.
 */
import type { IncomingMessage, ServerResponse } from "http";
import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";
import { compileAndReport } from "@repo/wiki/compiler";
import { createDimensionsDatabase, isDatabaseConfigured } from "@repo/wiki/dimensions-activation";
import { buildIngestEnv } from "@repo/wiki/ingest-env";
import type { JobRegistry } from "@repo/wiki/job-registry";
import { saveIngestJob } from "@repo/wiki/job-store";
import type { IngestJob } from "@repo/wiki/job-types";
import type { CompileResult } from "@repo/wiki/utils-types";
import { writeJson, writeJsonError } from "@repo/wiki/viewer-respond";
import { forgetExtractedChunkLedger } from "../../../llmwiki-kg/ts/src/core/chunk-ledger-invalidation.js";
import {
  forgetDocumentRow as closeDocumentForget,
  forgetDocumentRows,
} from "../../../llmwiki-kg/ts/src/core/document-consolidation.js";
import {
  markSourceRetracted,
  sourceRetractionState,
} from "../../../wiki/src/dimensions/wiki/source-documents-store.js";
import { compileOnlyObserver } from "../../../wiki/src/services/ingest/jobs/compile-observer.js";
import { bindStack } from "../../../wiki/src/utils/embeddings-tenant.js";
import { passesOriginPolicy } from "./api.js";
import type { ApiDeps } from "./api.js";
import { respondToThrow } from "./api-resolutions.js";
import { admitApiKey } from "./mcp-http.js";

/** The path S1 fixes: one Stack segment, the literal `sources`, then the identity as the remainder. */
const RETRACTION_PATH = /^\/stacks\/([^/]+)\/sources\/(.+)$/;

/** The refusal for a path whose identity does not survive percent-decoding. */
const UNREADABLE_IDENTITY =
  "`identity` is not a valid percent-encoded path segment, so it names no source.";

/**
 * The canonical UUID TEXT form, case-insensitive.
 *
 * The shape `stack_documents.id` arrives in over the wire, and the only thing that decides a segment
 * is an ID rather than a path: it is a test on the VALUE's shape, not a probe of the database. The
 * Postgres uuid parser is what accepts the uppercase spelling, so this test only has to agree with
 * it about which strings are ids at all.
 */
const DOCUMENT_ID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The file-authority refusal: a deletion is recorded against rows, and this host has none. */
const REQUIRES_STACK =
  "a source is deleted per Stack, and this host has no database, so there is no row to delete.";

/** What a job's ingest half says when only its compile half does work. */
const NO_INGEST =
  "no ingest ran: this job exists for the source a DELETE removed, so only the compile half does work.";

/** The table a row-scoped removal left alone, named in the `202` body's `notCleaned` member. */
const LEDGER_TABLE = "wiki.kg_extracted_chunks";

/** Why that table could not be narrowed to one row, in the words the `202` body carries. */
const LEDGER_NOT_KEYED_BY_ROW =
  "the chunk ledger is keyed by (stack_id, source, content_hash) and carries no document row id, " +
  "so the marks of one row cannot be separated from the surviving row's; they are left in place";

/** The compile-half message for a run another mutation's lock kept from starting. */
const BUSY_COMPILE = "Another compile holds the lock; retry.";

/**
 * The terminal message for a run that removed NO page.
 *
 * This is the incident's branch (S1, S3): the retraction left the deleted bucket empty, so the run
 * reached `finalizeNothingToCompile` having removed nothing, and the old message still said
 * `Reconciled the wiki after the source was deleted.` — the word describing work that never
 * happened. The sentence cannot contain `Reconciled`, because nothing was.
 *
 * It says `remove` because that is what this path does now: the pages a retraction orphans are
 * DELETED, not flagged. `Nothing to remove` claims no page was removed, which is exactly the fact
 * this branch reports — the vocabulary moved with the action, the claim did not grow.
 */
const NOTHING_RECONCILED =
  "Nothing to remove: no page lost its last source, so the wiki already matched the removal.";

/** The concrete handle `forgetDocumentRows` names, derived so no driver type is imported here. */
type ForgetHandle = Parameters<typeof forgetDocumentRows>[0];

/** A Stack and the source identity the path named, already decoded. */
interface RetractionTarget {
  /** Stack the request addresses, REQUIRED in the path and never defaulted. */
  readonly stackId: string;
  /**
   * The path segment verbatim: either a source identity (this Stack's `storage_path`) or a
   * `stack_documents.id`. Which one it is is decided by {@link resolveSource}, from the value alone.
   */
  readonly identity: string;
}

/** What the segment resolved to: one source, and how many document rows it holds here. */
interface ResolvedSource {
  /** `storage_path` of the resolved row, which is the source identity every statement below uses. */
  readonly storagePath: string;
  /** The row the ID form named; `undefined` when the locator form named the source. */
  readonly documentId: string | undefined;
  /** How many document rows this Stack holds under {@link storagePath}. */
  readonly rowsForPath: number;
}

/** The resolution's three answers: one source, several rows under one path, or nothing at all. */
type SourceResolution =
  | { readonly kind: "absent" }
  | { readonly kind: "ambiguous"; readonly documents: number }
  | { readonly kind: "resolved"; readonly source: ResolvedSource };

/** Everything one request needs, gathered once so the pieces below take one parameter. */
interface RemovalRequest {
  /** Project root the reconciliation compile runs over. */
  readonly root: string;
  /** Registry the job is minted in, and the one its transitions mirror through. */
  readonly registry: JobRegistry;
  /** The Stack and the identity. */
  readonly target: RetractionTarget;
  /** Handle the deletion, the job row and the busy read share. */
  readonly db: DatabaseHandle;
  /** Response to answer on. */
  readonly res: ServerResponse;
}

/** What the transaction decided, before anything is answered. */
type RemovalOutcome =
  | { readonly kind: "absent" }
  | { readonly kind: "ambiguous"; readonly documents: number }
  | { readonly kind: "busy" }
  | {
      readonly kind: "deleted";
      readonly job: IngestJob;
      /**
       * The ledger rows this removal deliberately left in place, or `undefined` when it cleaned
       * them. `undefined` is what keeps a cleaned `202` body exactly `{deleted, jobId}`.
       */
      readonly notCleaned: UncleanedLedger | undefined;
    };

/** The chunk-reuse rows a row-scoped removal could not separate from a sibling's, and why. */
interface UncleanedLedger {
  /** The shared `storage_path`, which is the ledger's own `source` column value. */
  readonly source: string;
  /** How many ledger rows stay, counted with the key the delete would have used. */
  readonly rows: number;
}

/** A removal that minted a job, plus the run that settles it. */
interface ReconciliationRun extends RemovalRequest {
  /** The job the 202 named, which the run reports its progress through. */
  readonly job: IngestJob;
}

/** The pathname of a request URL, parsed the way the dispatcher parses it. */
function pathnameOf(url: string | undefined): string {
  return new URL(url ?? "/", "http://localhost").pathname;
}

/** True when this module serves the request: the exact method and the exact path shape. */
function isSourceRetractionRequest(req: IncomingMessage): boolean {
  if (req.method !== "DELETE") return false;
  return RETRACTION_PATH.test(pathnameOf(req.url));
}

/**
 * Claim the request for this module, or report that it is not ours.
 *
 * The listener asks this BEFORE its graph hand-off, and `/stacks` is a graph prefix: a claim that
 * returned true for any other method or shape would take the KG sub-app's traffic with it. It
 * answers synchronously so the dispatcher stays one ordered list of branches, and it owns the
 * failure path so the listener needs no second copy of it.
 *
 * @param root - Project root the reconciliation compile runs over.
 * @param req - The incoming request.
 * @param res - Response to answer on.
 * @param deps - Mount dependencies, for the registry and the origin policy.
 * @returns True when this module owns the request.
 */
export function claimSourceRetractionRoute(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
  deps: ApiDeps,
): boolean {
  if (!isSourceRetractionRequest(req)) return false;
  const registry = deps.ingestJobs;
  // No job store: the request is NOT claimed, so the graph app answers it exactly as it did at base.
  // A refusal here would be a second response vocabulary for a mount shape `startHost` never builds
  // (its registry is always present when a project root is), and an untested branch beside a tested
  // one is how two stories about the same route appear.
  if (registry === undefined) return false;
  void handleSourceRetractionRequest(root, req, res, deps, registry).catch((error) =>
    writeJsonError(res, 500, "internal_error", messageOf(error)),
  );
  return true;
}

/**
 * The request's target, or `undefined` when the path names none.
 *
 * The identity is the REMAINDER after `/sources/`, percent-decoded: an identity is a path or a URL,
 * so it routinely carries slashes and a client sends it as one encoded segment.
 */
function targetOf(url: string | undefined): RetractionTarget | undefined {
  const match = RETRACTION_PATH.exec(pathnameOf(url));
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return { stackId: decodeURIComponent(match[1]), identity: decodeURIComponent(match[2]) };
}

/** The target, or `undefined` when the path names none OR its escapes are malformed. */
function readableTargetOf(url: string | undefined): RetractionTarget | undefined {
  try {
    return targetOf(url);
  } catch {
    return undefined;
  }
}

/** State the fact the seam's type cannot: this handle IS a drizzle transaction. */
function forgetHandle(tx: DatabaseHandle): ForgetHandle {
  return tx as unknown as ForgetHandle;
}

/**
 * Answer `DELETE /stacks/:stackId/sources/:identity`.
 *
 * @param root - Project root the reconciliation compile runs over.
 * @param req - The claimed request.
 * @param res - Response to answer on.
 * @param deps - Mount dependencies, for the origin policy.
 * @param registry - The job store the request's job is minted in, taken from the mount that claimed
 *   the request: a mount without one never claims this route (see `claimSourceRetractionRoute`), so
 *   there is no "no job store" refusal to answer here.
 */
async function handleSourceRetractionRequest(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
  deps: ApiDeps,
  registry: JobRegistry,
): Promise<void> {
  // FIRST, before any read or write: this path belonged to the KG app at base, and the guard it
  // carried there is the KG's own policy, not this module's idea of one. `admitApiKey` is that
  // middleware over the raw response — the same `createRequireApiKey(kgConfig)` the graph app binds,
  // so a configured `AKS_API_KEY` demands the header here exactly as it did there, and NO configured
  // key stays fail-open, which keeps a development host from becoming a 401 machine.
  if (!admitApiKey(req, res)) return;
  if (!passesOriginPolicy(req, res, deps)) return;
  const target = readableTargetOf(req.url);
  if (target === undefined) {
    writeJsonError(res, 400, "invalid_request", UNREADABLE_IDENTITY);
    return;
  }
  // 503 rather than 409: `busy` and `ambiguous_source` are both 409 because both describe the state
  // of a resource the caller named, while this one says the DEPLOYMENT cannot serve the operation at
  // all. It shares that status with `jobs_unavailable` in `api.ts`, which is the same class of fact.
  if (!isDatabaseConfigured()) {
    writeJsonError(res, 503, "retraction_requires_stack", REQUIRES_STACK);
    return;
  }
  const dimensionsDb = createDimensionsDatabase(buildIngestEnv(target.stackId));
  try {
    await answerRemoval({ root, registry, target, db: dimensionsDb.db, res });
  } catch (error) {
    respondToThrow(res, root, error);
  } finally {
    await dimensionsDb.close();
  }
}

/**
 * Run the one transaction that decides the answer, then answer it.
 *
 * @param request - The Stack, the target, the handle and the response.
 */
async function answerRemoval(request: RemovalRequest): Promise<void> {
  const { db, res, target } = request;
  const outcome = await db.transaction((tx) => attemptRemoval(tx, request));
  if (outcome.kind === "absent") {
    // The refusal carries the STATE the source is in, not a blanket "not found": a second removal
    // of the same source must not be told what a source this Stack never held is told. Read through
    // the wiki dimension's own store on the pooled handle, exactly as `api-retraction.ts` does, and
    // outside the transaction because an `absent` outcome wrote nothing to read a state beside.
    writeJsonError(
      res,
      404,
      "source_not_found",
      absentMessage(target, await sourceRetractionState(db, target.stackId, target.identity)),
    );
    return;
  }
  if (outcome.kind === "ambiguous") {
    writeJsonError(res, 409, "ambiguous_source", ambiguousMessage(target, outcome.documents));
    return;
  }
  if (outcome.kind === "busy") {
    writeJsonError(res, 409, "busy", busyMessage(target));
    return;
  }
  // BOTH writes are durable by the time this answers: the transaction above committed them
  // together, so a 202 never names a job the store does not hold.
  //
  // `deleted` echoes the value the caller NAMED, whichever form that was: an id form answered with a
  // `storage_path` would be answering a question the request did not ask.
  writeJson(res, 202, {
    deleted: target.identity,
    jobId: outcome.job.id,
    // ADDITIVE, and present ONLY when the ledger was deliberately left alone. A cleaned removal
    // answers exactly `{deleted, jobId}`, byte for byte what every earlier client already saw: no
    // empty array, no null, no extra key. A disclosure a caller cannot read is not a disclosure, so
    // the reason the marks stay is a VALUE here rather than prose in this file.
    ...(outcome.notCleaned === undefined
      ? {}
      : {
          notCleaned: [
            {
              table: LEDGER_TABLE,
              source: outcome.notCleaned.source,
              rows: outcome.notCleaned.rows,
              reason: LEDGER_NOT_KEYED_BY_ROW,
            },
          ],
        }),
  });
  void runReconciliationCompile({ ...request, job: outcome.job });
}

/**
 * Decide, and delete only when the decision is a single document and an idle Stack.
 *
 * The two refusals come FIRST and before any write, so a refused request leaves the Stack's rows and
 * its job count exactly as it found them.
 *
 * @param tx - The open transaction every statement below runs on.
 * @param request - The Stack, the identity and the registry.
 * @returns Which answer the request earned.
 */
async function attemptRemoval(
  tx: DatabaseHandle,
  request: RemovalRequest,
): Promise<RemovalOutcome> {
  const { target, registry } = request;
  await bindStack(tx, target.stackId);
  const resolution = await resolveSource(tx, target);
  if (resolution.kind === "absent") return { kind: "absent" };
  if (resolution.kind === "ambiguous") return { kind: "ambiguous", documents: resolution.documents };
  if (await stackIsBusy(tx, target.stackId)) return { kind: "busy" };
  const { source } = resolution;
  // THE CHUNK-REUSE LEDGER CANNOT NAME A ROW, and this is the whole of it.
  //
  // The table is `wiki.kg_extracted_chunks` with `primary key (stack_id, source, content_hash)`
  // (`packages/wiki/src/dimensions/wiki/migration_wiki_kg_extracted_chunks.sql:43-55`, the key at
  // `:54`) — NO document row id — and its one delete routine matches `where stack_id = ... and
  // source = ...` with nothing narrower (`packages/llmwiki-kg/ts/src/core/chunk-ledger-invalidation.ts:80-89`).
  // `source` is the source identity as `stack_documents.storage_path` records it (`:46-47`), and
  // the tenant obligation that routine states is already met: `bindStack` ran above.
  //
  // `content_hash`, the third key column, does not hand the deletion a handle either: it is the hex
  // SHA-256 of ONE CHUNK's text — `createHash("sha256").update(content, "utf8").digest("hex")` over
  // each `splitText` chunk (`packages/llmwiki-kg/ts/src/core/embedding.ts:62`) — recorded for the
  // chunks a run actually extracted (`packages/wiki/src/dimensions/kg/index.ts:1018` →
  // `recordExtractedChunkHashes`, `:593-598` → `packages/wiki/src/dimensions/kg/chunk-reuse.ts:148-152`).
  // It MULTIPLIES rows per source; it does not identify one.
  //
  // Nor can the row being deleted produce those hashes. `stack_documents` holds `id, stack_id,
  // filename, storage_path, size_bytes, content_type, source_hash, truncated, original_length,
  // audit, ingested_at` (`packages/llmwiki-kg/db/schema.sql:41-76`), and `source_hash` is a
  // WHOLE-FILE SHA-256 (`:59-62`) — not a set of chunk hashes, which is a different preimage
  // entirely. No column carries the body or the chunk list, and the ledger holds no reverse
  // column; re-chunking the file would not help, because the two rows share one path and the
  // bytes at it are the survivor's.
  //
  // SO a per-row ledger delete is NOT EXPRESSIBLE without widening the schema — a column recording
  // which document row a mark belongs to — and this change does not widen it. Two rows on one path
  // therefore keep their marks (the deleted row's AND the survivor's) and the survivor's next
  // ingest may reuse them; the `202` body's `notCleaned` member is that disclosure.
  //
  // THE LOUD OUTCOME, for that case only. A stale mark costs a visible, recoverable re-extraction;
  // wiping a live sibling's marks is silent and leaves a wrong state with nothing to inspect
  // afterwards, so the ledger is not touched at all. ONE row on this path is the ordinary case and
  // takes the branch below, cleaning path-wide exactly as it always has.
  //
  // `source.rowsForPath` is measured by `resolveSource` BEFORE any row is deleted: read after the
  // delete, a two-row path would report one and this guard would never fire.
  // The id to delete ALONE, which is the same condition that makes the ledger uncleanable: a
  // row-scoped removal of one row among several under this path. `undefined` for the locator form
  // and for a path that holds this row only — both of which clean path-wide below.
  const rowScopedId = source.rowsForPath > 1 ? source.documentId : undefined;
  const notCleaned =
    rowScopedId === undefined
      ? undefined
      : {
          source: source.storagePath,
          rows: await countExtractedHashes(tx, target.stackId, source.storagePath),
        };
  if (notCleaned === undefined) {
    // The ledger FIRST, then the rows: the shared statement's own header explains why a source
    // whose hashes survive its document rows comes back with an empty graph. For the locator form
    // and for a sole-row id form this is the whole path's cache, which is every row the ledger
    // holds for this source.
    await forgetExtractedChunkLedger(forgetHandle(tx), target.stackId, source.storagePath);
  }
  if (rowScopedId !== undefined) {
    // ONE OF SEVERAL rows under this path, which ONLY the id form can reach. The path-wide routine
    // in the other branch would take the siblings with it — the exact outcome the id form exists to
    // avoid — and the graph retirement it also does is keyed by the source STRING, so running it
    // would retire rows a surviving row still supports.
    //
    // THE WIKI LEDGER'S RETRACTION MARK IS NOT TOUCHED HERE, and that is the whole difference from
    // the branch below: the surviving row still holds the path, so the source is still listed and
    // must not be reported as retracted. Only the row the id named goes; its chunks and support
    // rows cascade. The chunk-reuse cache is a separate matter: it was left alone above, and the
    // `202` body's `notCleaned` member says so.
    await forgetDocumentRow(tx, target.stackId, rowScopedId);
  } else {
    await forgetDocumentRows(forgetHandle(tx), target.stackId, source.storagePath);
    // The wiki dimension keeps its OWN row for this source, and `listSourceDocuments` is what the
    // public `wiki_status` and `lint_wiki` reads list their sources from. Deleting the graph rows
    // alone left that row live, so the source the request removed was still reported as one of the
    // Stack's sources. This is that dimension's own mark, on the SAME transaction: the row stays (a
    // retracted source and a never-ingested one must stay distinguishable) and stops being listed.
    await markSourceRetracted(tx, target.stackId, source.storagePath);
  }
  // The job names the SOURCE, never the segment: a reconciliation compile is about a source
  // identity, and an id form would otherwise stamp the row with a uuid no compiler has seen.
  const job = registry.create(source.storagePath, new Date(), target.stackId);
  await saveIngestJob(tx, target.stackId, job);
  return { kind: "deleted", job, notCleaned };
}

/**
 * Resolve `:identity` to the source it names — the ONE branch the two forms meet at.
 *
 * ## The precedence, and why the VALUE decides it
 *
 * 1. A uuid-SHAPED segment ({@link DOCUMENT_ID_TEXT}, any case) is looked up as `stack_documents.id`
 *    within this Stack FIRST. A hit is the target: the segment named one row by its primary key, so
 *    the id cannot be ambiguous and `409 ambiguous_source` is unreachable on that path — not guarded
 *    against, IMPOSSIBLE, because a unique key names one row.
 * 2. A uuid-shape with no such row falls through to the locator — step 2 of this route's original
 *    behaviour. That fallback is required, not polite: `storage_path` is written VERBATIM
 *    (`packages/wiki/src/dimensions/wiki/source-documents-store.ts:256-281`) and nothing on that path
 *    demands a separator, so a source whose stored path is a bare uuid exists and must keep working.
 * 3. Anything else resolves as `storage_path` only, and never queries the id at all.
 *
 * The locator is therefore tried SECOND: nothing that works today becomes unreachable, because every
 * `storage_path` that is not uuid-shaped resolves exactly as before, and a uuid-shaped one still
 * resolves that way whenever no row in this Stack carries it as an id.
 *
 * @param tx - The bound transaction the lookups run on.
 * @param target - The Stack and the segment verbatim.
 * @returns The one source it names, why it names none, or how many rows the locator matched.
 */
async function resolveSource(
  tx: DatabaseHandle,
  target: RetractionTarget,
): Promise<SourceResolution> {
  if (DOCUMENT_ID_TEXT.test(target.identity)) {
    const row = await documentRowById(tx, target);
    if (row !== undefined) {
      return {
        kind: "resolved",
        source: {
          storagePath: row.storage_path,
          documentId: row.id,
          rowsForPath: await countDocuments(tx, target.stackId, row.storage_path),
        },
      };
    }
  }
  const documents = await countDocuments(tx, target.stackId, target.identity);
  if (documents === 0) return { kind: "absent" };
  if (documents > 1) return { kind: "ambiguous", documents };
  return {
    kind: "resolved",
    source: { storagePath: target.identity, documentId: undefined, rowsForPath: documents },
  };
}

/**
 * The ONE row this Stack holds with that id, if it holds one.
 *
 * `stack_id` is in the WHERE, not merely in the tenant binding: a lookup that lost its filter would
 * reach another Stack's document, and `stack_documents` is the table where that mistake destroys
 * data instead of returning extra rows. The `::uuid` cast is safe because this runs only for a
 * segment that already matched {@link DOCUMENT_ID_TEXT}.
 *
 * A CLOSED row is NOT a row this Stack still holds (S21e): the mark says the document left, so the
 * id form must answer the baseline's `404` for it instead of closing it a second time and reporting a
 * second removal. The row survives the mark and stays addressable as a row; what it stops being is a
 * retraction target.
 *
 * @param tx - The bound transaction.
 * @param target - The Stack and the uuid-shaped segment.
 * @returns The row's id and stored path, or undefined when this Stack holds no LIVE such row.
 */
async function documentRowById(
  tx: DatabaseHandle,
  target: RetractionTarget,
): Promise<{ id: string; storage_path: string } | undefined> {
  const rows = await tx.execute<{ id: string; storage_path: string }>(sql`
    select id, storage_path from stack_documents
    where stack_id = ${target.stackId} and id = ${target.identity}::uuid
      and forgotten_at is null
  `);
  return rows[0];
}

/**
 * Close exactly one document row, leaving its siblings under the same `storage_path` in place.
 *
 * A `delete` here is what the schema REFUSES (`23503`, `entity_source_documents_document_id_fkey`)
 * for any document the graph attributes something to — S21b made the attribution rows survive, so
 * the `restrict` keys fire. So this is the same three facts the source-wide forget states, for one
 * row: the detachments, the closed attribution and the document's own mark. The chunks and the
 * evidence stay as rows beside it, which is the difference from the cascade this replaced; the
 * chunk-hash ledger is not a foreign key of the document, so the caller still handles it. The Stack
 * stays in the predicate for the reason {@link documentRowById} states.
 *
 * @param tx - The bound transaction.
 * @param stackId - Stack the row must belong to.
 * @param documentId - The row to close.
 */
async function forgetDocumentRow(
  tx: DatabaseHandle,
  stackId: string,
  documentId: string,
): Promise<void> {
  await closeDocumentForget(tx, stackId, documentId);
}

/**
 * How many LIVE document rows this Stack holds under one `storage_path`.
 *
 * LIVE rows, because this number answers two questions about what is still a source: whether the
 * locator form is ambiguous (`> 1` → 409) and whether an id-form removal is a row among siblings
 * (`rowsForPath > 1` → row-scoped). A CLOSED row answers neither (S21e) — counting it made a path
 * whose only live row was the last one still look shared, so the second delete took the row-scoped
 * branch, skipped the ledger and the wiki mark, and disclosed a `notCleaned` entry for a removal that
 * was in fact the whole source leaving.
 */
async function countDocuments(
  tx: DatabaseHandle,
  stackId: string,
  storagePath: string,
): Promise<number> {
  const rows = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from stack_documents
    where stack_id = ${stackId} and storage_path = ${storagePath}
      and forgotten_at is null
  `);
  return rows[0]?.n ?? 0;
}

/**
 * How many chunk-reuse rows this Stack holds for one source, with the key the delete would use.
 *
 * The same `(stack_id, source)` pair `forgetExtractedChunkLedger` matches, read on the bound
 * transaction for the reason that table's policy states: an unbound read answers zero, which is the
 * number a disclosure must never manufacture. This is a READ, so the caller may ask it instead of
 * cleaning, which is exactly what the row-scoped guard above does.
 *
 * @param tx - The bound transaction.
 * @param stackId - Stack the ledger rows are scoped to.
 * @param source - Source identity as `stack_documents.storage_path` records it.
 * @returns The ledger's row count for that pair.
 */
async function countExtractedHashes(
  tx: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<number> {
  const rows = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from wiki.kg_extracted_chunks
    where stack_id = ${stackId} and source = ${source}
  `);
  return rows[0]?.n ?? 0;
}

/**
 * True when this Stack holds a job that has not settled.
 *
 * The predicate `deletabilityOf` cannot answer: it classifies ONE snapshot, and an `IngestJob`
 * carries no Stack. The Stack is on the durable row, so the question is asked there, with the two
 * statuses that make a row in-flight on either half. `isSettled` refuses exactly those rows: its
 * terminal ingest set is `succeeded|unchanged|failed` and its terminal compile set is
 * `skipped|succeeded|failed|busy`, so `queued|running` on either half is the whole population this
 * reads.
 */
async function stackIsBusy(tx: DatabaseHandle, stackId: string): Promise<boolean> {
  const rows = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from wiki.ingest_job
    where stack_id = ${stackId}
      and (ingest_status in ('queued', 'running') or compile_status in ('queued', 'running'))
  `);
  return (rows[0]?.n ?? 0) > 0;
}

/**
 * Settle the job's two halves around the reconciliation compile.
 *
 * A background run has no caller to reject to, so every failure lands on the row: an unhandled
 * rejection here would be a crash for a request that was already answered.
 *
 * @param input - The job, the project root and the Stack.
 */
async function runReconciliationCompile(input: ReconciliationRun): Promise<void> {
  const now = (): Date => new Date();
  const { registry, job } = input;
  try {
    registry.patchIngest(
      job.id,
      { status: "unchanged", message: NO_INGEST, endedAt: now().toISOString() },
      now(),
    );
    registry.patchCompile(job.id, { status: "running", stage: "detect_changes" }, now());
    const compiled = await compileAndReport(input.root, {
      // The run REPORTS its stages, exactly as the ingest compile half does
      // (`compile-half.ts`: `compileAndReport(root, { jobObserver: observer, env })`). Without this
      // the pipeline's own `timeStage` boundaries reached no reporter, so the job kept the
      // `detect_changes` a finished run was CREATED with and said "reconciled" for a run whose
      // stage nobody had measured.
      jobObserver: compileOnlyObserver(registry, job.id, now),
      env: buildIngestEnv(input.target.stackId),
    });
    settleCompiled(registry, job.id, compiled, now);
  } catch (error) {
    registry.patchCompile(
      job.id,
      { status: "failed", progress: null, error: messageOf(error) },
      now(),
    );
  }
}

/**
 * Say what the reconciliation run did, in the pages it actually removed.
 *
 * A message is a claim about work, so it may only name work THIS run performed: the pages come from
 * the run's own result (`CompileResult.orphanedPages`), and a run that removed none says so rather
 * than borrowing the sentence a productive run uses. The field keeps its published name because the
 * superseded-alias path still populates it; only the sentence changed, because the action did.
 *
 * @param compiled - The run's own result.
 * @returns One sentence naming the removed pages, or the sentence for having removed none.
 */
function settledMessageOf(compiled: CompileResult): string {
  const removed = compiled.orphanedPages ?? [];
  if (removed.length === 0) return NOTHING_RECONCILED;
  const pages = removed.map((slug) => `${slug}.md`).join(", ");
  const noun = removed.length === 1 ? "page" : "pages";
  return `Removed ${removed.length} ${noun} whose last owner was deleted: ${pages}.`;
}

/** Record how the reconciliation compile ended. */
function settleCompiled(
  registry: JobRegistry,
  jobId: string,
  compiled: CompileResult,
  now: () => Date,
): void {
  registry.patchCompile(
    jobId,
    compiled.busy === true
      ? { status: "busy", progress: null, message: BUSY_COMPILE }
      : { status: "succeeded", progress: null, message: settledMessageOf(compiled) },
    now(),
  );
}

/** A thrown value as the sentence a job row can carry. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What a `404` adds once the Stack holds nothing under the segment: WHICH kind of nothing. */
const ABSENT_CLAUSE = {
  absent: "it was never ingested",
  retracted: "it was already retracted from this Stack",
  ingested: "this Stack's wiki ledger still holds it as ingested and no document row names it",
} as const;

/**
 * The `404` sentence: the Stack holds nothing this identity names, and which kind of nothing it is.
 *
 * The state is the wiki dimension's own three-way answer (`sourceRetractionState`), so a second
 * removal of the same source is never told what a source this Stack never held is told. Composing it
 * here instead of adding a member to the envelope keeps the body the single shape every refusal on
 * this mount carries.
 *
 * @param target - The Stack and the segment the request named.
 * @param state - Which of the three facts the wiki ledger holds for that identity.
 * @returns The refusal sentence, with the state split spelled out.
 */
function absentMessage(
  target: RetractionTarget,
  state: keyof typeof ABSENT_CLAUSE,
): string {
  return (
    `Stack ${target.stackId} holds no source with the identity ${target.identity}, ` +
    `so there is nothing to delete: ${ABSENT_CLAUSE[state]}.`
  );
}

/** The `409 ambiguous_source` sentence: the identity names more than one document row. */
function ambiguousMessage(target: RetractionTarget, documents: number): string {
  return (
    `Stack ${target.stackId} holds ${documents} document rows whose storage_path is ` +
    `${target.identity}, so that identity names more than one source. Nothing was deleted: ` +
    "delete them one at a time by document id."
  );
}

/** The `409 busy` sentence: a job has not settled, so nothing was written. */
function busyMessage(target: RetractionTarget): string {
  return (
    `another job is in flight for Stack ${target.stackId}, so nothing was deleted; ` +
    "retry when it settles"
  );
}
