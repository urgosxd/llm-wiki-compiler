/**
 * @file packages/llmwiki-kg/ts/src/core/health/attribution.test.ts
 * @description A1a and A1b, attribution: a structural 0 whose cause is the absence of a
 * column, and a coverage ratio whose cause is the presence of one — measured over the SAME
 * relationship rows. A1c, the third direction, is measured in `evidence-presence.test.ts`.
 *
 * ## Why the two halves of each axis look different
 *
 * S11 requires every axis bisected: a fixture carrying the condition produces the finding
 * with its population, and a clean fixture produces silence with its population. A1b is
 * bisected the ordinary way — a fixture whose edges are all attributable reports 0 of N, and
 * a fixture holding one known unattributable edge names that edge over the same N.
 *
 * A1a's negative half CANNOT be written, and pretending otherwise would be the lie the axis
 * exists to refuse: `ontology_relationships` has no document column at all
 * (`db/schema.sql:181-204`), so no fixture can make a relationship row directly
 * attributable. Its bisection is therefore a PROVENANCE-BOUNDARY pair: one case proves the
 * 0 over a populated Stack, and the other pins the 0 to the SCHEMA by reading
 * `information_schema.columns` — so the number rests on the table's shape rather than on a
 * comment claiming what the shape is.
 *
 * ## Why both records are produced from one read
 *
 * The directions share one denominator — the Stack's relationship rows — and two statements
 * would take two snapshots of a table another writer can change between them. One call returns
 * all three records, so the figures a report compares were counted at the same instant.
 */
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { createDatabase } from "../../db.js";
import { withClient } from "../../testing/per-run-database.js";
import {
  ATTRIBUTION_POPULATION_LABEL,
  DIRECT_ATTRIBUTION_AXIS,
  DIRECT_ATTRIBUTION_REASON,
  TRANSITIVE_ATTRIBUTION_AXIS,
  TRANSITIVE_ATTRIBUTION_REASON,
  measureAttribution,
} from "./attribution.js";

/**
 * A1a's sentence, pinned VERBATIM.
 *
 * Written out rather than compared with itself: this is the sentence that turns a bare 0
 * into a fact about the schema, so editing the module and editing this string must be the
 * same act.
 */
const PINNED_DIRECT_REASON =
  "0 is structural, not a check that found nothing: ontology_relationships declares no " +
  "document column (db/schema.sql:181-204), so no relationship row — present or future — can " +
  "be attributed to a document directly. This count is 0 because no such column exists, not " +
  "because every row was attributed successfully; those are different facts, and only the " +
  "first one is about the schema.";

/** A1b's definition and its honesty clause, pinned verbatim for the same reason. */
const PINNED_TRANSITIVE_REASON =
  "A relationship row is attributable when BOTH of its endpoints have at least one row in " +
  "entity_source_documents (db/schema.sql:215-221), so its document set is the union of the " +
  "two endpoints' documents and is well defined even when the edge crosses documents. This " +
  "count is the rows that fail that test. The union is coverage, never ownership: a " +
  "cross-document edge's union is not a single owning document, so this axis says which " +
  "documents an edge came from, not which one owns it.";

/**
 * The denominator sentence, pinned verbatim: it describes the population, and only that.
 *
 * The attributable figure is NOT in this string and has no field of its own. It is
 * `population - count`, and a second stated copy of it would be a number that can disagree
 * with the first one without any reader noticing.
 */
const PINNED_POPULATION_LABEL = "ontology relationship rows in this Stack";

/** One fixture Stack: which entities exist, which of them have a source document, its edges. */
interface FixtureSpec {
  readonly slug: string;
  readonly names: readonly string[];
  /** Indexes into `names` of the entities a document fed. */
  readonly sourced: readonly number[];
  /** `[from, to, type]`, indexed into `names`, one row per edge. */
  readonly edges: readonly (readonly [number, number, string])[];
}

/** A fixture Stack and the relationship ids it created, in insertion order. */
interface AttributionFixture {
  readonly stackId: string;
  readonly edgeIds: readonly string[];
}

/**
 * Insert one entity per name, returning their ids in the order the names were given.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the entities belong to.
 * @param names - Entity names, unique per Stack.
 * @returns The ids the database minted.
 */
async function namedEntities(
  client: Sql,
  stackId: string,
  names: readonly string[],
): Promise<readonly string[]> {
  const ids: string[] = [];
  for (const name of names) {
    const rows = await client<{ id: string }[]>`
      insert into ontology_entities (stack_id, name, type)
      values (${stackId}, ${name}, 'SYSTEM') returning id`;
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`entity insert lost the row named ${name}`);
    ids.push(id);
  }
  return ids;
}

/**
 * Give each indexed entity one source document, through ONE document row.
 *
 * One document mentions several entities, which is the ordinary case: the join table is
 * what records the many-to-many, and `entity_source_documents` is the only attribution
 * relationships can inherit.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the documents belong to.
 * @param entityIds - Every entity of the Stack, indexed as the spec names them.
 * @param sourced - Indexes of the entities a document fed.
 */
async function sourceDocuments(
  client: Sql,
  stackId: string,
  entityIds: readonly string[],
  sourced: readonly number[],
): Promise<void> {
  if (sourced.length === 0) return;
  const rows = await client<{ id: string }[]>`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
    values (${stackId}, 'source.md', ${`${stackId}/source.md`}, 1024, ${`hash-${stackId}`})
    returning id`;
  const documentId = rows[0]?.id;
  if (documentId === undefined) throw new Error("document insert returned no row");
  for (const index of sourced) {
    const entityId = entityIds[index];
    if (entityId === undefined) throw new Error(`fixture names entity ${String(index)} that it never created`);
    await client`
      insert into entity_source_documents (entity_id, document_id, stack_id)
      values (${entityId}, ${documentId}, ${stackId})`;
  }
}

/**
 * Insert one edge between two entities of the fixture.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the edge belongs to.
 * @param entityIds - Every entity of the Stack, indexed as the spec names them.
 * @param edge - `[from, to, type]`, indexed into `entityIds`.
 * @returns The id the database minted.
 */
async function edgeRow(
  client: Sql,
  stackId: string,
  entityIds: readonly string[],
  edge: readonly [number, number, string],
): Promise<string> {
  const [from, to, type] = edge;
  const fromEntityId = entityIds[from];
  const toEntityId = entityIds[to];
  if (fromEntityId === undefined || toEntityId === undefined) {
    throw new Error(`edge "${type}" names an entity the fixture never created`);
  }
  const rows = await client<{ id: string }[]>`
    insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
    values (${stackId}, ${fromEntityId}, ${toEntityId}, ${type}) returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`relationship insert lost the edge "${type}"`);
  return id;
}

/**
 * Create a Stack holding exactly the requested entities, source documents and edges.
 *
 * @param spec - What the fixture should contain.
 * @returns The Stack id and the edge ids it created.
 */
async function fixture(spec: FixtureSpec): Promise<AttributionFixture> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, spec.slug);
    const entityIds = await namedEntities(client, stackId, spec.names);
    await sourceDocuments(client, stackId, entityIds, spec.sourced);
    const edgeIds: string[] = [];
    for (const edge of spec.edges) {
      edgeIds.push(await edgeRow(client, stackId, entityIds, edge));
    }
    return { stackId, edgeIds };
  });
}

/** Both records, run the way the route will: one connection, one handle. */
async function measure(
  stackId: string,
): Promise<readonly [HealthAxisRecord, HealthAxisRecord, HealthAxisRecord]> {
  return await withClient(freshDatabaseUrl(), async (client) =>
    measureAttribution(createDatabase(client), stackId),
  );
}

/** How many relationship rows `stackId` holds, counted without the axis. */
async function storedEdges(stackId: string): Promise<number> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const rows = await client<{ count: number }[]>`
      select count(*)::int as count from ontology_relationships where stack_id = ${stackId}`;
    return rows[0]?.count ?? -1;
  });
}

/** Every column of one `public` table, as the database reports them. */
async function columnsOf(table: string): Promise<readonly string[]> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const rows = await client<{ column_name: string }[]>`
      select column_name from information_schema.columns
      where table_schema = 'public' and table_name = ${table}
      order by column_name`;
    return rows.map((row) => row.column_name);
  });
}

/** Three entities: the two a covered edge can join, and one no document ever fed. */
const NAMES = ["Billing Service", "Payment Gateway", "Ledger"] as const;

/** Both endpoints have a source document, so every edge is attributable: nothing to report. */
const CLEAN: FixtureSpec = {
  slug: "a1b-clean",
  names: NAMES,
  sourced: [0, 1],
  edges: [
    [0, 1, "requires"],
    [1, 0, "triggers"],
    [0, 1, "produces"],
  ],
};

/** The SAME relationship count, with one edge touching the entity no document fed. */
const DIRTY: FixtureSpec = {
  slug: "a1b-dirty",
  names: NAMES,
  sourced: [0, 1],
  edges: [
    [0, 1, "requires"],
    [1, 0, "triggers"],
    [0, 2, "produces"],
  ],
};

describe("A1b — a Stack whose every edge is attributable reports silence, with its population", () => {
  it("reports 0 unattributable rows over the Stack's real relationship population", async () => {
    const { stackId } = await fixture(CLEAN);

    const [, transitive] = await measure(stackId);

    expect(transitive.axis).toBe(TRANSITIVE_ATTRIBUTION_AXIS);
    expect(transitive.state).toBe("measured");
    expect(transitive.count).toBe(0);
    expect(transitive.population).toBe(3);
    expect(transitive.population).toBe(await storedEdges(stackId));
    expect(transitive.items).toEqual([]);
  });

  it("labels the denominator and nothing else, with the caveat kept in `reason`", async () => {
    const { stackId } = await fixture({ ...CLEAN, slug: "a1b-clean-label" });

    const [, transitive] = await measure(stackId);

    expect(transitive.populationLabel).toBe(PINNED_POPULATION_LABEL);
    expect(transitive.populationLabel).toBe(ATTRIBUTION_POPULATION_LABEL);
    // The label's job is to say WHAT the denominator counted. A figure inside it is a
    // second copy of a derivable number, and a digit in it is a number that can drift
    // away from the population it claims to describe.
    expect(transitive.populationLabel).not.toContain("attributable");
    expect(transitive.populationLabel).not.toMatch(/[0-9]/);
    expect(transitive.reason).toBe(PINNED_TRANSITIVE_REASON);
    expect(transitive.reason).toBe(TRANSITIVE_ATTRIBUTION_REASON);
    expect(transitive.reason).toContain("coverage, never ownership");
  });

  it("states the attributable figure as the derivation population minus count", async () => {
    const clean = await fixture({ ...CLEAN, slug: "a1b-derived-clean" });
    const dirty = await fixture({ ...DIRTY, slug: "a1b-derived-dirty" });

    const [, cleanTransitive] = await measure(clean.stackId);
    const [, dirtyTransitive] = await measure(dirty.stackId);

    // `count` is the FINDING — the unattributable rows — so a clean fixture reads 0 of N
    // and the attributable figure is whatever the denominator has left over.
    expect(cleanTransitive.count).toBe(0);
    expect(cleanTransitive.population - cleanTransitive.count).toBe(3);
    expect(dirtyTransitive.count).toBe(1);
    expect(dirtyTransitive.population - dirtyTransitive.count).toBe(2);
    // Derived, never stored: a field for it would be a second number that can silently
    // disagree with the two it is computed from.
    expect(cleanTransitive).not.toHaveProperty("attributable");
    expect(dirtyTransitive).not.toHaveProperty("attributable");
  });
});

describe("A1b — a known unattributable edge is named, over the same denominator", () => {
  it("counts it, and names the relationship by identity with the endpoint that has no source", async () => {
    const { stackId, edgeIds } = await fixture(DIRTY);
    const unmatchedEdgeId = edgeIds[2];

    const [, transitive] = await measure(stackId);

    expect(transitive.count).toBe(1);
    expect(transitive.items).toHaveLength(1);
    expect(transitive.items[0]?.id).toBe(`ontology_relationships:${String(unmatchedEdgeId)}`);
    expect(transitive.items[0]?.detail).toBe(
      'relationship "produces" from "Billing Service" to "Ledger" is not attributable: ' +
        'the to endpoint "Ledger" has no source document',
    );
  });

  it("keeps the denominator identical to the clean half, so only the numerator moves", async () => {
    const clean = await fixture({ ...CLEAN, slug: "a1b-denominator-clean" });
    const dirty = await fixture({ ...DIRTY, slug: "a1b-denominator-dirty" });

    const [, cleanTransitive] = await measure(clean.stackId);
    const [, dirtyTransitive] = await measure(dirty.stackId);

    expect(dirtyTransitive.population).toBe(cleanTransitive.population);
    expect(dirtyTransitive.population).toBe(3);
    expect(dirtyTransitive.count).not.toBe(cleanTransitive.count);
    // The label describes the denominator, so it is identical on both halves while the
    // numerator moves — which is the whole reason it may not carry the numerator.
    expect(dirtyTransitive.populationLabel).toBe(cleanTransitive.populationLabel);
    expect(dirtyTransitive.populationLabel).toBe(PINNED_POPULATION_LABEL);
  });
});

describe("A1a — direct attribution is structurally zero over a populated Stack", () => {
  it("reports 0 with the Stack's relationship population, and names nothing", async () => {
    const { stackId } = await fixture({ ...DIRTY, slug: "a1a-populated" });

    const [direct] = await measure(stackId);

    expect(direct.axis).toBe(DIRECT_ATTRIBUTION_AXIS);
    expect(direct.state).toBe("measured");
    expect(direct.count).toBe(0);
    expect(direct.population).toBe(3);
    expect(direct.population).toBe(await storedEdges(stackId));
    expect(direct.items).toEqual([]);
  });

  it("says the 0 is structural, with the schema citation and no claim about the data", async () => {
    const { stackId } = await fixture({ ...DIRTY, slug: "a1a-reason" });

    const [direct] = await measure(stackId);

    expect(direct.reason).toBe(PINNED_DIRECT_REASON);
    expect(direct.reason).toBe(DIRECT_ATTRIBUTION_REASON);
    expect(direct.reason).toContain("db/schema.sql:181-204");
    // The two facts the sentence must keep apart: a column does not exist, versus nothing
    // being attributable. A reader who confuses them reads a schema fact as a data defect.
    expect(direct.reason).toContain("no such column exists");
    expect(direct.reason).toContain("not because every row was attributed successfully");
  });
});

describe("A1a — the zero is pinned to the schema, not to a comment", () => {
  it("finds no document-shaped column on ontology_relationships", async () => {
    const columns = await columnsOf("ontology_relationships");

    // The population half of the claim: the table really was inspected, so an empty list
    // cannot pass this case by accident.
    expect(columns.length).toBeGreaterThan(20);
    expect(columns.filter((column) => /document/i.test(column))).toEqual([]);
    expect(columns.filter((column) => /chunk|owner|attribution/i.test(column))).toEqual([]);
  });

  it("finds the document column the ENTITIES have, on the join table relationships lack", async () => {
    const joinTable = await columnsOf("entity_source_documents");

    // The headline, read from the catalogue: attribution exists on the entity side of the
    // graph and nowhere on the relationship side.
    expect(joinTable).toContain("document_id");
    expect(joinTable).toContain("entity_id");
    expect(await columnsOf("stack_documents")).toContain("source_hash");
  });
});
