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

/** Largest request body these endpoints accept, in bytes. */
const MAX_BODY_BYTES = 1024 * 64;

/** The path that lists a Stack's waiting decisions. */
const RESOLUTIONS_PATH = "/api/ingest/resolutions";

/** The two decisions a token can be given, as their path suffixes. */
const DECISIONS = ["justify", "reject"] as const;

/** One decision a path addresses. */
type Decision = (typeof DECISIONS)[number];

/** Shape a token must have before it may name a record: the store's own filename grammar. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * The status each refusal answers with.
 *
 * A caller acts differently on each: `malformed-token` and `missing-motive` are their own request's
 * bug, `unresolvable-record` is a token that names nothing, and `expired`, `not-pending` and
 * `missing-fingerprint` are conflicts with a state the record already reached.
 */
const REFUSAL_HTTP: Record<ResolutionRefusalReason, number> = {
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
  return req.method === "POST" && decisionOf(pathname) !== undefined;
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
  const target = req.method === "POST" ? decisionOf(pathname) : undefined;
  if (target === undefined) {
    await handleList(root, req, res);
    return;
  }
  await handleDecision(root, req, res, target);
}
