/**
 * @file packages/api/src/host/api-retraction.ts
 * @description T3 of `odd/tasks/source-removal-via-ingest.md` (S1, S4, S5, S6): the removal branch
 * of `POST /api/ingest`, reached through the endpoint's own vocabulary as `"retract": true`.
 *
 * ## Why this is a separate module from `api.ts`
 *
 * `api.ts` is at the file-size ceiling the house rules enforce, so this story — three refusals, one
 * two-answer resolution, one compile and one measured answer — lives here and `api.ts` dispatches
 * to it. Same precedent as `api-resolutions.ts` and `api-ingest-jobs.ts`: `api.ts` stays the single
 * dispatch point, and the branch it gains is three lines.
 *
 * ## What a retraction IS, and what it deliberately is NOT
 *
 * NOT a second deletion routine. It MARKS the source retracted in `wiki.source_documents`
 * (`markSourceRetracted`), removes the projected `sources/<slug>.md`, and then runs the ORDINARY
 * compile — the same `compileAndReport` the synchronous ingest and `POST /api/compile` both call.
 * The compiler's own change detector lists the document rows, so a retracted row stops being listed,
 * the identity counts as a DELETED source, and the existing reconcile path orphans the pages it
 * alone owned and retires the graph rows it alone supported
 * (`packages/wiki/src/compiler/index.ts:1249-1258`, `:1598`). Nothing here decides that a source is
 * gone: there is one implementation of that decision, and this module asks it the ordinary way.
 *
 * ## Why the mark is written BEFORE the compile
 *
 * So a failed compile does not lose the removal. The mark is durable, the compile is the thing that
 * applies it, and a compile that throws leaves the source marked — which means the NEXT compile
 * retries the reconcile instead of the request having to be remembered. The reverse order would
 * apply a deletion whose mark had never landed, and a re-ingest in between would silently resurrect
 * a source the caller had removed.
 *
 * ## Why a retraction ALWAYS compiles, even for an already-marked source
 *
 * Because the mark alone removes nothing. A request that marked a source and then died before its
 * compile (a crash between the two, or the retryable `409 busy`) leaves a row carrying
 * `retracted_at` beside every `stack_documents`, `ontology_entities` and `ontology_relationships`
 * row it was supposed to retire. Answering such a retry without compiling would confirm a removal
 * that was never applied, so the SELF-HEAL is the point: the second request applies the removal the
 * first attempt marked but never compiled. It stays idempotent in the only sense that matters — it
 * moves no row the second time, because the compile state no longer lists the identity and the
 * reconcile finds nothing to forget.
 *
 * ## Why a second retraction is a 200 and not a 404
 *
 * The removal's own end state deletes every trace of the source — `stack_documents` cascades its
 * chunks, `entity_source_documents` and `kg_evidence` — so without the marker a second request
 * would be indistinguishable from a source that was never ingested, and one of those must not be an
 * error (S4). The marker is what keeps them apart, and `already_retracted` is the answer that names
 * which one this was.
 *
 * ## Why the type of `retract` is validated HERE and not by the body reader
 *
 * `compile` and `async` are read leniently on purpose: a caller that sends something unexpected
 * still gets the ordinary ingest it asked for. `retract` cannot be read that way, because the
 * ordinary ingest does the OPPOSITE — it re-ingests the source and clears its mark, so
 * `{"retract": "true"}` would answer `200` and revive what the caller asked to remove. A silently
 * opposite success is a lie, so any value but the boolean `true` is refused by name, before
 * anything is read or written.
 *
 * ## Why a hold can never come out of this branch
 *
 * A retraction compiles, and a compile never mints one. The hold is minted by the ingest service's
 * `holdForReview` (`packages/wiki/src/services/ingest/service.ts:279`, wired at `:641` into
 * `ingestDimensions`, whose only caller is `:720`); `compileAndReport` reaches neither the
 * coordinator nor a verdict fold at all. So the answer below is `200` with the compile's own result
 * and there is no token, no `pending`, and nothing a client could be handed and unable to honour
 * (S5). `api-ingest-retraction.test.ts` pins the WHOLE body so a future wiring that minted one
 * fails there instead of at a client.
 */
import type { ServerResponse } from "http";
import { rm } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";
import { compileAndReport } from "@repo/wiki/compiler";
import { createDimensionsDatabase, isDatabaseConfigured } from "@repo/wiki/dimensions-activation";
import { buildIngestEnv } from "@repo/wiki/ingest-env";
import { writeJson, writeJsonError } from "@repo/wiki/viewer-respond";
import { listSources } from "../../../wiki/src/sources/store.js";
import { SOURCES_DIR } from "../../../wiki/src/utils/constants.js";
import { bindStack } from "../../../wiki/src/utils/embeddings-tenant.js";
import { markSourceRetracted, sourceRetractionState } from "../../../wiki/src/dimensions/wiki/source-documents-store.js";
import {
  countEntitiesRetiredBy,
  countRelationshipsRetiredBy,
} from "../../../llmwiki-kg/ts/src/core/source-forget.js";
import { forgetExtractedChunkLedger } from "../../../llmwiki-kg/ts/src/core/chunk-ledger-invalidation.js";
import { respondToThrow } from "./api-resolutions.js";
import type { IngestRequest } from "./api.js";

/** The `async` refusal, verbatim: the request would answer before the deletion exists. */
const ASYNC_REFUSAL =
  "a retraction is synchronous: it compiles before answering, so `async` cannot be set";

/** The `compile: false` refusal, verbatim: the compile IS the deletion. */
const NO_COMPILE_REFUSAL = "a retraction is applied by a compile: `compile` cannot be false";

/**
 * The non-boolean `retract` refusal, verbatim, with the type the caller actually sent.
 *
 * A retraction refuses what it cannot apply instead of rebuilding it, because the ordinary ingest
 * this branch would otherwise fall through to REVIVES the source: answering `200` there would be a
 * silently opposite success for a value the client sent.
 *
 * @param value - Whatever the caller put in `retract`.
 * @returns The refusal sentence.
 */
function retractTypeRefusal(value: unknown): string {
  return `\`retract\` must be the boolean \`true\`; received a ${typeof value}.`;
}

/**
 * The file-authority refusal, verbatim.
 *
 * A retraction is recorded per Stack, and the record it uses is T1's column on
 * `wiki.source_documents`. A host with no database has no such row, so it answers this instead of
 * inventing a second record for file mode — one marker, one meaning.
 */
const RETRACTION_REQUIRES_STACK =
  "a retraction is recorded per Stack; this host has no database, so there is nothing to mark a source retracted.";

/**
 * What a caller is told when the compile never started because another mutation held the lock.
 *
 * The mark IS written by then, so this says so: a client that retried would otherwise not know how
 * much of its request landed. It is the mount's existing retryable `409 busy`, not a new code.
 */
const BUSY_AFTER_MARK =
  "the source is marked retracted, but another mutation holds the lock, so the compile that applies " +
  "the removal did not start. Retry: the next compile applies it.";

/** What a retraction request settles: which Stack, which source, and the environment of the run. */
interface RetractionTarget {
  /** Stack the request named, already confirmed to exist by the mount's Stack settlement. */
  readonly stackId: string;
  /** Source identity the client ingested with, which is this table's key. */
  readonly source: string;
  /** The run's environment, carrying the Stack, shared by the counts and the compile. */
  readonly env: NodeJS.ProcessEnv;
}

/** What a removal is measured by, all scoped to one Stack. */
interface RowCounts {
  /** `stack_documents` rows whose `storage_path` is the source identity. */
  readonly documents: number;
  /** Entity rows the retirement WILL delete, read from the same predicate the delete uses. */
  readonly retiringEntities: number;
  /** Relationship rows the retirement WILL delete, by attribution or by entity cascade. */
  readonly retiringRelationships: number;
}

/**
 * Answer a `retract: true` ingest, mapping anything the services throw onto its status.
 *
 * @param root - Project root the compile runs over.
 * @param request - The validated ingest request, whose `retract` flag selected this branch.
 * @param res - Response to answer on.
 */
export async function handleRetractionRequest(
  root: string,
  request: IngestRequest,
  res: ServerResponse,
): Promise<void> {
  try {
    await retract(root, request, res);
  } catch (error) {
    respondToThrow(res, root, error);
  }
}

/**
 * The refusal a request's own shape earns, or `undefined` when the request may proceed.
 *
 * Both fields are refused BEFORE anything is read or written, so a refused retraction leaves the
 * marker, the database and the project exactly as it found them. That ordering is the point: a
 * request that could not apply the deletion must not have started one.
 *
 * @param request - The validated ingest request.
 * @returns The exact sentence to answer with, or `undefined` when the request is usable.
 */
function unsupportedFieldMessage(request: IngestRequest): string | undefined {
  // FIRST, and before any other field: an unusable `retract` value is not a request to retract
  // anything, so it must not reach the mark, the file removal or the compile.
  if (request.retract !== true) return retractTypeRefusal(request.retract);
  if (request.async === true) return ASYNC_REFUSAL;
  if (request.compile === false) return NO_COMPILE_REFUSAL;
  return undefined;
}

/**
 * Settle the request's permits and hand it to the branch that owns the deletion.
 *
 * The Stack is already settled by the mount (`readIngestRequest` refuses an unnamed one while a
 * database is configured), so the only condition left here is the one that has no record to write
 * at all: a host with no database. It is refused by name rather than answered from a file mode
 * policy invented here.
 *
 * @param root - Project root the compile runs over.
 * @param request - The validated ingest request.
 * @param res - Response to answer on.
 */
async function retract(root: string, request: IngestRequest, res: ServerResponse): Promise<void> {
  const refusal = unsupportedFieldMessage(request);
  if (refusal !== undefined) {
    writeJsonError(res, 400, "invalid_request", refusal);
    return;
  }
  const { source, stackId } = request;
  if (!isDatabaseConfigured() || stackId === undefined) {
    writeJsonError(res, 409, "retraction_requires_stack", RETRACTION_REQUIRES_STACK);
    return;
  }
  const env = buildIngestEnv(stackId);
  const dimensionsDb = createDimensionsDatabase(env);
  try {
    await applyRetraction(root, { source, stackId, env }, dimensionsDb.db, res);
  } finally {
    await dimensionsDb.close();
  }
}

/**
 * Answer what the Stack holds for this source, and apply the removal when it still holds it.
 *
 * TWO answers, and each is a different thing to do: `absent` is a refusal naming the Stack and the
 * source, and everything else is the real work — which ALWAYS runs, `ingested` or `retracted`,
 * because the mark alone removes nothing. A retry after a failed first attempt is exactly the case
 * that would otherwise be confirmed without being applied.
 *
 * @param root - Project root the compile runs over.
 * @param target - The Stack, the source and the run's environment.
 * @param db - Handle the counts and the marker run on.
 * @param res - Response to answer on.
 */
async function applyRetraction(
  root: string,
  target: RetractionTarget,
  db: DatabaseHandle,
  res: ServerResponse,
): Promise<void> {
  const state = await sourceRetractionState(db, target.stackId, target.source);
  if (state === "absent") {
    writeJsonError(res, 404, "source_not_ingested", notIngestedMessage(target));
    return;
  }
  const before = await countRows(db, target);
  await markSourceRetracted(db, target.stackId, target.source);
  // THE LEDGER GOES BEFORE THE COMPILE, and that order is the whole point of this branch: the
  // compile below reconciles the removal, and any later re-ingest of this source must extract
  // again. A compile that ran first would already have read a ledger saying every hash is known,
  // and the EMPTY graph written from it is the state this branch exists to prevent.
  await forgetLedger(db, target);
  await removeProjectedSource(root, target.source);
  const compiled = await compileAndReport(root, { env: target.env });
  if (compiled.busy === true) {
    writeJsonError(res, 409, "busy", BUSY_AFTER_MARK);
    return;
  }
  const after = await countRows(db, target);
  const status = state === "retracted" ? "already_retracted" : "removed";
  writeJson(res, 200, { retraction: removedBody(target.source, status, before, after), compiled });
}

/**
 * The `404` sentence: what a Stack with no such source is told, by Stack and by source.
 *
 * @param target - The Stack and the source the request named.
 * @returns The message, verbatim.
 */
function notIngestedMessage(target: RetractionTarget): string {
  return (
    `Stack ${target.stackId} holds no ingested source with the identity ${target.source}, ` +
    "so there is nothing to retract."
  );
}

/**
 * The `200` body for a removal this request applied, measured BEFORE and AFTER the compile.
 *
 * The `status` is the only thing the source's prior state decides: `already_retracted` means this
 * Stack had marked it already, `removed` means this request did the marking. Both ran the compile,
 * so both carry its result and both report measured numbers — `0` when the compile found nothing
 * left to forget, which is the idempotent second call.
 *
 * WHERE EACH NUMBER COMES FROM. `documentsRemoved` is a difference the route measures, because the
 * document table is the one thing it can count directly on both sides — over the SERVED population
 * (`forgotten_at is null`), because a closed document row is kept and a raw count would report a
 * removal as zero (S21e). The two GRAPH numbers are
 * counts read from the retirement's OWN predicates before the compile — the number of rows that
 * deletion is about to remove — and not a Stack-wide difference across it. A difference would be
 * moved by any row a compile happened to write, so a graph update running beside a removal would
 * silently change what a client was told the removal did; the predicate cannot see that row at all.
 * Neither number comes from a return value: `forget` reports nothing, and a count a service
 * volunteered would be a claim this route could not check.
 *
 * @param source - The source identity that was removed.
 * @param status - Which of the two removals this was.
 * @param before - Counts taken before the marker and the compile.
 * @param after - Counts taken after the compile settled.
 * @returns The `retraction` object of the body.
 */
function removedBody(
  source: string,
  status: "removed" | "already_retracted",
  before: RowCounts,
  after: RowCounts,
): Record<string, unknown> {
  return {
    source,
    status,
    documentsRemoved: before.documents - after.documents,
    // The two GRAPH numbers are what the retirement is about to delete, counted with the same
    // predicate the deletion uses, and not the Stack-wide difference across the compile: a compile
    // that wrote rows of its own would move that difference and hide the retirement behind it.
    entitiesRemoved: before.retiringEntities,
    relationshipsRemoved: before.retiringRelationships,
  };
}

/**
 * Count the rows a removal is measured by, on ONE Stack-bound transaction.
 *
 * The binding is not decoration: these tables carry forced row-level security, and an unbound read
 * answers zero — which would turn every count in this module into a silent lie. `bindStack` is the
 * repository's one way to bind a tenant, and the explicit `stack_id` predicate beside it is what
 * keeps the answer right under an owner role, where the policy is inert.
 *
 * @param db - Handle the read runs on.
 * @param target - The Stack and the source to count within.
 * @returns The three counts.
 */
async function countRows(db: DatabaseHandle, target: RetractionTarget): Promise<RowCounts> {
  return db.transaction(async (tx) => {
    await bindStack(tx, target.stackId);
    // A FORGOTTEN document is CLOSED, not erased (S21e), so the count that feeds
    // `documentsRemoved` measures the SERVED population — the same predicate the document listing
    // serves. Counted raw, the difference across a removal would be 0 forever and the number a
    // client is told would claim nothing left the Stack while a source stopped being served.
    const [documents] = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from stack_documents
          where stack_id = ${target.stackId} and storage_path = ${target.source}
            and forgotten_at is null`,
    );
    // Both retirement counts read the SAME predicates the deletion reads, spliced from
    // `core/source-forget.ts`, and they are measured on the same bound transaction as the count
    // above. Only the BEFORE call's pair is reported; taken after the compile the answer is 0,
    // because the support rows the predicates are made of are gone.
    const retiringEntities = await countEntitiesRetiredBy(tx, target.stackId, target.source);
    const retiringRelationships = await countRelationshipsRetiredBy(tx, target.stackId, target.source);
    return { documents: documents?.n ?? 0, retiringEntities, retiringRelationships };
  });
}

/** The concrete handle `forgetExtractedChunkLedger` names, derived so no driver type is imported here. */
type LedgerHandle = Parameters<typeof forgetExtractedChunkLedger>[0];

/**
 * Drop this source's chunk-reuse rows, so a later ingest of it extracts again.
 *
 * The statement itself is `core/chunk-ledger-invalidation.ts`'s, shared with the other two
 * removal paths; this function only supplies what a caller owes it. `wiki.kg_extracted_chunks`
 * carries forced row-level security whose policy compares `stack_id` against `app.stack_id`, and
 * `set_config(..., true)` is TRANSACTION-local — so the binding and the delete share one
 * transaction, exactly as {@link countRows} does for its reads. Run on the pool handle instead,
 * the delete would find no rows rather than fail.
 *
 * @param db - Handle the invalidation runs on.
 * @param target - The Stack and the source identity being retracted.
 */
async function forgetLedger(db: DatabaseHandle, target: RetractionTarget): Promise<void> {
  await db.transaction(async (tx) => {
    await bindStack(tx, target.stackId);
    await forgetExtractedChunkLedger(tx as unknown as LedgerHandle, target.stackId, target.source);
  });
}

/**
 * Remove the `sources/<slug>.md` projection of one identity, when this project has one.
 *
 * An absent file is NOT an error: a Stack-backed ingest stores the document as a row and the compile
 * reads that row, so the directory is not what makes a source a source here. A project that carries
 * both (a file written before the rows moved) still gets its stale projection removed, which keeps
 * one removal story for the two backends instead of two.
 *
 * The identity match goes through the SDK's own listing (`listSources` projects each file's
 * frontmatter `source` field), because the ingest writer's scan for the same field is module-private
 * — one identity rule, reached the one way a caller outside that module can reach it.
 *
 * @param root - Project root the sources live under.
 * @param source - Source identity to find and remove.
 */
async function removeProjectedSource(root: string, source: string): Promise<void> {
  const { sources } = await listSources(root, { includeBody: false });
  const projected = sources.find((record) => record.source === source);
  if (projected === undefined) return;
  // `force` makes an already-absent path a no-op, which is the same answer this function gives when
  // the listing never named it.
  await rm(path.join(root, SOURCES_DIR, projected.id), { force: true });
}
