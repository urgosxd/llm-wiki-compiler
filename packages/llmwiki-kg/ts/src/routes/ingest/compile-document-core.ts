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
import type { CompileCoreDto, CompileResultDto } from "./models.js";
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
  }>(sql`
    select document_id, stack_id, chunk_index, content
    from document_chunks
    where document_id = ${params.docId} and stack_id = ${params.stackId}
    order by chunk_index
  `);
  return rows.map((row) => ({
    documentId: row.document_id,
    stackId: row.stack_id,
    chunkIndex: row.chunk_index,
    content: row.content,
  }));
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
  const { read, params, run, readFindings, classification } = request;
  return compileChunks({
    chunks: read.chunks,
    input: read.input,
    params,
    run,
    readFindings,
    ...(classification === undefined ? {} : { classification }),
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
  });
}
