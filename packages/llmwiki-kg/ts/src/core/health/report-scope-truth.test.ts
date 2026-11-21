/**
 * @file packages/llmwiki-kg/ts/src/core/health/report-scope-truth.test.ts
 * @description S6 and S16: the two consumer-visible sentences this report renders must not
 * claim an absence the schema contradicts.
 *
 * ## The defect this suite pins
 *
 * Both {@link HEALTH_SCOPE_STATEMENT} and {@link STALENESS_REASON} said that "nothing records
 * what fed an extraction". That is false. `kg_evidence` (`db/schema.sql:588-610`) carries
 * `candidate_kind`, `candidate_ref`, `document_id`, `chunk_id`, `chunk_index`, `char_start` and
 * `char_end`, its `candidate_kind` is constrained to `('entity','relationship')`
 * (`db/schema.sql:605`), and ingest writes a row per (candidate, source span)
 * (`routes/ingest/persist-classification.ts:96-118`). So the document and chunk a RELATIONSHIP
 * candidate came from are recorded.
 *
 * What is genuinely absent is narrower: no version hash of that input is taken at extraction
 * time, so there are no two values to compare and staleness stays unmeasurable. The axis
 * records do not change here — only the two sentences, which claimed the wrong absence.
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
const EVIDENCE_CITATION = "db/schema.sql:588";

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

  it("names the hash it cannot compare, and stays one readable statement", () => {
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

/** The suite that MEASURES the re-extraction fact the reason now rests on. */
const REEXTRACTION_MEASUREMENT = "reextraction-timestamps.test.ts";

/** The verdict sentence: absent, not merely uncompared. */
const LAST_LOOKED_CLAUSE = "cannot even say when it last looked";

describe("S21 — the reason names the second absent signal, the timestamp nobody advances", () => {
  it("says a re-extraction does not move the instant it keeps", () => {
    expect(STALENESS_REASON).toContain("a re-extraction");
    expect(STALENESS_REASON).toContain("extracted_at");
    // The verdict: the graph has no record of when it last looked, which is the defect worth
    // reporting — not only that one comparison is unavailable.
    expect(STALENESS_REASON).toContain(LAST_LOOKED_CLAUSE);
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
