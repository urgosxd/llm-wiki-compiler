/**
 * @file packages/llmwiki-kg/ts/src/core/chunk-extraction-cache-compile.ts
 * @description The cache-driven decisions the compile seam applies after the provider stage:
 * whether the semantic assessment runs, whether description synthesis runs, whether the ledger row
 * may record, the extraction options carrying the opt-in cache, and the contradiction outcome the
 * route reports. Kept beside the cache modules so `compile-chunks.ts` stays under its line cap
 * without changing any non-cached path (`mode:"all"`).
 */
import type { ChunkExtractionCacheSettings } from "./chunk-extraction-cache.js";
import type { ExtractionContract, ExtractionOptions } from "./graph-extraction.js";
import type { ExtractionResult } from "./extraction-types.js";
import type { ContradictionAssessment } from "./lint/semantic-contradiction.js";
import type { PersistedContradictionFindings } from "./lint/contradiction-store.js";
import type { ContradictionOutcome } from "../routes/ingest/compile-chunks.js";

/**
 * The assessment was deliberately skipped because the L1 document ledger marks this document
 * unchanged for its current chunk hashes and version tuple: nothing changed, existing findings
 * persist, and no billed request is made. Its wire fields are `not-assessed` / `0` / `null` /
 * `null`.
 */
export interface ContradictionSkipped {
  readonly kind: "skipped";
  readonly reason: "document-unchanged";
}

/**
 * The extraction options one compile hands the extractor: the contract plus the opt-in cache.
 *
 * @param contract - The resolved admission contract.
 * @param chunkCache - The changed-mode cache settings, or `undefined` in `mode:"all"`.
 * @returns Frozen options for `extractGraphFromChunks`.
 */
export function extractionOptionsFor(
  contract: ExtractionContract,
  chunkCache?: ChunkExtractionCacheSettings,
): ExtractionOptions {
  return Object.freeze({
    contract,
    ...(chunkCache === undefined ? {} : { chunkCache }),
  });
}

/**
 * Whether semantic assessment is skipped: only an L1-unchanged document (`mode:"changed"` ledger
 * hit for the current chunks_hash and version tuple) skips it. A document with no L1 ledger hit
 * MUST be assessed even when every chunk was replayed from the L2 cache, so a previously withheld
 * document is withheld again on retry instead of committing its graph changes.
 *
 * @param unchanged - Whether the L1 ledger marks the document unchanged.
 * @returns True only for an L1-unchanged document.
 */
export function skippedAssessmentForUnchanged(unchanged: boolean): boolean {
  return unchanged;
}

/**
 * Whether description synthesis runs: requested AND the L1 ledger does not mark the document
 * unchanged. A document with no L1 ledger hit synthesizes as today even when every chunk was
 * replayed from the L2 cache.
 *
 * @param requested - The per-call override or the Stack default.
 * @param unchanged - Whether the L1 ledger marks the document unchanged.
 * @returns True when the second LLM pass should run.
 */
export function shouldSynthesizeWithUnchanged(
  requested: boolean,
  unchanged: boolean,
): boolean {
  return requested && !unchanged;
}

/**
 * Whether an extraction is clean enough for the L1 ledger row to record: no failed or mangled chunk.
 *
 * @param extraction - What the extraction produced.
 * @returns True when every chunk answered cleanly.
 */
export function isCleanForLedger(extraction: ExtractionResult): boolean {
  return extraction.failedChunks === undefined && extraction.mangledChunks === undefined;
}

/**
 * The contradiction outcome a compile reports, replacing the assessment when it was skipped.
 *
 * @param skipped - Whether the L1 ledger marked the document unchanged.
 * @param assessment - What the assessment phase produced.
 * @param stored - What tx2 persisted from the assessment.
 * @returns The outcome the route layer reads.
 */
export function contradictionOutcomeFor(
  skipped: boolean,
  assessment: ContradictionAssessment,
  stored: PersistedContradictionFindings,
): ContradictionOutcome {
  if (skipped) return { kind: "skipped", reason: "document-unchanged" };
  return assessment.kind === "assessed" ? { ...assessment, ...stored } : assessment;
}
