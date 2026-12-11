/**
 * @file packages/llmwiki-kg/ts/src/core/source-forget.test.ts
 * @description S20c: `forgetDocumentRows` closes the validity of the GRAPH rows a source alone
 * supported — it does not delete them — proved against a REAL Postgres.
 *
 * ## What the readers are served, and what the tables still hold
 *
 * Every read helper below applies the SAME predicate the readers splice (`retired_at is null`), so
 * `entityNames`, `edgeLabels`, `edgeIds` and the counts answer what a client is served: a retired
 * row is absent from them. `retiredEdgeIds` and the two `retired*` counters on {@link rowCounts}
 * are the other half of the claim, and they are what makes this file about a MARK rather than about
 * an erasure: the row is still there, and it is closed.
 *
 * ## Why the rows are read back instead of trusting a return value
 *
 * The defect this file pins is not a wrong answer, it is a wrong SILENCE: forgetting a source
 * deleted its `stack_documents` row and cascaded chunks, contributions and evidence, while
 * `ontology_entities` and `ontology_relationships` carry no document column and therefore survived —
 * and every read path serves them (`core/graph_read.ts` and `core/stack_graph.ts` read
 * `ontology_entities` directly, and `entity_source_documents` is only a "contributing documents"
 * list beside them). A function that returns `void` cannot report that, so each case reads
 * `ontology_entities`, `ontology_relationships`, `entity_source_documents` and `stack_documents`
 * with SQL.
 *
 * ## What is retired, and what must NEVER be
 *
 * An EDGE is retired by its own attribution now: `relationship_source_documents` records which
 * documents stated an edge, so "this source stated it and nothing else did" is answerable and the
 * edge's endpoints surviving no longer keeps it alive.
 *
 * An edge or an entity carrying NO support row at all is NEVER retired, and that is the rule this
 * file exists to protect rather than a detail of it: every row written before the attribution table
 * existed has zero support rows, so a rule that read absence as ownership would retire the whole
 * pre-existing graph on the first retraction. The two `exists` clauses — "this source supports it"
 * AND "nothing else does" — are what make absence UNKNOWN.
 *
 * A retirement also has NO CASCADE, which is the one shape that changed with S20c: the delete this
 * replaced took an entity's edges with it, so an unattributed edge hanging off a retired entity
 * went too. It now survives, and stays OPEN, because closing it would state that this source alone
 * stated it — a fact this source never established. Two cases below pin that difference instead of
 * leaving it to be discovered.
 *
 * Two more cases pin what must not move: an entity carrying no support row survives, and a sibling
 * Stack holding the SAME source identity is untouched, because every statement binds `stack_id` —
 * two Stacks may ingest one source, and that is the shape a lost scope clause silently reaches
 * across.
 *
 * ## Why every case owns its Stacks
 *
 * Each case provisions its own Stack through `newStack()` and drops it from `afterAll`, so no
 * assertion can be satisfied by another case's rows and a failure names its own data. No
 * `describe.skipIf` guard invents a green: with no database the shared bootstrap refuses loudly.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { createKgEmitter } from "./kg-events/emitter.js";
import { bindCallerStack } from "./stack_resolver.js";
import { createDatabase } from "../db.js";
import type { Database } from "../db.js";
import { FixtureStacks } from "../routes/fixture-tenant.js";
import { withClient } from "../testing/per-run-database.js";
import { suiteDatabase } from "../testing/suite-database.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRows,
  forgetDocumentRows,
  registerDocumentRow,
} from "./document-consolidation.js";
import { countEntitiesRetiredBy, countRelationshipsRetiredBy, openSupportClause } from "./source-forget.js";
import type { ExtractedEntity, ExtractedRelationship } from "./extraction.js";

/** This process's database, and the gate for every block below. */
const probe = await suiteDatabase("Source retirement needs a Postgres database.");

/** Every Stack this file created, dropped before it ends. */
const stacks = new FixtureStacks();

afterAll(async () => {
  await withClient(probe.url, (client) => stacks.deleteAll(createDatabase(client)));
});

/** What one document states: the entities it mentions and the edges between them. */
interface SourceContent {
  readonly entities: readonly string[];
  readonly edges?: readonly (readonly [string, string])[];
}

/** A unique source identity, so no case can reach another case's rows. */
function sourceOf(): string {
  return `https://forget-graph.test/${randomUUID()}.md`;
}

/** One extracted entity. */
function entityNamed(name: string): ExtractedEntity {
  return { name, type: "concept", description: "", confidence: 0.9, sourceChunkIndices: [] };
}

/** One extracted edge between two named entities. */
function edgeBetween(from: string, to: string): ExtractedRelationship {
  const type = "RELATES_TO";
  return { fromEntityName: from, toEntityName: to, type, description: "", confidence: 0.7, sourceChunkIndices: [] };
}

/** Runs `work` inside one transaction on this process's database. */
async function inTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
  return withClient(probe.url, (client) => createDatabase(client).transaction((tx) => work(tx)));
}

/** How many rows of each table this Stack holds: the ones the reads serve, and the closed ones. */
type StackRowCounts = {
  readonly documents: number; readonly entities: number; readonly edges: number;
  readonly retiredEntities: number; readonly retiredEdges: number; readonly contributions: number;
};

/** Every entity name the READ path serves, read from the table the readers use. */
async function entityNames(stackId: string): Promise<string[]> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<{ name: string }>(sql`
      select name from ontology_entities
      where stack_id = ${stackId} and retired_at is null order by name
    `),
  );
  return rows.map((row) => row.name);
}

/** `from->to` labels of every edge the READ path still serves. */
async function edgeLabels(stackId: string): Promise<string[]> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<{ label: string }>(sql`
      select source.name || '->' || target.name as label
      from ontology_relationships edge
      join ontology_entities source on source.id = edge.from_entity_id
      join ontology_entities target on target.id = edge.to_entity_id
      where edge.stack_id = ${stackId} and edge.retired_at is null
    `),
  );
  return rows.map((row) => row.label);
}

/** `from->to` labels of every LIVE edge, with the `storage_path` of each document supporting it. */
async function edgeSupporters(stackId: string): Promise<string[]> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<{ label: string }>(sql`
      select source.name || '->' || target.name || ' by ' || document.storage_path as label
      from ontology_relationships edge
      join ontology_entities source on source.id = edge.from_entity_id
      join ontology_entities target on target.id = edge.to_entity_id
      join relationship_source_documents support on support.relationship_id = edge.id
      join stack_documents document on document.id = support.document_id
      where edge.stack_id = ${stackId} and edge.retired_at is null and ${openSupportClause("support")}
      order by label
    `),
  );
  return rows.map((row) => row.label);
}

/**
 * The `storage_path` of every document still recorded as supporting `name`.
 *
 * A CLOSED contribution is not a supporter (S21, S21a): the row is preserved so the closure is
 * replayable, and the read serves the difference. The clause is SPLICED from `source-forget.ts`
 * rather than re-spelled here, so this helper and the retirement predicate cannot disagree about
 * who supports what — a test-only filter that production did not apply is exactly the defect this
 * round closed.
 */
async function supportersOf(stackId: string, name: string): Promise<string[]> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<{ storage_path: string }>(sql`
      select document.storage_path
      from entity_source_documents contribution
      join stack_documents document on document.id = contribution.document_id
      join ontology_entities entity on entity.id = contribution.entity_id
      where entity.stack_id = ${stackId} and entity.name = ${name} and ${openSupportClause("contribution")}
      order by document.storage_path
    `),
  );
  return rows.map((row) => row.storage_path);
}

/** How many rows of each table this Stack holds, splitting the graph rows by their mark. */
async function rowCounts(stackId: string): Promise<StackRowCounts | undefined> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<StackRowCounts>(sql`
      select
        (select count(*)::int from stack_documents where stack_id = ${stackId}) as documents,
        (select count(*)::int from ontology_entities
          where stack_id = ${stackId} and retired_at is null) as entities,
        (select count(*)::int from ontology_relationships
          where stack_id = ${stackId} and retired_at is null) as edges,
        (select count(*)::int from ontology_entities e2
          where e2.stack_id = ${stackId} and e2.retired_at is not null) as "retiredEntities",
        (select count(*)::int from ontology_relationships r2
          where r2.stack_id = ${stackId} and r2.retired_at is not null) as "retiredEdges",
        (select count(*)::int from entity_source_documents where stack_id = ${stackId})
          as contributions
    `),
  );
  return rows[0];
}

/** One Stack to write into, so no two cases can read each other's rows. */
async function newStack(): Promise<string> {
  const stackId = randomUUID();
  const name = `forget-graph-${stackId.slice(0, 8)}`;
  await inTransaction((tx) =>
    tx.execute(sql`insert into stacks (id, name, domain) values (${stackId}, ${name}, ${name})`),
  );
  stacks.add(stackId);
  return stackId;
}

/** Registers one document for `source` and writes every entity and edge it states. */
async function seed(stackId: string, source: string, content: SourceContent): Promise<void> {
  await inTransaction(async (tx) => {
    const body = `body of ${source}`;
    const documentId = await registerDocumentRow(tx, { stackId, source, body, title: "Doc" });
    const nameToId = await consolidateEntityRows(tx, stackId, documentId, content.entities.map(entityNamed));
    const edges = (content.edges ?? []).map(([from, to]) => edgeBetween(from, to));
    if (edges.length > 0) await consolidateRelationshipRows(tx, stackId, edges, nameToId);
  });
}

/** Forgets `source` in `stackId`, exactly as the compiler's reconcile does. */
async function forget(stackId: string, source: string): Promise<void> {
  await inTransaction((tx) => forgetDocumentRows(tx, stackId, source));
}

describe.skipIf(probe.skipReason !== false)("retiring an entity", () => {
  it("retires one only the forgotten source mentioned, and keeps the row marked", async () => {
    const stackId = await newStack();
    const source = sourceOf();
    await seed(stackId, source, { entities: ["Only-Once"] });
    expect(await entityNames(stackId)).toEqual(["Only-Once"]);

    await forget(stackId, source);

    // Out of the READS, still a ROW: the row count's `retiredEntities` is what a delete would have
    // answered zero for. `documents` and `contributions` are RAW stored-row counts and they stay at
    // ONE for the same reason (S21e): the document row is closed rather than erased, and the
    // contribution it carried is preserved with `detached_at` set — a value of 0 here would be the
    // cascade this feature removed coming back as an expectation.
    expect(await entityNames(stackId)).toEqual([]);
    expect(await rowCounts(stackId)).toEqual({ documents: 1, entities: 0, edges: 0,
      retiredEntities: 1, retiredEdges: 0, contributions: 1 });
  });

  it("keeps one a second document also supports, with its edge and its support row", async () => {
    const stackId = await newStack();
    const forgotten = sourceOf();
    const kept = sourceOf();
    const shared = { entities: ["Alpha", "Beta"], edges: [["Alpha", "Beta"] as const] };
    await seed(stackId, forgotten, shared);
    await seed(stackId, kept, shared);

    await forget(stackId, forgotten);

    expect(await entityNames(stackId)).toEqual(["Alpha", "Beta"]);
    expect(await edgeLabels(stackId)).toEqual(["Alpha->Beta"]);
    // Neither row was this source's alone, so neither carries the mark.
    expect((await rowCounts(stackId))?.retiredEntities).toBe(0);
    expect((await rowCounts(stackId))?.retiredEdges).toBe(0);
    // The contribution naming the SURVIVING document is what a reader is served. The forgotten
    // source's own contribution row is still STORED — S21a preserves it — and it is CLOSED, which is
    // why this read filters `detached_at`: a supporter that left the Stack is not a supporter.
    expect(await supportersOf(stackId, "Alpha")).toEqual([kept]);
  });
});

describe.skipIf(probe.skipReason !== false)("retiring edges and unsupported entities", () => {
  it("retires the edge its own attribution names, not through a cascade", async () => {
    const stackId = await newStack();
    const forgotten = sourceOf();
    const kept = sourceOf();
    await seed(stackId, forgotten, { entities: ["Doomed", "Shared"], edges: [["Doomed", "Shared"] as const] });
    await seed(stackId, kept, { entities: ["Shared"] });

    await forget(stackId, forgotten);

    expect(await entityNames(stackId)).toEqual(["Shared"]);
    expect(await edgeLabels(stackId)).toEqual([]);
    // Both closures are marks, and both rows are still there: the edge was closed by its OWN
    // attribution, which is the only thing that made it this source's.
    expect((await rowCounts(stackId))?.retiredEntities).toBe(1);
    expect((await rowCounts(stackId))?.retiredEdges).toBe(1);
  });

  it("never retires an entity carrying no support row at all", async () => {
    const stackId = await newStack();
    const source = sourceOf();
    await seed(stackId, source, { entities: ["Seeded"] });
    await inTransaction((tx) =>
      tx.execute(sql`
        insert into ontology_entities (stack_id, name, type)
        values (${stackId}, 'Unsupported', 'concept')
      `),
    );

    await forget(stackId, source);

    // Absence of support is NOT evidence that this source owned the entity.
    expect(await entityNames(stackId)).toEqual(["Unsupported"]);
    expect(await supportersOf(stackId, "Unsupported")).toEqual([]);
  });
});

describe.skipIf(probe.skipReason !== false)("retiring an edge by its own attribution", () => {
  it("retires an edge only the forgotten source stated, though both endpoints survive", async () => {
    const stackId = await newStack();
    const forgotten = sourceOf();
    const kept = sourceOf();
    await seed(stackId, forgotten, { entities: ["Gamma", "Delta"], edges: [["Gamma", "Delta"] as const] });
    await seed(stackId, kept, { entities: ["Gamma", "Delta"] });

    await forget(stackId, forgotten);

    // Both entities survive, so nothing about their fate could be what retired this edge: the
    // edge's OWN support is what made it this source's, and nothing else stated it.
    expect(await entityNames(stackId)).toEqual(["Delta", "Gamma"]);
    expect(await edgeLabels(stackId)).toEqual([]);
  });

  it("keeps an edge a second document also stated, with its support row intact", async () => {
    const stackId = await newStack();
    const forgotten = sourceOf();
    const kept = sourceOf();
    const shared = { entities: ["Alpha", "Beta"], edges: [["Alpha", "Beta"] as const] };
    await seed(stackId, forgotten, shared);
    await seed(stackId, kept, shared);

    await forget(stackId, forgotten);

    expect(await edgeLabels(stackId)).toEqual(["Alpha->Beta"]);
    // The surviving document's own support row is the evidence the edge was not this source's
    // alone; the forgotten source's row is preserved and CLOSED, so the read filters it (S21a).
    expect(await edgeSupporters(stackId)).toEqual([`Alpha->Beta by ${kept}`]);
  });
});

/**
 * The PRE-MIGRATION state of a Stack: graph rows with NO support row at all.
 *
 * Written with raw SQL because no shipped writer can produce it: an edge carrying no
 * `relationship_source_documents` row is exactly what every edge stored before that table existed
 * looks like, and it is the state a retirement must never read as "this source's".
 *
 * @param stackId - Stack to write into.
 * @param source - Source identity that will state ONE of the two edges.
 * @returns The unattributed edge's id, and the attributed edge's id.
 */
/**
 * The `id` of the row at `index`, refusing an absent one instead of passing `undefined` on.
 *
 * @param rows - Rows returned by a `returning id` statement.
 * @param index - Which row is wanted.
 * @returns That row's id.
 */
function idAt(rows: readonly { id: string }[], index: number): string {
  const row = rows[index];
  if (row === undefined) throw new Error(`expected a row at index ${index}`);
  return row.id;
}

async function seedPreMigrationStack(
  stackId: string,
  source: string,
): Promise<{ readonly unattributed: string; readonly attributed: string }> {
  return inTransaction(async (tx) => {
    const ids = await tx.execute<{ id: string }>(sql`
      insert into ontology_entities (stack_id, name, type)
      values (${stackId}, 'First', 'concept'), (${stackId}, 'Second', 'concept'),
             (${stackId}, 'Third', 'concept'), (${stackId}, 'Fourth', 'concept')
      returning id
    `);
    const edges = await tx.execute<{ id: string }>(sql`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${stackId}, ${idAt(ids, 0)}, ${idAt(ids, 1)}, 'RELATES_TO'),
             (${stackId}, ${idAt(ids, 2)}, ${idAt(ids, 3)}, 'RELATES_TO')
      returning id
    `);
    const documentId = await registerDocumentRow(tx, { stackId, source, body: "body", title: "Doc" });
    // Support for ONE of the two edges, and for NO entity: the entity cascade must not be what
    // decides this case.
    await tx.execute(sql`
      insert into relationship_source_documents (relationship_id, document_id, stack_id)
      values (${idAt(edges, 1)}, ${documentId}, ${stackId})
    `);
    await declareSeededRows(
      tx,
      stackId,
      ids.map((row) => row.id),
      edges.map((row) => row.id),
    );
    return { unattributed: idAt(edges, 0), attributed: idAt(edges, 1) };
  });
}

/** One entity row carrying NO support row, which is what a row written before attribution is. */
async function insertUnattributedEntity(stackId: string, name: string): Promise<void> {
  await inTransaction((tx) =>
    tx.execute(sql`
      insert into ontology_entities (stack_id, name, type) values (${stackId}, ${name}, 'concept')
    `),
  );
}

/** The ids of the two edges {@link seedUnsupportedEdges} wrote, named for what they connect. */
type UnsupportedEdges = {
  readonly onVictim: string;
  readonly onBystanders: string;
};


/**
 * Declare raw-seeded rows in the Stack's log, so the projection can reach them (the flip).
 *
 * The fixtures below write rows with raw SQL on purpose — they model an estate stored before the
 * attribution table existed — and after the flip a row the log does not declare is outside the
 * projection's reach: the projection writes what the fold holds, so an undeclared row could be neither
 * rebuilt nor retired and every assertion about closing it would pass vacuously. This states the
 * declaration a genesis backfill states for such a row (S27): the same id the INSERT gave it, the
 * identity key the trigger derived, and no document.
 *
 * @param tx - Transaction that inserted the rows.
 * @param stackId - Stack the rows belong to.
 * @param entityIds - The entity rows to declare.
 * @param edgeIds - The relationship rows to declare.
 */
async function declareSeededRows(
  tx: Database,
  stackId: string,
  entityIds: readonly string[],
  edgeIds: readonly string[],
): Promise<void> {
  // The append reads the tenant from the transaction's own binding, so the fixture binds it here for
  // the same reason every production emitter's caller does.
  await bindCallerStack(tx, stackId, null);
  const emitter = createKgEmitter(tx, stackId);
  const entities = await tx.execute<{ id: string; name: string; type: string; identity_key: string }>(sql`
    select id, name, type, identity_key from ontology_entities
    where stack_id = ${stackId} and id = any(${sql.raw(`array[${entityIds.map((id) => `'${id}'::uuid`).join(",")}]`)})
  `);
  for (const entity of entities) {
    await emitter.emit({
      eventType: "NodeDeclared",
      identityKey: entity.identity_key,
      id: entity.id,
      name: entity.name,
      type: entity.type,
      description: null,
      confidence: 0.7,
      properties: {},
      documentId: null,
      class: { verdict: "accepted", reason: null, offending: null },
      extractedByModel: null,
    });
  }
  const edges = await tx.execute<{
    id: string;
    from_key: string;
    to_key: string;
    type: string;
  }>(sql`
    select edge.id, source_entity.identity_key as from_key, target_entity.identity_key as to_key, edge.type
    from ontology_relationships edge
    join ontology_entities source_entity on source_entity.id = edge.from_entity_id
    join ontology_entities target_entity on target_entity.id = edge.to_entity_id
    where edge.stack_id = ${stackId} and edge.id = any(${sql.raw(`array[${edgeIds.map((id) => `'${id}'::uuid`).join(",")}]`)})
  `);
  for (const edge of edges) {
    await emitter.emit({
      eventType: "EdgeDeclared",
      from: edge.from_key,
      to: edge.to_key,
      type: edge.type,
      polarity: null,
      modality: null,
      id: edge.id,
      predicate: edge.type,
      identityKey: edge.type.toLowerCase(),
      description: null,
      confidence: 0.7,
      documentId: null,
      class: { verdict: "accepted", reason: null, offending: null },
      extractedByModel: null,
    });
  }
}

/**
 * Writes `Survivor` and `Bystander` with no support row, plus two edges carrying none either: one
 * from the already-seeded `Victim`, one between the two bystanders.
 *
 * Written with raw SQL because no shipped writer produces a row without a
 * `relationship_source_documents` row — the shape every edge stored before that table existed has.
 *
 * ## Why the raw rows are DECLARED as well (the flip)
 *
 * A row the log does not declare is outside the projection's reach: the projection writes what the
 * fold holds, so a row with no declaration can be neither rebuilt nor retired, and the retirement
 * this file measures would silently do nothing. So the fixture states the declaration for every row
 * it inserted raw — the same id, the identity key the trigger derived, and no document — which is
 * exactly what the genesis backfill states for a pre-existing estate (S27). The property under test
 * is unchanged and still the interesting one: these subjects have NO attribution row at all.
 *
 * @param stackId - Stack to write into; its `Victim` entity must already exist.
 * @returns The id of each edge, so a case can name the one the cascade must take.
 */
async function seedUnsupportedEdges(stackId: string): Promise<UnsupportedEdges> {
  return inTransaction(async (tx) => {
    const bystanders = await tx.execute<{ id: string; name: string; identity_key: string }>(sql`
      insert into ontology_entities (stack_id, name, type)
      values (${stackId}, 'Survivor', 'concept'), (${stackId}, 'Bystander', 'concept')
      returning id, name, identity_key
    `);
    const victim = await tx.execute<{ id: string; identity_key: string }>(sql`
      select id, identity_key from ontology_entities where stack_id = ${stackId} and name = 'Victim'
    `);
    const edges = await tx.execute<{ id: string }>(sql`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${stackId}, ${idAt(victim, 0)}, ${idAt(bystanders, 0)}, 'RELATES_TO'),
             (${stackId}, ${idAt(bystanders, 1)}, ${idAt(bystanders, 0)}, 'RELATES_TO')
      returning id
    `);
    await declareSeededRows(
      tx,
      stackId,
      bystanders.map((row) => row.id),
      edges.map((row) => row.id),
    );
    return { onVictim: idAt(edges, 0), onBystanders: idAt(edges, 1) };
  });
}

/** How many `relationship_source_documents` rows this Stack holds for its edges. */
async function edgeSupportRowCount(stackId: string): Promise<number> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<{ n: number }>(sql`
      select count(*)::int as n
      from relationship_source_documents where stack_id = ${stackId}
    `),
  );
  return rows[0]?.n ?? 0;
}

/** The ids of every relationship row the READ path still serves. */
async function edgeIds(stackId: string): Promise<string[]> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<{ id: string }>(sql`
      select id from ontology_relationships
      where stack_id = ${stackId} and retired_at is null
    `),
  );
  return rows.map((row) => row.id);
}


describe.skipIf(probe.skipReason !== false)("an edge written before any attribution existed", () => {
  it("is never retired, while the supported edge beside it is", async () => {
    const stackId = await newStack();
    const source = sourceOf();
    const { unattributed, attributed } = await seedPreMigrationStack(stackId, source);
    expect(await edgeIds(stackId)).toHaveLength(2);

    await forget(stackId, source);

    // The one this source alone stated is closed; the one carrying NO support row is UNKNOWN and
    // stays OPEN, because absence of attribution is not evidence of ownership. Neither row left.
    expect(await edgeIds(stackId)).toEqual([unattributed]);
    expect((await rowCounts(stackId))?.retiredEdges).toBe(1);
    expect(attributed).not.toBe(unattributed);
  });

  it("leaves a Stack of unsupported edges whole when a different source is retracted", async () => {
    const stackId = await newStack();
    const source = sourceOf();
    await seed(stackId, source, { entities: ["Solo"] });
    await inTransaction(async (tx) => {
      const ids = await tx.execute<{ id: string }>(sql`
        insert into ontology_entities (stack_id, name, type)
        values (${stackId}, 'Left', 'concept'), (${stackId}, 'Right', 'concept')
        returning id
      `);
      await tx.execute(sql`
        insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
        values (${stackId}, ${ids[0]?.id}, ${ids[1]?.id}, 'RELATES_TO')
      `);
    });

    await forget(stackId, source);

    // `Solo` was this source's and leaves with it; not one unattributed edge does.
    expect(await entityNames(stackId)).toEqual(["Left", "Right"]);
    expect(await edgeLabels(stackId)).toEqual(["Left->Right"]);
  });
});

describe.skipIf(probe.skipReason !== false)("counting what a closure retires", () => {
  it("answers the exact number before the closure, and zero after it", async () => {
    const stackId = await newStack();
    const forgotten = sourceOf();
    const kept = sourceOf();
    await seed(stackId, forgotten, {
      entities: ["Alpha", "Beta", "Gamma", "Carried"],
      edges: [
        ["Alpha", "Beta" as const],
        ["Alpha", "Gamma" as const],
        ["Carried", "Alpha" as const],
      ],
    });
    await seed(stackId, kept, { entities: ["Alpha", "Beta", "Gamma"], edges: [["Alpha", "Beta"]] });

    const before = await inTransaction((tx) =>
      countRelationshipsRetiredBy(tx, stackId, forgotten),
    );
    // TWO: the edges this source alone stated. `Alpha->Beta` is NOT counted, because the surviving
    // document also stated it — a count of "edges this Stack holds" would have answered 3.
    expect(before).toBe(2);

    await forget(stackId, forgotten);

    // The shared edge survives, so a Stack-wide delta would have answered 2 as well — while a
    // compile that wrote rows during the removal would have moved that delta and not this
    // number. The predicate reads attribution, not the size of the table.
    expect(await edgeLabels(stackId)).toEqual(["Alpha->Beta"]);
    const after = await inTransaction((tx) => countRelationshipsRetiredBy(tx, stackId, forgotten));
    expect(after).toBe(0);
  });

  it("counts the entities the same retirement retires, and none it must keep", async () => {
    const stackId = await newStack();
    const forgotten = sourceOf();
    const kept = sourceOf();
    await seed(stackId, forgotten, { entities: ["Doomed", "Shared"] });
    await seed(stackId, kept, { entities: ["Shared"] });
    // An entity with NO support row: UNKNOWN, so never counted and never retired.
    await insertUnattributedEntity(stackId, "Unknown");

    // ONE: `Doomed`. Not `Shared`, which the surviving document also supports, and not
    // `Unknown`, which nothing attributes.
    expect(await inTransaction((tx) => countEntitiesRetiredBy(tx, stackId, forgotten))).toBe(1);

    await forget(stackId, forgotten);

    expect(await entityNames(stackId)).toEqual(["Shared", "Unknown"]);
    expect(await inTransaction((tx) => countEntitiesRetiredBy(tx, stackId, forgotten))).toBe(0);
  });
});

describe.skipIf(probe.skipReason !== false)("counting no edge the old cascade used to take", () => {
  it("counts only the edge the predicate names, and leaves the unattributed one open", async () => {
    const stackId = await newStack();
    const forgotten = sourceOf();
    await seed(stackId, forgotten, {
      entities: ["Victim", "Stated", "Target"],
      edges: [["Stated", "Target" as const]],
    });
    const unsupported = await seedUnsupportedEdges(stackId);
    // The premise as a fact: the Stack holds ONE edge support row, and it is `Stated->Target`'s.
    // `Victim->Survivor` carries none, so nothing can make it this source's.
    expect(await edgeSupportRowCount(stackId)).toBe(1);

    const counted = await inTransaction((tx) => countRelationshipsRetiredBy(tx, stackId, forgotten));

    // ONE, where the delete this replaced answered two. A retirement fires no `on delete` action,
    // so the edge carried by a retired entity is not closed with it — and a count with a second
    // arm would report an edge the closure leaves alone.
    expect(counted).toBe(1);

    await forget(stackId, forgotten);

    // Both unattributed edges survive and stay OPEN: `Victim` is closed, and an edge whose
    // neighbour left is a different fact from an edge this source alone stated. Exactly ONE edge
    // carries the mark — the one the predicate names.
    expect((await edgeIds(stackId)).sort()).toEqual([unsupported.onVictim, unsupported.onBystanders].sort());
    expect((await rowCounts(stackId))?.retiredEdges).toBe(1);
  });
});

describe.skipIf(probe.skipReason !== false)("an entity retired while carrying an edge it never supported", () => {
  it("leaves that edge open, because a mark cascades nothing", async () => {
    const stackId = await newStack();
    const forgotten = sourceOf();
    await seed(stackId, forgotten, { entities: ["Victim"] });
    const unsupported = await seedUnsupportedEdges(stackId);
    // The premise as a fact: NEITHER edge carries a support row, so neither is this source's.
    expect(await edgeSupportRowCount(stackId)).toBe(0);

    await forget(stackId, forgotten);

    // The discriminator is the DIFFERENCE from the delete: `Victim` is closed and still a row,
    // while the edge it carried keeps its validity — no predicate named it, and no cascade exists
    // to take it. Closing it would state that this source alone stated it, which is false.
    expect(await entityNames(stackId)).toEqual(["Bystander", "Survivor"]);
    expect((await rowCounts(stackId))?.retiredEdges).toBe(0);
    expect((await edgeIds(stackId)).sort()).toEqual(
      [unsupported.onVictim, unsupported.onBystanders].sort(),
    );
  });
});

describe.skipIf(probe.skipReason !== false)("scoping, and an unknown source", () => {
  it("leaves the same source identity in a sibling Stack untouched, and an unknown source is a no-op", async () => {
    const stackId = await newStack();
    const siblingId = await newStack();
    const source = sourceOf();
    await seed(stackId, source, { entities: ["Here"] });
    await seed(siblingId, source, { entities: ["There"] });

    await forget(stackId, source);

    // Same `storage_path`, different Stack: every one of the sibling's rows is still there.
    expect(await entityNames(siblingId)).toEqual(["There"]);
    expect(await rowCounts(siblingId)).toEqual({ documents: 1, entities: 1, edges: 0,
      retiredEntities: 0, retiredEdges: 0, contributions: 1 });
    // An unknown identity is the desired end state already: not an error.
    await expect(forget(stackId, sourceOf())).resolves.not.toThrow();
  });
});
