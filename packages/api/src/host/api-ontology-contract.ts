/**
 * @file packages/api/src/host/api-ontology-contract.ts
 * @description The `ontology_contract` query parameter of `POST /api/ingest`: read it the way
 * this mount reads `?stackId=`, validate it with the knowledge-graph package's OWN validator, and
 * settle the EFFECTIVE contract the 202 and the job snapshot publish.
 *
 * ## Why this lives in its own module
 *
 * `packages/api/src/host/api.ts` is far past the 400-line file limit on the frozen baseline, so
 * a new concern earns its own file rather than a few more lines there — the same reason
 * `api-retraction.ts` and `api-resolutions.ts` exist beside it. This module owns ONE question and
 * nothing else: what contract does this request run under?
 *
 * ## The parameter, its values, and the divergence with KG
 *
 * `ontology_contract` is the admission contract of the graph extraction, spelled exactly as the
 * per-document KG routes spell it (`INGEST_CONTRACTS`, `routes/ingest/models.ts`):
 *
 * - `open`    — the declaration ORIENTS the model; a candidate outside it is admitted with the
 *               type and predicate the model proposed (`graph-extraction.ts:264`).
 * - `strict`  — the declaration is an admission filter: a refused triplet is DROPPED.
 * - `persist` — the declaration is enforced, and the refused triplet is KEPT carrying its class.
 *
 * ABSENT SETTLES TO `persist`, AND THAT IS A DELIBERATE DIVERGENCE FROM KG. KG defaults `open`
 * (`routes/ingest/request.ts:183`); this route defaults to `persist` because that is what the host
 * path ALREADY DOES today: with no contract the extractor's only branch (`graph-extraction.ts:264`)
 * is not taken, so extraction enforces the declaration and keeps what it refuses. Changing the
 * default to `open` would change every existing caller's graph unasked, so "identical to today"
 * wins; the value is named `persist` because that is the contract whose behaviour today's run
 * already has. `odd/tasks/ingest-ontology-contract.md` L3 records the decision.
 *
 * ## The LAST occurrence wins
 *
 * A repeated parameter takes its last occurrence, matching KG's `queryValue`
 * (`routes/ingest/request.ts:63-69`) and the measured FastAPI behaviour. `URLSearchParams.get`
 * would take the FIRST, so this reads `getAll` and takes the tail.
 *
 * ## Invalid input answers KG's 422 — a documented exception on this mount
 *
 * Every refusal this mount writes uses `writeJsonError`'s `{ error: { code, message } }` envelope;
 * THIS route answers FastAPI's `422 {"detail": [...]}` instead, because the message must be KG's
 * own for the same parameter: reusing `OntologyContractQuery` and `toFastApiValidationError`
 * through the sanctioned relative deep import (precedent `api-source-identity-read.ts:74`) is what
 * keeps a client from having to know a second wording. The host surface has no other 422 and this
 * is not a precedent for one.
 *
 * ## Nothing is accepted and ignored
 *
 * The settlement happens while the request is read, BEFORE any Stack lookup, job, or row: an
 * invalid value therefore leaves the registry and the database exactly as they were.
 */
import type { IncomingMessage, ServerResponse } from "http";
import { writeJson } from "@repo/wiki/viewer-respond";
import type { IngestJob, IngestOntologyContract } from "@repo/wiki/job-types";
import { IngestQuery } from "../../../llmwiki-kg/ts/src/routes/ingest/models.js";
import { toFastApiValidationError } from "../../../llmwiki-kg/ts/src/errors.js";

/** The query parameter's spelling, shared by the reader and the 422 it may write. */
const QUERY_NAME = "ontology_contract";

/**
 * What an absent parameter means on this route: today's behaviour, named.
 *
 * Exported rather than inlined so the 202, the snapshot and the sync path cannot spell three
 * different defaults; see the file header for why it is `persist` and not KG's `open`.
 */
export const DEFAULT_ONTOLOGY_CONTRACT: IngestOntologyContract = "persist";

/**
 * The raw value a request carries for the parameter, or `undefined` when it names none.
 *
 * @param req - Incoming request, for its query string.
 * @returns The LAST occurrence as written (undecoded empty string when it was present but blank),
 *   or `undefined` when the parameter is absent.
 */
function rawOntologyContract(req: IncomingMessage): unknown {
  const values = new URL(req.url ?? "/", "http://localhost").searchParams.getAll(QUERY_NAME);
  return values.at(-1);
}

/**
 * Settle the EFFECTIVE contract for one ingest request, answering a 422 when the value is invalid.
 *
 * @param req - Incoming request, for its query string.
 * @param res - Response the validation refusal is written to.
 * @returns The effective contract, or `undefined` when a response was already sent (in which case
 *   the caller must stop: nothing may be created for a request this refused).
 */
export function settleOntologyContract(
  req: IncomingMessage,
  res: ServerResponse,
): IngestOntologyContract | undefined {
  const raw = rawOntologyContract(req);
  if (raw === undefined) return DEFAULT_ONTOLOGY_CONTRACT;
  // Validated through KG's OWN object schema, not its bare `OntologyContractQuery`: the mapper
  // reads `loc` and `input` out of the issue's PATH, so a bare enum answers `loc: ["query"]` and
  // the whole root object as `input` where KG answers the parameter's own loc and value. The
  // object wrapper IS `IngestQuery`, so the body below is byte-for-byte what the KG route sends.
  const parsed = IngestQuery.safeParse({ [QUERY_NAME]: raw });
  if (parsed.success) return parsed.data.ontology_contract ?? DEFAULT_ONTOLOGY_CONTRACT;
  const failure = toFastApiValidationError(parsed.error, "query", { [QUERY_NAME]: raw });
  writeJson(res, failure.status, failure.body);
  return undefined;
}

/**
 * The request a retry of a stored job re-runs: the same source, under the contract the snapshot
 * publishes.
 *
 * A snapshot that says `strict` beside a retry that ran `persist` is the accepted-and-ignored
 * defect S1 forbids, so the contract comes from the STORED row rather than from the retry request
 * (which carries no query parameter of its own). A legacy row has no contract and settles to the
 * same default a fresh request without the parameter gets.
 *
 * @param job - The stored snapshot the retry addresses.
 * @param stackId - The Stack the retry writes into.
 * @returns The request `acceptAsyncIngest` takes.
 */
export function retryRequestOf(
  job: Pick<IngestJob, "source" | "ontologyContract">,
  stackId: string,
): { readonly source: string; readonly stackId: string; readonly ontologyContract?: IngestOntologyContract } {
  return {
    source: job.source,
    stackId,
    ...(job.ontologyContract === undefined ? {} : { ontologyContract: job.ontologyContract }),
  };
}
