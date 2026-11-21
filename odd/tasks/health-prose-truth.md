# health-prose-truth — correct two absence claims in the served KG health report

Branch fix/health-prose-truth. Served prose is a consumer-visible contract.
Risk: item 3 (consumers read the served reason strings).

## Specs

S1. The A2 staleness reason must not state that no version hash of the evidence input was taken, and must not state that there is nothing to compare a current hash with. Truth to state: kg_evidence.document_id (db/schema.sql:593, not null, references stack_documents(id)) identifies the document version the evidence came from, and that row carries stack_documents.source_hash (db/schema.sql:61). The input version's hash is therefore recorded and reachable by join.

S2. The A2 staleness reason must not state unqualified that no timestamp a re-extraction advances is recorded, and must not state unqualified that the graph cannot say when it last looked. Truth to state: ontology_entities has last_seen_at (db/schema.sql:159) and updated_at, both set to now() on the consolidation update (document-consolidation.ts:188-197), and last_seen_at is pinned to advance when a second document corroborates the same row (reextraction-timestamps.test.ts:150-166). ontology_relationships has neither last_seen_at nor updated_at (db/schema.sql:181-204), so no last-looked timestamp exists for a relationship.

S3. The A2 staleness reason must name the actual missing thing: no column designates which document row for a given storage_path is current. Document identity is content-addressed by constraint unique_hash_per_stack unique (stack_id, source_hash) (db/schema.sql:75); storage_path carries no unique constraint; no is_current, superseded or version column exists anywhere in the schema. Therefore the predicate "this evidence was produced before the document's current version" is not expressible, and the reason must be phrased as that specific comparison being inexpressible — not as nothing being recorded.

S4. Axis A2 stays no-verificado. Only the reason text changes.

S5. The true extracted_at claim is kept: extracted_at (db/schema.sql:194) keeps the first extraction, and a re-extraction of an unchanged document leaves it untouched on entities and relationships alike (reextraction-timestamps.test.ts:115-145).

S6. The report.ts scope statement that repeats the A2 reasoning must be consistent with S1, S2 and S3; it must not repeat the corrected false claims.

S7. Every schema citation in the served strings must be verifiable against db/schema.sql as it stands. No citation may be left that names a fact the file does not contain at that line.

S8. One test per corrected claim that pins the served string text, so the reason cannot silently rot.

T1. Rewrite the A2 served reason in staleness.ts to satisfy S1-S5. Route: gentle-ai-worker.
T2. Align the report.ts scope statement with S1-S3 (S6) and add the S8 pins for both files. Route: gentle-ai-worker.

## Log

L1. Manager assignment: two claims in the merged, consumer-visible KG health report may be false. Claim 1: A2 staleness is reported no-verificado on the stated grounds that there is no version hash AND no timestamp a re-extraction advances. Claim 2: A1a is described as a structural 0 because ontology_relationships has no document column. Deliver a measurement report first, then corrected served prose for any false claim, one pinning test per corrected claim, and say plainly if both claims hold.
L2. Measurement, Claim 2 (A1a): CONFIRMED TRUE. ontology_relationships column list (db/schema.sql:181-204) contains no document, chunk or source reference. attribution.ts:168-176 claims only that the row has no document column, not that nothing records what fed a relationship; the same report states kg_evidence records the document and chunk for relationship candidates. No change made.
L3. Measurement, Claim 1 (A2): both stated reasons falsified. The input version hash IS recorded via kg_evidence.document_id (db/schema.sql:593) -> stack_documents.source_hash (db/schema.sql:61). last_seen_at (db/schema.sql:159) and updated_at DO advance on corroboration (reextraction-timestamps.test.ts:150-166). The genuine gap is the absence of any column designating the current document row for a storage_path, since identity is content-addressed (db/schema.sql:75). A2 stays no-verificado with a rewritten reason.
L4. Line numbers in served prose were verified with grep -n against db/schema.sql (657 lines): source_hash 61, content_hash 101, ontology_relationships extracted_at 194, ontology_relationships block 181-204, kg_evidence 588-610, candidate_kind check 605, ontology_entities last_seen_at 159.
L5. Correction round, after independent verification PASSED every prior claim but raised two prose defects. (a) The reason said a relationship row "has neither last_seen_at nor updated_at (db/schema.sql:181-204), so a last-looked instant exists for entities and for no relationship" — an absolute absence claim that a column contradicts: db/schema.sql:420 `alter table ontology_relationships add column if not exists classification_updated_at timestamptz;`, written at routes/ingest/persist-classification.ts:253 alongside jev_classified_at (db/schema.sql:417), which re-judges the edge's ontology verdict and leaves extracted_at alone. Measured backing for what remains claimed: `grep -nE "\blast_seen_at\b|\bupdated_at\b" db/schema.sql` returns :21 (stacks), :159 and :168 (ontology_entities) and no ontology_relationships line; `grep -nE "ontology_relationships.*\b(last_seen_at|updated_at)\b"` is empty (exit 1). The prose now names both classification stamps and says they record the verdict being re-judged, not the edge being re-extracted. (b) `:194` alone was cited for "untouched on entities and relationships alike"; :194 is the relationship extracted_at and :162 the entity twin, so both are now cited, fully qualified. S# affected: S2 (the false absolute absence), S5 and S7 (the two-table citation), S1 re-verified. T3 added packages/llmwiki-kg/ts/src/core/health/served-prose-citations.test.ts (10 cases, S7/S3): it reads db/schema.sql from disk, requires each served string to CITE each anchored line, requires that line to carry the anchored fact, requires every cited line to be anchored, and pins table membership per timestamp so :162 can never answer for a relationship. A mutation probe (159 -> 158 in the served reason) fails it from both directions; a first draft that checked only "the line carries the fact" passed that mutation, which is why the citation direction is asserted too.
