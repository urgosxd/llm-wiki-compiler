/**
 * @file packages/api/src/host/api-source-identity-read.ts
 * @description `GET /stacks/:stackId/sources` (S1–S7): one entry per document row a Stack holds,
 * publishing the `storagePath` that a `DELETE /stacks/:stackId/sources/:identity` takes as its input,
 * beside the source's ledger identity and state when a ledger row exists for it.
 *
 * ## The identity IS the stored `storage_path`, so nothing here composes one
 *
 * A caller does not guess an identity by hash: its identity IS the string
 * `stack_documents.storage_path` holds, because that is what the removal route compares for equality
 * (`stack_id = $1 and storage_path = $2`, nothing else — no base, no prefix, no trim, no
 * normalisation). TWO families write that column and they store different things: a compiler ingest
 * stores the source string VERBATIM (an `http(s)://` URL or the caller's path, the same string
 * `wiki.source_documents.source_identity` holds), while an upload stores
 * `uploads/{stackId}/{documentId}{ext}`. Their strings coincide only for the first family, which is
 * why a single member named `identity` would be a lie about half the rows, and why this route
 * publishes the column under its own name instead of re-deriving anything.
 *
 * There is no base URL in this repository to compose from, and that is not an accident to be
 * repaired here: the stored value is already exactly the delete input.
 *
 * ## TWO families, so this listing cannot be the ledger listing
 *
 * The wiki ledger (`wiki.source_documents`) has no `storage_path` and no row at all for an upload —
 * its only insert is the wiki ingest coordinator's — so a listing built on it silently omits every
 * uploaded document. This route therefore reads `stack_documents`, the one table that holds
 * `storage_path`, and joins the ledger BESIDE it to add the state. The join is identity-string
 * equality on `(stack_id, source_identity = storage_path)`, never a hash match, and the ledger's
 * primary key `(stack_id, source_identity)` is what keeps it from fanning out.
 *
 * ONE statement, so there is no second source of truth and no per-row query loop. The state is
 * `null` — not absent, not `"live"` — for a row with no ledger entry: an upload has no source
 * identity, and a caller that could not tell "no ledger row" from "unknown member" would be reading
 * the same defect this route removes, in a new place.
 *
 * ## The ordering reuses the repository's rule, in the statement
 *
 * Ascending by `storagePath`, tie-broken by `documentId`. `COLLATE "C"` is UTF-8 BYTE order — for
 * ASCII that is the same as code-point order, and it is NOT UTF-16 code-unit order beyond the BMP:
 * `U+FF21` (`EF BC A1`) sorts BELOW `U+20000` (`F0 A0 80 80`) by byte, while JS compares the
 * surrogate pair whose lead `D840` sits below `FF21`. Ordering is done here rather than by sorting in
 * TS because the statement already has to visit every row, and because a TS sort would answer the
 * OTHER order; `status/collect.ts` refuses `localeCompare` for the same reason it is refused here.
 * The divergence is pinned by a test, so it cannot be "corrected" into code-unit order later.
 *
 * ## Three answers, and the third one is a refusal
 *
 * A row absent from a `200` array means "this Stack holds no such document". A read that could not
 * run must therefore never answer `[]`: with no database configured this answers the deployment
 * refusal the removal route beside it already answers on this prefix (`503
 * retraction_requires_stack`, no `sources` member), and a read that throws answers `500
 * internal_error`. Both carry `error` and nothing else, so "not in the list" can never be produced by
 * "the list was not read".
 *
 * ## Why the joint claim lives in this file
 *
 * The two `/stacks/.../sources` claims are one ordered pair, and `server.ts` is at its house size
 * limit: `claimSourceRoutes` below performs both, in the order the listener needs (the `DELETE`
 * claim first, this `GET` second), so the listener's wrapper stays a single call and its behaviour is
 * unchanged.
 *
 * ## What the claimed request still has to prove
 *
 * A claimed request never enters the KG app, so that app's middleware never runs for it: the API key
 * guard and the origin policy are applied HERE, by the same helpers the sibling route uses, or
 * claiming this path would hand a Stack's document paths to a caller the graph app refused.
 */
import type { IncomingMessage, ServerResponse } from "http";
import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";
import { createDimensionsDatabase, isDatabaseConfigured } from "@repo/wiki/dimensions-activation";
import { buildIngestEnv } from "@repo/wiki/ingest-env";
import { writeJson, writeJsonError } from "@repo/wiki/viewer-respond";
import { pydanticUuid } from "../../../llmwiki-kg/ts/src/pydantic/uuid-text.js";
import { bindStack } from "../../../wiki/src/utils/embeddings-tenant.js";
import { passesOriginPolicy } from "./api.js";
import type { ApiDeps } from "./api.js";
import { claimSourceRetractionRoute } from "./api-source-retraction.js";
import { admitApiKey } from "./mcp-http.js";

/** The path S1 fixes: one Stack segment, the literal `sources`, and NOTHING after it. */
const READ_PATH = /^\/stacks\/([^/]+)\/sources$/;

/**
 * The mount's OWN Stack-id normaliser, not a second rule minted here.
 *
 * `stacks.id` is a UUID, and every other `/stacks` route on this mount parses its path id with this
 * primitive (`routes/stack-request.ts`), which tolerates the three non-canonical texts the FastAPI
 * oracle tolerates — a bare 32-hex string, `{<uuid>}` and `urn:uuid:<uuid>` — and resolves all of
 * them to the canonical lowercase hyphenated form. Hand-rolling a canonical-only regex here made this
 * route refuse a Stack its own siblings answer `200` for, so the same rule is consumed rather than
 * copied: what it accepts, this route accepts, and what it rejects never reaches a statement.
 */
const STACK_ID = pydanticUuid();

/**
 * The refusal for a segment that names no Stack.
 *
 * It quotes no SQL and no driver sentence on purpose: a malformed segment reaches a `uuid` parameter,
 * and the error a database raises for that names the statement it was running.
 */
const NOT_A_STACK = "`stackId` must be a Stack UUID; any other segment names no Stack, so nothing was read.";

/** The file-authority refusal: no ledger exists, so the listing was never read. */
const NO_SOURCE_LEDGER =
  "this host has no database, so it holds no source-document ledger: the listing was not read, " +
  "which is not the same answer as an empty list.";

/**
 * One entry of the payload, exactly as it goes on the wire.
 *
 * A type alias rather than an interface because the row type drizzle's `execute` takes must satisfy
 * `Record<string, unknown>`, and an interface has no implicit index signature.
 */
type SourceEntry = {
  /** `stack_documents.id` of the row this entry describes. */
  readonly documentId: string;
  /** `stack_documents.storage_path` VERBATIM: the string the removal route compares for equality. */
  readonly storagePath: string;
  /** The ledger's `source_identity`, or `null` when this row has no ledger entry (an upload). */
  readonly sourceIdentity: string | null;
  /** The ledger's state, or `null` when there is no ledger row. */
  readonly state: "live" | "retracted" | null;
};

/**
 * Claim both compiler-owned `/stacks/.../sources` routes, or report that neither is ours.
 *
 * `/stacks` is a graph prefix, so the listener asks this BEFORE its graph hand-off: a claim that
 * answered true for any other method or shape would take the KG sub-app's traffic with it. The
 * removal route is asked first because it owns the same prefix with a longer path, and it declines
 * everything this route serves.
 *
 * @param root - Project root the removal route compiles over; unused by the read.
 * @param req - The incoming request.
 * @param res - Response to answer on.
 * @param deps - Mount dependencies, for the origin policy and the job store.
 * @returns True when one of the two routes owns the request.
 */
export function claimSourceRoutes(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
  deps: ApiDeps,
): boolean {
  if (claimSourceRetractionRoute(root, req, res, deps)) return true;
  if (!isSourceIdentityRead(req)) return false;
  void answerSourceIdentityRead(req, res, deps).catch((error) =>
    writeJsonError(res, 500, "internal_error", messageOf(error)),
  );
  return true;
}

/** The request URL as a parser sees it, or a stand-in that matches no route. */
function urlOf(url: string | undefined): URL {
  return new URL(url ?? "/", "http://localhost");
}

/**
 * True when this module serves the request: `GET`, the exact path shape, and NO query string.
 *
 * A query string is deliberately NOT claimed. The graph app answered such a URL before this route
 * existed, and the claim is for the documented resource, not for every URL that happens to start with
 * its path: answering `?limit=5` here would be a `200` on a request nobody described.
 *
 * The test is the literal `?` in the URL TEXT, not `URL.search`: a bare `?` parses to an EMPTY
 * search, and a rule that asked whether the parsed search was empty claimed it — turning a URL the
 * graph app answered into a `200` nobody asked for. "A URL carrying a query string is not claimed"
 * therefore means `?limit=5`, `?` and `?x` all decline.
 *
 * @param req - The incoming request.
 * @returns True when the request is this route's.
 */
function isSourceIdentityRead(req: IncomingMessage): boolean {
  if (req.method !== "GET") return false;
  const url = req.url ?? "";
  if (url.includes("?")) return false;
  return READ_PATH.test(urlOf(url).pathname);
}

/**
 * The Stack this request names, in canonical form, or `undefined` when the segment names none.
 *
 * The id is percent-decoded before it is normalised and used: it reaches a `uuid` parameter, and a
 * Stack declared with a character a client must encode would otherwise be looked up by its escapes.
 * The mount's normaliser is what judges the text, so a blank, a slash, a NUL, a stray word, or a
 * malformed escape is `undefined` and the request is answered before any statement runs — which is
 * what keeps a driver error (and the statement it quotes) off the wire. Everything it accepts is
 * resolved to the canonical lowercase hyphenated form first, so the statement is bound the same id
 * however the client spelled it.
 *
 * @param url - The incoming request URL.
 * @returns The canonical Stack id, or `undefined` when the segment is not one.
 */
function stackIdOf(url: string | undefined): string | undefined {
  const match = READ_PATH.exec(urlOf(url).pathname);
  if (match?.[1] === undefined) return undefined;
  const decoded = decodedSegment(match[1]);
  if (decoded === undefined) return undefined;
  const parsed = STACK_ID.safeParse(decoded);
  return parsed.success ? parsed.data : undefined;
}

/** One path segment after percent-decoding, or `undefined` when its escapes are malformed. */
function decodedSegment(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/**
 * Answer `GET /stacks/:stackId/sources`.
 *
 * @param req - The claimed request.
 * @param res - Response to answer on.
 * @param deps - Mount dependencies, for the origin policy.
 */
async function answerSourceIdentityRead(
  req: IncomingMessage,
  res: ServerResponse,
  deps: ApiDeps,
): Promise<void> {
  // FIRST, before any read: the guards this request would have met had it reached the KG app or the
  // compiler mount's own request path. Neither is this module's invention.
  if (!admitApiKey(req, res)) return;
  if (!passesOriginPolicy(req, res, deps)) return;
  const stackId = stackIdOf(req.url);
  if (stackId === undefined) {
    writeJsonError(res, 400, "invalid_request", NOT_A_STACK);
    return;
  }
  // BEFORE a handle is built, and not merely as a shortcut: the handle dials a DSN that defaults to
  // the vendored one, so a host that names no database would reach for one instead of answering that
  // it holds no ledger at all.
  if (!isDatabaseConfigured()) {
    writeNoSourceLedger(res);
    return;
  }
  writeJson(res, 200, { sources: await readSources(stackId) });
}

/**
 * The Stack's document rows with their ledger state, from ONE statement on a bound transaction.
 *
 * The transaction is not optional: both tables carry a forced `tenant_isolation` policy keyed on the
 * transaction-local `app.stack_id` GUC, so a read outside one would see either nothing or — under a
 * bypassing role — whatever the filter of a different surface happened to be.
 *
 * @param stackId - Stack whose rows to read.
 * @returns One entry per document row, ordered by `storagePath` then `documentId`.
 */
async function readSources(stackId: string): Promise<SourceEntry[]> {
  const { db, close } = createDimensionsDatabase(buildIngestEnv(stackId));
  try {
    return await db.transaction((tx) => sourcesOf(tx, stackId));
  } finally {
    await close();
  }
}

/**
 * The one statement: every document row, the ledger row beside it when one exists, ordered.
 *
 * The `left join` is what makes ONE statement answer both families. `sdw.stack_id = sd.stack_id` is
 * not decoration: `wiki.source_documents` is keyed `(stack_id, source_identity)`, and a ledger row of
 * ANOTHER Stack carrying the same identity string must not colour this Stack's entry.
 *
 * A FORGOTTEN DOCUMENT IS NOT A SOURCE (S21e). This is the payload of `GET /stacks/:id/sources`, a
 * SERVED list — not a lookup that decides what a write states — so it filters the document's own
 * validity mark, exactly as the document listing does. Without the filter a retracted source stayed
 * in the payload, identical, and the endpoint published a document no other read would serve.
 *
 * @param tx - Transaction the read runs on, before the tenant is bound.
 * @param stackId - Stack whose rows to read.
 * @returns One entry per document row that is still a source.
 */
async function sourcesOf(tx: DatabaseHandle, stackId: string): Promise<SourceEntry[]> {
  await bindStack(tx, stackId);
  return tx.execute<SourceEntry>(sql`
    select sd.id as "documentId",
           sd.storage_path as "storagePath",
           sdw.source_identity as "sourceIdentity",
           case
             when sdw.source_identity is null then null
             when sdw.retracted_at is null then 'live'
             else 'retracted'
           end as "state"
    from stack_documents sd
    left join wiki.source_documents sdw
      on sdw.stack_id = sd.stack_id
     and sdw.source_identity = sd.storage_path
    where sd.stack_id = ${stackId} and sd.forgotten_at is null
    order by sd.storage_path collate "C", sd.id
  `);
}

/** The deployment's file-authority refusal. */
function writeNoSourceLedger(res: ServerResponse): void {
  writeJsonError(res, 503, "retraction_requires_stack", NO_SOURCE_LEDGER);
}

/** A thrown value as the sentence an error envelope can carry. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
