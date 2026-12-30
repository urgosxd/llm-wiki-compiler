/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-models.ts
 * @description The `POST /stacks/:stackId/compile-kg` response DTO, in declared key order.
 */
import { z } from "zod";

import { pydanticUuid } from "../../errors.js";

/** The three outcomes one live document can have in a whole-stack compile. */
const COMPILE_KG_STATUSES = ["compiled", "skipped", "failed"] as const;

/** Why a skipped document: no stored chunks, no document row, or `changed` mode's `unchanged`. */
export const COMPILE_KG_SKIP_REASONS = ["no_chunks", "no_document_row", "unchanged"] as const;

/** One skip reason. */
export type CompileKgSkipReason = (typeof COMPILE_KG_SKIP_REASONS)[number];

/**
 * One document's entry, in the contract's declaration order.
 *
 * The optional members are present only when they say something true: `error` on a `failed`
 * document, `reason` on a `skipped` one, and the counters plus `durationMs` on a document the run
 * actually attempted. `reason` is appended last so every key that existed before keeps its place.
 */
export const CompileKgDocument = z.object({
  documentId: pydanticUuid(),
  filename: z.string(),
  status: z.enum(COMPILE_KG_STATUSES),
  findingsCreated: z.number().int().optional(),
  edgesRetired: z.number().int().optional(),
  concepts: z.number().int().optional(),
  durationMs: z.number().int().optional(),
  error: z.string().optional(),
  reason: z.enum(COMPILE_KG_SKIP_REASONS).optional(),
});

/** One document's entry. */
export type CompileKgDocumentDto = z.infer<typeof CompileKgDocument>;

/** The run's aggregate counters, in the contract's declaration order. */
const CompileKgTotals = z.object({
  documents: z.number().int(),
  compiled: z.number().int(),
  skipped: z.number().int(),
  failed: z.number().int(),
  findingsCreated: z.number().int(),
  durationMs: z.number().int(),
  /** Chunks whose extraction was not requested from the provider in this run. */
  reusedChunks: z.number().int(),
  /** Chunks for which one provider extraction call was made (retries excluded). */
  extractedChunks: z.number().int(),
  /** Documents skipped because `mode:"changed"` found them unchanged. */
  skippedDocuments: z.number().int(),
});

/** The run's aggregate counters. */
export type CompileKgTotalsDto = z.infer<typeof CompileKgTotals>;

/**
 * The 200 body: `{stackId, documents, totals}` in the contract's declaration order.
 *
 * Parsed at the boundary, so key order and every counter type are validated before the body is
 * written and no hand-built object can drift from the declared shape.
 */
export const CompileKgResult = z.object({
  stackId: pydanticUuid(),
  documents: z.array(CompileKgDocument),
  totals: CompileKgTotals,
});

/** The validated 200 body. */
export type CompileKgResultDto = z.infer<typeof CompileKgResult>;
