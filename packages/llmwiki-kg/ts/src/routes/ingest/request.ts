/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/request.ts
 * @description Validating an ingest request and reading the document it names.
 *
 * Split out of `routes/ingest.ts` as its own unit because the measured 422 order
 * (both path parameters, then the query flag) and the two file-decoding failures
 * (500 for a missing file, 415 for non-UTF-8) are one self-contained concern.
 */

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { convertDocxToMarkdown } from "@repo/foundation/docx-to-markdown";
import { sql } from "drizzle-orm";
import type { Request, Response } from "express";

import { MAX_EXTRACTION_CHARS, hasZipSignature } from "../../core/files.js";
import type { ExtractionContract } from "../../core/graph-extraction.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import type { KnownIdentity } from "../../core/identity/types.js";
import type { Database } from "../../db.js";
import { apiError, toFastApiValidationError } from "../../errors.js";
import type { ApiError, ValidationFailure } from "../../errors.js";
import { DocIdParams, IngestQuery, StackIdParams } from "./models.js";


/** A validated path parameter, or the FastAPI 422 to send instead. */
export type ParamParse =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly failure: ValidationFailure };

/** Validates `:stackId` the way FastAPI's `UUID` path parameter does. */
export function parseStackId(raw: unknown): ParamParse {
  const parsed = StackIdParams.safeParse({ stackId: raw });
  if (!parsed.success) {
    return { ok: false, failure: toFastApiValidationError(parsed.error, "path", { stackId: raw }) };
  }
  return { ok: true, value: parsed.data.stackId };
}

/** Validates `:doc_id` the way FastAPI's `UUID` path parameter does. */
export function parseDocId(raw: unknown): ParamParse {
  const parsed = DocIdParams.safeParse({ doc_id: raw });
  if (!parsed.success) {
    return { ok: false, failure: toFastApiValidationError(parsed.error, "path", { doc_id: raw }) };
  }
  return { ok: true, value: parsed.data.doc_id };
}

/** Sends an `HTTPException`-shaped body: `{"detail": "<message>"}`. */
export function sendApiError(res: Response, error: ApiError): void {
  res.status(error.status).json(error.body);
}

/**
 * Reads the raw query string value for `synthesize_descriptions`.
 *
 * Express's default query parser turns a repeated key into an array. Pydantic
 * takes the last occurrence, so that is what is returned; everything else is
 * passed through unchanged so the DTO reports the value Pydantic would have
 * seen (`""` stays `""`, not `undefined`).
 */
export function queryValue(req: Request, key: string): unknown {
  const raw = req.query[key];
  if (Array.isArray(raw)) {
    return raw.at(-1);
  }
  return raw;
}

/**
 * A `stack_documents` row joined with its Stack, as this endpoint reads it.
 *
 * Deliberately not `readonly`: drizzle's `execute<T>` constrains `T` to
 * `Record<string, unknown>`.
 */
export type DocumentRow = {
  id: string;
  stack_id: string;
  filename: string;
  storage_path: string;
  stack_name: string;
  stack_synthesize_default: boolean;
  /**
   * The Stack's declared ontology, or null.
   *
   * Null resolves to the documented default for ORIENTATION purposes: the type
   * lists the model is shown. It no longer decides what may be stored.
   */
  stack_ontology: unknown;
  /**
   * The Stack's versioned type catalog, or null.
   *
   * This is the vocabulary the CLASSIFIER is asked against and the version stored
   * with every decision. Null means "no catalog of its own", so the documented
   * default catalog applies — the same fallback the catalogue migration declares.
   */
  stack_type_catalog: unknown;
};

/** A stored `ontology_entities` row this module reads back. */

/**
 * Renders an embedding as pgvector's text literal: `[0.1,-0.2,...]`.
 *
 * pgvector has no binary/text input type postgres-js recognizes for the `vector`
 * OID, so the value travels as a plain string and is cast in SQL. `String(number)`
 * is the shortest round-trip form JavaScript produces, so no precision is lost
 * relative to the doubles the provider returned.
 */
export function toVectorLiteral(vector: readonly number[]): string {
  return `[${vector.map((component) => String(component)).join(",")}]`;
}

/** True when `error` is ENOENT, without widening the catch to everything. */
export function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    Reflect.get(error, "code") === "ENOENT"
  );
}

/**
 * True when `error` is Node's `ERR_ENCODING_INVALID_ENCODED_DATA`.
 *
 * `Buffer.toString("utf8")` does not throw on invalid bytes — it substitutes
 * U+FFFD. Python's `raw.decode("utf-8")` raises `UnicodeDecodeError`, and the
 * oracle answers 415 for binary content. `TextDecoder` with `fatal: true` is the
 * equivalent that actually fails, so the decode below uses it.
 */
export function isDecodeError(error: unknown): boolean {
  return error instanceof TypeError;
}

/** A validated ingest request: both ids plus the optional per-request overrides. */
export interface IngestParams {
  readonly ok: true;
  readonly stackId: string;
  readonly docId: string;
  readonly synthesizeDescriptions: boolean | null;
  /**
   * The admission contract the caller NAMED, or absent when the request named none.
   *
   * Kept as the caller's own spelling — never defaulted here — because the default is
   * CONDITIONAL on the Stack's declaration, which this parser never reads: an absent
   * value resolves at the seam that holds the Stack's row (`resolveOntologyContract` in
   * `ontology-contract.ts`), to `open` for a Stack that declared an ontology and to
   * `strict` for one that declared none. Resolving it there is what keeps the extraction
   * options and the admission filter on one value.
   */
  readonly ontologyContract?: ExtractionContract;
}

/** Why the request was refused, as the entries FastAPI would report. */
export interface IngestRefusal {
  readonly ok: false;
  readonly detail: ValidationFailure["body"]["detail"];
}

/**
 * Validates both path parameters and both query flags, reported together.
 *
 * Order is `stackId`, `doc_id`, then the query entries in declaration order
 * (`synthesize_descriptions`, `ontology_contract`), which is the order FastAPI reports
 * them in.
 *
 * `dry_run` is deliberately NOT read here: it is the compile route's override, and
 * sharing the parser is exactly what made a garbage value break the ingest route's
 * contract. The compile route appends its own entry with `parseDryRun`.
 */
export function parseIngestRequest(req: Request): IngestParams | IngestRefusal {
  const stackId = parseStackId(req.params["stackId"]);
  const docId = parseDocId(req.params["doc_id"]);
  const rawQuery = {
    synthesize_descriptions: queryValue(req, "synthesize_descriptions"),
    ontology_contract: queryValue(req, "ontology_contract"),
  };
  const query = IngestQuery.safeParse(rawQuery);

  if (stackId.ok && docId.ok && query.success) {
    return {
      ok: true,
      stackId: stackId.value,
      docId: docId.value,
      synthesizeDescriptions: query.data.synthesize_descriptions ?? null,
      ...(query.data.ontology_contract === undefined
        ? {}
        : { ontologyContract: query.data.ontology_contract }),
    };
  }

  return {
    ok: false,
    detail: [
      ...(stackId.ok ? [] : stackId.failure.body.detail),
      ...(docId.ok ? [] : docId.failure.body.detail),
      ...(query.success
        ? []
        : toFastApiValidationError(query.error, "query", rawQuery).body.detail),
    ],
  };
}

/** The measured 404 wording, which names both ids. */
export function sendDocumentNotFound(res: Response, params: IngestParams): void {
  sendApiError(
    res,
    apiError(404, `Document ${params.docId} not found in Stack ${params.stackId}`),
  );
}

/**
 * The document and its Stack, in one joined query.
 *
 * An unknown Stack and an unknown document are therefore the same 404 carrying
 * both ids — the measured wording.
 *
 * The tenant is bound from the path's `:stackId` before the query runs. Both
 * tables are tenant-scoped, so under RLS an unbound join matches nothing and every
 * ingest would answer 404. `:stackId` is the caller's own claim and is already the
 * filter in the WHERE clause, so binding it grants nothing that the query wasn't
 * already asking for — it only lets the policies see the rows the filter selects.
 *
 * A FORGOTTEN DOCUMENT IS ABSENT HERE (S21e). The row is kept so the forget stays replayable, and
 * an ingest whose document has left the Stack must answer the baseline's `404` rather than compile
 * the closed text: compiling it would corroborate served rows from a source that is no longer a
 * source. This is the READ half of the revival rule — the caller that wants the source back
 * re-registers it, and `registerDocumentRow` clears the mark on the row its path addresses.
 */
export async function findDocument(
  tx: Database,
  stackId: string,
  docId: string,
): Promise<DocumentRow | undefined> {
  await bindCallerStack(tx, stackId, null);
  const rows = await tx.execute<DocumentRow>(sql`
    select sd.id, sd.stack_id, sd.filename, sd.storage_path,
           s.name as stack_name,
           s.synthesize_descriptions as stack_synthesize_default,
           s.ontology as stack_ontology,
           s.type_catalog as stack_type_catalog
    from stack_documents sd
    join stacks s on s.id = sd.stack_id
    where sd.id = ${docId} and sd.stack_id = ${stackId} and sd.forgotten_at is null
  `);
  return rows[0];
}

/**
 * Every identity the Stack already holds, for resolution before any write.
 *
 * Read before the candidate rows are written, in the same short transaction, so
 * identity resolution sees the graph as it was when this ingest started. The order
 * is explicit (`name, id`) rather than plan-dependent: `resolveIdentities` treats
 * two same-named rows as unresolvable, and a differently ordered list would make
 * that decision depend on the planner.
 *
 * ## No `retirementClause()`, because this read decides the key a WRITE uses
 *
 * `resolveIdentityKeys` turns this list into the `identity_key` every mention is WRITTEN with, so a
 * filtered list is a write decision made blind to what the Stack has already minted. A retired row
 * is kept (`db/migration_kg_retirement.sql`) and IS the identity; hiding it here makes the resolver
 * fall back to the key derived from the mention, and a subject the Stack already holds gains a
 * SECOND identity — silently, because the first one's rows and attribution have moved with the
 * forget. That is the fork S4, S28 and S43 forbid. Measured: a row keyed `acme corp` for the name
 * `Acme Corporation`, forgotten and then re-ingested, resolved `new` and wrote `acme corporation`
 * beside it; with the clause gone it resolves `matched` to `acme corp` and the write revives that
 * row. Identity is not a read-time property: LIVENESS decides what is served, and this list decides
 * what is written.
 *
 * @param tx - Transaction carrying the read.
 * @param stackId - Stack whose identities are read.
 * @returns One entry per entity row: its id, its stored key and its display name.
 */
export async function loadKnownIdentities(
  tx: Database,
  stackId: string,
): Promise<readonly KnownIdentity[]> {
  await bindCallerStack(tx, stackId, null);
  const rows = await tx.execute<{ id: string; identity_key: string; name: string }>(sql`
    select id, identity_key, name
    from ontology_entities
    where stack_id = ${stackId}
    order by name, id
  `);
  return rows.map((row) => ({ id: row.id, identityKey: row.identity_key, name: row.name }));
}

/** The text read from disk, already truncated for extraction. */
export interface LoadedText {
  readonly text: string;
  readonly truncated: boolean;
}

/**
 * The 415 body for bytes that are neither UTF-8 text nor a readable DOCX.
 *
 * Not exported: this module is its only consumer. The pinned oracle for the body is
 * a literal in `routes/ingest-failures.test.ts`, which is what makes a drift in the
 * wording visible instead of self-confirming.
 */
const NOT_TEXT_DETAIL =
  "Document is not UTF-8 text. This endpoint reads UTF-8 text and DOCX documents " +
  "only; convert the file to UTF-8 text before ingesting it.";

/**
 * The 415 body for a ZIP archive the DOCX converter refuses.
 *
 * Not exported, for the same reason as {@link NOT_TEXT_DETAIL}.
 */
const NOT_READABLE_DOCX_DETAIL =
  "Document is a ZIP archive, but not a readable DOCX (Office Open XML) document. " +
  "This endpoint reads UTF-8 text and DOCX documents only.";

/**
 * The text of some bytes: the UTF-8 decode, or a DOCX conversion when the bytes are a ZIP archive.
 *
 * Exported for `PUT /stacks/:stackId/documents/:documentId`, which holds the replacement bytes in
 * hand and must reach the same verdict on them that this module reaches on the stored file.
 *
 * @param raw - The bytes.
 * @returns The text, or the 415 detail explaining why there is none.
 */
export async function textOfBytes(raw: Uint8Array): Promise<Decoded> {
  return await decodeOrConvert(raw);
}

/** Either the text of some bytes, or the 415 body explaining why there is none. */
export type Decoded =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly detail: string };

/**
 * The stored bytes, or the 500 for a missing file.
 *
 * Kept separate from the decode so the missing-file case cannot be confused with a
 * format case: a file that is gone is an operator problem, never a 415.
 */
async function readStoredBytes(
  res: Response,
  document: DocumentRow,
): Promise<Uint8Array | undefined> {
  try {
    return await readFile(resolve(process.cwd(), document.storage_path));
  } catch (error) {
    if (isMissingFile(error)) {
      sendApiError(res, apiError(500, "Document file is missing on disk"));
      return undefined;
    }
    throw error;
  }
}

/**
 * Attempts the DOCX conversion, reporting a refusal as the 415 body it earns.
 *
 * A rejection from the converter means these bytes are not a readable Office Open XML
 * archive; every other outcome of the conversion is the text itself.
 */
async function convertArchive(raw: Uint8Array): Promise<Decoded> {
  try {
    return { ok: true, text: await convertDocxToMarkdown(raw) };
  } catch {
    return { ok: false, detail: NOT_READABLE_DOCX_DETAIL };
  }
}

/**
 * The text of these bytes: the UTF-8 decode, or a DOCX conversion when the bytes are
 * a ZIP archive.
 *
 * The UTF-8 arm is exactly the decode this endpoint always performed, so `.md` and
 * `.txt` behave identically. Only its FAILURE path gained a branch: a decode that
 * throws is either a zip container to convert or a file this surface cannot read.
 * Any other error is rethrown untouched.
 */
async function decodeOrConvert(raw: Uint8Array): Promise<Decoded> {
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(raw) };
  } catch (error) {
    if (!isDecodeError(error)) {
      throw error;
    }
  }
  if (!hasZipSignature(raw)) {
    return { ok: false, detail: NOT_TEXT_DETAIL };
  }
  return convertArchive(raw);
}

/**
 * The extraction-time tail: the on-disk file keeps every byte, the text is cut here.
 *
 * @param text - The document text, whole.
 * @returns The text the extractor reads, and whether it was cut.
 */
export function truncateForExtraction(text: string): LoadedText {
  if (text.length > MAX_EXTRACTION_CHARS) {
    return { text: text.slice(0, MAX_EXTRACTION_CHARS), truncated: true };
  }
  return { text, truncated: false };
}

/**
 * Reads the stored file as text, truncating for extraction only.
 *
 * `truncated` reports whether the text exceeded the limit; the on-disk file keeps
 * every byte. Sends the 500/415 itself and returns `undefined` when it cannot
 * produce text, so the caller just stops.
 */
export async function readDocumentText(
  res: Response,
  document: DocumentRow,
): Promise<LoadedText | undefined> {
  const raw = await readStoredBytes(res, document);
  if (raw === undefined) {
    return undefined;
  }
  const decoded = await textOfBytes(raw);
  if (!decoded.ok) {
    sendApiError(res, apiError(415, decoded.detail));
    return undefined;
  }
  return truncateForExtraction(decoded.text);
}
