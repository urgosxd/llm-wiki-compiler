/**
 * @file packages/llmwiki-kg/ts/src/core/health/staleness.ts
 * @description Axis A2 of the graph health report: is an extracted row stale with respect to
 * the document it came from? The answer is `no-verificado`, always, because the signal that
 * would decide it was never recorded.
 *
 * ## Why this axis can never report a number
 *
 * `stack_documents.source_hash` identifies a document version (`db/schema.sql:61`), and a
 * relationship row carries `extracted_at` — WHEN it was extracted (`db/schema.sql:194`). What
 * the row does NOT carry is any record of WHAT fed that extraction: no document id, no chunk
 * id, and no content hash taken at extraction time. So "the document changed since this row
 * was extracted" has no two values to compare: the extraction-time hash does not exist, and
 * neither does the document the row would be compared against.
 *
 * ## The shortcut this axis refuses, by name
 *
 * Timestamps are right there and they are tempting: a relationship extracted before its
 * Stack's newest `ingested_at` looks stale. It is not — a re-ingestion that changed nothing
 * would be reported as drift, and a row whose document was never touched would be reported
 * fresh because some OTHER document arrived later. Approximating an absent signal with a
 * present one is worse than refusing, because the approximation reports a figure a reader
 * cannot tell apart from a real measurement. So the axis refuses, and its reason says so in
 * words (S5).
 *
 * ## Why the function accepts a handle it never reads
 *
 * Uniformity: every other axis is `(tx, stackId)`, and the route that will call them all
 * should not need a special case for this one. The parameters are named with a leading
 * underscore to make the deliberate non-use explicit — reading them would mean answering a
 * question the schema cannot answer, which is exactly what this module exists to prevent.
 *
 * Read-only, deterministic, no model call (S2): it issues no statement at all.
 */
import { refusedAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";

/** This axis's id in the report. One module per axis, so the id has exactly one home. */
export const STALENESS_AXIS = "A2-staleness";

/**
 * Why staleness could not be measured — the absent SIGNAL, not merely the absent comparison.
 *
 * Naming the signal is what makes the refusal actionable: a reader can tell that a future
 * migration recording the extraction's document and hash would make this axis measurable,
 * whereas "not computable" alone would read as a permanent limitation of the idea.
 */
export const STALENESS_REASON =
  "nothing records what fed an extraction: a relationship row keeps WHEN it was extracted " +
  "(extracted_at, db/schema.sql:194) but no document, chunk or content hash, so there is no " +
  "hash recorded at extraction time to compare against stack_documents.source_hash " +
  "(db/schema.sql:61). Staleness is therefore not a computable comparison, and this axis " +
  "refuses to approximate it with updated_at or ingested_at — a timestamp comparison would " +
  "report re-ingestion as drift and untouched documents as fresh.";

/**
 * Measure A2 over one Stack: always a refusal, never a zero.
 *
 * There is no branch for "no data" and no branch for "stale data", because neither would be
 * an answer to the question asked. Count and population are fixed at 0 by
 * {@link refusedAxis}, so no caller can render this axis as a clean result.
 *
 * @param _tx - Deliberately unread: no query against this schema can answer the question.
 * @param _stackId - Deliberately unread, for the same reason.
 * @returns The record in `no-verificado`, carrying the reason the signal is absent.
 */
export function measureStaleness(_tx: Database, _stackId: string): HealthAxisRecord {
  return refusedAxis({ axis: STALENESS_AXIS, reason: STALENESS_REASON });
}
