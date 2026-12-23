/**
 * @file packages/llmwiki-kg/ts/src/core/health/staleness.ts
 * @description Axis A2 of the graph health report: is an extracted row stale with respect to
 * the document it came from? The answer is `no-verificado`, always, because the designation of
 * a document row as CURRENT is written only when a caller states a supersession and nothing
 * derives one, and this axis reads no designation at all.
 *
 * ## Why this axis can never report a number
 *
 * What fed an extraction IS recorded: `kg_evidence` keeps the document and chunk each candidate
 * came from — `candidate_kind`, `document_id`, `chunk_id`, `chunk_index`, `char_start`,
 * `char_end`, with the kind constrained to `('entity','relationship')` (`db/schema.sql:689-710`,
 * the CHECK at `:706`) — and ingest writes those rows
 * (`routes/ingest/persist-classification.ts:96-118`). A relationship candidate's source document
 * is therefore known.
 *
 * So is the version hash of that input. `kg_evidence.document_id` cannot be null and references
 * `stack_documents(id)` (`db/schema.sql:694`), so the evidence row joins to the document row
 * that carries `source_hash` (`db/schema.sql:61`) and to the chunk that carries `content_hash`
 * (`db/schema.sql:101`). What the join CANNOT say is which of those document rows is the
 * document's current version, and the missing half is a WRITE rather than a column:
 * `stack_documents` and `ontology_relationships` both declare `superseded_at`, `superseded_by`
 * and `superseded_reason` (`db/schema.sql:773-778`), with a null `superseded_at` meaning
 * current, and both supersessions have a writer: an `EdgeSuperseded` event states a relationship
 * row's and the single projector `projectStack` writes it, while a `DocumentSuperseded` event
 * states a document row's and the command that appends it writes the mark in the same transaction
 * from the event's instant. Neither is DERIVED — a mark is written only when a caller states one —
 * and this axis reads no designation at all, so a `storage_path` may hold two never-superseded rows
 * and nothing here can say which is current. A document row is ADDRESSED by `(stack_id, storage_path)`,
 * and `unique_hash_per_stack` on `(stack_id, source_hash)` (`db/schema.sql:75`) is the digest's only
 * uniqueness; `idx_docs_current` / `idx_rels_current` are partial, non-unique indexes over
 * `superseded_at is null` (`db/schema.sql:783-784`): they
 * narrow the current-row filter and never choose among the rows one path has. "This evidence was
 * produced before the document's current version" therefore still has no predicate to express
 * it, and the axis refuses to guess which version is current.
 *
 * ## The timestamp end, MEASURED rather than argued
 *
 * One side of the extraction carries a last-looked instant and the other does not, and the
 * difference is about EXTRACTION rather than about columns existing. An entity row keeps
 * `last_seen_at` (`db/schema.sql:159`) and `updated_at` (`db/schema.sql:168`), both restamped by
 * the consolidation update (`core/document-consolidation.ts:188-192`), and `last_seen_at` is
 * shown to advance when a second document corroborates the same row. A relationship row carries
 * neither of those two columns (`db/schema.sql:181-204`), and the timestamps it does carry are
 * classification stamps, not extraction ones: `jev_classified_at` (`db/schema.sql:417`) and
 * `classification_updated_at` (`db/schema.sql:420`), both written by the verdict update at
 * `routes/ingest/persist-classification.ts:253`, which re-judges the edge and leaves
 * `extracted_at` alone. `extracted_at` is not a last-looked instant on either table: a
 * re-extraction of an unchanged document leaves it exactly where the first extraction put it
 * (`db/schema.sql:162` on entities, `:194` on relationships), and a second document corroborating
 * the same row leaves it untouched too (`core/health/reextraction-timestamps.test.ts` drives
 * `registerDocumentRow` and the same `consolidateEntityRows` / `consolidateRelationshipRows` pair
 * ingest calls, and reads the columns back). An instant that only ever records a first sighting,
 * or a verdict being re-judged, is not a staleness signal.
 *
 * A shortcut built on any of them does not merely approximate: it measures nothing and reports
 * a number anyway, which is why the refusal below is a refusal and not a cautious estimate.
 *
 * ## The shortcut this axis refuses, by name
 *
 * Timestamps are right there and they are tempting: a relationship extracted before its
 * Stack's newest `ingested_at` looks stale. It is not — a re-ingestion that changed nothing
 * would be reported as drift, and a row whose document was never touched would be reported
 * fresh because some OTHER document arrived later. An entity's `updated_at` is worse still: it
 * moves when a DIFFERENT document corroborates the row, so it would date the evidence by the
 * most recent corroboration rather than by the document the evidence came from. Approximating
 * an absent signal with a present one is worse than refusing, because the approximation reports
 * a figure a reader cannot tell apart from a real measurement. So the axis refuses, and its
 * reason says so in words (S5).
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
 * Why staleness could not be measured — a mark nothing derives beside an absent stamp, after
 * both claims that something was never recorded were measured and falsified.
 *
 * The refusal names what IS stored before what is not, because two earlier wordings overstated
 * the absence in opposite directions: one said the schema records nothing about what fed an
 * extraction, and `kg_evidence` records exactly that; the next said no input version hash was
 * taken, and `kg_evidence.document_id` reaches `stack_documents.source_hash`. Overstating an
 * absence is not a safe simplification — it tells a reader provenance does not exist — so each
 * recorded fact is cited at the line that declares it, and the absence the refusal rests on is a
 * statement a reader can check in the sources: the mark is written ONLY when a caller states a
 * supersession, nothing derives one, and this axis reads no designation. A claim about a missing
 * COLUMN is checkable and was true until the designation landed; a claim about a missing
 * DERIVATION stays true only while no code derives a mark, which is what this reason says and
 * what the served-prose pin measures.
 *
 * The measurement is named rather than the suite's verdict, because "extracted_at never moves"
 * is a claim about every write path and not about one statement: a reader who doubts it can run
 * the suite instead of re-reading the upserts.
 */
export const STALENESS_REASON =
  "what fed an extraction is recorded: kg_evidence keeps the document and chunk each candidate " +
  "came from, entity and relationship alike (db/schema.sql:689-710), and the document is named " +
  "by a column that cannot be null (document_id, db/schema.sql:694) referencing stack_documents. " +
  "The version hash of that input is recorded too, by the same join: the evidence row reaches " +
  "the document row carrying stack_documents.source_hash (db/schema.sql:61) and the chunk " +
  "carrying content_hash (db/schema.sql:101). Both supersessions have a writer and neither is " +
  "derived: the designation exists — stack_documents carries superseded_at, superseded_by " +
  "and superseded_reason, and so does ontology_relationships (db/schema.sql:773-778), all " +
  "nullable with no default — where superseded_at null means current, one timestamp rather than a " +
  "second flag that could disagree with it. A relationship row's supersession has a writer: an " +
  "EdgeSuperseded event states it and the single projector writes superseded_at " +
  "and superseded_by on ontology_relationships, and a document row's has one too: a " +
  "DocumentSuperseded event states it and the command that appends it writes superseded_at and " +
  "superseded_by on stack_documents in the same transaction from that event's instant, while " +
  "superseded_reason is never written on either table because the why lives in the log. A mark " +
  "is written only when a caller states it and nothing derives one, so this axis reads no " +
  "designation at all, and a predicate saying this evidence was produced before the document's " +
  "current version still cannot be written — the join in hand says which version was extracted, " +
  "never which version is current. A document row is ADDRESSED by (stack_id, storage_path), and " +
  "unique_hash_per_stack is the only uniqueness the schema carries — on (stack_id, source_hash), " +
  "the digest and not the address (db/schema.sql:75) — while storage_path carries " +
  "no unique constraint: idx_docs_current and idx_rels_current are partial, non-unique indexes " +
  "over superseded_at is null (db/schema.sql:783-784), which narrow the current-row filter and " +
  "nothing forbids two never-superseded rows being designated current at once. The " +
  "timestamp end is uneven, and every stamp on it needs naming. An entity row keeps last_seen_at " +
  "(db/schema.sql:159) and updated_at (db/schema.sql:168), both restamped by the consolidation " +
  "update (core/document-consolidation.ts:188-192) and shown to advance when a second document " +
  "corroborates the same row (measured in core/health/reextraction-timestamps.test.ts). A " +
  "relationship row carries neither of those two columns (db/schema.sql:181-204), and its later " +
  "stamps are not extraction stamps: jev_classified_at (db/schema.sql:417) and " +
  "classification_updated_at (db/schema.sql:420) are written by the one classification update " +
  "(routes/ingest/persist-classification.ts:253), which re-judges the edge's ontology verdict " +
  "and moves classification, support and JEV columns while leaving extracted_at alone. Nothing " +
  "on a relationship row says when the edge was last EXTRACTED. extracted_at is not that instant " +
  "on either table: it keeps the FIRST extraction (db/schema.sql:162 on entities, " +
  "db/schema.sql:194 on relationships), and a re-extraction of an unchanged document leaves it " +
  "untouched on both (measured in core/health/reextraction-timestamps.test.ts). Staleness is " +
  "therefore not a computable measurement, for the two reasons just stated — no designation is " +
  "derived and this axis reads none, and a relationship row carries no last-extraction stamp — " +
  "and this axis refuses " +
  "to approximate it with ingested_at, updated_at or classification_updated_at: re-ingestion " +
  "would report drift, an untouched document would report fresh, an entity restamped by a " +
  "different document would look newer than the evidence it carries, and a re-judged verdict " +
  "would date the edge by its classification rather than by its extraction.";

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
