/**
 * @file packages/llmwiki-kg/ts/src/testing/kg-axis-suite.ts
 * @description The fixture Stack the KG axis suites build and the record assertions they make,
 * written ONCE: the ontology declaration, the entity rows, the document, the relationship rows, and
 * the exact shape a refusal, a zero-over-a-population and a measurement of nothing are pinned to.
 *
 * ## Why this module exists
 *
 * Fourteen suites under `core/lint` and `core/health` each opened a per-run connection, minted a
 * Stack, wrote an ontology, inserted entity rows, a document and relationship rows, and then
 * asserted the same digits in the same order. That is one protocol written fourteen times, and
 * every copy is a place where the protocol can drift: an insert that forgets `returning id`, an
 * ontology written as a jsonb STRING instead of an object, a fixture that stores one entity fewer
 * than the population its case claims. The clone detector reported twenty-four groups of it, every
 * one of them test scaffolding and none of them a rule.
 *
 * What is shared here is the SCAFFOLDING and never a case: each suite still declares its own rows,
 * its own pinned strings and every one of its assertions. Two cases that assert different things
 * remain two cases.
 *
 * ## Why the row shapes are defaults rather than variants
 *
 * `ENTITY_ROWS`, the document and the relationship row each have one shape the schema accepts and
 * several spellings the suites used. An entity's `type` defaults to `SYSTEM` and its identity key
 * is omitted when a case does not name one, because the `fill_identity_key` trigger
 * (`db/schema.sql:572-574`) derives it from the name — writing a second fold here would be the
 * second fold this campaign already paid for once. A `rejected` row stores the verdict AND the
 * reason, because `ontology_rejection_reason` is what the write-time guard requires; a case cannot
 * ask for the verdict alone.
 *
 * ## Why the ontology is written through one function
 *
 * The column is `jsonb`, so `JSON.stringify(...)::jsonb` is the idiom the routes write it with
 * (`stacks.ts`, `ontologyFragment`); a jsonb STRING instead of an object violates
 * `valid_ontology_is_object`, which is how a hand-written fixture failed when it was written
 * another way. `undefined` leaves the column NULL, which is the state every refusal case needs —
 * so a case passes its spec's `ontology` and never branches on whether it has one.
 *
 * ## Why the record assertions are shared and the strings are not
 *
 * A refusal's figures are fixed at `0` by `refusedAxis` and a measurement's by `measuredAxis`, so
 * the shape is a property of the shared constructors and pinning it once is enough. The REASON is
 * not: it is each axis's own sentence, quoted verbatim in the suite that owns it, and it stays
 * there. The assertion helpers therefore take the pinned strings as arguments and never hold one.
 */
import { sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { expect } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { measureAttribution } from "../core/health/attribution.js";
import { createDatabase, type Database } from "../db.js";
import { freshDatabaseUrl, newStack } from "../schema-open-classification-harness.js";
import { withClient } from "./per-run-database.js";

/** One entity row a case wants stored; every field but the name has a schema-level default. */
export interface EntityRow {
  /** The name a reader sees; unique per Stack. */
  readonly name: string;
  /** The `type` value the row carries; `SYSTEM` when the case does not name one. */
  readonly type?: string;
  /**
   * The identity key. Omitted, the `fill_identity_key` trigger derives it from the name, which is
   * what an ingest write does when the extractor states no disambiguation.
   */
  readonly identityKey?: string;
  /** `rejected` stores the verdict beside the reason the write-time guard requires. */
  readonly verdict?: "accepted" | "rejected";
}

/**
 * One relationship row: its type, its endpoints as indexes into the Stack's entity rows, and the
 * verdict the row carries.
 *
 * The verdict is OPTIONAL and defaults to the stored default, `accepted`, so every existing triple
 * keeps the row it already stored. A `rejected` triple stores the reason beside the verdict, for
 * the same reason a rejected ENTITY row does: `ontology_rejection_reason_requires_rejected`
 * (`db/schema.sql:515-517`) refuses the verdict without one.
 */
export type RelationshipTriple = readonly [
  string,
  number,
  number,
  ("accepted" | "rejected")?,
];

/**
 * What a case wants stored before it measures.
 *
 * `entities` and `entityTypes` are two spellings of the same thing and a case uses one: the first
 * names its rows itself, the second names them by position (`Entity 0`, `Entity 1`) for the suites
 * whose cases index entities by TYPE.
 */
export interface StackSpec {
  /** Written to `stacks.ontology`; `undefined` leaves the column NULL. */
  readonly ontology?: unknown;
  /** One entity row per entry, stored in order. */
  readonly entities?: readonly EntityRow[];
  /** One entity per type, named by position, for the suites that index entities by type. */
  readonly entityTypes?: readonly string[];
  /** One relationship per `[type, from index, to index]` triple, indexed into the entity rows. */
  readonly relationships?: readonly RelationshipTriple[];
}

/**
 * The Stack shape the type-value suites share: a declaration, one entity per entity type, and one
 * relationship per relationship type between the first two entities.
 *
 * A8 and A11 both compare TYPE VALUES, so the pair an edge joins is irrelevant to them: what a case
 * varies is which types exist. Writing the rows from one spec keeps that shape identical wherever
 * it is stored, and leaves each case its own data.
 */
export interface TypeRowSpec {
  /** Written to `stacks.ontology`; `undefined` leaves the column NULL. */
  readonly ontology?: unknown;
  /** One entity row per entry, named by position. */
  readonly entityTypes: readonly string[];
  /** One relationship row per entry, between the fixture's first two entities. */
  readonly relationshipTypes: readonly string[];
}

/**
 * Turn a type-value spec into the rows those suites store.
 *
 * @param spec - The types the case declares and stores.
 * @returns The stack spec {@link KgAxisFixture.build} stores.
 */
export function typeRows(spec: TypeRowSpec): StackSpec {
  return {
    ontology: spec.ontology,
    entityTypes: spec.entityTypes,
    relationships: spec.relationshipTypes.map((type) => [type, 0, 1] as const),
  };
}

/**
 * Three service entities, in the order a cycle's triples index them: a, b, c.
 *
 * A cycle case varies the EDGES it stores and never the population those edges are counted over, so
 * the rows are declared once: a suite that stored two services and claimed three edges would
 * otherwise pass while its fixture and its case agreed with each other instead of with the graph.
 */
export const SERVICE_ROWS: readonly EntityRow[] = [
  { name: "service a", type: "SERVICE" },
  { name: "service b", type: "SERVICE" },
  { name: "service c", type: "SERVICE" },
];

/**
 * The three edges of `type` that close `a→b→c→a`, in `a→b→c` order starting from `startEdge`.
 *
 * One cycle is one graph however its rows happen to be stored, which is the premise A10's
 * rotation-invariant key rests on: the same three edges are inserted from each of their positions
 * and the detector must answer one finding for all three. The rotations are produced here, once,
 * rather than spelled out per suite — what a cycle case asserts is the finding, never the order its
 * fixture happened to store.
 *
 * @param type - The relationship type every edge carries.
 * @param startEdge - The edge the stored order begins at: `0` is `a→b`, `1` is `b→c`, `2` is `c→a`.
 * @returns The three triples, in the requested stored order.
 */
export function serviceCycle(
  type: string,
  startEdge: 0 | 1 | 2 = 0,
): readonly RelationshipTriple[] {
  const edges: readonly RelationshipTriple[] = [
    [type, 0, 1],
    [type, 1, 2],
    [type, 2, 0],
  ];
  return [...edges.slice(startEdge), ...edges.slice(0, startEdge)];
}

/** One fixture Stack, and the writes every axis suite needs on it. */
export interface KgAxisFixture {
  /** The Stack's own name, which also names its document and its document hash. */
  readonly slug: string;
  /** The per-run connection every write of this fixture goes through. */
  readonly client: Sql;
  readonly stackId: string;
  /** The handle the measurement reads through, built the way the route builds it. */
  readonly db: Database;
  /**
   * Store everything a spec asks for, in the order the schema's foreign keys require: the
   * declaration, the entity rows, then the relationship rows.
   *
   * @param spec - What the case wants stored.
   * @returns The entity ids, in the order the rows were stored.
   */
  build(spec: StackSpec): Promise<readonly string[]>;
  /** Store one entity row per spec, in order, and answer their ids in the same order. */
  entities(rows: readonly EntityRow[]): Promise<readonly string[]>;
  /** Store one entity row per spec, in order, and answer their ids keyed by name. */
  namedEntities(rows: readonly EntityRow[]): Promise<ReadonlyMap<string, string>>;
  /**
   * Store the Stack's one document and answer its id.
   *
   * One document per fixture Stack keeps an exact population assertion readable: a case counting
   * relationships or evidence rows never has to wonder which document a row landed on.
   */
  document(): Promise<string>;
  /**
   * Declare the Stack's ontology, written the way `stacks.ontology` stores it.
   *
   * @param declaration - The ontology; `undefined` leaves the column NULL, which is the refusal
   *   case every axis suite has.
   */
  ontology(declaration: unknown): Promise<void>;
  /** Store one relationship row per triple and answer their ids in the same order. */
  relationships(
    entityIds: readonly string[],
    triples: readonly RelationshipTriple[],
  ): Promise<readonly string[]>;
}

/** Answer the id an entity insert minted, or refuse a row PostgreSQL did not return. */
function firstEntityId(rows: readonly { id: string }[], name: string): string {
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`entity insert lost ${name}`);
  return id;
}

/**
 * Insert one entity row in the shape the spec asks for.
 *
 * The three statements are three shapes, not three spellings: a row that states no identity key
 * lets the trigger derive one, and a rejected row carries the reason the guard requires.
 */
async function insertEntity(client: Sql, stackId: string, row: EntityRow): Promise<string> {
  const type = row.type ?? "SYSTEM";
  const identityKey = row.identityKey;
  if (row.verdict === "rejected") {
    if (identityKey === undefined) {
      throw new Error(`a rejected entity row needs an identity key, and ${row.name} states none`);
    }
    const rows = await client<{ id: string }[]>`
      insert into ontology_entities
        (stack_id, name, type, identity_key, ontology_verdict, ontology_rejection_reason)
      values (${stackId}, ${row.name}, ${type}, ${identityKey}, 'rejected', 'UNKNOWN_ENTITY_TYPE')
      returning id`;
    return firstEntityId(rows, row.name);
  }
  if (identityKey === undefined) {
    const rows = await client<{ id: string }[]>`
      insert into ontology_entities (stack_id, name, type)
      values (${stackId}, ${row.name}, ${type}) returning id`;
    return firstEntityId(rows, row.name);
  }
  const rows = await client<{ id: string }[]>`
    insert into ontology_entities (stack_id, name, type, identity_key)
    values (${stackId}, ${row.name}, ${type}, ${identityKey}) returning id`;
  return firstEntityId(rows, row.name);
}

/** Insert the Stack's one document, named after the Stack, and answer its id. */
async function insertDocument(client: Sql, stackId: string, slug: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
    values (${stackId}, ${`${slug}.md`}, ${`${stackId}/${slug}.md`}, ${1024}, ${`hash-${slug}`})
    returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`document insert lost ${slug}.md`);
  return id;
}

/**
 * Insert one relationship row per triple, resolving each endpoint by its entity index.
 *
 * Two shapes, not two spellings: a triple that states no verdict (or `accepted`) stores the row the
 * table's own default describes, and a `rejected` triple stores the verdict AND the reason the
 * write-time guard requires.
 */
async function insertRelationships(
  client: Sql,
  stackId: string,
  entityIds: readonly string[],
  triples: readonly RelationshipTriple[],
): Promise<readonly string[]> {
  const ids: string[] = [];
  for (const [type, fromIndex, toIndex, verdict = "accepted"] of triples) {
    const from = entityIds[fromIndex];
    const to = entityIds[toIndex];
    if (from === undefined || to === undefined) {
      throw new Error(`a fixture never inserted entity ${String(fromIndex)} or ${String(toIndex)}`);
    }
    const rows =
      verdict === "rejected"
        ? await client<{ id: string }[]>`
            insert into ontology_relationships
              (stack_id, from_entity_id, to_entity_id, type, ontology_verdict,
               ontology_rejection_reason)
            values (${stackId}, ${from}, ${to}, ${type}, 'rejected',
                    'UNKNOWN_RELATIONSHIP_TYPE') returning id`
        : await client<{ id: string }[]>`
            insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
            values (${stackId}, ${from}, ${to}, ${type}) returning id`;
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`relationship insert lost the type ${type}`);
    ids.push(id);
  }
  return ids;
}

/** Store the Stack's declaration; `undefined` leaves the column NULL, which every refusal case needs. */
async function insertOntology(db: Database, stackId: string, declaration: unknown): Promise<void> {
  if (declaration === undefined) return;
  await db.execute(
    sql`update stacks set ontology = ${JSON.stringify(declaration)}::jsonb where id = ${stackId}`,
  );
}

/** Store one entity row per spec, in order, and answer their ids in the same order. */
async function insertEntities(
  client: Sql,
  stackId: string,
  rows: readonly EntityRow[],
): Promise<readonly string[]> {
  const ids: string[] = [];
  for (const row of rows) ids.push(await insertEntity(client, stackId, row));
  return ids;
}

/** Store one entity row per spec, in order, and answer their ids keyed by name. */
async function insertNamedEntities(
  client: Sql,
  stackId: string,
  rows: readonly EntityRow[],
): Promise<ReadonlyMap<string, string>> {
  const ids = await insertEntities(client, stackId, rows);
  const pairs: [string, string][] = [];
  for (const [index, row] of rows.entries()) {
    const id = ids[index];
    if (id === undefined) throw new Error(`entity insert lost ${row.name}`);
    pairs.push([row.name, id]);
  }
  return new Map(pairs);
}

/** Store everything a spec asks for, in the order the schema's foreign keys require. */
async function buildStack(
  client: Sql,
  db: Database,
  stackId: string,
  spec: StackSpec,
): Promise<readonly string[]> {
  await insertOntology(db, stackId, spec.ontology);
  const ids = await insertEntities(
    client,
    stackId,
    spec.entities ?? positionNamedRows(spec.entityTypes ?? []),
  );
  await insertRelationships(client, stackId, ids, spec.relationships ?? []);
  return ids;
}

/** Name one entity per type by position, for the suites whose cases index entities by TYPE. */
function positionNamedRows(types: readonly string[]): readonly EntityRow[] {
  return types.map((type, index) => ({ name: `Entity ${String(index)}`, type }));
}

/**
 * Create a fixture Stack through a client the caller already holds.
 *
 * Used where a case needs MORE than one Stack inside one connection — the orphan suite's scope
 * case stores a foreign relationship row on a second Stack — because a fresh connection per Stack
 * would put the two writes on two handles and hide which one the measurement read.
 *
 * @param client - The client every write of this fixture goes through.
 * @param slug - Name of the Stack, of its document and of its document hash.
 * @returns The fixture, ready to store rows.
 */
export async function kgAxisStack(client: Sql, slug: string): Promise<KgAxisFixture> {
  const stackId = await newStack(client, slug);
  const db = createDatabase(client);
  return {
    slug,
    client,
    stackId,
    db,
    build: async (spec: StackSpec) => await buildStack(client, db, stackId, spec),
    entities: async (rows: readonly EntityRow[]) => await insertEntities(client, stackId, rows),
    namedEntities: async (rows: readonly EntityRow[]) => await insertNamedEntities(client, stackId, rows),
    document: async () => await insertDocument(client, stackId, slug),
    ontology: async (declaration: unknown) => await insertOntology(db, stackId, declaration),
    relationships: async (entityIds: readonly string[], triples: readonly RelationshipTriple[]) =>
      await insertRelationships(client, stackId, entityIds, triples),
  };
}

/**
 * Run one case over a fresh per-run connection and one Stack on it.
 *
 * @param slug - Name of the Stack, of its document and of its document hash. A fresh Stack per
 *   case, so an exact population assertion cannot be spoiled by another case's rows: several
 *   suites share one test database and only the Stack id scopes them.
 * @param body - The case: store rows through the fixture, then measure.
 * @returns Whatever `body` answers.
 */
export async function withKgAxisFixture<T>(
  slug: string,
  body: (fixture: KgAxisFixture) => Promise<T>,
): Promise<T> {
  return await withClient(freshDatabaseUrl(), async (client) => await body(await kgAxisStack(client, slug)));
}

/**
 * The entity id a fixture stored under `name`, refusing a name it never used.
 *
 * @param ids - The ids {@link KgAxisFixture.namedEntities} answered.
 * @param name - The entity's name, as the case spelled it.
 * @returns The id the database minted.
 */
export function idOf(ids: ReadonlyMap<string, string>, name: string): string {
  const id = ids.get(name);
  if (id === undefined) throw new Error(`the fixture created no entity named ${name}`);
  return id;
}

/**
 * How many relationship rows `stackId` holds, counted WITHOUT going through an axis.
 *
 * The count exists so a case can compare an axis's own `population` with the table's row count: a
 * fixture that stored one row fewer than its case claims would otherwise pass, because the axis
 * and the case would agree with each other and both would be wrong.
 *
 * @param stackId - The Stack whose rows are counted.
 * @returns The row count, or `-1` when PostgreSQL answered no row at all.
 */
export async function countStoredRelationships(stackId: string): Promise<number> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const rows = await client<{ count: number }[]>`
      select count(*)::int as count from ontology_relationships where stack_id = ${stackId}`;
    return rows[0]?.count ?? -1;
  });
}

/**
 * Measure the three attribution directions over a Stack, the way the route does: one connection,
 * one handle.
 *
 * The directions share one denominator — the Stack's relationship rows — and two statements would
 * take two snapshots of a table another writer can change between them, so one call returns all
 * three and the figures a report compares were counted at the same instant.
 *
 * @param stackId - The Stack to measure.
 * @returns A1a, A1b and A1c, in the order the module returns them.
 */
export async function measureAttributionRecords(
  stackId: string,
): Promise<readonly [HealthAxisRecord, HealthAxisRecord, HealthAxisRecord]> {
  return await withClient(freshDatabaseUrl(), async (client) =>
    measureAttribution(createDatabase(client), stackId),
  );
}

/**
 * The A1c record of a Stack: the third attribution direction, measured over the other two.
 *
 * @param stackId - The Stack to measure.
 * @returns A1c, or a failure naming the module that produced no such record.
 */
export async function measureEvidenceRecord(stackId: string): Promise<HealthAxisRecord> {
  const axis = (await measureAttributionRecords(stackId))[2];
  if (axis === undefined) throw new Error("measureAttribution produced no A1c record");
  return axis;
}

/**
 * The figures, the state and the key set a REFUSAL is pinned to.
 *
 * Every field here is a property of `refusedAxis` rather than of one axis: the figures are fixed at
 * `0` and the item list is empty because nothing was read, no population label is carried because
 * there is nothing it was measured against, and the key set is exactly the shared constructor's. A
 * repair that turned a refusal into a result would have to move one of them.
 *
 * @param record - One axis record.
 */
export function expectRefusedShape(record: HealthAxisRecord): void {
  expect(record.state).toBe("no-verificado");
  expect(record.count).toBe(0);
  expect(record.population).toBe(0);
  expect(record.items).toEqual([]);
  // A refusal names no population: nothing was measured against one.
  expect(record.populationLabel).toBeUndefined();
  expect(Object.keys(record).sort()).toEqual(
    ["axis", "count", "items", "population", "reason", "state"].sort(),
  );
}

/** The reason an axis's refusal carries: its own sentence, quoted verbatim, and the served constant. */
export interface RefusalReasonPins {
  /** The sentence, written out in the suite that owns it. */
  readonly pinned: string;
  /** The constant the module serves, when the suite pins that too. */
  readonly served?: string;
}

/**
 * Assert that every record is the refusal its reasons describe.
 *
 * @param records - The records the case measured; one or both of an axis's pair.
 * @param pins - The sentences the refusal must carry, byte for byte.
 */
export function expectRefused(
  records: readonly HealthAxisRecord[],
  pins: RefusalReasonPins,
): void {
  for (const record of records) {
    expectRefusedShape(record);
    expect(record.reason).toBe(pins.pinned);
    if (pins.served !== undefined) expect(record.reason).toBe(pins.served);
  }
}

/**
 * Assert a MEASURED record's two figures and the invariant that makes them readable.
 *
 * `measuredAxis` refuses a count larger than its own denominator, so the denominator is what makes
 * the figure interpretable rather than decoration; the ordering assertion states that here so a
 * case cannot pass with a numerator that outgrew its population.
 *
 * @param record - One axis record.
 * @param population - How much the axis was measured against.
 * @param count - What it found.
 */
export function expectMeasured(record: HealthAxisRecord, population: number, count: number): void {
  expect(record.state).toBe("measured");
  expect(record.count).toBe(count);
  expect(record.population).toBe(population);
  expect(record.count).toBeLessThanOrEqual(record.population);
}

/**
 * Assert that a Stack with nothing to measure was MEASURED and found nothing.
 *
 * `measuredAxis` derives `measured-empty` from `population === 0`: this is a real result, and
 * refusing it would tell an operator the axis was never measured when it was.
 *
 * @param record - One axis record.
 */
export function expectMeasuredEmpty(record: HealthAxisRecord): void {
  expect(record.state).toBe("measured-empty");
  expect(record.count).toBe(0);
  expect(record.population).toBe(0);
  expect(record.items).toEqual([]);
}

/**
 * Assert a measured record states exactly the shared shape's fields.
 *
 * The shape is declared once in `@repo/foundation` and deliberately carries no `direction`, no
 * `rule` and no `severity`: a test that only checked the numbers would pass over a record that grew
 * a field the contract removed, so the key set is the assertion.
 *
 * @param record - One measured axis record, carrying a population label and no reason.
 */
export function expectMeasuredShape(record: HealthAxisRecord): void {
  expect(Object.keys(record).sort()).toEqual(
    ["axis", "count", "items", "population", "populationLabel", "state"].sort(),
  );
  expect(record).not.toHaveProperty("direction");
}
