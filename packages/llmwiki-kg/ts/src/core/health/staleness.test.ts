/**
 * @file packages/llmwiki-kg/ts/src/core/health/staleness.test.ts
 * @description A2, staleness: an axis that must ALWAYS be `no-verificado`, and the fixture
 * that makes a shortcut impossible — a graph that is stale by every timestamp this schema
 * records, still refused, because the signal that would decide it — the designation of a
 * document row as current — is written only when a caller states it and nothing derives one, the
 * axis reads no designation, and a relationship row has no last-extraction stamp.
 *
 * ## Why the bisection is the opposite of the other axes'
 *
 * S11 asks every axis to be bisected: the condition produces a finding, a clean fixture
 * produces silence. A2 cannot be bisected that way, and the honest substitute is the pin
 * below. `stack_documents.source_hash` identifies a document version
 * (`db/schema.sql:61`), and `ontology_relationships.extracted_at` records *when* an
 * extraction ran (`db/schema.sql:194`) — and `kg_evidence` records *what* it consumed, the
 * document and chunk of each candidate (`db/schema.sql:689-710`) — but no hash is taken at
 * extraction time, so there is no recorded version of that input to compare against. The
 * designation that would name the document's current version now has a writer, but a mark is
 * written only when a caller states one and nothing derives one, and the axis reads no
 * designation — which is the absence the refined reason names.
 *
 * A naive implementation bridges that gap with timestamps: "the document was ingested after
 * the row was extracted, so the row is stale". It reads plausible, it produces a green 0 on
 * a clean dataset and a nonzero count on this fixture, and it is wrong — a re-ingestion that
 * changed nothing but `ingested_at` would be reported stale, and a row whose document was
 * never touched would be reported fresh. So the fixture here is deliberately the WORST case
 * for that shortcut: every relationship carries `extracted_at`, the document carries a
 * changed `source_hash` and an `ingested_at` later than the extraction. Any timestamp
 * reading calls it stale. The axis must still refuse, because a missing signal is not a
 * clean result.
 */
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { freshDatabaseUrl, newStack, twoEntities } from "../../schema-open-classification-harness.js";
import { createDatabase } from "../../db.js";
import { withClient } from "../../testing/per-run-database.js";
import { STALENESS_AXIS, STALENESS_REASON, measureStaleness } from "./staleness.js";

/**
 * The refusal sentence, pinned VERBATIM.
 *
 * It names the record that DOES exist before the one that does not, and it names the RIGHT
 * absence: `kg_evidence` stores the document and chunk of every candidate and its
 * `document_id` reaches the version's `source_hash`, so a reason saying no input version hash
 * was taken is false; entity rows carry `last_seen_at`, so a reason saying the graph cannot say
 * when it last looked is false too. What is really missing is not a column — the designation
 * columns are declared and cited at the line that declares them, and both supersessions have a
 * writer (T8/T10) — but a DERIVATION: a mark is written only when a caller states one, and this
 * axis reads no designation at all, so which of two never-superseded rows for one path is current
 * stays undecided and the comparison stays inexpressible. That is the claim a reader can check:
 * by opening the schema for the columns, and by searching the sources for what derives a mark. A
 * reason that only said "not computable" would leave a reader with no way to judge whether the
 * next change fixes it or whether the axis should go.
 */
const PINNED_REASON = [
  "what fed an extraction is recorded: kg_evidence keeps the document and chunk each candidate came from, entity and relationship alike (db/schema.sql:689-710), and the document is named by a column that cannot be null (document_id, db/schema.sql:694) referencing stack_documents. The version hash of that input is recorded too, by the same join: the evidence row reaches the document row carrying stack_documents.source_hash (db/schema.sql:61) and the chunk carrying content_hash ",
  "(db/schema.sql:101). Both supersessions have a writer and neither is derived: the designation exists — stack_documents carries superseded_at, superseded_by and superseded_reason, and so does ontology_relationships (db/schema.sql:773-778), all nullable with no default — where superseded_at null means current, one timestamp rather than a second flag that could disagree with it. A relationship row's supersession has a writer: an EdgeSuperseded event states it and the single ",
  "projector writes superseded_at and superseded_by on ontology_relationships, and a document row's has one too: a DocumentSuperseded event states it and the command that appends it writes superseded_at and superseded_by on stack_documents in the same transaction from that event's instant, while superseded_reason is never written on either table because the why lives in the log. A mark is written only when a caller states it and nothing derives one, so this axis reads no ",
  "designation at all, and a predicate saying this evidence was produced before the document's current version still cannot be written — the join in hand says which version was extracted, never which version is current. A document row is ADDRESSED by (stack_id, storage_path), and unique_hash_per_stack is the only uniqueness the schema carries — on (stack_id, source_hash), the digest and not the address (db/schema.sql:75) — while storage_path carries no unique constraint: idx_docs_current and idx_rels_current are partial, non-unique indexes over ",
  "superseded_at is null (db/schema.sql:783-784), which narrow the current-row filter and nothing forbids two never-superseded rows being designated current at once. The timestamp end is uneven, and every stamp on it needs naming. An entity row keeps last_seen_at (db/schema.sql:159) and updated_at (db/schema.sql:168), both restamped by the consolidation update (core/document-consolidation.ts:188-192) and shown to advance when a second document corroborates the same row ",
  "(measured in core/health/reextraction-timestamps.test.ts). A relationship row carries neither of those two columns (db/schema.sql:181-204), and its later stamps are not extraction stamps: jev_classified_at (db/schema.sql:417) and classification_updated_at (db/schema.sql:420) are written by the one classification update (routes/ingest/persist-classification.ts:253), which re-judges the edge's ontology verdict and moves classification, support and JEV columns while leaving ",
  "extracted_at alone. Nothing on a relationship row says when the edge was last EXTRACTED. extracted_at is not that instant on either table: it keeps the FIRST extraction (db/schema.sql:162 on entities, db/schema.sql:194 on relationships), and a re-extraction of an unchanged document leaves it untouched on both (measured in core/health/reextraction-timestamps.test.ts). Staleness is therefore not a computable measurement, for the two reasons just stated — no designation is ",
  "derived and this axis reads none, and a relationship row carries no last-extraction stamp — and this axis refuses to approximate it with ingested_at, updated_at or classification_updated_at: re-ingestion would report drift, an untouched document would report fresh, an entity restamped by a different document would look newer than the evidence it carries, and a re-judged verdict would date the edge by its classification rather than by its extraction.",
].join("");

/** A Stack id, and the row ids a staleness fixture created. */
interface StaleFixture {
  readonly stackId: string;
  readonly relationshipId: string;
  readonly documentId: string;
}

/**
 * Build a Stack that is stale by every timestamp this schema records.
 *
 * The extraction happens FIRST and the document arrives afterwards with a different
 * `source_hash`, so `extracted_at < ingested_at` holds and the stored hash is not the one
 * the extraction could have seen. That is as close to "genuinely stale" as the schema can
 * express, and it is the fixture a timestamp shortcut would report a finding on.
 *
 * @param slug - Name of the Stack, visible in a failure message.
 * @returns The Stack id and the ids the fixture created.
 */
async function staleFixture(slug: string): Promise<StaleFixture> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const entities = await twoEntities(client, stackId, ["Billing Service", "Payment Gateway"]);
    const relationshipRows = await client<{ id: string }[]>`
      insert into ontology_relationships
        (stack_id, from_entity_id, to_entity_id, type, extracted_at)
      values (${stackId}, ${entities[0]}, ${entities[1]}, 'requires', now() - interval '1 day')
      returning id`;
    const relationshipId = relationshipRows[0]?.id;
    if (relationshipId === undefined) throw new Error("relationship insert returned no row");
    const documentId = await insertDocument(client, stackId);
    return { stackId, relationshipId, documentId };
  });
}

/**
 * Insert the document, then change its `source_hash` — the version bump nothing recorded.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the document belongs to.
 * @returns The document id.
 */
async function insertDocument(client: Sql, stackId: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
    values (${stackId}, 'source.md', ${`${stackId}/source.md`}, 1024, 'hash-before')
    returning id`;
  const documentId = rows[0]?.id;
  if (documentId === undefined) throw new Error("document insert returned no row");
  await client`
    update stack_documents set source_hash = 'hash-after' where id = ${documentId}`;
  return documentId;
}

/**
 * Count the rows a timestamp shortcut would call stale, read WITHOUT the axis.
 *
 * @param stackId - The Stack to inspect.
 * @returns The rows extracted before their Stack's document was ingested.
 */
async function naivelyStaleRows(stackId: string): Promise<number> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const rows = await client<{ stale: number }[]>`
      select count(*)::int as stale
      from ontology_relationships relationship
      join stack_documents document on document.stack_id = relationship.stack_id
      where relationship.stack_id = ${stackId}
        and relationship.extracted_at < document.ingested_at`;
    return rows[0]?.stale ?? -1;
  });
}

/** Run the axis the way the route will: one connection, one handle. */
async function measure(stackId: string): Promise<HealthAxisRecord> {
  return await withClient(freshDatabaseUrl(), async (client) =>
    measureStaleness(createDatabase(client), stackId),
  );
}

describe("A2 — a graph stale by every recorded timestamp is still not measurable", () => {
  it("reports no-verificado over a fixture a timestamp comparison would call stale", async () => {
    const { stackId } = await staleFixture("a2-stale");

    // The fixture earns the assertion: the rows really are stale by that reading, so the
    // refusal below cannot be a clean dataset passing for an absent signal.
    expect(await naivelyStaleRows(stackId)).toBe(1);

    const axis = await measure(stackId);

    expect(axis.axis).toBe(STALENESS_AXIS);
    expect(axis.state).toBe("no-verificado");
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(0);
    expect(axis.items).toEqual([]);
  });

  it("names the absent signal, not merely the absence of a comparison", async () => {
    const { stackId } = await staleFixture("a2-reason");

    const axis = await measure(stackId);

    expect(axis.reason).toBe(PINNED_REASON);
    expect(axis.reason).toBe(STALENESS_REASON);
    expect(axis.reason).toContain("extracted_at");
    expect(axis.reason).toContain("stack_documents.source_hash");
    // The fact that IS measured and kept: the instant the row carries is the FIRST
    // extraction's, and a re-extraction does not move it.
    expect(axis.reason).toContain("keeps the FIRST extraction");
    expect(axis.reason).toContain("core/health/reextraction-timestamps.test.ts");
    // The shortcut this pin exists to stop, named in the reason itself.
    expect(axis.reason).toContain("ingested_at");
  });
});

describe("A2 — each corrected claim is pinned in the served string", () => {
  it("names the recorded input version hash instead of claiming none was taken", async () => {
    const { stackId } = await staleFixture("a2-reason-hash");

    const reason = (await measure(stackId)).reason ?? "";

    // S1: `document_id` names the document version, and that row carries the hash.
    expect(reason).toContain("document_id, db/schema.sql:694");
    expect(reason).toContain("stack_documents.source_hash");
    expect(reason).toContain("(db/schema.sql:61)");
    expect(reason).toContain("content_hash (db/schema.sql:101)");
    // The claim this unit removed, in the words it used.
    expect(reason).not.toContain("No version hash of that input was taken");
    expect(reason).not.toContain("nothing to compare a current hash with");
  });

  it("names the classification stamp a relationship row does carry, not an absolute absence", async () => {
    const { stackId } = await staleFixture("a2-reason-seen-at");

    const reason = (await measure(stackId)).reason ?? "";

    // S2: the entity instant, and the relationship columns that do not exist on that table.
    expect(reason).toContain("last_seen_at (db/schema.sql:159)");
    expect(reason).toContain("(core/document-consolidation.ts:188-192)");
    expect(reason).toContain("(db/schema.sql:181-204)");
    // The stamp a relationship row DOES carry, named with its line and its writer.
    expect(reason).toContain("classification_updated_at (db/schema.sql:420)");
    expect(reason).toContain("db/schema.sql:417");
    expect(reason).toContain("persist-classification.ts:253");
    expect(reason).toContain("not extraction stamps");
    // The absolute absence claim this correction round removed.
    expect(reason).not.toContain("for no relationship");
    expect(reason).not.toContain("cannot even say when it last looked");
  });

  it("cites both extracted_at columns, one per table, for the claim about both", async () => {
    const { stackId } = await staleFixture("a2-reason-two-extracted");

    const reason = (await measure(stackId)).reason ?? "";

    // S5 with S7: :194 is the relationship column and :162 the entity twin, so a claim about
    // "either table" must cite both rather than the relationship line alone.
    expect(reason).toContain("(db/schema.sql:162 on entities, db/schema.sql:194 on relationships)");
  });

  it("names the stated, underived designation as the comparison that cannot be written", async () => {
    const { stackId } = await staleFixture("a2-reason-current");

    const reason = (await measure(stackId)).reason ?? "";

    // S3 and S4: the inexpressible predicate, with the schema facts that make it so. The
    // designation column is named as EXISTING and the absence is moved to a DERIVATION, which is
    // what a reader can check: the column is in `db/schema.sql:773-778`, and no code derives one.
    expect(reason).toContain("storage_path carries no unique constraint");
    expect(reason).toContain("unique_hash_per_stack");
    expect(reason).toContain("(db/schema.sql:75)");
    expect(reason).toContain("current version");
  });
});

/** The false designation-absence clause S4 removed from the served reason. */
const FALSE_DESIGNATION_CLAIM = "no is_current, superseded or version column exists anywhere";

/** What the reason says instead: the designation exists on both tables, cited where it is declared. */
const DESIGNATION_CITATION = "(db/schema.sql:773-778)";

/**
 * The absence the reason still names, and the one a reader can check by opening the source.
 *
 * It is deliberately a sentence about DERIVATION rather than about columns, and no longer about a
 * missing writer: a relationship row's supersession has a writer (an `EdgeSuperseded` event states
 * it and the projector writes `superseded_at` and `superseded_by` on `ontology_relationships`) and
 * a document row's has one too (a `DocumentSuperseded` event states it and the command that
 * appends it writes the mark in the same transaction), while a mark is written ONLY when a caller
 * states one, nothing derives one and this axis reads no designation. Renamed from
 * `UNWRITTEN_DESIGNATION` by T10 (S12); the assertion is kept, not deleted.
 */
const STATED_DESIGNATION = "written only when a caller states it";

/** The partial indexes the reason names, and what they do NOT do. */
const CURRENT_ROW_INDEXES = "(db/schema.sql:783-784)";

/**
 * Claims that a writer exists, in the shapes the correction could plausibly take.
 *
 * A served sentence asserting one of these would be false today, and it is the kind of sentence
 * that is tempting to write: a reader asks "then how does a row get superseded?", and the honest
 * answer is that nothing does.
 */
const WRITER_EXISTS_CLAIMS = [
  "is marked superseded by",
  "marks rows superseded when",
  "the engine marks",
  "a backfill",
  "will be added",
] as const;

describe("S4 — the reason names the designation that exists and the mark that is stated, not derived", () => {
  it("replaces the false absence claim with the column the schema now carries", async () => {
    const { stackId } = await staleFixture("a2-s4-designation");

    const reason = (await measure(stackId)).reason ?? "";

    expect(reason).not.toContain(FALSE_DESIGNATION_CLAIM);
    // What replaced it: the designation by its real name, cited where it is declared, on both
    // tables — and what `current` means now that it is one timestamp rather than a flag.
    expect(reason).toContain("superseded_at");
    expect(reason).toContain(DESIGNATION_CITATION);
    expect(reason).toContain("superseded_by");
    expect(reason).toContain("superseded_reason");
    expect(reason).toContain("ontology_relationships");
  });

  it("moves the absence to the underived mark and names each supersession's writer", async () => {
    const { stackId } = await staleFixture("a2-s4-unwritten");

    const reason = (await measure(stackId)).reason ?? "";

    expect(reason).toContain(STATED_DESIGNATION);
    // The consequence a reader needs: nothing decides which of two never-superseded rows is
    // current, so the predicate stays inexpressible even though the column is there.
    expect(reason).toContain("designated current at once");
    expect(reason).toContain("DocumentSuperseded");
    for (const claim of WRITER_EXISTS_CLAIMS) {
      expect(reason).not.toContain(claim);
    }
  });
});

describe("S4 — the indexes exist without resolving which row is current", () => {
  it("says the current-row indexes narrow the filter without choosing among rows", async () => {
    const { stackId } = await staleFixture("a2-s4-indexes");

    const reason = (await measure(stackId)).reason ?? "";

    // S7 of the assignment: the indexes exist, so claiming no designation exists anywhere is
    // false; but they are partial and non-unique, so claiming they resolve which row is current
    // would be the next false sentence.
    expect(reason).toContain("idx_docs_current");
    expect(reason).toContain("idx_rels_current");
    expect(reason).toContain(CURRENT_ROW_INDEXES);
    expect(reason).toContain("partial, non-unique");
  });

  it("keeps refusing for both stated reasons, with the four failure modes intact", async () => {
    const { stackId } = await staleFixture("a2-s4-both-reasons");

    const reason = (await measure(stackId)).reason ?? "";

    // The mark is stated and never derived AND a relationship row still carries no last-extraction stamp:
    // dropping either half would make the refusal look like it turns on one fact alone.
    expect(reason).toContain(STATED_DESIGNATION);
    expect(reason).toContain("Nothing on a relationship row says when the edge was last EXTRACTED");
    expect(reason).toContain("refuses to approximate it with ingested_at, updated_at or");
    expect(reason).toContain("re-ingestion would report drift");
    expect(reason).toContain("an untouched document would report fresh");
    expect(reason).toContain("look newer");
    expect(reason).toContain("date the edge by its classification rather than by its extraction");
    expect(reason).toContain("keeps the FIRST extraction");
  });
});

describe("A2 — the refusal is the same refusal whatever the data says", () => {
  it("carries a non-empty reason and zeroed figures over an empty Stack too", async () => {
    const stackId = await withClient(freshDatabaseUrl(), (client) =>
      newStack(client, "a2-empty"),
    );

    const axis = await measure(stackId);

    expect(axis.state).toBe("no-verificado");
    expect(axis.count).toBe(0);
    expect(axis.population).toBe(0);
    expect(axis.items).toEqual([]);
    expect(axis.reason?.trim()).not.toBe("");
  });

  it("returns the identical record for a stale graph and an empty one", async () => {
    const stale = await staleFixture("a2-identical-stale");
    const empty = await withClient(freshDatabaseUrl(), (client) =>
      newStack(client, "a2-identical-empty"),
    );

    // The signal is absent in both cases, so the answer cannot depend on the rows: a record
    // that differed here would be claiming to have measured something it cannot see.
    expect(await measure(stale.stackId)).toEqual(await measure(empty));
  });
});
