/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-document-core.ts
 * @description The per-document compile phase shared by the single-document compile route
 * (`compile.ts`) and the whole-stack compile route (`compile-kg.ts`): read a document's stored
 * chunks, run the compile seam, and shape the per-document response payload.
 *
 * The seam itself is {@link compileChunks} (`compile-chunks.ts`); this module only owns the read
 * stage, the audit write that commits with the decisions, and the wire projection, so both routes
 * run the identical compile phase instead of two copies.
 */
import { sql } from "drizzle-orm";

import { loadStackCatalog } from "../../core/catalog/stack-catalog.js";
import { createChunkExtractionCachePort } from "../../core/chunk-extraction-cache.js";
import type { ChunkExtractionCacheSettings } from "../../core/chunk-extraction-cache.js";
import {
  documentChunksHash,
  documentCompileVersions,
  effectiveContentHash,
} from "../../core/extraction-versions.js";
import { DEFAULT_MAX_TRIPLETS_PER_CHUNK } from "../../core/graph-prompt.js";
import { extractionModelIdentity } from "../../core/llm/endpoints.js";
import { extractionGenerationIdentity } from "../../core/llm/extraction-generation.js";
import { strictSchemaEnabled } from "../../core/llm/strict-policy.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import type { Database } from "../../db.js";
import { writeIngestAudit } from "./audit.js";
import type { ClassificationAudit } from "./audit.js";
import type { ClassificationRuntime } from "./classify-stage.js";
import { compileChunks } from "./compile-chunks.js";
import type {
  CompileChunk,
  CompileInput,
  CompiledChunks,
  ContradictionOutcome,
  PreparedIngest,
  TransactionRunner,
} from "./compile-chunks.js";
import { CompileCore, CompileResult } from "./models.js";
import type { CompileCoreDto, CompileMode, CompileResultDto } from "./models.js";
import { resolveOntologyContract, resolveStackOntology } from "./ontology-contract.js";
import { findDocument } from "./request.js";
import type { IngestParams } from "./request.js";
import { stackTotals } from "./stack-totals.js";
import type { FindingReader } from "./verdict-gate.js";

/** What the read stage resolved for one compile. */
export interface CompileRead {
  /** What the seam needs about the document, and nothing about its body. */
  readonly input: CompileInput;
  /** The stored chunks, in `chunk_index` order. Never empty. */
  readonly chunks: readonly CompileChunk[];
}

/** The read stage's three answers, so a caller can choose its own refusal wording. */
export type DocumentCompileRead =
  | { readonly kind: "document-missing" }
  | { readonly kind: "no-chunks" }
  | ({ readonly kind: "ready" } & CompileRead);

/**
 * Reads one document's stored chunks, in order.
 *
 * @param tx - The read transaction; the tenant is bound from the path's `:stackId`.
 * @param params - The validated request, which names the Stack and the document.
 * @returns The chunks, ordered by `chunk_index`; empty when the document was never ingested.
 */
async function readStoredChunks(
  tx: Database,
  params: IngestParams,
): Promise<readonly CompileChunk[]> {
  await bindCallerStack(tx, params.stackId, null);
  const rows = await tx.execute<{
    document_id: string;
    stack_id: string;
    chunk_index: number;
    content: string;
    content_hash: string | null;
  }>(sql`
    select document_id, stack_id, chunk_index, content, content_hash
    from document_chunks
    where document_id = ${params.docId} and stack_id = ${params.stackId}
    order by chunk_index
  `);
  return rows.map((row) => ({
    documentId: row.document_id,
    stackId: row.stack_id,
    chunkIndex: row.chunk_index,
    content: row.content,
    contentHash: effectiveContentHash(row.content_hash, row.content),
  }));
}

/**
 * The opt-in L2 cache settings for one changed-mode compile: the injected port plus the version
 * tuple the ledger key already derived, so chunk keys and the ledger key can never disagree.
 *
 * @param run - How this deployment opens a short transaction for each cache read/write.
 * @param key - The document compile key carrying the three version identities.
 * @returns The cache settings the compile seam consumes.
 */
function chunkCacheFor(
  run: TransactionRunner,
  key: DocumentCompileKey,
): ChunkExtractionCacheSettings {
  return {
    port: createChunkExtractionCachePort(run),
    versions: {
      modelVersion: key.modelVersion,
      promptVersion: key.promptVersion,
      ontologyVersion: key.ontologyVersion,
    },
  };
}

/**
 * How many chunks one compile extracted from the provider (not reused from L2).
 *
 * @param compiled - What one compile seam run produced.
 * @returns The extracted chunk count, or every chunk when no cache was active.
 */
export function extractedChunksOf(
  compiled: Pick<CompiledChunks<unknown>, "prepared">,
): number {
  const processed = compiled.prepared.processed;
  return processed.cache?.extractedChunks ?? processed.chunks.length;
}

/**
 * How many chunks one compile reused without asking the provider (cache hits or an L1 skip).
 *
 * @param compiled - What one compile seam run produced.
 * @returns The reused chunk count, or zero when no cache was active.
 */
export function reusedChunksOf(
  compiled: Pick<CompiledChunks<unknown>, "prepared">,
): number {
  return compiled.prepared.processed.cache?.reusedChunks ?? 0;
}

/** The ledger identity of one document compile in `mode:"changed"`. */
export interface DocumentCompileKey {
  readonly chunksHash: string;
  readonly modelVersion: string;
  readonly promptVersion: string;
  readonly ontologyVersion: string;
}

/**
 * Computes the ledger key for one read document from the same ingredients the extraction uses:
 * the model identity, the prompt identity, the resolved ontology and the ordered chunk hashes.
 *
 * @param read - What the read stage resolved: the document row and its stored chunks.
 * @param params - The validated request, which carries the Stack, the document and the contract.
 * @returns The key the ledger is matched and written on.
 */
function documentCompileKey(read: CompileRead, params: IngestParams): DocumentCompileKey {
  const resolved = resolveStackOntology(read.input.document.stack_ontology);
  const versions = documentCompileVersions({
    model: extractionModelIdentity(),
    contract: resolveOntologyContract(params.ontologyContract, resolved.declared),
    strictSchema: strictSchemaEnabled(),
    maxTripletsPerChunk: DEFAULT_MAX_TRIPLETS_PER_CHUNK,
    stackName: read.input.document.stack_name,
    generation: extractionGenerationIdentity(),
    ontology: resolved.ontology,
  });
  const chunksHash = documentChunksHash(
    read.chunks.map((chunk) => effectiveContentHash(chunk.contentHash, chunk.content)),
  );
  return { ...versions, chunksHash };
}

/**
 * True when a ledger row exists for this exact key with the same chunks_hash.
 *
 * @param tx - The transaction carrying the read; the tenant is bound here.
 * @param params - The validated request naming the Stack and the document.
 * @param key - The version identity and chunks hash of this run.
 * @returns True when the document is unchanged and its LLM extraction may be skipped.
 */
async function isDocumentUnchanged(
  tx: Database,
  params: IngestParams,
  key: DocumentCompileKey,
): Promise<boolean> {
  await bindCallerStack(tx, params.stackId, null);
  const rows = await tx.execute<{ found: number }>(sql`
    select 1 as found from kg_document_compiles
    where stack_id = ${params.stackId}
      and document_id = ${params.docId}
      and chunks_hash = ${key.chunksHash}
      and model_version = ${key.modelVersion}
      and prompt_version = ${key.promptVersion}
      and ontology_version = ${key.ontologyVersion}
    limit 1
  `);
  return rows.length > 0;
}

/**
 * Upserts the ledger row of one committed compile.
 *
 * @param tx - The commit transaction; the tenant is bound here.
 * @param stackId - The Stack that owns the document.
 * @param documentId - The compiled document.
 * @param key - The version identity and chunks hash of this run.
 */
async function recordDocumentCompile(
  tx: Database,
  stackId: string,
  documentId: string,
  key: DocumentCompileKey,
): Promise<void> {
  await bindCallerStack(tx, stackId, null);
  await tx.execute(sql`
    insert into kg_document_compiles
      (stack_id, document_id, chunks_hash, model_version, prompt_version, ontology_version)
    values (${stackId}, ${documentId}, ${key.chunksHash}, ${key.modelVersion},
      ${key.promptVersion}, ${key.ontologyVersion})
    on conflict (stack_id, document_id, model_version, prompt_version, ontology_version)
    do update set chunks_hash = excluded.chunks_hash, compiled_at = now()
  `);
}

/** The changed-mode incremental state one compile read resolves before the seam runs. */
export interface IncrementalCompileState {
  readonly ledger?: DocumentCompileKey;
  readonly unchanged: boolean;
  readonly chunkCache?: ChunkExtractionCacheSettings;
}

/**
 * Resolves the `mode:"changed"` ledger key, unchanged verdict and L2 cache settings for one read.
 *
 * `mode:"all"` answers `{ unchanged: false }` with no ledger key and no cache, so neither level is
 * read or written on today's path.
 *
 * @param read - What the read stage resolved.
 * @param params - The validated request naming the Stack, document and contract.
 * @param run - How this deployment opens the short ledger read transaction.
 * @param mode - The request's compile mode.
 * @returns The ledger key, unchanged flag and optional cache settings.
 */
export async function incrementalCompileState(
  read: CompileRead,
  params: IngestParams,
  run: TransactionRunner,
  mode: CompileMode,
): Promise<IncrementalCompileState> {
  if (mode !== "changed") return { unchanged: false };
  const ledger = documentCompileKey(read, params);
  const unchanged = await run((tx) => isDocumentUnchanged(tx, params, ledger));
  return { ledger, unchanged, chunkCache: chunkCacheFor(run, ledger) };
}

/**
 * The single-document 200 payload for an unchanged `mode:"changed"` compile: zero extraction
 * counters, the stored chunk count, the Stack's unchanged totals, and no assessment — none ran.
 *
 * @param tx - The transaction carrying the read; the tenant is bound here.
 * @param read - What the read stage resolved.
 * @param params - The validated request.
 * @returns The validated `CompileResult` payload.
 */
export async function unchangedCompileResponse(
  tx: Database,
  read: CompileRead,
  params: IngestParams,
): Promise<CompileResultDto> {
  await bindCallerStack(tx, params.stackId, null);
  const totals = await stackTotals(tx, params.stackId);
  return CompileResult.parse({
    document_id: params.docId,
    chunks_read: read.chunks.length,
    entities_extracted: 0,
    entities_in_stack: totals.entities,
    relationships_extracted: 0,
    relationships_written: 0,
    relationships_in_stack: totals.relationships,
    descriptions_synthesized: false,
    extraction_pending: false,
    contradiction_assessment: "not-assessed",
    contradiction_findings: 0,
    contradiction_reason: null,
    contradiction_detail: null,
    reused_chunks: read.chunks.length,
    extracted_chunks: 0,
  });
}

/**
 * The read stage: the document row, its stored chunks and (when both exist) the Stack's catalog.
 *
 * The catalog is resolved LAST, after the missing/no-chunk answers, because resolving it is the
 * only step that can fail on a broken Stack declaration.
 *
 * @param tx - The read transaction the runner opened.
 * @param params - The validated request.
 * @returns The document's missing/no-chunk answer, or what phase two needs.
 */
export async function readDocumentForCompile(
  tx: Database,
  params: IngestParams,
): Promise<DocumentCompileRead> {
  const document = await findDocument(tx, params.stackId, params.docId);
  if (document === undefined) return { kind: "document-missing" };
  const chunks = await readStoredChunks(tx, params);
  if (chunks.length === 0) return { kind: "no-chunks" };
  const catalog = await loadStackCatalog(tx, params.stackId);
  return {
    kind: "ready",
    input: { document, catalog, truncated: false },
    chunks,
  };
}

/** Everything one document compile needs, once the read stage resolved its input. */
export interface DocumentCompileRequest {
  readonly read: CompileRead;
  readonly params: IngestParams;
  readonly run: TransactionRunner;
  readonly readFindings: FindingReader;
  readonly classification?: ClassificationRuntime;
  /** Present only in `mode:"changed"`: the ledger key this compile records in its commit tx. */
  readonly ledger?: DocumentCompileKey;
  /** Present only in `mode:"changed"`: the opt-in L2 chunk extraction cache. */
  readonly chunkCache?: ChunkExtractionCacheSettings;
  /** True only when the L1 ledger matches this document's chunks_hash and version tuple. */
  readonly unchanged?: boolean;
}

/**
 * Runs the compile seam for one already-read document.
 *
 * @param request - The read input, the validated request and the compile's collaborators.
 * @returns The compiled chunks and what the caller's last step produced.
 * @throws When the deterministic verdict over the written graph is `review`: the verdict gate's
 *   refusal propagates unchanged so each caller maps its own status.
 */
export async function runDocumentCompile(
  request: DocumentCompileRequest,
): Promise<CompiledChunks<CompileCoreDto>> {
  const { read, params, run, readFindings, classification, ledger, chunkCache, unchanged } = request;
  return compileChunks({
    chunks: read.chunks,
    input: read.input,
    params,
    run,
    readFindings,
    ...(classification === undefined ? {} : { classification }),
    ...(chunkCache === undefined ? {} : { chunkCache }),
    documentUnchanged: unchanged === true,
    ...(ledger === undefined
      ? {}
      : { recordLedger: (tx: Database) => recordDocumentCompile(tx, params.stackId, params.docId, ledger) }),
    commitWith: (tx, prepared, report) => finishCompile(tx, prepared, report),
  });
}

/**
 * The compile's last step: the audit blob and the response payload, in the transaction that
 * persists the classification.
 *
 * @param tx - The transaction the classification persistence opened.
 * @param prepared - What the stages before it produced.
 * @param classification - The section for this run, or the unconfigured one.
 * @returns The validated 200 payload.
 */
async function finishCompile(
  tx: Database,
  prepared: PreparedIngest,
  classification: ClassificationAudit,
): Promise<CompileCoreDto> {
  const { params, processed } = prepared;
  await bindCallerStack(tx, params.stackId, null);
  await writeIngestAudit(tx, params.docId, {
    ontology: processed.ontologyAudit,
    ...(processed.extractionAudit === undefined ? {} : { extraction: processed.extractionAudit }),
    ...(processed.openAudit === undefined ? {} : { open: processed.openAudit }),
    classification,
  });
  const totals = await stackTotals(tx, params.stackId);
  return CompileCore.parse({
    document_id: params.docId,
    chunks_read: processed.chunks.length,
    entities_extracted: processed.extraction.entities.length,
    entities_in_stack: totals.entities,
    relationships_extracted: processed.extraction.relationships.length,
    relationships_written: prepared.writtenRelationships,
    relationships_in_stack: totals.relationships,
    descriptions_synthesized: processed.shouldSynthesize,
    extraction_pending: false,
  });
}

/** The four additive assessment fields one compile result carries. */
type ContradictionWireFields = Pick<
  CompileResultDto,
  | "contradiction_assessment"
  | "contradiction_findings"
  | "contradiction_reason"
  | "contradiction_detail"
>;

/**
 * The additive fields one compile result carries about the semantic assessment.
 *
 * @param outcome - What the assessment reported, or why it reported nothing.
 * @returns The four fields to merge into the payload.
 */
function contradictionReport(outcome: ContradictionOutcome): ContradictionWireFields {
  if (outcome.kind === "skipped") {
    return {
      contradiction_assessment: "not-assessed",
      contradiction_findings: 0,
      contradiction_reason: null,
      contradiction_detail: null,
    };
  }
  if (outcome.kind === "not-assessed") {
    return {
      contradiction_assessment: "not-assessed",
      contradiction_findings: 0,
      contradiction_reason: outcome.reason,
      contradiction_detail: outcome.detail ?? null,
    };
  }
  return {
    contradiction_assessment: "assessed",
    contradiction_findings: outcome.persisted,
    contradiction_reason: null,
    contradiction_detail: null,
  };
}

/**
 * How many contradiction findings one run stored or refreshed (zero when not assessed).
 *
 * @param outcome - What the semantic assessment reported.
 * @returns The persisted finding count.
 */
export function persistedFindingCount(outcome: ContradictionOutcome): number {
  return outcome.kind === "assessed" ? outcome.persisted : 0;
}

/**
 * The single-document compile route's 200 payload: the committed core plus the assessment fields.
 *
 * @param compiled - What the seam produced, commit included.
 * @returns The validated payload in `CompileResult`'s declaration order.
 */
export function compileResponse(compiled: CompiledChunks<CompileCoreDto>): CompileResultDto {
  return CompileResult.parse({
    ...compiled.committed,
    ...contradictionReport(compiled.contradictions),
    reused_chunks: reusedChunksOf(compiled),
    extracted_chunks: extractedChunksOf(compiled),
  });
}
