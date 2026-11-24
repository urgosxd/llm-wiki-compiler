/**
 * @file packages/api/src/host/api-resolutions.ts
 * @description T7b of `odd/tasks/lint-resolution-store.md` (S1-S4): the routes a human uses to
 * answer a blocked ingest, and the one 409 that tells a client the block is answerable at all.
 *
 * ## Why this is a separate module from `api.ts`
 *
 * The mutation mount in `api.ts` owns ingest, compile and the two job-recovery routes, and it is at
 * the file-size ceiling the house rules enforce. The pending-resolution surface is its own story —
 * three routes, one status table and one body shape — so it lives here and `api.ts` calls into it.
 * `api.ts` stays the single dispatch point; this module owns nothing but the resolution paths.
 *
 * ## Why the throw mapping and the body reader moved WHOLE
 *
 * Writing a second bounded body reader, or a second error mapping, is how two spellings of one rule
 * start disagreeing. So {@link readJsonBody} and {@link respondToThrow} moved out of `api.ts` as they
 * were, and `api.ts` imports them: the ingest and compile paths keep the exact behaviour their tests
 * already pin, and the new `IngestBlockedByThreat` branch exists in ONE place for every route.
 *
 * ## Why the block stops being an opaque 500
 *
 * A `HIGH` threat is a QUESTION for a human, not a server fault. Before this, the refusal was
 * indistinguishable from an internal error: a client could not see that the ingest was answerable,
 * which token answers it, or what each finding demands. It now answers 409 with the code, the
 * message and the `pending` payload — the token, the resolution keys and the per-finding
 * `whatIsWrong` / `whatMustChange`. When nothing was held (`pending` is undefined) the answer is
 * still 409 with `"pending": null`: the block is real even when no hold was configured.
 *
 * ## Why every route is strict BEFORE the store is touched
 *
 * A body that is not an object, a motive that says nothing, and a token that could not name a record
 * are all caller mistakes. They answer 400 without reading or writing a single record, so a refused
 * request leaves the store and the wiki exactly as it found them.
 */
import type { IncomingMessage, ServerResponse } from "http";
import { writeJson, writeJsonError } from "@repo/wiki/viewer-respond";
import { LockBusyError } from "@repo/wiki/utils-lock";
import { stackIdProblem } from "@repo/foundation";
import { IngestBlockedByThreat } from "../../../wiki/src/dimensions/coordinator.js";
import {
  ResolutionRefusedError,
  justifyPendingResolution,
  listPendingResolutionsForStack,
  rejectPendingResolution,
} from "../../../wiki/src/services/resolution/resolution-actions.js";
import type { ResolutionRefusalReason } from "../../../wiki/src/services/resolution/resolution-actions.js";
import {
  InvalidPendingResolutionTokenError,
  isExpired,
  readPendingResolution,
} from "../../../wiki/src/services/resolution/pending-store.js";
import type { FindingRemediation } from "../../../wiki/src/linter/remediation.js";
import type { PendingResolution, PendingResolutionStatus } from "../../../wiki/src/services/resolution/types.js";
import type { WriteStatus } from "../../../wiki/src/utils/types.js";

/** Largest request body these endpoints accept, in bytes. */
const MAX_BODY_BYTES = 1024 * 64;

/** The path that lists a Stack's waiting decisions. */
const RESOLUTIONS_PATH = "/api/ingest/resolutions";

/** The two decisions a token can be given, as their path suffixes. */
const DECISIONS = ["justify", "reject"] as const;

/** One decision a path addresses. */
type Decision = (typeof DECISIONS)[number];

/** Shape a token must have before it may name a record: the store's own filename grammar. */
// @cite-anchor: token-pattern
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * The status each refusal answers with.
 *
 * A caller acts differently on each: `malformed-token` and `missing-motive` are their own request's
 * bug, `unresolvable-record` is a token that names nothing, and `expired`, `not-pending` and
 * `missing-fingerprint` are conflicts with a state the record already reached.
 */
const REFUSAL_HTTP: Record<ResolutionRefusalReason, number> = {
  // @cite-anchor: refusal-http
  "malformed-token": 400,
  "missing-motive": 400,
  "unresolvable-record": 404,
  expired: 409,
  "not-pending": 409,
  "missing-fingerprint": 409,
};

/**
 * Read and parse a JSON body, bounded.
 *
 * A cap is not optional here: these endpoints mutate the project and a caller can
 * stream an unbounded body, so the limit is what keeps one request from consuming
 * the process. Rejecting oversized input is a 413, not a silent truncation.
 *
 * @param req - Incoming request.
 * @returns The parsed body, or an error describing why it was refused.
 */
export async function readJsonBody(
  req: IncomingMessage,
): Promise<{ ok: true; value: unknown } | { ok: false; status: number; message: string }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) {
      return { ok: false, status: 413, message: `body exceeds ${MAX_BODY_BYTES} bytes` };
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (raw.trim() === "") return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, status: 400, message: "body is not valid JSON" };
  }
}

/**
 * The 409 a blocked ingest answers: the code, the message and what is pending (S1, S4).
 *
 * @param res - Response to write.
 * @param error - The refusal the coordinator raised.
 */
function writeBlockedByThreat(res: ServerResponse, error: IngestBlockedByThreat): void {
  // @cite-anchor: write-blocked-by-threat
  writeJson(res, 409, {
    code: "ingest_blocked_by_threat",
    message: error.message,
    // `null`, never omitted: a client that read a missing field as "approved" would believe an
    // unpublished document had been published.
    pending: error.pending ?? null,
  });
}

/**
 * Handle a service throw by mapping it onto the right status.
 *
 * Lock contention is a retry signal, so it answers 409 rather than 500. A blocked ingest is a
 * QUESTION, not a fault, so it answers 409 with its token. Everything else is an internal error.
 *
 * @param res - Response to write.
 * @param root - Project root, for the message.
 * @param error - Whatever the service threw.
 */
export function respondToThrow(res: ServerResponse, root: string, error: unknown): void {
  if (error instanceof LockBusyError) {
    writeJsonError(res, 409, "busy", `another mutation holds the lock for ${root}; retry`);
    return;
  }
  if (error instanceof IngestBlockedByThreat) {
    writeBlockedByThreat(res, error);
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  writeJsonError(res, 500, "internal_error", message);
}

/**
 * The motive a decision body states, or `undefined` when it states none.
 *
 * Strict by construction: a body that is not an object, and a motive that is not a non-blank
 * string, are both "this request does not say why" — and a decision that says nothing is not a
 * decision (S2, S3).
 *
 * @param body - Whatever the request body parsed to.
 * @returns The motive, or `undefined` when it may not be used.
 */
function motiveOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const motive = (body as { motive?: unknown }).motive;
  if (typeof motive !== "string" || motive.trim() === "") return undefined;
  return motive;
}

/**
 * The token and decision a path addresses, or `undefined` when the path is not one of ours.
 *
 * @param pathname - Request path, already parsed.
 * @returns What the path asks for, or `undefined` for a path this module does not serve.
 */
function decisionOf(pathname: string): { token: string; action: Decision } | undefined {
  const prefix = `${RESOLUTIONS_PATH}/`;
  if (!pathname.startsWith(prefix)) return undefined;
  const rest = pathname.slice(prefix.length);
  for (const action of DECISIONS) {
    const suffix = `/${action}`;
    if (rest.endsWith(suffix)) {
      return { token: rest.slice(0, rest.length - suffix.length), action };
    }
  }
  return undefined;
}

/**
 * `GET /api/ingest/resolutions?stackId=...` — the decisions a Stack is still waiting on.
 *
 * The Stack is a required input and its SHAPE is checked before the store is read, so a malformed
 * id answers 400 instead of an empty list. The listing carries the decision, never the held
 * artifact: a list is not a place to ship a source document, and the artifact is reached only by the
 * justify that publishes it (S4).
 *
 * @param root - Project root the pending records live under.
 * @param req - Incoming request, for the Stack it names.
 * @param res - Response to write.
 */
async function handleList(root: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  // @cite-anchor: handle-list
  const stackId = new URL(req.url ?? "/", "http://localhost").searchParams.get("stackId");
  if (stackId === null || stackId.trim() === "") {
    writeJsonError(res, 400, "invalid_request", "a resolution listing requires ?stackId=<stack>");
    return;
  }
  const problem = stackIdProblem(stackId);
  if (problem !== undefined) {
    writeJsonError(res, 400, "invalid_request", problem);
    return;
  }
  writeJson(res, 200, { pending: await listPendingResolutionsForStack(root, stackId) });
}

/**
 * The refusal envelope for a decision the domain refused, at the status its reason maps to.
 *
 * @param res - Response to write.
 * @param error - The typed refusal the action raised.
 */
function writeRefusal(res: ServerResponse, error: ResolutionRefusedError): void {
  // @cite-anchor: write-refusal
  writeJson(res, REFUSAL_HTTP[error.reason], {
    code: "resolution_refused",
    reason: error.reason,
    message: error.message,
  });
}

/**
 * Take the decision a token was given: justify publishes the held artifact, reject names the change.
 *
 * Both go through the domain actions, so the order (validate, then commit, then record) is the one
 * T7a owns and is not restated here. No environment is handed over: the Stack is the RECORD's, not
 * the request's, and the database the commit reads is the host's own.
 *
 * @param root - Project root the pending records live under.
 * @param res - Response to write.
 * @param target - The token and the decision the path asked for.
 * @param body - Whatever the request body parsed to.
 */
async function writeDecision(
  root: string,
  res: ServerResponse,
  target: { token: string; action: Decision },
  body: unknown,
): Promise<void> {
  const motive = motiveOf(body);
  if (motive === undefined) {
    writeJsonError(res, 400, "invalid_request", 'body must be {"motive": "<why this decision>"}');
    return;
  }
  try {
    const outcome = target.action === "justify"
      ? await justifyPendingResolution(root, { token: target.token, motive })
      : await rejectPendingResolution(root, { token: target.token, motive });
    writeJson(res, 200, { outcome: target.action === "justify" ? "justified" : "rejected", ...outcome });
  } catch (error) {
    if (error instanceof ResolutionRefusedError) writeRefusal(res, error);
    else respondToThrow(res, root, error);
  }
}

/**
 * `POST /api/ingest/resolutions/:token/{justify,reject}` — answer one blocked ingest.
 *
 * The token is checked against the store's filename grammar BEFORE the body is read and before any
 * record is touched, so a token that could not name a record never reaches the filesystem.
 *
 * @param root - Project root the pending records live under.
 * @param req - Incoming request, for its body.
 * @param res - Response to write.
 * @param target - The token and the decision the path asked for.
 */
async function handleDecision(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
  target: { token: string; action: Decision },
): Promise<void> {
  // @cite-anchor: handle-decision
  if (!TOKEN_PATTERN.test(target.token)) {
    writeRefusal(res, new ResolutionRefusedError("malformed-token", "that token is not a pending resolution token"));
    return;
  }
  const body = await readJsonBody(req);
  if (!body.ok) {
    writeJsonError(res, body.status, "invalid_request", body.message);
    return;
  }
  await writeDecision(root, res, target, body.value);
}

/* ------------------------------------------------------------------------------------------
 * The read-only preview (S2, S3, S5 of `job-lint-and-artifact-preview.md`).
 *
 * A refused ingest hands the client a token in its 409 and asks a human to justify a document
 * they have not seen. This route answers that question BEFORE the answer is given: it reads the
 * durable record under that token and returns what the record holds — the pending question, the
 * evidence each key stands on, the per-finding text, and the held write.
 *
 * READ-ONLY BY CONSTRUCTION, AND PROVED FROM OUTSIDE. The read is `readPendingResolution` and
 * nothing else: no commit, no acceptance, no status change, no file and no row. That is a claim
 * about this code, so the evidence is not taken from this code. `test/services/preview-readonly.test.ts`
 * takes the record's fingerprint of the WHOLE project tree and the row count of EVERY `wiki.*`
 * table, previews one token, and shows both unchanged — then justifies THAT SAME token and shows
 * the tree move and `pages`/`source_documents` go 0 → 1. The control is what keeps the silence
 * from being vacuous: a preview that secretly wrote would be invisible only if the same
 * instruments could not see the commit either.
 *
 * POST, and not GET, because this module routes POST only and matches `{token}/{suffix}` by
 * suffix (`DECISIONS`): the verb is the module's contract with its clients, and read-only is a
 * property proved by effect rather than by the method a client happens to send.
 * ------------------------------------------------------------------------------------------ */

/** The path suffix a read-only preview is addressed by. */
const PREVIEW_PATH_SUFFIX = "/preview";

/**
 * The held prepared write as a preview may show it: what will be projected, never the source.
 *
 * `StoredWikiWrite` is `{ input, slug, writeStatus }` and is pure data — no filesystem path and no
 * opaque handle — so nothing here can hand a caller something writable. `input` is still left
 * out, and for a different reason: it is the CALLER'S OWN source document, sent to the server in
 * the request that was refused. Echoing it back would make a preview a way to read a document
 * out of a record (whose read is capped at 16MB, `pending-store.ts:92`) that the listing
 * already refuses to ship (`resolution-actions.ts:185-191`). So the preview states what the
 * commit will do with that document, not the document.
 */
interface HeldWikiWritePreview {
  /** The slug the commit will project, so a surface can name the page about to appear. */
  readonly slug: string;
  /** What the commit would report: created, updated or unchanged. */
  readonly writeStatus: WriteStatus;
}

/**
 * Everything a preview answers: the pending question, its evidence and the held write (S3).
 *
 * Derived from {@link PendingResolution} field for field rather than re-shaped, because a second
 * spelling of the record would be free to drift from the one on disk. The one field it does NOT
 * copy is `artifact.input`, per {@link HeldWikiWritePreview}.
 */
interface PendingResolutionPreview {
  /** The token that was previewed; it can still be decided afterwards. */
  readonly token: string;
  /** The Stack whose ingest was blocked. */
  readonly stackId: string;
  /** When the block happened, ISO-8601. */
  readonly createdAt: string;
  /** When the record stops being resolvable, ISO-8601. */
  readonly expiresAt: string;
  /** Where the record stands; a preview only ever answers a `pending` one. */
  readonly status: PendingResolutionStatus;
  /** The keys the decision will be recorded under, primary first (S7). */
  readonly resolutionKeys: readonly string[];
  /** The evidence each key stands on, aligned index for index with the keys (S10). */
  readonly evidenceFingerprints: readonly string[];
  /** Per pending finding: the id, what is wrong (where, and the claim that triggered it) and the fix. */
  readonly remediation: readonly FindingRemediation[];
  /** The held write the justify would commit, without the caller's own document. */
  readonly artifact: HeldWikiWritePreview;
}

/**
 * The token a path previews, or `undefined` when the path is not a preview path.
 *
 * The mirror of `decisionOf` for the third suffix this module serves. Kept out of `DECISIONS`
 * because a preview is not a decision: the dispatch would treat it as one and write.
 *
 * @param pathname - Request path, already parsed.
 * @returns The token a preview addresses, or `undefined` for any other path.
 */
function previewTokenOf(pathname: string): string | undefined {
  const prefix = `${RESOLUTIONS_PATH}/`;
  if (!pathname.startsWith(prefix)) return undefined;
  const rest = pathname.slice(prefix.length);
  if (!rest.endsWith(PREVIEW_PATH_SUFFIX)) return undefined;
  return rest.slice(0, rest.length - PREVIEW_PATH_SUFFIX.length);
}

/**
 * The record a preview may show, or the refusal that says why it may not.
 *
 * The same three conditions, in the same order, that a decision applies before it writes
 * (`resolution-actions.ts:280-300`): a token that is not a token is refused before a filesystem
 * lookup, a record past its TTL is refused before its status is considered, and a record that
 * already carries a decision is refused last. The reasons are the decision routes' own, so a
 * client branches on one vocabulary rather than two.
 *
 * @param root - Absolute project root.
 * @param token - The token the preview names.
 * @returns The record, which is `pending`, unexpired and usable.
 * @throws {ResolutionRefusedError} for each reason in {@link ResolutionRefusalReason}.
 */
async function requirePreviewableRecord(root: string, token: string): Promise<PendingResolution> {
  let record: PendingResolution | null;
  try {
    record = await readPendingResolution(root, token);
  } catch (error) {
    if (error instanceof InvalidPendingResolutionTokenError) {
      throw new ResolutionRefusedError("malformed-token", "that token is not a pending resolution token");
    }
    throw error;
  }
  if (record === null) {
    throw new ResolutionRefusedError(
      "unresolvable-record",
      "no resolvable pending resolution exists for that token; it was never created, or it holds no artifact",
    );
  }
  if (isExpired(record)) {
    throw new ResolutionRefusedError(
      "expired",
      `that pending resolution expired at ${record.expiresAt}; ingest the document again`,
    );
  }
  if (record.status !== "pending") {
    throw new ResolutionRefusedError(
      "not-pending",
      `that pending resolution was already ${record.status}, and a token is resolved exactly once`,
    );
  }
  return record;
}

/**
 * The preview body for a record that may be previewed.
 *
 * @param record - The pending record, already validated.
 * @returns What the human is being asked to justify, and what committing it would do.
 */
function previewOf(record: PendingResolution): PendingResolutionPreview {
  return {
    token: record.token,
    stackId: record.stackId,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    status: record.status,
    resolutionKeys: record.resolutionKeys,
    evidenceFingerprints: record.evidenceFingerprints,
    remediation: record.remediation,
    artifact: { slug: record.artifact.slug, writeStatus: record.artifact.writeStatus },
  };
}

/**
 * `POST /api/ingest/resolutions/:token/preview` — what a held artifact would commit (S2, S3).
 *
 * The token is checked against the store's filename grammar BEFORE the record is read, so a token
 * that could not name a record never reaches the filesystem. No body is read: a preview accepts
 * the request it is given and answers from the record alone, so there is nothing a caller could
 * put in a body that would change the answer.
 *
 * @param root - Project root the pending records live under.
 * @param res - Response to write.
 * @param token - The token the path previews.
 */
async function handlePreview(root: string, res: ServerResponse, token: string): Promise<void> {
  if (!TOKEN_PATTERN.test(token)) {
    writeRefusal(res, new ResolutionRefusedError("malformed-token", "that token is not a pending resolution token"));
    return;
  }
  try {
    writeJson(res, 200, previewOf(await requirePreviewableRecord(root, token)));
  } catch (error) {
    if (error instanceof ResolutionRefusedError) writeRefusal(res, error);
    else respondToThrow(res, root, error);
  }
}

/**
 * Does this request address the pending-resolution surface?
 *
 * Asked before the origin policy runs, so a request this module does not serve is never rejected by
 * a policy it was not subject to.
 *
 * @param req - Incoming request, for its method.
 * @param pathname - Request path, already parsed.
 * @returns True when this module owns the request.
 */
export function isResolutionRequest(req: IncomingMessage, pathname: string): boolean {
  if (req.method === "GET") return pathname === RESOLUTIONS_PATH;
  if (req.method !== "POST") return false;
  return decisionOf(pathname) !== undefined || previewTokenOf(pathname) !== undefined;
}

/**
 * Serve a pending-resolution request.
 *
 * @param root - Project root the pending records live under.
 * @param req - Incoming request.
 * @param res - Response to write.
 * @param pathname - Request path, already parsed.
 */
export async function handleResolutionRequest(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<void> {
  if (req.method === "POST") {
    const target = decisionOf(pathname);
    if (target !== undefined) {
      await handleDecision(root, req, res, target);
      return;
    }
    const token = previewTokenOf(pathname);
    if (token !== undefined) {
      await handlePreview(root, res, token);
      return;
    }
  }
  await handleList(root, req, res);
}
