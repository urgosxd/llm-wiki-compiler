/**
 * @file packages/llmwiki-kg/ts/src/core/health/staleness.test.ts
 * @description A2, staleness: an axis that must ALWAYS be `no-verificado`, and the fixture
 * that makes a shortcut impossible — a graph that is stale by every timestamp this schema
 * records, still refused, because the signal that would decide it does not exist.
 *
 * ## Why the bisection is the opposite of the other axes'
 *
 * S11 asks every axis to be bisected: the condition produces a finding, a clean fixture
 * produces silence. A2 cannot be bisected that way, and the honest substitute is the pin
 * below. `stack_documents.source_hash` identifies a document version
 * (`db/schema.sql:61`), and `ontology_relationships.extracted_at` records *when* an
 * extraction ran (`db/schema.sql:194`) — and `kg_evidence` records *what* it consumed, the
 * document and chunk of each candidate (`db/schema.sql:588-609`) — but no hash is taken at
 * extraction time, so there is no recorded version of that input to compare against.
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
 * It has to name the absent signal rather than the absent comparison, and it has to name the
 * record that DOES exist before the value that does not: `kg_evidence` stores the document and
 * chunk of every candidate, so a reason saying the schema records nothing about what fed an
 * extraction is false. A reason that only said "not computable" would leave a reader with no
 * way to judge whether the next migration fixes it or whether the axis should be deleted.
 */
const PINNED_REASON =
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
    // The second absent signal, measured rather than argued: the instant the row keeps is the
    // FIRST extraction's, and a re-extraction does not move it.
    expect(axis.reason).toContain("a re-extraction of an unchanged document leaves it untouched");
    expect(axis.reason).toContain("core/health/reextraction-timestamps.test.ts");
    expect(axis.reason).toContain("cannot even say when it last looked");
    // The shortcut this pin exists to stop, named in the reason itself.
    expect(axis.reason).toContain("ingested_at");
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
