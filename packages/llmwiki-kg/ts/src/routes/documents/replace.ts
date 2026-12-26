/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace.ts
 * @description `PUT /stacks/:stackId/documents/:documentId` (S2, S3, S4): replace a source in place,
 * keeping the `documentId`, the stored filename and the storage path.
 *
 * ## The stages, and why the two transactions are separated by the provider stage
 *
 * 1. PARSE — the multipart form, the path parameters and the `file` field (no database).
 * 2. READ — every refusal check in a transaction that writes nothing: the Stack, the byte bounds,
 *    the document, its supersession mark, the extension, the same-hash no-op and the hash collision.
 * 3. PROVIDER — the replacement bytes are decoded the way the ingest route decodes a stored file and
 *    then embedded and extracted with NO transaction open (S44). A blank provider configuration is
 *    refused before the call and a provider failure after it, both as the one
 *    `503 provider_unavailable` refusal (`provider-failure-refusal.ts`); `LlmBudgetExhaustedError`
 *    keeps escaping to the terminal error middleware's `502`.
 * 4. WRITE — one transaction: chunks in place, surplus chunk rows deleted, the source's ledger
 *    forgotten, the new content's subjects declared, the stale ones reconciled, the row updated,
 *    and the bytes written to the stored path ONLY for a Class I upload document. A Class II
 *    source document never writes to `storage_path`: its bytes are used in memory for the same
 *    chunk/extract/reconcile act and persisted into the live `wiki.source_documents` row, so its
 *    200 always reports `wikiSource: "updated"`; when no live row exists (or the injected default
 *    port answers `false`) the route refuses `409 source_not_updatable` before the provider runs,
 *    and the same refusal rolls back a write whose corpus row vanished after the probe.
 * 5. ASSESS — for a Class II source document ONLY, and with NO transaction open: the assessment
 *    and the classification of the AFFECTED DOCUMENT (`replace-assessment.ts`), so the findings
 *    appear without a second call. Their outcome is the additive, optional `assessment` member of
 *    the 200 body; a failure there is reported on that member and logged, NEVER turned into a 5xx,
 *    because the replacement has already committed.
 *
 * ## Why the route opens its own transactions instead of taking `wrap`
 *
 * Stage 3 calls a provider. A request-scoped transaction would sit open across it for the whole
 * handler, which is the one shape S44 forbids and the reason the compile route — the other route in
 * this app that always calls a provider — takes a bounded runner instead of `wrap`. Every refusal is
 * still decided before any write, so nothing a refusal touches is ever written.
 *
 * ## The same-hash no-op
 *
 * If the replacement bytes hash to the document's current `source_hash`, the request is not a
 * replacement at all: nothing is written, no chunk is touched, no provider is called, no assessment
 * runs (the `assessment` member stays absent), and the answer is the current stored chunk count
 * with an empty `retiredEdges`. A client that retries a PUT it is unsure about therefore cannot
 * re-extract, re-retire, re-embed or re-assess anything.
 */
import type { NextFunction, Request, Response } from "express";

import type { UploadedFile } from "../../core/files.js";
import { contradictionRuntime } from "../../core/lint/contradiction-runtime.js";
import type { ContradictionRuntime } from "../../core/lint/contradiction-runtime.js";
import { truncateForExtraction, textOfBytes } from "../ingest/request.js";
import type { ReplacementExtraction } from "../ingest/replace-extraction.js";
import { extractReplacement } from "../ingest/replace-extraction.js";
import type { TransactionRunner } from "../../db.js";
import { classificationRuntime } from "../ingest/classify-stage.js";
import type { ClassificationRuntime } from "../ingest/classify-stage.js";
import type { ReplaceAssessmentDto, WikiSourceState } from "../../dto.js";
import { DocumentReplaceResponse } from "../../dto.js";
import type { RetiredEdgeRef } from "../../core/document-reconciliation.js";
import { sendValidationError } from "./params.js";
import { assessReplacement } from "./replace-assessment.js";
import {
  sendReplaceRefusal,
  sourceNotUpdatableRefusal,
  SourceNotUpdatableError,
} from "./replace-error.js";
import { prepareReplacement } from "./replace-request.js";
import {
  missingProviderEnv,
  providerConfigRefusal,
  providerFailureRefusal,
} from "./provider-failure-refusal.js";
import { resolveTarget } from "./replace-target.js";
import type { ReplacementTarget } from "./replace-target.js";
import type { WikiSourceProbe, WikiSourceUpdate } from "./replace-wiki-source.js";
import type { ReplacementOutcome } from "./replace-write.js";
import { writeReplacement } from "./replace-write.js";

/** The replacement bytes decoded twice over: the full document text, and the cut extraction text. */
interface DecodedReplacement {
  /** The whole decoded text — what the wiki corpus row receives. */
  readonly fullText: string;
  /** The text the provider sees, cut at the ingest limit. */
  readonly extractionText: string;
}

/**
 * Decodes the replacement bytes the way the ingest route decodes a stored file.
 *
 * A body that is neither UTF-8 text nor a readable DOCX cannot be chunked or extracted, so it is
 * refused as `invalid_file` (422) with the ingest route's own sentence, before any provider call or
 * write. The on-disk bytes keep every byte; only the extraction text is cut at the ingest limit,
 * while the wiki corpus keeps the whole decode (S3).
 *
 * @param res - The response a refusal is written to.
 * @param data - The replacement bytes.
 * @returns Both texts, or `undefined` once the refusal went out.
 */
async function decodedReplacement(
  res: Response,
  data: Uint8Array,
): Promise<DecodedReplacement | undefined> {
  const decoded = await textOfBytes(data);
  if (!decoded.ok) {
    sendReplaceRefusal(res, { status: 422, code: "invalid_file", detail: decoded.detail });
    return undefined;
  }
  return {
    fullText: decoded.text,
    extractionText: truncateForExtraction(decoded.text).text,
  };
}

/**
 * The provider stage with no transaction open: chunk, embed and extract the new bytes (S44).
 *
 * A blank provider configuration is refused BEFORE the call, and a provider failure is mapped to
 * the same `503 provider_unavailable` refusal, so neither escapes as a generic 500 nor answers the
 * client a provider's own status (S1, S2). An error the refusal helper does not name keeps
 * propagating to Express's error handler, exactly as before.
 *
 * @param res - The response a refusal is written to.
 * @param target - What the read transaction resolved.
 * @param text - The replacement text the provider sees.
 * @returns The extraction, or `undefined` once the refusal went out.
 */
async function extractFor(
  res: Response,
  target: ReplacementTarget,
  text: string,
): Promise<ReplacementExtraction | undefined> {
  const missing = missingProviderEnv();
  if (missing !== null) {
    sendReplaceRefusal(res, providerConfigRefusal(missing));
    return undefined;
  }
  try {
    return await extractReplacement({
      stackId: target.stackId,
      documentId: target.documentId,
      text,
      stackName: target.stackName,
      ontology: target.ontology,
    });
  } catch (error: unknown) {
    const refusal = providerFailureRefusal(error);
    if (refusal === null) throw error;
    sendReplaceRefusal(res, refusal);
    return undefined;
  }
}

/**
 * The 200 body: the DTO validated at the boundary, in its declared key order.
 *
 * `assessment` is the last member and only present when the post-commit step had something to
 * measure: the same-hash no-op and a deployment that configured neither runtime keep the body
 * byte-identical to the one every earlier client was built against.
 *
 * @param res - The response to write.
 * @param documentId - The document that was replaced (or was already identical).
 * @param sourceHash - The SHA-256 of the stored bytes.
 * @param chunks - The stored chunk count the body reports.
 * @param retiredEdges - The relationships this act retired, in the reconciliation's order.
 * @param wikiSource - What happened to the document's wiki corpus row.
 * @param assessment - The post-commit assessment's outcome, or `undefined` when none was measured.
 */
function sendReplaced(
  res: Response,
  documentId: string,
  sourceHash: string,
  chunks: number,
  retiredEdges: readonly RetiredEdgeRef[],
  wikiSource: WikiSourceState,
  assessment?: ReplaceAssessmentDto,
): void {
  res.status(200).json(
    DocumentReplaceResponse.parse({
      documentId,
      sourceHash,
      chunks,
      retiredEdges,
      wikiSourceUpdated: wikiSource === "updated",
      wikiSource,
      ...(assessment === undefined ? {} : { assessment }),
    }),
  );
}

/**
 * The post-commit assessment of the affected document, for a Class II source document only.
 *
 * Runs AFTER the replacement's write transaction committed, with no transaction open, and never
 * rejects: a failure of this step is reported on the 200 body rather than raised. The runtime
 * FACTORIES are handed over unresolved on purpose — reading the JEV environment can throw on a
 * malformed value, and that throw must be caught by the guarded step, never escape as a 5xx after
 * the replacement committed.
 *
 * @param target - What the read transaction resolved.
 * @param extracted - What the provider stage produced.
 * @param outcome - What the committed write declared.
 * @param deps - The injected collaborators, which carry the two runtime factories.
 * @returns The member to publish, or `undefined` when nothing was measured or the class is I.
 */
async function postCommitAssessment(
  target: ReplacementTarget,
  extracted: ReplacementExtraction,
  outcome: ReplacementOutcome,
  deps: ReplaceDocumentDependencies,
): Promise<ReplaceAssessmentDto | undefined> {
  if (target.documentClass !== "source") return undefined;
  return await assessReplacement({
    stackId: target.stackId,
    documentId: target.documentId,
    run: deps.run,
    declaration: outcome.declaration,
    extraction: extracted.extraction,
    chunks: extracted.chunks,
    ontology: target.ontology,
    resolveClassification: deps.classification ?? classificationRuntime,
    resolveContradictions: deps.contradictions ?? contradictionRuntime,
  });
}

/**
 * Runs the write transaction, mapping the belt-and-braces Class II corpus-vanished failure back to
 * `undefined` (the caller answers the same `409 source_not_updatable`), rethrowing everything else.
 *
 * @param run - How this deployment opens the write transaction.
 * @param target - What the read transaction resolved.
 * @param file - The validated replacement file.
 * @param extracted - The provider stage's output.
 * @param content - The full decoded replacement text.
 * @param wikiSourceUpdate - The wiki-corpus collaborator the router resolved.
 * @returns The outcome, or `undefined` when the route must answer `source_not_updatable`.
 */
async function writeAccepted(
  run: TransactionRunner,
  target: ReplacementTarget,
  file: UploadedFile,
  extracted: ReplacementExtraction,
  content: string,
  wikiSourceUpdate: WikiSourceUpdate,
): Promise<ReplacementOutcome | undefined> {
  try {
    return await run((tx) =>
      writeReplacement(tx, { target, file, extracted, content, wikiSourceUpdate }),
    );
  } catch (error: unknown) {
    if (error instanceof SourceNotUpdatableError) return undefined;
    throw error;
  }
}

/**
 * Answers the accepted replacement's 200 body.
 *
 * @param res - The response to write.
 * @param target - What the read transaction resolved.
 * @param outcome - What the committed write produced.
 * @param assessment - The post-commit assessment's outcome, or `undefined` when none was measured.
 */
function sendAccepted(
  res: Response,
  target: ReplacementTarget,
  outcome: ReplacementOutcome,
  assessment: ReplaceAssessmentDto | undefined,
): void {
  sendReplaced(
    res,
    target.documentId,
    target.sourceHash,
    outcome.chunks,
    outcome.retiredEdges,
    outcome.wikiSource,
    assessment,
  );
}

/**
 * The accepted replacement: decode the bytes, run the provider stage, then the write transaction,
 * then the post-commit assessment of the affected document.
 *
 * @param res - The response.
 * @param file - The validated replacement file.
 * @param target - What the read transaction resolved.
 * @param deps - The injected runner and wiki-corpus collaborators.
 */
async function acceptedReplacement(
  res: Response,
  file: UploadedFile,
  target: ReplacementTarget,
  deps: ReplaceDocumentDependencies,
): Promise<void> {
  const decoded = await decodedReplacement(res, file.data);
  if (decoded === undefined) return;
  const extracted = await extractFor(res, target, decoded.extractionText);
  if (extracted === undefined) return;
  let outcome: ReplacementOutcome | undefined;
  try {
    outcome = await writeAccepted(
      deps.run,
      target,
      file,
      extracted,
      decoded.fullText,
      deps.wikiSourceUpdate,
    );
  } catch (error: unknown) {
    // A provider-shape fault the PERSISTING boundary refused (a vector the column cannot store) is
    // the same refusal the provider stage answers; the transaction rolled back, so nothing is stored.
    const refusal = providerFailureRefusal(error);
    if (refusal === null) throw error;
    sendReplaceRefusal(res, refusal);
    return;
  }
  if (outcome === undefined) {
    sendReplaceRefusal(res, sourceNotUpdatableRefusal(target.documentId));
    return;
  }
  const assessment = await postCommitAssessment(target, extracted, outcome, deps);
  sendAccepted(res, target, outcome, assessment);
}

/**
 * The handler body: parse, check, extract, write, answer.
 *
 * @param req - The replacement request.
 * @param res - The response.
 * @param deps - The injected runner and wiki-corpus collaborator.
 */
async function replaceDocument(
  req: Request,
  res: Response,
  deps: ReplaceDocumentDependencies,
): Promise<void> {
  const prepared = await prepareReplacement(req);
  if (prepared.kind === "validation") {
    sendValidationError(res, prepared.failure);
    return;
  }
  if (prepared.kind === "refusal") {
    sendReplaceRefusal(res, prepared.refusal);
    return;
  }
  const resolution = await deps.run((tx) => resolveTarget(tx, prepared, deps.wikiSourceProbe));
  if (resolution.kind === "refusal") {
    sendReplaceRefusal(res, resolution.refusal);
    return;
  }
  if (resolution.kind === "noop") {
    sendReplaced(
      res,
      prepared.prepared.documentId,
      resolution.sourceHash,
      resolution.chunks,
      [],
      "unchanged",
    );
    return;
  }
  await acceptedReplacement(res, prepared.prepared.file, resolution.target, deps);
}

/** The injected collaborators the replacement route needs. */
export interface ReplaceDocumentDependencies {
  /** How the route opens its two bounded transactions. */
  readonly run: TransactionRunner;
  /**
   * How the route reaches the wiki dimension's own corpus.
   *
   * Resolved by the router: the API host's real updater, or `noWikiCorpus` for the KG-only
   * deployment whose schema has no wiki corpus.
   */
  readonly wikiSourceUpdate: WikiSourceUpdate;
  /**
   * Read-only probe deciding whether a Class II document has a live wiki corpus row to persist the
   * replacement into. Resolved by the router: the API host's real probe, or the default that
   * answers `false` so a deployment with no wiki corpus refuses Class II with `source_not_updatable`.
   */
  readonly wikiSourceProbe: WikiSourceProbe;
  /**
   * How the route resolves the classification runtime of the post-commit step; absent falls back to
   * the environment's own answer ({@link classificationRuntime}), read per request.
   */
  readonly classification?: () => ClassificationRuntime | undefined;
  /**
   * How the route resolves the contradiction engine's runtime; absent falls back to the
   * environment's own answer ({@link contradictionRuntime}), read per request.
   */
  readonly contradictions?: () => ContradictionRuntime | undefined;
}

/**
 * Builds the handler.
 *
 * Errors that are not refusals reach Express's error handler (`next`), the same way the compile
 * route reports them, and only when nothing has been sent yet.
 *
 * @param deps - The injected runner and wiki-corpus collaborator.
 * @returns The Express handler for `PUT /stacks/:stackId/documents/:documentId`.
 */
export function createReplaceHandler(deps: ReplaceDocumentDependencies): (
  req: Request,
  res: Response,
  next: NextFunction,
) => void {
  return (req, res, next) => {
    void replaceDocument(req, res, deps).catch((error: unknown) => {
      if (!res.headersSent) next(error);
    });
  };
}
