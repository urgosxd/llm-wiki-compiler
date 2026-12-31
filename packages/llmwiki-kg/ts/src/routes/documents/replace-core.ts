/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-core.ts
 * @description The transport-neutral replacement pipeline shared by `PUT
 * /stacks/:stackId/documents/:documentId` and the MCP `replace_document` tool: the same core, the
 * same refusal ordering, the same provider stage, the same write transaction and the same response
 * shape.
 *
 * ## The stages, and why the two transactions are separated by the provider stage
 *
 * 1. READ — every refusal check in a transaction that writes nothing: the Stack, the byte bounds,
 *    the document, its supersession mark, the extension, the same-hash no-op and the hash collision
 *    (`replace-target.ts`). A refused replacement costs no embedding, no extraction call and no
 *    write.
 * 2. PROVIDER — the replacement bytes are decoded the way the ingest route decodes a stored file and
 *    then embedded and extracted with NO transaction open (S44). A blank provider configuration is
 *    refused before the call and a provider failure after it, both as the one
 *    `503 provider_unavailable` refusal (`provider-failure-refusal.ts`);
 *    `LlmBudgetExhaustedError` keeps escaping to the terminal error middleware's `502`.
 * 3. WRITE — one transaction (`replace-write.ts`): chunks in place, surplus chunk rows deleted, the
 *    source's ledger forgotten, the new content's subjects declared, the stale ones reconciled, the
 *    row updated, the bytes written to the stored path ONLY for a Class I upload document, and the
 *    live wiki corpus row updated through the injected port. A Class II document's bytes are
 *    persisted into that corpus row; when no live row exists the core refuses
 *    `409 source_not_updatable` before the provider runs, and the same refusal rolls back a write
 *    whose corpus row vanished after the probe.
 * 4. ASSESS — for a Class II source document ONLY, and with NO transaction open: the assessment and
 *    the classification of the AFFECTED DOCUMENT (`replace-assessment.ts`). Its outcome is the
 *    additive, optional `assessment` member of the 200 body; a failure there is reported on that
 *    member and logged, NEVER turned into a 5xx, because the replacement has already committed.
 *
 * ## Why the core returns a result instead of writing a response
 *
 * The HTTP route answers through Express and the MCP tool answers through a `CallToolResult`; the
 * only difference between them is that translation. Everything before it — the refusal order, the
 * provider mapping, the write transaction, the post-commit assessment and the `DocumentReplaceResponse`
 * shape — lives here once, so the two transports cannot disagree about any of it.
 */
import type { UploadedFile } from "../../core/files.js";
import { contradictionRuntime } from "../../core/lint/contradiction-runtime.js";
import type { ContradictionRuntime } from "../../core/lint/contradiction-runtime.js";
import type { ReconciliationAct, RetiredEdgeRef } from "../../core/document-reconciliation.js";
import type { TransactionRunner } from "../../db.js";
import type { ReplaceAssessmentDto, WikiSourceState } from "../../dto.js";
import { DocumentReplaceResponse } from "../../dto.js";
import { classificationRuntime } from "../ingest/classify-stage.js";
import type { ClassificationRuntime } from "../ingest/classify-stage.js";
import type { ReplacementExtraction } from "../ingest/replace-extraction.js";
import { extractReplacement } from "../ingest/replace-extraction.js";
import { textOfBytes, truncateForExtraction } from "../ingest/request.js";
import {
  missingProviderEnv,
  providerConfigRefusal,
  providerFailureRefusal,
} from "./provider-failure-refusal.js";
import { assessReplacement } from "./replace-assessment.js";
import {
  sourceNotUpdatableRefusal,
  SourceNotUpdatableError,
} from "./replace-error.js";
import type { ReplaceRefusal } from "./replace-error.js";
import { resolveTarget } from "./replace-target.js";
import type { ReplacementTarget } from "./replace-target.js";
import type { WikiSourceProbe, WikiSourceUpdate } from "./replace-wiki-source.js";
import type { ReplacementOutcome } from "./replace-write.js";
import { writeReplacement } from "./replace-write.js";

/** The injected collaborators the replacement core needs. */
export interface ReplaceDocumentDependencies {
  /** How the core opens its two bounded transactions. */
  readonly run: TransactionRunner;
  /**
   * How the core reaches the wiki dimension's own corpus.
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
   * How the core resolves the classification runtime of the post-commit step; absent falls back to
   * the environment's own answer ({@link classificationRuntime}), read per request.
   */
  readonly classification?: () => ClassificationRuntime | undefined;
  /**
   * How the core resolves the contradiction engine's runtime; absent falls back to the
   * environment's own answer ({@link contradictionRuntime}), read per request.
   */
  readonly contradictions?: () => ContradictionRuntime | undefined;
}

/** A replacement request that passed the transport's own parse-level checks. */
export interface ReplaceCoreInput {
  readonly stackId: string;
  readonly documentId: string;
  readonly file: UploadedFile;
  /** The act the reconciliation records; absent keeps the route's own `REPLACE_ACT`. */
  readonly act?: ReconciliationAct;
}

/** The `DocumentReplaceResponse` body, validated at the boundary in its declared key order. */
export type ReplaceResponseBody = ReturnType<typeof DocumentReplaceResponse.parse>;

/** What the core answers: a coded refusal, or the complete 200 body. */
export type ReplaceCoreResult =
  | { readonly kind: "refused"; readonly refusal: ReplaceRefusal }
  | { readonly kind: "replaced"; readonly body: ReplaceResponseBody };

/** The replacement bytes decoded twice over: the full document text, and the cut extraction text. */
interface DecodedReplacement {
  /** The whole decoded text — what the wiki corpus row receives. */
  readonly fullText: string;
  /** The text the provider sees, cut at the ingest limit. */
  readonly extractionText: string;
}

/** What decoding answered: both texts, or the `invalid_file` refusal. */
type DecodeOutcome =
  | { readonly ok: true; readonly decoded: DecodedReplacement }
  | { readonly ok: false; readonly refusal: ReplaceRefusal };

/** What the provider stage answered: the extraction, or a coded refusal. */
type ExtractionOutcome =
  | { readonly ok: true; readonly extracted: ReplacementExtraction }
  | { readonly ok: false; readonly refusal: ReplaceRefusal };

/**
 * Decodes the replacement bytes the way the ingest route decodes a stored file.
 *
 * A body that is neither UTF-8 text nor a readable DOCX cannot be chunked or extracted, so it is
 * refused as `invalid_file` (422) with the ingest route's own sentence, before any provider call or
 * write. The on-disk bytes keep every byte; only the extraction text is cut at the ingest limit,
 * while the wiki corpus keeps the whole decode (S3).
 *
 * @param data - The replacement bytes.
 * @returns Both texts, or the coded refusal.
 */
async function decodeInput(data: Uint8Array): Promise<DecodeOutcome> {
  const decoded = await textOfBytes(data);
  if (!decoded.ok) {
    return {
      ok: false,
      refusal: { status: 422, code: "invalid_file", detail: decoded.detail },
    };
  }
  return {
    ok: true,
    decoded: {
      fullText: decoded.text,
      extractionText: truncateForExtraction(decoded.text).text,
    },
  };
}

/**
 * The provider stage with no transaction open: chunk, embed and extract the new bytes (S44).
 *
 * A blank provider configuration is refused BEFORE the call, and a provider failure is mapped to
 * the same `503 provider_unavailable` refusal, so neither escapes as a generic 500 nor answers the
 * client a provider's own status (S1, S2). An error the refusal helper does not name keeps
 * propagating to the caller, exactly as before.
 *
 * @param target - What the read transaction resolved.
 * @param text - The replacement text the provider sees.
 * @returns The extraction, or the coded refusal.
 */
async function extractInput(
  target: ReplacementTarget,
  text: string,
): Promise<ExtractionOutcome> {
  const missing = missingProviderEnv();
  if (missing !== null) return { ok: false, refusal: providerConfigRefusal(missing) };
  try {
    const extracted = await extractReplacement({
      stackId: target.stackId,
      documentId: target.documentId,
      filename: target.filename,
      text,
      stackName: target.stackName,
      ontology: target.ontology,
    });
    return { ok: true, extracted };
  } catch (error: unknown) {
    const refusal = providerFailureRefusal(error);
    if (refusal === null) throw error;
    return { ok: false, refusal };
  }
}

/**
 * The `DocumentReplaceResponse` body, validated at the boundary, in its declared key order.
 *
 * `assessment` is the last member and only present when the post-commit step had something to
 * measure: the same-hash no-op and a deployment that configured neither runtime keep the body
 * byte-identical to the one every earlier client was built against.
 *
 * @param documentId - The document that was replaced (or was already identical).
 * @param sourceHash - The SHA-256 of the stored bytes.
 * @param chunks - The stored chunk count the body reports.
 * @param retiredEdges - The relationships this act retired, in the reconciliation's order.
 * @param wikiSource - What happened to the document's wiki corpus row.
 * @param assessment - The post-commit assessment's outcome, or `undefined` when none was measured.
 * @returns The validated response body.
 */
function replacedBody(
  documentId: string,
  sourceHash: string,
  chunks: number,
  retiredEdges: readonly RetiredEdgeRef[],
  wikiSource: WikiSourceState,
  assessment?: ReplaceAssessmentDto,
): ReplaceResponseBody {
  return DocumentReplaceResponse.parse({
    documentId,
    sourceHash,
    chunks,
    retiredEdges,
    wikiSourceUpdated: wikiSource === "updated",
    wikiSource,
    ...(assessment === undefined ? {} : { assessment }),
  });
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
 * @param input - The checked request.
 * @param target - What the read transaction resolved.
 * @param extracted - The provider stage's output.
 * @param content - The full decoded replacement text.
 * @param deps - The injected runner and wiki-corpus collaborator.
 * @returns The outcome, or `undefined` when the core must answer `source_not_updatable`.
 */
async function writeAccepted(
  input: ReplaceCoreInput,
  target: ReplacementTarget,
  extracted: ReplacementExtraction,
  content: string,
  deps: ReplaceDocumentDependencies,
): Promise<ReplacementOutcome | undefined> {
  try {
    return await deps.run((tx) =>
      writeReplacement(tx, {
        target,
        file: input.file,
        extracted,
        content,
        wikiSourceUpdate: deps.wikiSourceUpdate,
        ...(input.act === undefined ? {} : { act: input.act }),
      }),
    );
  } catch (error: unknown) {
    if (error instanceof SourceNotUpdatableError) return undefined;
    throw error;
  }
}

/**
 * The written outcome, or the refusal the write stage answers: a provider-shape failure the
 * persisting boundary refused (a vector the column cannot store) maps to the same refusal the
 * provider stage answers, and a Class II corpus row that vanished after the probe maps to
 * `source_not_updatable`. Both leave the transaction rolled back, so nothing is stored.
 *
 * @param input - The checked request.
 * @param target - What the read transaction resolved.
 * @param extracted - The provider stage's output.
 * @param content - The full decoded replacement text.
 * @param deps - The injected runner and wiki-corpus collaborators.
 * @returns The committed outcome, or the coded refusal.
 */
async function writeOrRefuse(
  input: ReplaceCoreInput,
  target: ReplacementTarget,
  extracted: ReplacementExtraction,
  content: string,
  deps: ReplaceDocumentDependencies,
): Promise<
  | { readonly ok: true; readonly outcome: ReplacementOutcome }
  | { readonly ok: false; readonly refusal: ReplaceRefusal }
> {
  let outcome: ReplacementOutcome | undefined;
  try {
    outcome = await writeAccepted(input, target, extracted, content, deps);
  } catch (error: unknown) {
    const refusal = providerFailureRefusal(error);
    if (refusal === null) throw error;
    return { ok: false, refusal };
  }
  if (outcome === undefined) {
    return { ok: false, refusal: sourceNotUpdatableRefusal(target.documentId) };
  }
  return { ok: true, outcome };
}

/**
 * The complete 200 body for an accepted replacement, in the DTO's declared key order.
 *
 * @param target - What the read transaction resolved.
 * @param outcome - What the committed write produced.
 * @param assessment - The post-commit assessment's outcome, or `undefined` when none was measured.
 * @returns The replaced result carrying the validated body.
 */
function replacedResult(
  target: ReplacementTarget,
  outcome: ReplacementOutcome,
  assessment: ReplaceAssessmentDto | undefined,
): ReplaceCoreResult {
  return {
    kind: "replaced",
    body: replacedBody(
      target.documentId,
      target.sourceHash,
      outcome.chunks,
      outcome.retiredEdges,
      outcome.wikiSource,
      assessment,
    ),
  };
}

/**
 * The accepted replacement: decode the bytes, run the provider stage, then the write transaction,
 * then the post-commit assessment of the affected document.
 *
 * @param input - The checked request.
 * @param target - What the read transaction resolved.
 * @param deps - The injected runner and wiki-corpus collaborators.
 * @returns The refused result or the complete 200 body.
 */
async function acceptedReplacement(
  input: ReplaceCoreInput,
  target: ReplacementTarget,
  deps: ReplaceDocumentDependencies,
): Promise<ReplaceCoreResult> {
  const decoded = await decodeInput(input.file.data);
  if (!decoded.ok) return { kind: "refused", refusal: decoded.refusal };
  const extracted = await extractInput(target, decoded.decoded.extractionText);
  if (!extracted.ok) return { kind: "refused", refusal: extracted.refusal };
  const written = await writeOrRefuse(
    input,
    target,
    extracted.extracted,
    decoded.decoded.fullText,
    deps,
  );
  if (!written.ok) return { kind: "refused", refusal: written.refusal };
  const assessment = await postCommitAssessment(
    target,
    extracted.extracted,
    written.outcome,
    deps,
  );
  return replacedResult(target, written.outcome, assessment);
}

/**
 * Runs the replacement pipeline: check, decode, extract, write, assess, answer.
 *
 * The caller (HTTP route, MCP tool) owns only its own transport's request parsing and response
 * encoding. Every refusal and success below is decided here, in one order, for both transports.
 *
 * @param input - The parsed request: the two ids, the replacement bytes and the optional act.
 * @param deps - The injected runner and wiki-corpus collaborators.
 * @returns The refused result or the complete `DocumentReplaceResponse` body.
 */
export async function replaceDocumentCore(
  input: ReplaceCoreInput,
  deps: ReplaceDocumentDependencies,
): Promise<ReplaceCoreResult> {
  const prepared = {
    kind: "ready" as const,
    prepared: { stackId: input.stackId, documentId: input.documentId, file: input.file },
  };
  const resolution = await deps.run((tx) => resolveTarget(tx, prepared, deps.wikiSourceProbe));
  if (resolution.kind === "refusal") return { kind: "refused", refusal: resolution.refusal };
  if (resolution.kind === "noop") {
    return {
      kind: "replaced",
      body: replacedBody(
        input.documentId,
        resolution.sourceHash,
        resolution.chunks,
        [],
        "unchanged",
      ),
    };
  }
  return await acceptedReplacement(input, resolution.target, deps);
}
