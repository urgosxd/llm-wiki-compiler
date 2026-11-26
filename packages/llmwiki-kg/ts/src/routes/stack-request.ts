/**
 * @file packages/llmwiki-kg/ts/src/routes/stack-request.ts
 * @description The four argument checks every `/stacks` route runs — the path ids it validates, the
 * tenant it binds, the envelopes it answers with — in one module instead of one file.
 *
 * ## Why this is its own module
 *
 * It used to live inside `stacks.ts`, where it is still only consumed by routes. It moved here
 * because the router's own size budget had no room left for the contradiction routes, and because
 * the rule it states — a path id is validated before the domain is consulted, and the tenant is
 * bound before any statement reads a row — is about EVERY route rather than about the stacks
 * resource. The two contradiction handlers (`./stacks-contradictions.ts`) need exactly these four
 * checks, and a second copy of `parseStackId` would be a second answer to "is this a Stack id".
 * Nothing here imports the router, so the boundary is one-way.
 *
 * ## Why the path checks come first
 *
 * Measured on the Python oracle: a malformed path id is a 422 on the `path` axis, never the 404 a
 * lookup would answer, and a request with two wrong parts reports both. So the parse runs before
 * any SQL, and the failure is answered as a `RequestValidationError` body rather than as a detail
 * sentence.
 */
import type { Request, Response } from "express";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { bindCallerStack } from "../core/stack_resolver.js";
import type { Database } from "../db.js";
import { pydanticString, pydanticUuid, toFastApiValidationError } from "../errors.js";
import type { ApiError, ValidationFailure } from "../errors.js";

/**
 * Path-parameter validator for `:stackId`.
 *
 * Deliberately an object with the parameter's own name as its key, not the bare
 * {@link pydanticUuid} primitive. FastAPI reports a path parameter failure as
 * `loc: ["path", "stackId"]`, and `toFastApiValidationError` derives the tail
 * of `loc` from the Zod issue path. Parsing a bare primitive at the root would
 * leave that path empty and produce `loc: ["path"]`, so the value is wrapped in
 * a one-key object whose key *is* the parameter name.
 *
 * The wrapper also makes `input` come out right for free: the mapper reads it
 * from the same path, so it reports the raw `"not-a-uuid"` text rather than a
 * container.
 */
const StackIdParams = z.object({ stackId: pydanticUuid() });

/**
 * Path-parameter validator for `:findingId` on the acceptance and resolve routes.
 *
 * A PRESENT-BUT-BLANK id is the argument error these routes can actually receive over HTTP: an
 * absent segment cannot match the path at all, and a non-string cannot arrive through a URL. So
 * the constraint is "at least one non-space character", refused as Pydantic's
 * `string_pattern_mismatch` with `loc: ["path", "findingId"]`, and the finding-for-shape check
 * stays where the store keeps it — `malformed_finding_id:<value>` is a DOMAIN refusal (a
 * well-formed request about an id no report carries), answered 200 by the tool and by this route
 * alike (S4 of `odd/tasks/flow-surface-parity.md`).
 */
const FindingIdParams = z.object({
  findingId: pydanticString({ pattern: { regex: /\S/, source: "\\S" } }),
});

/** Result of validating the path parameter, before any SQL runs. */
export type StackIdParse =
  | { readonly ok: true; readonly stackId: string }
  | { readonly ok: false; readonly failure: ValidationFailure };

/**
 * Path-parameter validator for `:token` on the contradiction-block resolve route.
 *
 * The same constraint `:findingId` carries and for the same reason: a present-but-blank segment is
 * the argument error a URL can actually carry (an absent one cannot match the path, and a
 * non-string cannot arrive through a URL), so it is refused as Pydantic's
 * `string_pattern_mismatch` on `["path", "token"]`. Whether the token NAMES a block stays with the
 * store, which answers `block_not_found` — a domain refusal, not a malformed request.
 */
const BlockTokenParams = z.object({
  token: pydanticString({ pattern: { regex: /\S/, source: "\\S" } }),
});

/** Result of validating `:findingId`, before the domain is consulted. */
type FindingIdParse =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly failure: ValidationFailure };

/** Result of validating `:token`, before the domain is consulted. */
type BlockTokenParse =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly failure: ValidationFailure };

/**
 * Validates `:stackId` the way FastAPI's `UUID` path parameter does.
 *
 * Resolves to the canonical lowercase hyphenated UUID, which is what Pydantic
 * serializes — so the 404 detail always carries the normalized form even when
 * the client sent the simple, braced, `urn:uuid:` or uppercase variant.
 *
 * @param raw - The path parameter as Express decoded it.
 * @returns The canonical id, or the 422 failure to answer with.
 */
export function parseStackId(raw: unknown): StackIdParse {
  const parsed = StackIdParams.safeParse({ stackId: raw });
  if (!parsed.success) {
    return {
      ok: false,
      failure: toFastApiValidationError(parsed.error, "path", { stackId: raw }),
    };
  }
  return { ok: true, stackId: parsed.data.stackId };
}

/**
 * Validates `:findingId` the way the finding routes need it.
 *
 * @param raw - The path parameter as Express decoded it.
 * @returns The id, or the 422 body to answer with.
 */
export function parseFindingId(raw: unknown): FindingIdParse {
  const parsed = FindingIdParams.safeParse({ findingId: raw });
  if (!parsed.success) {
    return {
      ok: false,
      failure: toFastApiValidationError(parsed.error, "path", { findingId: raw }),
    };
  }
  return { ok: true, value: parsed.data.findingId };
}

/**
 * Validates `:token` the way the contradiction block's resolve route needs it.
 *
 * @param raw - The path parameter as Express decoded it.
 * @returns The token, or the 422 body to answer with.
 */
export function parseBlockToken(raw: unknown): BlockTokenParse {
  const parsed = BlockTokenParams.safeParse({ token: raw });
  if (!parsed.success) {
    return {
      ok: false,
      failure: toFastApiValidationError(parsed.error, "path", { token: raw }),
    };
  }
  return { ok: true, value: parsed.data.token };
}

/** Sends an `HTTPException`-shaped body: `{"detail": "<message>"}`. */
export function sendApiError(res: Response, error: ApiError): void {
  res.status(error.status).json(error.body);
}

/** Sends a `RequestValidationError`-shaped body: `{"detail": [...]}`. */
export function sendValidationError(res: Response, failure: ValidationFailure): void {
  res.status(failure.status).json(failure.body);
}

/**
 * Validates `:stackId` and binds it as the caller's own reference, in that order.
 *
 * Every handler whose route carries a path id does both, so both happen here once.
 * The order is the contract: validating first keeps a malformed id a 422 instead of
 * the unbound 404 a lookup would answer, and binding before the query is what lets
 * the `stacks` read policy see the row at all — it matches only the bound tenant, so
 * an unbound lookup answers 404 for a Stack that exists. `:stackId` is the caller's
 * own reference and the query's own filter, so binding it grants nothing extra.
 *
 * @param req - The request, for its `:stackId` path parameter.
 * @param res - The response a validation failure is written to.
 * @param tx - The transaction the request runs in; the binding is per transaction.
 * @returns The canonical id, or `undefined` when this call already answered 422.
 */
export async function boundStackId(
  req: Request,
  res: Response,
  tx: Database,
): Promise<string | undefined> {
  const stackId = parseStackId(req.params["stackId"]);
  if (!stackId.ok) {
    sendValidationError(res, stackId.failure);
    return undefined;
  }
  await bindCallerStack(tx, stackId.stackId, null);
  return stackId.stackId;
}

/**
 * Does a row carry this id?
 *
 * Asked only after an inactivation matched nothing, which is the one moment "already
 * inactive" and "absent" look the same from the UPDATE's side. A `false` here is the 404;
 * a `true` is the idempotent no-op. The routes that answer a Stack they could not resolve
 * ask it for the same reason: an empty answer and a 404 must never be confused.
 *
 * @param tx - Transaction the request is running in.
 * @param stackId - A validated Stack id.
 * @returns True when a `stacks` row carries that id, whatever its `active` flag says.
 */
export async function stackRowExists(tx: Database, stackId: string): Promise<boolean> {
  const rows = await tx.execute<{ id: string }>(
    sql`select id from stacks where id = ${stackId}`,
  );
  return rows.length > 0;
}
