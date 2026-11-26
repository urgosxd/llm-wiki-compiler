/**
 * @file packages/llmwiki-kg/ts/src/core/source-forget.test.ts
 * @description S3: `forgetDocumentRows` retires the GRAPH rows a source alone
 * supported, proved against a REAL Postgres.
 *
 * ## Why the rows are read back instead of trusting a return value
 *
 * The defect this file pins is not a wrong answer, it is a wrong SILENCE: forgetting a
 * source deleted its `stack_documents` row and cascaded chunks, contributions and
 * evidence, while `ontology_entities` and `ontology_relationships` carry no document
 * column and therefore survived — and every read path serves them (`core/graph_read.ts`
 * and `core/stack_graph.ts` read `ontology_entities` directly, and
 * `entity_source_documents` is only a "contributing documents" list beside them). A
 * function that returns `void` cannot report that, so each case reads `ontology_entities`,
 * `ontology_relationships`, `entity_source_documents` and `stack_documents` with SQL.
 *
 * ## What is deliberately NOT retired
 *
 * Three cases pin what must NOT change, and they pass on the tree that predates the
 * retirement by construction:
 *
 *  - an edge between two SURVIVING entities survives even when only the forgotten source
 *    stated it, because `kg_evidence.candidate_ref` for a relationship is a run-scoped
 *    text key (`relationship:<documentId>:<from>|<predicate>|<to>`) and never the
 *    relationship's UUID, so no edge row can be attributed to the documents that stated
 *    it (S3's stated limitation, not an oversight);
 *  - an entity carrying NO support row at all is never retired, because absence of support
 *    is not evidence that this source owned the entity;
 *  - a sibling Stack holding the SAME source identity is untouched, because every
 *    statement binds `stack_id` — two Stacks may ingest one source, and that is the shape
 *    a lost scope clause silently reaches across.
 *
 * ## Why every case owns its Stacks
 *
 * Each case provisions its own Stack through `newStack()` and drops it from `afterAll`,
 * so no assertion can be satisfied by another case's rows and a failure names its own
 * data. No `describe.skipIf` guard invents a green: with no database the shared bootstrap
 * refuses loudly.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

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

/** How many rows of each table involved one Stack still holds. */
type StackRowCounts = {
  readonly documents: number;
  readonly entities: number;
  readonly edges: number;
  readonly contributions: number;
};

/** Entity names this Stack's graph still holds, read from the table the readers use. */
async function entityNames(stackId: string): Promise<string[]> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<{ name: string }>(
      sql`select name from ontology_entities where stack_id = ${stackId} order by name`,
    ),
  );
  return rows.map((row) => row.name);
}

/** `from->to` labels of every edge this Stack still holds. */
async function edgeLabels(stackId: string): Promise<string[]> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<{ label: string }>(sql`
      select source.name || '->' || target.name as label
      from ontology_relationships edge
      join ontology_entities source on source.id = edge.from_entity_id
      join ontology_entities target on target.id = edge.to_entity_id
      where edge.stack_id = ${stackId}
    `),
  );
  return rows.map((row) => row.label);
}

/** The `storage_path` of every document still recorded as supporting `name`. */
async function supportersOf(stackId: string, name: string): Promise<string[]> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<{ storage_path: string }>(sql`
      select document.storage_path
      from entity_source_documents contribution
      join stack_documents document on document.id = contribution.document_id
      join ontology_entities entity on entity.id = contribution.entity_id
      where entity.stack_id = ${stackId} and entity.name = ${name}
      order by document.storage_path
    `),
  );
  return rows.map((row) => row.storage_path);
}

/** How many rows of each table this Stack still holds. */
async function rowCounts(stackId: string): Promise<StackRowCounts | undefined> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<StackRowCounts>(sql`
      select
        (select count(*)::int from stack_documents where stack_id = ${stackId}) as documents,
        (select count(*)::int from ontology_entities where stack_id = ${stackId}) as entities,
        (select count(*)::int from ontology_relationships where stack_id = ${stackId}) as edges,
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
  it("removes one only the forgotten source mentioned", async () => {
    const stackId = await newStack();
    const source = sourceOf();
    await seed(stackId, source, { entities: ["Only-Once"] });
    expect(await entityNames(stackId)).toEqual(["Only-Once"]);

    await forget(stackId, source);

    expect(await entityNames(stackId)).toEqual([]);
    expect(await rowCounts(stackId)).toEqual({ documents: 0, entities: 0, edges: 0, contributions: 0 });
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
    // The contribution naming the SURVIVING document survives; the forgotten source's own
    // contribution cascaded away with its `stack_documents` row.
    expect(await supportersOf(stackId, "Alpha")).toEqual([kept]);
  });
});

describe.skipIf(probe.skipReason !== false)("retiring edges and unsupported entities", () => {
  it("removes an edge through the entity cascade, not a second delete", async () => {
    const stackId = await newStack();
    const forgotten = sourceOf();
    const kept = sourceOf();
    await seed(stackId, forgotten, { entities: ["Doomed", "Shared"], edges: [["Doomed", "Shared"] as const] });
    await seed(stackId, kept, { entities: ["Shared"] });

    await forget(stackId, forgotten);

    expect(await entityNames(stackId)).toEqual(["Shared"]);
    expect(await edgeLabels(stackId)).toEqual([]);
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

describe.skipIf(probe.skipReason !== false)("scoping, and the stated limitation", () => {
  it("keeps an edge between two surviving entities the source alone stated", async () => {
    const stackId = await newStack();
    const forgotten = sourceOf();
    const kept = sourceOf();
    await seed(stackId, forgotten, { entities: ["Gamma", "Delta"], edges: [["Gamma", "Delta"] as const] });
    await seed(stackId, kept, { entities: ["Gamma", "Delta"] });

    await forget(stackId, forgotten);

    // STATED LIMITATION, pinned as behaviour: kept even though only the forgotten source
    // stated it, because a relationship has no document attribution —
    // `kg_evidence.candidate_ref` for a relationship is the run-scoped TEXT KEY
    // `relationship:<documentId>:<from>|<predicate>|<to>`, never the relationship's UUID,
    // so attributing this row would mean reconstructing that key, which couples the
    // deletion to a classifier format that is free to change.
    expect(await edgeLabels(stackId)).toEqual(["Gamma->Delta"]);
  });

  it("leaves the same source identity in a sibling Stack untouched, and an unknown source is a no-op", async () => {
    const stackId = await newStack();
    const siblingId = await newStack();
    const source = sourceOf();
    await seed(stackId, source, { entities: ["Here"] });
    await seed(siblingId, source, { entities: ["There"] });

    await forget(stackId, source);

    // Same `storage_path`, different Stack: every one of the sibling's rows is still there.
    expect(await entityNames(siblingId)).toEqual(["There"]);
    expect(await rowCounts(siblingId)).toEqual({ documents: 1, entities: 1, edges: 0, contributions: 1 });
    // An unknown identity is the desired end state already: not an error.
    await expect(forget(stackId, sourceOf())).resolves.not.toThrow();
  });
});
