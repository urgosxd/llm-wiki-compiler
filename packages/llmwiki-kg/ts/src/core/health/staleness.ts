/**
 * @file packages/llmwiki-kg/ts/src/core/health/staleness.ts
 * @description Axis A2 of the graph health report: is an extracted row stale with respect to
 * the document it came from? The answer is `no-verificado`, always, because the signal that
 * would decide it was never recorded.
 *
 * ## Why this axis can never report a number
 *
 * Two records are in play and only one of them is missing. What fed an extraction IS recorded:
 * `kg_evidence` keeps the document and chunk each candidate came from — `candidate_kind`,
 * `document_id`, `chunk_id`, `chunk_index`, `char_start`, `char_end`, with the kind constrained
 * to `('entity','relationship')` (`db/schema.sql:588-609`, the CHECK at `:605`) — and ingest
 * writes those rows (`routes/ingest/persist-classification.ts:96-118`). A relationship
 * candidate's source document is therefore known.
 *
 * What is NOT recorded is a version hash of that input. `stack_documents.source_hash`
 * identifies a document version (`db/schema.sql:61`) and a relationship row carries
 * `extracted_at` — WHEN it was extracted (`db/schema.sql:194`) — but no hash was taken at the
 * moment of extraction. So "the document changed since this row was extracted" has no two
 * values to compare: the extraction-time hash does not exist, and no later hash can stand in
 * for it, because comparing a current hash with itself is not a comparison.
 *
 * ## The second absent signal, MEASURED rather than argued
 *
 * One absence would still leave the axis arguable: if a re-extraction refreshed
 * `extracted_at`, then "this row was extracted before the document last changed" would be a
 * comparison of two real instants, and the axis would have to report it. It is not. A
 * re-extraction of an unchanged document leaves `extracted_at` exactly where the first
 * extraction put it — on entities and relationships alike — and a second document corroborating
 * the same row leaves it untouched too, so no writer in this schema ever moves it
 * (`core/health/reextraction-timestamps.test.ts` drives `registerDocumentRow` and the same
 * `consolidateEntityRows` / `consolidateRelationshipRows` pair ingest calls, and reads the
 * columns back). The graph therefore cannot even say when it last looked, which is the defect
 * worth reporting: an instant that only ever records a first sighting is not a staleness signal.
 *
 * A shortcut built on that instant does not merely approximate: it measures nothing and reports
 * a number anyway, which is why the refusal below is a refusal and not a cautious estimate.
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
 * Why staleness could not be measured — the TWO absent signals, not merely the absent
 * comparison.
 *
 * The refusal names the fact that IS stored before the ones that are not, because an earlier
 * wording claimed the schema records nothing about what fed an extraction, and `kg_evidence`
 * records exactly that. Overstating an absence is not a safe simplification: it tells a reader
 * the provenance does not exist when the remaining gap is two values — a hash taken at
 * extraction time, and a timestamp a re-extraction advances — which is what makes the refusal
 * actionable and a future migration obviously sufficient.
 *
 * The second gap is stated as a MEASURED fact with its suite named, because "no writer
 * refreshes `extracted_at`" is a claim about every write path and not about one statement: a
 * reader who doubts it can run the suite instead of re-reading the upserts.
 */
export const STALENESS_REASON =
  "what fed an extraction is recorded: kg_evidence keeps the document and chunk each candidate " +
  "came from, entity and relationship alike (db/schema.sql:588-609), so a relationship " +
  "candidate's source document is known. Two things a comparison would need are absent. No " +
  "version hash of that input was taken — a relationship row keeps WHEN it was extracted " +
  "(extracted_at, db/schema.sql:194) but no hash taken at extraction time exists to compare " +
  "against the document's current stack_documents.source_hash (db/schema.sql:61) or the chunk's " +
  "content_hash (db/schema.sql:101) — so there is nothing to compare a current hash with. And " +
  "no timestamp that a re-extraction advances is recorded either: extracted_at keeps the FIRST " +
  "extraction, and a re-extraction of an unchanged document leaves it untouched on entities and " +
  "relationships alike, as does a second document corroborating the same row (measured in " +
  "core/health/reextraction-timestamps.test.ts), so the graph cannot even say when it last " +
  "looked. Staleness is therefore not a computable measurement, and this axis refuses to " +
  "approximate it with updated_at or ingested_at: a timestamp comparison would report " +
  "re-ingestion as drift and untouched documents as fresh.";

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
