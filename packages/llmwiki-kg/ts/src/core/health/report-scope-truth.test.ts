/**
 * @file packages/llmwiki-kg/ts/src/core/health/report-scope-truth.test.ts
 * @description S6 and S16: the two consumer-visible sentences this report renders must not
 * claim an absence the schema contradicts.
 *
 * ## The defect this suite pins
 *
 * Both {@link HEALTH_SCOPE_STATEMENT} and {@link STALENESS_REASON} said that "nothing records
 * what fed an extraction". That is false. `kg_evidence` (`db/schema.sql:689-710`) carries
 * `candidate_kind`, `candidate_ref`, `document_id`, `chunk_id`, `chunk_index`, `char_start` and
 * `char_end`, its `candidate_kind` is constrained to `('entity','relationship')`
 * (`db/schema.sql:706`), and ingest writes a row per (candidate, source span)
 * (`routes/ingest/persist-classification.ts:96-118`). So the document and chunk a RELATIONSHIP
 * candidate came from are recorded.
 *
 * What is genuinely absent is narrower and different: nothing DERIVES the designation that would
 * say which document row for a given `storage_path` is CURRENT. The designation's columns are
 * declared on both tables (`superseded_at`, `superseded_by`, `superseded_reason`,
 * `db/schema.sql:773-778`) and a null `superseded_at` is what current means; a relationship row's
 * supersession has a writer (the single projector, from an `EdgeSuperseded` event) and so does a
 * document row's (the command that appends a `DocumentSuperseded` event, in the same transaction),
 * but a mark is written only when a caller states one. A document
 * row is ADDRESSED by `(stack_id, storage_path)`, `unique_hash_per_stack` on
 * `(stack_id, source_hash)` at `db/schema.sql:75` is the only uniqueness the schema carries,
 * `storage_path` carries no unique constraint, and the current-row indexes
 * are partial and non-unique (`db/schema.sql:783-784`), so "this evidence was produced before the
 * document's current version" still has no predicate to express it. The version hash of the input
 * IS reachable (`kg_evidence.document_id` at `db/schema.sql:694` joins to
 * `stack_documents.source_hash` at `db/schema.sql:61`), and entity
 * rows DO carry a last-looked instant (`last_seen_at`, `db/schema.sql:159`); relationship rows
 * carry neither that nor `updated_at` (`db/schema.sql:181-204`). The axis records do not change
 * here — only the two sentences, which claimed the wrong absence.
 *
 * ## Why the premise is queried and not trusted
 *
 * The correction rests on `kg_evidence` really having those columns in a real database, so the
 * first case reads `information_schema.columns` and `pg_constraint` from the per-run database
 * rather than asserting against a comment. If the table ever loses them, the strings become
 * false again and this suite fails instead of quietly agreeing with itself.
 */
import { describe, expect, it } from "vitest";

import { freshDatabaseUrl } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import { HEALTH_SCOPE_STATEMENT } from "./report.js";
import { STALENESS_REASON } from "./staleness.js";

/** The false-absence clause both strings carried before this unit. */
const FALSE_ABSENCE_CLAIM = "nothing records what fed an extraction";

/** The table that DOES record what fed an extraction. */
const EVIDENCE_TABLE = "kg_evidence";

/** The three columns whose absence the two strings used to assert. */
const EVIDENCE_COLUMNS = ["candidate_kind", "document_id", "chunk_id"] as const;

/** The CHECK that makes "both candidate kinds" a fact about the schema. */
const CANDIDATE_KIND_CONSTRAINT = "valid_evidence_candidate_kind";

/** The citation both strings must carry, at the line that declares the table. */
const EVIDENCE_CITATION = "db/schema.sql:689";

/**
 * The columns the per-run database really has on `kg_evidence`.
 *
 * @returns Every column name, in declaration order.
 */
async function evidenceColumns(): Promise<readonly string[]> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const rows = await client<{ column_name: string }[]>`
      select column_name
      from information_schema.columns
      where table_schema = 'public' and table_name = ${EVIDENCE_TABLE}
      order by ordinal_position`;
    return rows.map((row) => row.column_name);
  });
}

/**
 * The candidate-kind constraint, read from the catalogue rather than from the DDL file.
 *
 * @returns The constraint definition PostgreSQL stores, or an empty string when absent.
 */
async function candidateKindDomain(): Promise<string> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const rows = await client<{ definition: string }[]>`
      select pg_get_constraintdef(oid) as definition
      from pg_constraint
      where conname = ${CANDIDATE_KIND_CONSTRAINT}`;
    return rows[0]?.definition ?? "";
  });
}

describe("the premise — kg_evidence records the document and chunk of a candidate", () => {
  it("carries the columns the two sentences claimed were missing", async () => {
    const present = await evidenceColumns();

    for (const column of EVIDENCE_COLUMNS) {
      expect(present).toContain(column);
    }
  });

  it("constrains candidate_kind to both of its kinds, relationships included", async () => {
    const definition = await candidateKindDomain();

    expect(definition).toContain("candidate_kind");
    expect(definition).toContain("'entity'");
    expect(definition).toContain("'relationship'");
  });
});

describe("S6 — the scope statement narrows its absence to the version hash", () => {
  it("does not claim that nothing records what fed an extraction", () => {
    expect(HEALTH_SCOPE_STATEMENT).not.toContain(FALSE_ABSENCE_CLAIM);
  });

  it("names kg_evidence with its citation as the record that does exist", () => {
    expect(HEALTH_SCOPE_STATEMENT).toContain(EVIDENCE_TABLE);
    expect(HEALTH_SCOPE_STATEMENT).toContain(EVIDENCE_CITATION);
  });

  it("names the hash it can reach, and stays one readable statement", () => {
    expect(HEALTH_SCOPE_STATEMENT).toContain("hash");
    // The four claims S6 requires beyond the absence: one Stack, the wide graph, the three
    // attribution directions it refuses to call ownership, and the two readers that disagree
    // about the default.
    expect(HEALTH_SCOPE_STATEMENT).toContain("measure one Stack's graph");
    expect(HEALTH_SCOPE_STATEMENT).toContain("accepted and rejected rows are both counted");
    expect(HEALTH_SCOPE_STATEMENT).toContain("three directions");
  });

  it("states the three attribution directions without calling any of them ownership", () => {
    expect(HEALTH_SCOPE_STATEMENT).toContain("the structural zero");
    expect(HEALTH_SCOPE_STATEMENT).toContain("the coverage ratio");
    expect(HEALTH_SCOPE_STATEMENT).toContain("the evidence-presence count");
    // Presence never ownership, applied to the third direction in words a reader cannot turn
    // into "one document owns this row".
    expect(HEALTH_SCOPE_STATEMENT).toContain("presence only");
    expect(HEALTH_SCOPE_STATEMENT).toContain("never from exactly one owning document");
  });
});

describe("S6 and S16 — the staleness reason narrows its absence the same way", () => {
  it("does not claim that nothing records what fed an extraction", () => {
    expect(STALENESS_REASON).not.toContain(FALSE_ABSENCE_CLAIM);
  });

  it("names kg_evidence with its citation as the record that does exist", () => {
    expect(STALENESS_REASON).toContain(EVIDENCE_TABLE);
    expect(STALENESS_REASON).toContain(EVIDENCE_CITATION);
  });

  it("names the absent hash, and keeps refusing the timestamp shortcut", () => {
    expect(STALENESS_REASON).toContain("hash");
    expect(STALENESS_REASON).toContain("extracted_at");
    expect(STALENESS_REASON).toContain("stack_documents.source_hash");
    expect(STALENESS_REASON).toContain("ingested_at");
  });
});

/** The suite that MEASURES the two re-extraction facts the reason rests on. */
const REEXTRACTION_MEASUREMENT = "reextraction-timestamps.test.ts";

/** The last-looked instant entity rows carry: the signal the old wording called absent. */
const SEEN_AT_CITATION = "last_seen_at (db/schema.sql:159)";

/** The relationship block, which carries neither `last_seen_at` nor `updated_at`. */
const RELATIONSHIP_BLOCK_CITATION = "db/schema.sql:181-204";

/** The unqualified verdict this unit REMOVED: entity rows do carry that instant. */
const FALSE_LAST_LOOKED_CLAIM = "cannot even say when it last looked";

/**
 * The absence the reason names, which a reader can check by opening the sources.
 *
 * It is a statement about DERIVATION, not about columns and no longer about a missing writer: the
 * designation columns are declared and cited, a relationship row's supersession has a writer (an
 * `EdgeSuperseded` event states it and the projector writes `superseded_at` and `superseded_by` on
 * `ontology_relationships`) and a document row's has one too (a `DocumentSuperseded` event states
 * it and the command that appends it writes the mark in the same transaction), while a mark is
 * written ONLY when a caller states one — nothing derives it, and the axis reads no designation.
 * Renamed from `UNWRITTEN_DESIGNATION` by T10 (S12), whose writer falsified the old pin; the
 * assertion is kept, not deleted. `served-prose-citations.test.ts` measures the writer accounting
 * against the sources.
 */
const STATED_DESIGNATION = "written only when a caller states it";

describe("S21 — the reason keeps the measured instant and stops overstating it", () => {
  it("says a re-extraction does not move the instant it keeps", () => {
    expect(STALENESS_REASON).toContain("a re-extraction");
    expect(STALENESS_REASON).toContain("extracted_at");
    // The fact that survives: the instant the row keeps is the FIRST extraction's.
    expect(STALENESS_REASON).toContain("keeps the FIRST extraction");
  });

  it("cites the measurement the claim was read from, so the sentence cannot rot on its own", () => {
    expect(STALENESS_REASON).toContain(REEXTRACTION_MEASUREMENT);
  });

  it("keeps the record that DOES exist and the shortcut it refuses, both mentioned", () => {
    expect(STALENESS_REASON).toContain(EVIDENCE_TABLE);
    expect(STALENESS_REASON).toContain(EVIDENCE_CITATION);
    expect(STALENESS_REASON).toContain("ingested_at");
    expect(STALENESS_REASON).toContain("updated_at");
  });
});

describe("S1, S2 and S3 — the reason moved the absence to the column that is really missing", () => {
  it("drops the unqualified claim that the graph cannot say when it last looked", () => {
    expect(STALENESS_REASON).not.toContain(FALSE_LAST_LOOKED_CLAIM);
  });

  it("names the last-looked instant entities carry, and the stamps a relationship does carry", () => {
    expect(STALENESS_REASON).toContain(SEEN_AT_CITATION);
    expect(STALENESS_REASON).toContain(RELATIONSHIP_BLOCK_CITATION);
    // The relationship stamp that exists, named instead of denied.
    expect(STALENESS_REASON).toContain(CLASSIFICATION_STAMP_CITATION);
    expect(STALENESS_REASON).not.toContain(FALSE_NO_RELATIONSHIP_STAMP);
  });

  it("names the stated, underived designation as the comparison that cannot be written", () => {
    expect(STALENESS_REASON).toContain(STATED_DESIGNATION);
    expect(STALENESS_REASON).toContain("unique_hash_per_stack");
    expect(STALENESS_REASON).toContain("current version");
  });

  it("still names the input version hash as recorded, not as absent", () => {
    expect(STALENESS_REASON).toContain("document_id, db/schema.sql:694");
    expect(STALENESS_REASON).not.toContain("No version hash of that input was taken");
  });
});

/** The clause the scope statement REMOVED: the version hash it called absent is recorded. */
const FALSE_HASH_CLAIM = "no version hash of that input is";

/** The clause it REMOVED too: entity rows do carry a last-looked instant. */
const FALSE_TIMESTAMP_CLAIM = "no timestamp a re-extraction advances exists either";

/** The stamp a relationship row DOES carry: the classification pass, not an extraction. */
const CLASSIFICATION_STAMP_CITATION = "classification_updated_at (db/schema.sql:420)";

/** The absolute absence claim this correction round removed from both strings. */
const FALSE_NO_RELATIONSHIP_STAMP = "for no relationship";

/** Both `extracted_at` columns: `:162` on entities, `:194` on relationships. */
const ENTITY_EXTRACTED_AT_CITATION = "(db/schema.sql:162 on entities, db/schema.sql:194 on relationships)";

/** The false clause S4 removed: the designation column the schema now carries. */
const FALSE_DESIGNATION_CLAIM = "no is_current, superseded or version column";

/** The designation's declaration, cited so the existence claim can be checked in the file. */
const DESIGNATION_CITATION = "(db/schema.sql:773-778)";

describe("S4 — neither served string denies a designation the schema now declares", () => {
  it("drops the false absence claim from both strings", () => {
    expect(STALENESS_REASON).not.toContain(FALSE_DESIGNATION_CLAIM);
    expect(HEALTH_SCOPE_STATEMENT).not.toContain(FALSE_DESIGNATION_CLAIM);
  });

  it("names the designation by its real name and cites where it is declared", () => {
    for (const [name, text] of Object.entries({ STALENESS_REASON, HEALTH_SCOPE_STATEMENT })) {
      expect(text, name).toContain("superseded_at");
      expect(text, name).toContain(DESIGNATION_CITATION);
      // `current` is the null timestamp, stated so a reader knows what the predicate would use.
      expect(text, name).toContain("superseded_at null");
    }
  });

  it("names the stated, underived designation, and each supersession's writer as present", () => {
    for (const [name, text] of Object.entries({ STALENESS_REASON, HEALTH_SCOPE_STATEMENT })) {
      expect(text, name).toContain(STATED_DESIGNATION);
      // The consequence, so the gap reads as a missing DERIVATION and not as a missing column.
      expect(text, name).toContain("designated current");
      // And what is TRUE now: both marks have a writer through the log.
      expect(text, name).toContain("EdgeSuperseded");
      expect(text, name).toContain("DocumentSuperseded");
    }
  });

  it("claims no engine, job or future component exists", () => {
    for (const [name, text] of Object.entries({ STALENESS_REASON, HEALTH_SCOPE_STATEMENT })) {
      expect(text, name).not.toContain("supersession job");
      expect(text, name).not.toContain("backfill");
      expect(text, name).not.toContain("will be added");
    }
  });
});

describe("S6 with S1, S2 and S3 — the scope statement stops claiming either record is absent", () => {
  it("drops both falsified absence clauses, in the words they used", () => {
    expect(HEALTH_SCOPE_STATEMENT).not.toContain(FALSE_HASH_CLAIM);
    expect(HEALTH_SCOPE_STATEMENT).not.toContain(FALSE_TIMESTAMP_CLAIM);
    expect(HEALTH_SCOPE_STATEMENT).not.toContain(FALSE_LAST_LOOKED_CLAIM);
  });

  it("names the input version hash as recorded, by the join that reaches it", () => {
    expect(HEALTH_SCOPE_STATEMENT).toContain("stack_documents.source_hash (db/schema.sql:61)");
    expect(HEALTH_SCOPE_STATEMENT).not.toContain("nothing to compare a current hash with");
  });

  it("names the last-looked instant entities carry, and the stamps a relationship does carry", () => {
    expect(HEALTH_SCOPE_STATEMENT).toContain(SEEN_AT_CITATION);
    expect(HEALTH_SCOPE_STATEMENT).toContain(RELATIONSHIP_BLOCK_CITATION);
    expect(HEALTH_SCOPE_STATEMENT).toContain(CLASSIFICATION_STAMP_CITATION);
    expect(HEALTH_SCOPE_STATEMENT).not.toContain(FALSE_NO_RELATIONSHIP_STAMP);
  });

  it("cites both extracted_at columns in the reason, one per table", () => {
    expect(STALENESS_REASON).toContain(ENTITY_EXTRACTED_AT_CITATION);
  });

  it("names the stated, underived designation as the comparison that cannot be written", () => {
    expect(HEALTH_SCOPE_STATEMENT).toContain(STATED_DESIGNATION);
    expect(HEALTH_SCOPE_STATEMENT).toContain("unique_hash_per_stack");
    expect(HEALTH_SCOPE_STATEMENT).toContain("(db/schema.sql:75)");
    expect(HEALTH_SCOPE_STATEMENT).toContain("current version");
  });
});
