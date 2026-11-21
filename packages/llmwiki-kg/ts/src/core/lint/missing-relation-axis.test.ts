/**
 * @file packages/llmwiki-kg/ts/src/core/lint/missing-relation-axis.test.ts
 * @description S7, A6's one axis record: the findings `detectMissingRelations` produced, counted
 * over the pair population the shipped record already publishes — a measurement OVER the detector's
 * findings, never a second detection, and under the axis id and population label the shipped health
 * module already serves.
 *
 * ## Why the identity of the shipped record is asserted, not assumed
 *
 * S7 re-points an EXISTING record at a new measurement. A record that changed its `axis` or its
 * `populationLabel` on the way would be a second record wearing the same position in the report,
 * so both strings are pinned twice: verbatim here, and against the constant imported from
 * `./axis-identity.ts`, which is where the identity lives.
 *
 * ## Why the detector's unit and the record's unit are asserted apart
 *
 * A finding is per `(pair, document, chunk)`, because a reader acts on it by opening that chunk.
 * The record's subject is the PAIR, because a reader asks "which two entities are unlinked", and a
 * pair missing in two chunks is one answer, not two. One case therefore puts one unlinked pair in
 * TWO chunks and requires TWO findings to become ONE item with both chunk references in its detail,
 * counted 1 over the 1 pair the shipped label counts once however many chunks it shares.
 *
 * ## Why the population is asserted beside the count
 *
 * `measuredAxis` refuses a count larger than its own denominator, so the denominator is not
 * decoration: it is what makes the figure readable. The denominator is the shipped one — distinct
 * unordered pairs sharing a source chunk, each counted once — so a clean case keeps a linked pair in
 * the population to prove the denominator is not just the numerator written twice, and every case
 * pins `count <= population`.
 *
 * ## Why the empty Stack is measured and not refused
 *
 * `measuredAxis` derives `measured-empty` from `population === 0`: a Stack whose evidence
 * co-observes no pair of entities was measured and found nothing, which is a real result, and
 * refusing it would tell an operator the axis was never measured when it was.
 */
import { describe, expect, it } from "vitest";

import type { Sql } from "postgres";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { createDatabase } from "../../db.js";
import { entityRef } from "../../routes/ingest/candidates.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import {
  MISSING_RELATION_AXIS,
  MISSING_RELATION_POPULATION_LABEL,
} from "./axis-identity.js";
import type { KgFinding } from "./findings.js";
import { detectMissingRelations } from "./missing-relation.js";
import { measureMissingRelations } from "./missing-relation-axis.js";

/** The axis id S7 re-points, pinned VERBATIM. */
const PINNED_AXIS = "A6-missing-relation";

/** The denominator sentence the shipped record publishes, pinned VERBATIM. */
const PINNED_POPULATION_LABEL =
  "entity pairs sharing a source chunk in this Stack, each unordered pair counted once";

/** One entity a fixture creates: the name a reader sees, and the key its evidence ref carries. */
interface EntitySpec {
  readonly name: string;
  readonly identityKey: string;
}

/** One `entity` evidence row: whose evidence, and in which chunk of the fixture's document. */
interface SpanSpec {
  readonly identityKey: string;
  readonly chunkIndex: number;
}

/** What a fixture created, so a case can assert on the real document id and the real findings. */
interface Fixture {
  readonly documentId: string;
  readonly findings: readonly KgFinding[];
  readonly record: HealthAxisRecord;
}

/** The two entities every case measures, so a case names only what it changes. */
const PAIR: readonly EntitySpec[] = [
  { name: "Billing Service", identityKey: "billing service" },
  { name: "Ledger", identityKey: "ledger" },
];

/** Both entities reading chunk 0, which is what makes them a pair. */
const SAME_CHUNK: readonly SpanSpec[] = [
  { identityKey: "billing service", chunkIndex: 0 },
  { identityKey: "ledger", chunkIndex: 0 },
];

/** Both entities reading chunks 0 AND 1: one pair, two co-occurrences, two findings. */
const TWO_CHUNKS: readonly SpanSpec[] = [
  { identityKey: "billing service", chunkIndex: 0 },
  { identityKey: "ledger", chunkIndex: 0 },
  { identityKey: "billing service", chunkIndex: 1 },
  { identityKey: "ledger", chunkIndex: 1 },
];

/** Insert the fixture's one document and answer its id. */
async function seedDocument(client: Sql, stackId: string, slug: string): Promise<string> {
  const document = await client<{ id: string }[]>`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
    values (${stackId}, ${`${slug}.md`}, ${`${stackId}/${slug}.md`}, ${1024},
            ${`hash-${slug}`})
    returning id`;
  const documentId = document[0]?.id;
  if (documentId === undefined) throw new Error(`document insert lost ${slug}.md`);
  return documentId;
}

/** Insert one entity row per spec and answer their ids, in insertion order. */
async function seedEntities(
  client: Sql,
  stackId: string,
  entities: readonly EntitySpec[],
): Promise<readonly string[]> {
  const ids: string[] = [];
  for (const entity of entities) {
    const rows = await client<{ id: string }[]>`
      insert into ontology_entities (stack_id, name, type, identity_key)
      values (${stackId}, ${entity.name}, 'SYSTEM', ${entity.identityKey}) returning id`;
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`entity insert lost ${entity.name}`);
    ids.push(id);
  }
  return ids;
}

/** Insert one evidence row per span, naming the entity by the identity key the span carries. */
async function seedSpans(
  client: Sql,
  stackId: string,
  documentId: string,
  spans: readonly SpanSpec[],
  ids: readonly string[],
  linked: boolean,
): Promise<void> {
  for (const span of spans) {
    await client`
      insert into kg_evidence
        (stack_id, candidate_kind, candidate_ref, document_id, chunk_index, evidence_text)
      values (${stackId}, 'entity', ${entityRef(documentId, span.identityKey)}, ${documentId},
              ${span.chunkIndex}, ${span.identityKey})`;
  }
  if (linked) {
    await client`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${stackId}, ${ids[1] ?? ""}, ${ids[0] ?? ""}, 'links')`;
  }
}

/**
 * Seed the chunked Stack a case describes: one document, its entities, their evidence rows, and —
 * when the case wants one — the edge that joins the first two entities.
 *
 * The three inserts are separate helpers so this function is only the ORDER they happen in, and so
 * the fixture cannot seed evidence against the WRONG document: the document id never leaves this
 * function without the rows that reference it.
 *
 * @param client - The per-run client the fixture writes through.
 * @param stackId - The Stack every row belongs to.
 * @param slug - The case's slug; it names the document and its hash, keeping fixtures distinct.
 * @param entities - One entity row per entry, named by position.
 * @param spans - One evidence row per entry: which entity read which chunk of the document.
 * @param linked - Whether to join the first two entities with a relationship row.
 * @returns The document every evidence row names.
 */
async function seedChunkedStack(
  client: Sql,
  stackId: string,
  slug: string,
  entities: readonly EntitySpec[],
  spans: readonly SpanSpec[],
  linked: boolean,
): Promise<{ documentId: string }> {
  const documentId = await seedDocument(client, stackId, slug);
  const ids = await seedEntities(client, stackId, entities);
  await seedSpans(client, stackId, documentId, spans, ids, linked);
  return { documentId };
}

/** Build the Stack a case describes, detect its findings, then measure the record over them. */
async function measure(
  slug: string,
  entities: readonly EntitySpec[],
  spans: readonly SpanSpec[],
  linked: boolean,
): Promise<Fixture> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const { documentId } = await seedChunkedStack(client, stackId, slug, entities, spans, linked);
    const db = createDatabase(client);
    const findings = await detectMissingRelations(db, stackId);
    return {
      documentId,
      findings,
      record: await measureMissingRelations(db, stackId, findings),
    };
  });
}

/** The sentence one finding carries, with its real document id and its real chunk. */
function messageOf(
  documentId: string,
  chunkIndex: number,
  left = "Billing Service",
  right = "Ledger",
): string {
  return (
    `entities "${left}" and "${right}" co-occur in document ` +
    `${documentId} chunk ${String(chunkIndex)} but no relationship connects them`
  );
}

describe("A6 — measured over the findings, under the shipped record's identity", () => {
  it("counts the finding beside its population, naming the pair once", async () => {
    const fixture = await measure("a6-axis-measured", PAIR, SAME_CHUNK, false);

    expect(fixture.record.axis).toBe(PINNED_AXIS);
    expect(fixture.record.axis).toBe(MISSING_RELATION_AXIS);
    expect(fixture.record.state).toBe("measured");
    expect(fixture.record.count).toBe(1);
    expect(fixture.record.population).toBe(1);
    expect(fixture.record.count).toBeLessThanOrEqual(fixture.record.population);
    expect(fixture.record.populationLabel).toBe(PINNED_POPULATION_LABEL);
    expect(fixture.record.populationLabel).toBe(MISSING_RELATION_POPULATION_LABEL);
    expect(fixture.record.reason).toBeUndefined();
    expect(fixture.record.items).toEqual([
      {
        id: "'Billing Service' and 'Ledger'",
        detail: messageOf(fixture.documentId, 0),
      },
    ]);
    expect(Object.keys(fixture.record).sort()).toEqual(
      ["axis", "count", "items", "population", "populationLabel", "state"].sort(),
    );
  });

  it("measures a linked pair as a zero over a real population, never as a refusal", async () => {
    const fixture = await measure("a6-axis-linked", PAIR, SAME_CHUNK, true);

    expect(fixture.record.state).toBe("measured");
    expect(fixture.record.count).toBe(0);
    // One pair, no relation joining it left missing: 0 of 1, not 0 of nothing.
    expect(fixture.record.population).toBe(1);
    expect(fixture.record.count).toBeLessThanOrEqual(fixture.record.population);
    expect(fixture.record.items).toEqual([]);
  });
});

describe("A6 — a pair missing in several chunks is one subject", () => {
  it("collapses two per-chunk findings into one item carrying both chunk references", async () => {
    const fixture = await measure("a6-axis-pair-aggregated", PAIR, TWO_CHUNKS, false);

    // The detector's unit: one finding per chunk, so the reader still gets both places to open.
    expect(fixture.findings).toHaveLength(2);
    expect(fixture.findings.map((finding) => finding.message)).toEqual([
      messageOf(fixture.documentId, 0),
      messageOf(fixture.documentId, 1),
    ]);

    // The record's unit: one subject, the unordered pair, counted once over the one pair the
    // shipped label counts once however many chunks it shares.
    expect(fixture.record.state).toBe("measured");
    expect(fixture.record.count).toBe(1);
    expect(fixture.record.population).toBe(1);
    expect(fixture.record.count).toBeLessThanOrEqual(fixture.record.population);
    expect(fixture.record.items).toEqual([
      {
        id: "'Billing Service' and 'Ledger'",
        detail: `${messageOf(fixture.documentId, 0)}; ${messageOf(fixture.documentId, 1)}`,
      },
    ]);
  });
});

describe("A6 — distinct missing pairs stay distinct subjects", () => {
  it("counts one subject per pair, inside the pair population", async () => {
    const fixture = await measure(
      "a6-axis-two-pairs",
      [...PAIR, { name: "Invoice", identityKey: "invoice" }],
      [
        { identityKey: "billing service", chunkIndex: 0 },
        { identityKey: "ledger", chunkIndex: 0 },
        { identityKey: "invoice", chunkIndex: 1 },
        { identityKey: "ledger", chunkIndex: 1 },
      ],
      false,
    );

    // Pair (billing service, ledger) reads chunk 0; pair (invoice, ledger) reads chunk 1.
    expect(fixture.findings).toHaveLength(2);
    expect(fixture.record.state).toBe("measured");
    expect(fixture.record.count).toBe(2);
    expect(fixture.record.population).toBe(2);
    expect(fixture.record.count).toBeLessThanOrEqual(fixture.record.population);
    expect(fixture.record.items).toEqual([
      {
        id: "'Billing Service' and 'Ledger'",
        detail: messageOf(fixture.documentId, 0),
      },
      {
        id: "'Invoice' and 'Ledger'",
        detail: messageOf(fixture.documentId, 1, "Invoice", "Ledger"),
      },
    ]);
  });
});

describe("A6 — a Stack whose evidence co-observes no pair is measured, never refused", () => {
  it("measures nothing as a measurement of nothing", async () => {
    const fixture = await measure("a6-axis-empty", PAIR, [], false);

    expect(fixture.record.state).toBe("measured-empty");
    expect(fixture.record.count).toBe(0);
    expect(fixture.record.population).toBe(0);
    expect(fixture.record.count).toBeLessThanOrEqual(fixture.record.population);
    expect(fixture.record.items).toEqual([]);
    expect(fixture.record.reason).toBeUndefined();
  });
});
