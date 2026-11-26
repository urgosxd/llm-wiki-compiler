import { sql, type SQL } from "drizzle-orm";
import { Router } from "express";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { z } from "zod";

import {
  MissingStackColumnError,
  missingActiveColumnCause,
  missingActiveColumnRefusal,
} from "@repo/foundation/stack-migration";

import { requireApiKey, type ApiKeyMiddleware } from "../auth.js";
import {
  withRequestTransaction,
  type Database,
  type TransactionalHandler,
} from "../db.js";
import { StackCreate, StackResponse, StackUpdate } from "../dto.js";
import type { StackResponseDto } from "../dto.js";
import { bindCallerStack, bindCreatingStackDomain } from "../core/stack_resolver.js";
import { apiError, pydanticString, pydanticUuid, toFastApiValidationError } from "../errors.js";
import type { ApiError, ValidationFailure } from "../errors.js";
import { acceptFinding } from "../mcp/accept-finding.js";
import { lintKg } from "../mcp/lint-kg.js";
import { listContradictions } from "../mcp/contradictions.js";
import { toolPayload } from "./tool-payload.js";

/**
 * `/stacks` router — the TypeScript port of `app/routers/stacks.py`.
 *
 * Five endpoints (create, list, read, partial update, delete) reproduced
 * against the live Python oracle. Everything below that is not obvious is a
 * measurement, not a preference; the surprises are called out where they live.
 *
 * ## Row shape and column order are contractual
 *
 * {@link STACK_COLUMNS} repeats `_STACK_COLUMNS` from the Python module
 * verbatim, including order. The JSON key order of every response therefore
 * comes from that list plus `StackResponse`'s declaration order, which is the
 * same order. A response is serialized by parsing the row through
 * `StackResponse`, exactly like Python's `StackResponse(**row)`.
 *
 * ## Raw SQL, not drizzle's query builder
 *
 * The Python handlers build SQL text (`select ... order by updated_at desc`,
 * `insert ... returning ...`, a dynamic `set` clause). Reproducing that with
 * drizzle's builder would mean re-expressing the same statements in a second
 * dialect of the same idea; emitting the SQL directly keeps the port the same
 * shape as the original. Column names in the dynamic `set` clause come from the
 * fixed {@link STACK_UPDATE_FIELDS} allowlist and are emitted with
 * `sql.identifier`, so they are never caller-controlled.
 */

/**
 * Column list, in oracle order, with the ontology extension and the inactivation flag
 * appended.
 *
 * The first nine are `_STACK_COLUMNS` from the Python module verbatim, including
 * order, because response key order is contractual. `ontology` and `active` are
 * APPENDED rather than inserted among them, for the same reason
 * `core/stack_resolver.ts` appends `ontology`: a projection compared against the
 * oracle still holds for the fields the oracle returns, and the extension cannot
 * perturb them.
 *
 * Each has to be selected at all because `StackResponse` requires the key. A
 * response field added to the DTO without being selected here turns every Stack
 * read into a 500 — the schema parse fails on the absent key, inside the same
 * transaction, before anything can name the cause.
 */
const STACK_COLUMNS =
  "id, name, domain, description, scope, compilation_strategy, synthesize_descriptions, created_at, updated_at, ontology, active";

/** A `stacks` row as selected by {@link STACK_COLUMNS}. */
type StackRow = {
  id: string;
  name: string;
  domain: string;
  description: string | null;
  scope: string;
  compilation_strategy: string | null;
  synthesize_descriptions: boolean;
  created_at: string;
  updated_at: string;
  /** The stored declaration, `null` when unconfigured. Raw: the DTO validates. */
  ontology: unknown;
  /** False once the Stack has been retired by `DELETE`; never NULL in the column. */
  active: boolean;
};

/**
 * `StackUpdate`'s fields, in the Python model's declaration order.
 *
 * Iterating this list (rather than the request body's own key order) matches
 * `model_dump(exclude_unset=True)`, which emits fields in model order, and it
 * makes the `set` clause impossible to poison with an arbitrary key.
 */
const STACK_UPDATE_FIELDS = [
  "name",
  "description",
  "scope",
  "compilation_strategy",
  "synthesize_descriptions",
  "ontology",
  "active",
] as const;

/**
 * The one updatable field stored as `jsonb`, and therefore bound differently.
 *
 * Kept out of the generic assignment path rather than special-casing inside it:
 * a bare object parameter would be sent untyped, and `JSON.stringify(null)` is
 * the four bytes `null` rather than SQL NULL, which would store the JSON value
 * `null` instead of clearing the column.
 */
const JSONB_FIELD = "ontology";

/**
 * Renders one `column = value` assignment for the dynamic `set` clause.
 *
 * Every caller-supplied object goes through here, so the only names reaching
 * `sql.identifier` are the fixed allowlist entries in
 * {@link STACK_UPDATE_FIELDS}.
 *
 * @param field - A field from {@link STACK_UPDATE_FIELDS}.
 * @param value - The value to write, already validated for that field.
 * @returns The assignment fragment, with an explicit `jsonb` cast when needed.
 */
function assignmentFor(field: string, value: unknown): SQL {
  if (field !== JSONB_FIELD) {
    return sql`${sql.identifier(field)} = ${value}`;
  }
  // `null` clears the declaration; anything else is serialised so Postgres
  // receives a jsonb document rather than an untyped parameter.
  return value === null
    ? sql`${sql.identifier(field)} = null`
    : sql`${sql.identifier(field)} = ${JSON.stringify(value)}::jsonb`;
}

/**
 * Renders a Stack's ontology as the jsonb value an insert should store.
 *
 * Stringified BEFORE binding, then cast once. This is driver-specific and was
 * measured, not assumed: drizzle hands a JS object to its parameter binder in a
 * form Postgres refuses (the query throws outright), while a JSON string cast to
 * `jsonb` arrives as a jsonb *object* — which is what `valid_ontology_is_object`
 * requires. Binding the raw object therefore fails every create that supplies a
 * declaration, and the failure is a 500 rather than a 422, because it happens
 * inside the query rather than in validation.
 *
 * `undefined` and `null` both mean "no declaration" and must become SQL NULL,
 * never the JSON document `null` — otherwise "unconfigured" would be
 * indistinguishable from "configured to a JSON null" and the null semantics the
 * ingest path depends on would be quietly defeated.
 *
 * @param ontology - The parsed request field; absent and null are equivalent.
 * @returns A `jsonb`-cast fragment, or SQL NULL when there is no declaration.
 */
function ontologyLiteral(ontology: unknown): SQL | null {
  return ontology === undefined || ontology === null
    ? null
    : sql`${JSON.stringify(ontology)}::jsonb`;
}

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
 * Path-parameter validator for `:findingId` on the acceptance route.
 *
 * A PRESENT-BUT-BLANK id is the argument error this route can actually receive over HTTP: an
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
type StackIdParse =
  | { readonly ok: true; readonly stackId: string }
  | { readonly ok: false; readonly failure: ValidationFailure };

/**
 * Validates `:stackId` the way FastAPI's `UUID` path parameter does.
 *
 * Resolves to the canonical lowercase hyphenated UUID, which is what Pydantic
 * serializes — so the 404 detail always carries the normalized form even when
 * the client sent the simple, braced, `urn:uuid:` or uppercase variant.
 */
function parseStackId(raw: unknown): StackIdParse {
  const parsed = StackIdParams.safeParse({ stackId: raw });
  if (!parsed.success) {
    return {
      ok: false,
      failure: toFastApiValidationError(parsed.error, "path", { stackId: raw }),
    };
  }
  return { ok: true, stackId: parsed.data.stackId };
}

/** Sends an `HTTPException`-shaped body: `{"detail": "<message>"}`. */
function sendApiError(res: Response, error: ApiError): void {
  res.status(error.status).json(error.body);
}

/** Sends a `RequestValidationError`-shaped body: `{"detail": [...]}`. */
function sendValidationError(res: Response, failure: ValidationFailure): void {
  res.status(failure.status).json(failure.body);
}

/**
 * Narrows a parsed JSON body to a plain object.
 *
 * Used only for `Object.hasOwn` presence tracking; `StackUpdate` has already
 * rejected every non-object shape by the time this is called, so a `false`
 * result means the invariant above was broken, not that the client sent
 * something odd.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `StackResponse(**row)` — validates and fixes the key order in one step. */
function toStackResponse(row: StackRow): StackResponseDto {
  return StackResponse.parse(row);
}

/**
 * Runs one `stacks` statement, naming the missing migration instead of letting Postgres's
 * `42703` reach the caller as a driver error.
 *
 * ## Why every statement here goes through it
 *
 * {@link STACK_COLUMNS} selects `active`, so a database that never ran
 * `db/migration_stack_active.sql` cannot answer ANY route in this module — and the two
 * bootstrap routes are the ones an operator meets during a failed upgrade: `GET /stacks`
 * is where they go to find out what the deployment thinks it has, and `POST /stacks` is
 * where they declare the Stack they meant to exist. Both used to answer drizzle's
 * `Failed query: select id, name, … active from stacks …`, which reads as a broken SELECT
 * and names neither the file nor the step that is missing.
 *
 * ## Why it is not a `catch`-all
 *
 * {@link missingActiveColumnCause} recognises only Postgres refusing `stacks.active`. A
 * `42703` on any other column still propagates untouched, because a guard that reported
 * this migration for every schema gap would send an operator to apply a file that is
 * already applied and leave the real problem unnamed.
 *
 * The sentence, the error type and the recognition are `@repo/foundation`'s, shared with
 * the wiki side's Stack store: this package may not import that one, and two copies of the
 * instruction an operator reads is the drift the bottom layer exists to prevent. What is
 * local here is only the mapping from that error to THIS surface's envelope.
 *
 * @param run - The statement to execute.
 * @returns Whatever the statement returned.
 * @throws {MissingStackColumnError} when the database never ran the migration.
 */
async function stacksStatement<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const cause = missingActiveColumnCause(error);
    if (cause === undefined) throw error;
    // Named, and never swallowed: Postgres's own error stays reachable as `cause`, so a
    // reader can still see its words and its SQLSTATE.
    throw new MissingStackColumnError(missingActiveColumnRefusal(), { cause });
  }
}

/**
 * Answers the missing-migration gap in the graph surface's own envelope.
 *
 * ## Why the envelope is `{"detail": "<string>"}` and nothing else
 *
 * This router is the byte-faithful port of `app/routers/stacks.py`, whose error bodies are
 * measured. Adding a `code` or a `migration` field here to carry the same sentence again
 * would be a contract change to a surface no client expected to grow — so the named
 * sentence, and only it, goes in `detail`.
 *
 * ## Why 503
 *
 * Deliberately not a new status and deliberately not a 4xx. This surface already answers
 * 503 for a failure that PREVENTED an answer rather than one the caller caused (the
 * reclassifier with no classifier configured), and that is exactly this: the service
 * cannot answer until an operator applies the file, and the same request succeeds
 * afterwards. A 4xx would blame the caller, and a 404 in particular would send a client
 * looking for a Stack that does exist.
 *
 * ## Why it is mounted on the router rather than in each handler
 *
 * Every route in this module selects `active`, and a route added later will too. One
 * boundary handler cannot be forgotten by one of them.
 *
 * @param err - Whatever a handler threw.
 * @param _req - Unused; the refusal is the same for every route here.
 * @param res - The response to write the refusal to.
 * @param next - Continues express's own chain for every other error, untouched.
 */
function handleMissingMigration(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!(err instanceof MissingStackColumnError)) {
    next(err);
    return;
  }
  sendApiError(res, apiError(503, err.message));
}

/**
 * `POST /stacks` — create a Stack, 201 with `StackResponse`.
 *
 * The uniqueness check is the app-level `select id from stacks where domain = %s`
 * followed by a 409, exactly as written in Python.
 *
 * Racy under concurrency, and preserved as such: two simultaneous requests with
 * the same domain can both pass the check, and the loser's `insert` then fails
 * on `stacks_domain_key` with a 23505 that surfaces as a 500 — which is also
 * what the Python oracle does. Turning this into `on conflict do nothing` /
 * `on conflict ... returning` would silently change the observable contract
 * (a 500 becoming a 409 or an upsert), so it is deliberately NOT "improved".
 */
async function createStack(
  req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  const rawBody: unknown = req.body;
  const parsed = StackCreate.safeParse(rawBody);
  if (!parsed.success) {
    sendValidationError(res, toFastApiValidationError(parsed.error, "body", rawBody));
    return;
  }

  const payload = parsed.data;

  // Bind the domain this Stack is about to own, BEFORE any lookup on `stacks`.
  //
  // Two reasons, both about the RLS write policy for `stacks`, which validates
  // against `app.stack_domain` because creating a Stack is the one write where the
  // row being created IS the tenant: without the binding that predicate is NULL and
  // the INSERT is refused. And the duplicate check below is itself a read on
  // `stacks`, whose policy also accepts a domain match, so binding first makes the
  // 409 a real answer rather than "no duplicate found" followed by a constraint
  // error from the INSERT.
  //
  // A no-op while the connection bypasses RLS, which is why it is safe to land
  // ahead of the migration.
  await bindCreatingStackDomain(tx, payload.domain);

  const existing = await tx.execute<{ id: string }>(
    sql`select id from stacks where domain = ${payload.domain}`,
  );
  if (existing.length > 0) {
    sendApiError(
      res,
      apiError(409, `Stack with domain '${payload.domain}' already exists`),
    );
    return;
  }

  const rows = await stacksStatement(() =>
    tx.execute<StackRow>(sql`
      insert into stacks (name, domain, description, scope,
                          compilation_strategy, synthesize_descriptions, ontology)
      values (${payload.name}, ${payload.domain}, ${payload.description},
              ${payload.scope}, ${payload.compilation_strategy},
              ${payload.synthesize_descriptions}, ${ontologyLiteral(payload.ontology)})
      returning ${sql.raw(STACK_COLUMNS)}
    `),
  );

  const row = rows[0];
  if (row === undefined) {
    throw new Error("insert into stacks returned no row");
  }

  res.status(201).json(toStackResponse(row));
}

/** `GET /stacks` — every Stack, most recently updated first. */
async function listStacks(
  _req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  // `order by updated_at desc` is contractual: after touching the middle row it
  // moves to the front of the list. Omitting the ORDER BY would let Postgres
  // return heap order, which only looks sorted until a row is updated.
  const rows = await stacksStatement(() =>
    tx.execute<StackRow>(sql`
      select ${sql.raw(STACK_COLUMNS)}
      from stacks
      order by updated_at desc
    `),
  );

  res.json(rows.map(toStackResponse));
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
async function boundStackId(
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
 * Validates `:findingId` the way the acceptance route needs it.
 *
 * @param raw - The path parameter as Express decoded it.
 * @returns The id, or the 422 body to answer with.
 */
function parseFindingId(raw: unknown): FindingIdParse {
  const parsed = FindingIdParams.safeParse({ findingId: raw });
  if (!parsed.success) {
    return { ok: false, failure: toFastApiValidationError(parsed.error, "path", { findingId: raw }) };
  }
  return { ok: true, value: parsed.data.findingId };
}

/** Result of validating `:findingId`, before the domain is consulted. */
type FindingIdParse =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly failure: ValidationFailure };

/**
 * `POST /stacks/:stackId/lint` — the graph lint, report-only, as the `lint_kg` tool computes it.
 *
 * The lint itself is NOT here: `lintKg` is imported and its payload served, so the two transports
 * cannot disagree about which rules judged a Stack, and nothing is written on this path (the
 * acceptances the report is filtered by are READ through the same handle).
 *
 * A Stack no row carries is the sibling routes' own 404 — the answer `GET /stacks/:stackId`
 * gives — instead of an empty report, which would read as "this Stack has nothing wrong with it".
 */
async function lintStack(req: Request, res: Response, tx: Database): Promise<void> {
  const stackId = await boundStackId(req, res, tx);
  if (stackId === undefined) {
    return;
  }
  if (!(await stackRowExists(tx, stackId))) {
    sendApiError(res, apiError(404, `Stack '${stackId}' not found`));
    return;
  }
  res.json(toolPayload(await lintKg({ stackId }, { database: tx })));
}

/**
 * `POST /stacks/:stackId/findings/:findingId/accept` — the HTTP twin of `accept_finding` (S4).
 *
 * The DECISION is not here either: `decisionFor` chooses between the acceptance and its named
 * refusals, and this route only maps the outcome onto a status. Every well-formed request —
 * including one for a Stack that does not exist, and one whose id is not a `kgf:` id — is
 * answered 200 with the tool's own body, because the tool answers those with a refusal payload and
 * `isError` unset; a 4xx/5xx here would tell a caller its request was malformed when it was a real
 * question with a real answer. The one ARGUMENT error a URL can carry, a blank id, is refused 422
 * on the path axis BEFORE the domain is consulted.
 */
async function acceptStackFinding(req: Request, res: Response, tx: Database): Promise<void> {
  const stackId = await boundStackId(req, res, tx);
  if (stackId === undefined) {
    return;
  }
  const findingId = parseFindingId(req.params["findingId"]);
  if (!findingId.ok) {
    sendValidationError(res, findingId.failure);
    return;
  }
  res.json(toolPayload(await acceptFinding({ stackId, findingId: findingId.value }, { database: tx })));
}

/**
 * `GET /stacks/:stackId/contradictions` — the HTTP twin of `list_contradictions`.
 *
 * The read is not re-implemented here: `listContradictions` is imported and its payload served, the
 * way the lint route above serves `lint_kg`. Two surfaces, one reader — which is the whole contract
 * of this route, because a second query would be a second interpretation of
 * `kg_contradiction_findings`, free to disagree about a column, an order or a Stack's tenancy.
 *
 * The body IS the payload (`[{...}]`, or `[]`), not a `{content: [{type: "text"}]}` envelope: MCP
 * needs the envelope, HTTP does not, and a client that has read one transport already knows how to
 * read the other.
 *
 * A Stack no row carries is the sibling routes' own 404, worded exactly as `GET /stacks/:stackId`
 * words it. `[]` is a real answer — "this Stack's assessment stored nothing" — and returning it for
 * an id nothing holds would tell a caller its Stack has no contradictions when the Stack does not
 * exist. The check runs BEFORE the tool so the refusal arrives as a status, not as the tool's
 * `isError` text, which `toolPayload` rightly refuses to treat as a body.
 */
async function listStackContradictions(req: Request, res: Response, tx: Database): Promise<void> {
  const stackId = await boundStackId(req, res, tx);
  if (stackId === undefined) {
    return;
  }
  if (!(await stackRowExists(tx, stackId))) {
    sendApiError(res, apiError(404, `Stack '${stackId}' not found`));
    return;
  }
  res.json(toolPayload(await listContradictions({ stackId }, { database: tx })));
}

/** `GET /stacks/:stackId` — one Stack, or 404. */
async function getStack(
  req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  const stackId = await boundStackId(req, res, tx);
  if (stackId === undefined) {
    return;
  }

  const rows = await stacksStatement(() =>
    tx.execute<StackRow>(sql`
      select ${sql.raw(STACK_COLUMNS)}
      from stacks
      where id = ${stackId}
    `),
  );

  const row = rows[0];
  if (row === undefined) {
    sendApiError(res, apiError(404, `Stack ${stackId} not found`));
    return;
  }

  res.json(toStackResponse(row));
}

/** A parsed `StackUpdate` body. */
type StackUpdateParse = ReturnType<typeof StackUpdate.safeParse>;

/** What `updateStackRow` needs once the request has validated. */
interface StackUpdateInput {
  readonly stackId: string;
  readonly present: readonly (typeof STACK_UPDATE_FIELDS)[number][];
  readonly values: Record<string, unknown>;
}

/** Sends whichever envelope the refusal carries. */
function refuseUpdate(res: Response, refusal: UpdateRefusal): void {
  if ("failure" in refusal) {
    sendValidationError(res, refusal.failure);
  } else {
    sendApiError(res, refusal.error);
  }
}

/**
 * Builds the update input from an already-validated request.
 *
 * Precondition: {@link validateUpdate} returned `undefined`, so both parses
 * succeeded and the raw body is an object.
 */
function updateInput(
  stackId: StackIdParse,
  body: StackUpdateParse,
  rawBody: unknown,
): StackUpdateInput {
  if (!stackId.ok || !body.success) {
    throw new TypeError("PATCH /stacks reached the update with an invalid request");
  }
  const present = STACK_UPDATE_FIELDS.filter((field) =>
    Object.hasOwn(rawBody as object, field),
  );
  return {
    stackId: stackId.stackId,
    present,
    values: body.data as Record<string, unknown>,
  };
}

/** Either a 422 `RequestValidationError` body or a 400 `HTTPException` body. */
type UpdateRefusal =
  | { readonly failure: ValidationFailure }
  | { readonly error: ApiError };

/**
 * Validates the path parameter and the body before either error is returned.
 *
 * Path entries come first. Measured on the oracle: `PATCH /stacks/not-a-uuid`
 * with `{"name": ""}` answers 422 with the `uuid_parsing` entry for
 * `["path","stackId"]` followed by the `string_too_short` entry for
 * `["body","name"]`. Reporting only one of the two would be a silent contract
 * change. `{"bogus": 1}` and `{}` are both "no updatable field supplied" — Zod
 * strips the unknown key, so the 400 is what the oracle answers for both.
 *
 * @returns `undefined` when the update may proceed.
 */
function validateUpdate(
  stackId: StackIdParse,
  body: StackUpdateParse,
  rawBody: unknown,
): UpdateRefusal | undefined {
  if (!stackId.ok || !body.success) {
    const details = [
      ...(stackId.ok ? [] : stackId.failure.body.detail),
      ...(body.success
        ? []
        : toFastApiValidationError(body.error, "body", rawBody).body.detail),
    ];
    return { failure: { status: 422, body: { detail: details } } };
  }

  // `exclude_unset`, reproduced from the RAW body's key presence. `StackUpdate`
  // gives every field `.default(null)`, so the parsed value cannot distinguish
  // "absent" from "explicitly null" — both come out `null`. An absent key must
  // leave the column untouched, while `{"description": null}` must write NULL,
  // so `Object.hasOwn` on the raw JSON object is the only source of that
  // information: the body is read twice, once through Zod for values and once
  // raw for presence.
  if (!isRecord(rawBody)) {
    throw new TypeError("PATCH /stacks validated a body that is not an object");
  }

  if (STACK_UPDATE_FIELDS.every((field) => !Object.hasOwn(rawBody, field))) {
    return { error: apiError(400, "At least one field must be provided") };
  }
  return undefined;
}

/**
 * Applies the partial update and returns the new row, or `undefined` when no
 * Stack has that id.
 *
 * `updated_at = now()` is appended by the Python handler, not by a trigger; it
 * is what reorders the list response.
 */
async function updateStackRow(
  tx: Database,
  update: StackUpdateInput,
): Promise<StackRow | undefined> {
  const { stackId, present, values } = update;
  const assignments = present.map((field) => assignmentFor(field, values[field]));

  // Same reason as `getStack`: without the binding the UPDATE matches nothing
  // under RLS and this reports a 404 for a Stack that exists.
  await bindCallerStack(tx, stackId, null);
  const rows = await stacksStatement(() =>
    tx.execute<StackRow>(sql`
      update stacks
      set ${sql.join(assignments, sql`, `)}, updated_at = now()
      where id = ${stackId}
      returning ${sql.raw(STACK_COLUMNS)}
    `),
  );
  return rows[0];
}

/** `PATCH /stacks/:stackId` — partial update with `exclude_unset` semantics. */
async function updateStack(
  req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  const stackId = parseStackId(req.params["stackId"]);
  const rawBody: unknown = req.body;
  const body = StackUpdate.safeParse(rawBody);

  const refusal = validateUpdate(stackId, body, rawBody);
  if (refusal !== undefined) {
    refuseUpdate(res, refusal);
    return;
  }

  const update = updateInput(stackId, body, rawBody);
  const row = await updateStackRow(tx, update);
  if (row === undefined) {
    sendApiError(res, apiError(404, `Stack ${update.stackId} not found`));
    return;
  }
  res.json(toStackResponse(row));
}

/**
 * Does a row carry this id?
 *
 * Asked only after an inactivation matched nothing, which is the one moment "already
 * inactive" and "absent" look the same from the UPDATE's side. A `false` here is the 404;
 * a `true` is the idempotent no-op.
 *
 * @param tx - Transaction the request is running in.
 * @param stackId - A validated Stack id.
 * @returns True when a `stacks` row carries that id, whatever its `active` flag says.
 */
async function stackRowExists(tx: Database, stackId: string): Promise<boolean> {
  const rows = await tx.execute<{ id: string }>(
    sql`select id from stacks where id = ${stackId}`,
  );
  return rows.length > 0;
}

/**
 * `DELETE /stacks/:stackId` — 204 with a genuinely empty body. The Stack is INACTIVATED.
 *
 * ## Why this is not a `delete`
 *
 * It used to be `delete from stacks where id = %s returning id`, and nine production
 * tables reference `stacks(id)` with `on delete cascade` (`db/schema.sql`), so that
 * statement answered 204 while silently destroying the Stack's documents, chunks,
 * entities, relationships, pages, backfeed items, candidates and evidence. Nothing refused
 * it and nothing reported what it took. S13 of
 * `odd/tasks/stack-authority-per-request.md` records it as a live data-loss defect, which
 * is why the repair is a work unit of its own rather than a detail of the authority
 * change.
 *
 * ## The three outcomes, and why each is what it is
 *
 *  - A live Stack: the flag flips, `updated_at` moves (the response field the listing
 *    orders by), 204.
 *  - An already-inactive Stack: 204 and NOT a write. `and active` in the predicate is
 *    what makes a retried delete idempotent instead of reordering the listing on every
 *    attempt, and the second read is what still tells this case from the next one.
 *  - An id no row carries: the 404 this route always answered, with the same detail.
 *    Preserved exactly — a delete of nothing was never the defect.
 *
 * Nothing else in the response changes: same status, same empty body, so no client's
 * delete call changes shape.
 */
async function deleteStack(
  req: Request,
  res: Response,
  tx: Database,
): Promise<void> {
  const stackId = await boundStackId(req, res, tx);
  if (stackId === undefined) {
    return;
  }

  const inactivated = await stacksStatement(() =>
    tx.execute<{ id: string }>(sql`
      update stacks
      set active = false, updated_at = now()
      where id = ${stackId} and active
      returning id
    `),
  );

  if (inactivated.length === 0 && !(await stackRowExists(tx, stackId))) {
    sendApiError(res, apiError(404, `Stack ${stackId} not found`));
    return;
  }

  // `.end()` with no payload: the oracle answers 204 with a zero-length body,
  // not `{}` and not `null`. `res.status(204).json(...)` would emit a body.
  res.status(204).end();
}

/** Injectable collaborators, so integration tests can bind their own pool. */
export interface StacksRouterDependencies {
  /** Request-scoped transaction wrapper; defaults to the process-wide pool. */
  readonly wrap: (handler: TransactionalHandler) => RequestHandler;
  /** Router-level auth; defaults to the process-wide `requireApiKey`. */
  readonly apiKey: ApiKeyMiddleware;
}

const DEFAULT_DEPENDENCIES: StacksRouterDependencies = {
  wrap: withRequestTransaction,
  apiKey: requireApiKey,
};

/**
 * Builds the `/stacks` router.
 *
 * Each handler is wrapped in its own transaction via the route wrapper (never a
 * transaction-owning `app.use` middleware — see `db.ts` for why that cannot work
 * on Express 5). Auth is mounted on the router, mirroring
 * `dependencies=[Depends(require_api_key)]`, so every route here is guarded while
 * `/health` stays open.
 */
export function createStacksRouter(
  deps: StacksRouterDependencies = DEFAULT_DEPENDENCIES,
): Router {
  const router = Router();

  router.use(deps.apiKey);

  router.post("/", deps.wrap(createStack));
  router.get("/", deps.wrap(listStacks));
  router.get("/:stackId", deps.wrap(getStack));
  router.patch("/:stackId", deps.wrap(updateStack));
  router.delete("/:stackId", deps.wrap(deleteStack));
  // ADDITIVE, beside the oracle port above and not inside it: the two flow routes S0 of
  // `odd/tasks/flow-surface-parity.md` demands over HTTP, each serving the payload of the MCP tool
  // it is the twin of. Same router-level auth, same request transaction as their siblings.
  router.post("/:stackId/lint", deps.wrap(lintStack));
  router.post("/:stackId/findings/:findingId/accept", deps.wrap(acceptStackFinding));
  // The persisted contradiction findings, served by the MCP reader's own payload
  // (`routes/stacks-contradictions.ts`), so the two transports cannot disagree.
  router.get("/:stackId/contradictions", deps.wrap(listStackContradictions));

  // Last, so it sees what any route above threw. See {@link handleMissingMigration} for
  // why the missing-migration refusal is answered here and nowhere else.
  router.use(handleMissingMigration);

  return router;
}
