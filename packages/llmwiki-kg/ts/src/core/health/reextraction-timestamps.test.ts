/**
 * @file packages/llmwiki-kg/ts/src/core/health/reextraction-timestamps.test.ts
 * @description The measurement A2's refusal rests on: does `extracted_at` ADVANCE when a
 * document is extracted a second time?
 *
 * ## Why this file measures instead of asserting a wish
 *
 * The A2 reason used to be argued from the writers: the relationship upsert's `do update set`
 * never refreshes `extracted_at`, so `ingested_at > extracted_at` compares a document's
 * arrival with an extraction instant that only ever records the FIRST extraction. That
 * argument is only worth what the database says. A staleness comparison built on a timestamp
 * that moves on every re-extraction would measure something; one built on a timestamp frozen
 * at the first extraction measures nothing and still reports a number — which is the defect
 * this measurement exists to rule out rather than assume.
 *
 * So the cases below drive the real writers — `registerDocumentRow`, then the same
 * `consolidateEntityRows` / `consolidateRelationshipRows` pair the ingest path calls — and
 * read the columns back. Nothing is simulated with an inline `update`.
 *
 * `registerDocumentRow` is a real production writer, but it is NOT the one the HTTP ingest
 * route uses (`routes/documents/upload.ts:177`). What this file measures is the GRAPH writers,
 * and those are the product's own `consolidateEntityRows` / `consolidateRelationshipRowsDetailed`,
 * called by `routes/ingest/compile-chunks.ts:531` and `:533`.
 *
 * ## The verdict these cases pin
 *
 * A re-extraction of the SAME document leaves `extracted_at` untouched on both tables, and on
 * entities it leaves `last_seen_at` untouched too, because the contribution row replays and
 * the entity update is skipped entirely. The graph therefore cannot say when it last looked:
 * there is no column anywhere that a second extraction moves.
 *
 * ## Why one case proves `last_seen_at` DOES move
 *
 * An equality assertion is worthless if the instrument cannot see a change at all. The last
 * case consolidates a SECOND document over the same entity, which is the one write that does
 * touch `last_seen_at`, and requires that column to advance while `extracted_at` stays put.
 * The contrast is what makes the first two cases evidence rather than a tautology.
 */
import { describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRows,
  registerDocumentRow,
} from "../document-consolidation.js";
import type { ConsolidationEntity, ConsolidationRelationship } from "../document-consolidation.js";

/** The two entities and the one edge every pass of this suite extracts, verbatim each time. */
const ENTITIES: readonly ConsolidationEntity[] = [
  { name: "Billing Service", type: "SYSTEM", description: "Takes money.", confidence: 0.7, sourceChunkIndices: [0] },
  { name: "Payment Gateway", type: "SYSTEM", description: "Moves money.", confidence: 0.7, sourceChunkIndices: [0] },
];

/** The one edge, keyed by the predicate the extractor read. */
const EDGES: readonly ConsolidationRelationship[] = [
  {
    fromEntityName: "Billing Service",
    toEntityName: "Payment Gateway",
    type: "requires",
    predicate: "requires",
    description: "Billing asks the gateway to move funds.",
    confidence: 0.7,
    sourceChunkIndices: [0],
  },
];

/** The document body every pass registers; unchanged between passes, as a re-ingest is. */
const BODY = "Billing Service requires Payment Gateway.";

/** One stored entity row's three provenance instants, as the database renders them. */
interface EntityStamps {
  id: string;
  extracted_at: string;
  last_seen_at: string;
  updated_at: string;
}

/** One stored relationship row's extraction instant, as the database renders it. */
interface EdgeStamps {
  id: string;
  extracted_at: string;
}

/** One Stack, and the single document every pass of a case registers. */
interface PassFixture {
  readonly stackId: string;
}

/** What one consolidation pass left behind, read after it committed. */
interface PassResult {
  readonly documentId: string;
  readonly entities: readonly EntityStamps[];
  readonly edges: readonly EdgeStamps[];
}

/** The two provenance rows of one Stack, rendered as text so equality is exact. */
async function stampsOf(stackId: string): Promise<{ entities: EntityStamps[]; edges: EdgeStamps[] }> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const entities = await client<EntityStamps[]>`
      select id::text as id, extracted_at::text as extracted_at,
             last_seen_at::text as last_seen_at, updated_at::text as updated_at
      from ontology_entities where stack_id = ${stackId} order by name`;
    const edges = await client<EdgeStamps[]>`
      select id::text as id, extracted_at::text as extracted_at
      from ontology_relationships where stack_id = ${stackId} order by type`;
    return { entities, edges };
  });
}

/**
 * Register one document against the Stack and consolidate both kinds over it.
 *
 * A pass runs in ONE transaction of its own, and the passes stay separate transactions, which is
 * what makes `now()` one instant for the whole pass and still advance between passes. The three
 * writes are handed the transaction rather than the pooled handle because that is what their
 * contract says (`tx - Transaction carrying the write`) and because the tenant binding they rely on
 * — `set_config('app.stack_id', ..., true)` — is transaction-local: on a pooled handle every
 * statement is its own implicit transaction, so the binding is gone before the next statement runs.
 *
 * @param stackId - The Stack to consolidate into.
 * @param source - The source identity; the same value across passes for one document.
 * @param body - The document text, unchanged across passes.
 * @returns The document id and the provenance rows the pass left stored.
 */
async function runPass(stackId: string, source: string, body: string): Promise<PassResult> {
  const documentId = await withClient(freshDatabaseUrl(), async (client) => {
    const db = createDatabase(client);
    return await db.transaction(async (tx) => {
      const registered = await registerDocumentRow(tx, {
        stackId,
        source,
        body,
        title: `${source}.md`,
      });
      const nameToId = await consolidateEntityRows(tx, stackId, registered, ENTITIES);
      await consolidateRelationshipRows(tx, stackId, EDGES, nameToId);
      return registered;
    });
  });
  const stored = await stampsOf(stackId);
  return { documentId, ...stored };
}

/**
 * Create one Stack for a case.
 *
 * @param slug - Name of the Stack, visible in a failure message.
 * @returns The Stack id.
 */
async function emptyStack(slug: string): Promise<PassFixture> {
  const stackId = await withClient(freshDatabaseUrl(), (client) => newStack(client, slug));
  return { stackId };
}

/**
 * Require every entity to have been rewritten while keeping its extraction instant.
 *
 * The corroboration pass really runs the entity update, so `last_seen_at` and `updated_at`
 * move. `extracted_at` is the column this file is about, and it does not move with them.
 *
 * @param first - The entities after the first, single-document pass.
 * @param second - The same entities after a second, different document corroborated them.
 */
function expectCorroborationMovesOnlySeenAt(
  first: readonly EntityStamps[],
  second: readonly EntityStamps[],
): void {
  expect(second).toHaveLength(first.length);
  for (const [index, before] of first.entries()) {
    const after = second[index];
    expect(after?.id).toBe(before.id);
    expect(after?.last_seen_at, "last_seen_at did not move on new corroboration").not.toBe(
      before.last_seen_at,
    );
    expect(after?.updated_at).not.toBe(before.updated_at);
    // The fact this file exists to establish: the row was rewritten and its extraction
    // instant stayed exactly where the first extraction left it.
    expect(after?.extracted_at, "extracted_at moved on new corroboration").toBe(before.extracted_at);
  }
}

describe("a re-extraction leaves extracted_at untouched, while corroboration advances last_seen_at", () => {
  it("holds both entity instants still, and the row id with them, across a second pass", async () => {
    const { stackId } = await emptyStack("reextract-entity");
    const first = await runPass(stackId, "src:reextract-entity", BODY);
    const second = await runPass(stackId, "src:reextract-entity", BODY);

    // Same document, so the same row was rewritten rather than a second one created.
    expect(second.documentId).toBe(first.documentId);
    expect(second.entities).toHaveLength(first.entities.length);
    expect(second.entities.map((row) => row.id)).toEqual(first.entities.map((row) => row.id));

    for (const [index, before] of first.entities.entries()) {
      const after = second.entities[index];
      expect(after?.extracted_at, "extracted_at moved on a re-extraction").toBe(before.extracted_at);
      // `last_seen_at` is the column whose comment calls it the AKS staleness signal
      // (`db/schema.sql:157-159`). It does not move either: the contribution row replays and
      // `consolidateEntityRows` runs no update statement at all for a known document.
      expect(after?.last_seen_at, "last_seen_at moved on a re-extraction").toBe(before.last_seen_at);
      expect(after?.updated_at, "updated_at moved on a re-extraction").toBe(before.updated_at);
    }
  });

  it("holds the relationship's extraction instant still although the upsert rewrote its row", async () => {
    const { stackId } = await emptyStack("reextract-edge");
    const first = await runPass(stackId, "src:reextract-edge", BODY);
    const second = await runPass(stackId, "src:reextract-edge", BODY);

    expect(second.edges).toHaveLength(1);
    const before = first.edges[0];
    const after = second.edges[0];

    // The collision clause matches this row, so the upsert really did execute over it: the
    // comparison below is about a row that was WRITTEN, not about a row nobody touched.
    expect(after?.id).toBe(before?.id);
    expect(after?.extracted_at, "extracted_at moved on a re-extraction").toBe(before?.extracted_at);
  });

  it("advances last_seen_at when a DIFFERENT document corroborates, and still not extracted_at", async () => {
    const { stackId } = await emptyStack("reextract-corrobate");
    const first = await runPass(stackId, "src:reextract-corrobate-alpha", BODY);
    const second = await runPass(stackId, "src:reextract-corrobate-beta", BODY);

    // A document row is ADDRESSED by `(stack_id, storage_path)`, so a different body alone would be
    // the SAME row; these two passes name two different sources, which is what makes this pass new
    // corroboration — the instrument sees a column move, which is what makes the equality assertions
    // of the two cases above evidence rather than a tautology.
    expect(second.documentId).not.toBe(first.documentId);
    expectCorroborationMovesOnlySeenAt(first.entities, second.entities);
    expect(second.edges[0]?.extracted_at).toBe(first.edges[0]?.extracted_at);
  });
});
