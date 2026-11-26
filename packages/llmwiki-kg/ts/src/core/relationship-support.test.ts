/**
 * @file packages/llmwiki-kg/ts/src/core/relationship-support.test.ts
 * @description Which documents stated a relationship, and why the write that records it is the
 * safety property of this feature: `relationship_source_documents` is what lets a retraction
 * retire an edge a source alone stated, so an edge written WITHOUT its attribution is an edge
 * that can never be retired, and an edge written when the attribution FAILED is a lie.
 *
 * ## Three things the file proves, one describe each
 *
 * 1. THE SEAM. The support row is written by the same call that upserts the edge, from the same
 *    document id the entity pass used, so there is no second pass to forget to run. A caller that
 *    holds NO document (a backfeed, a consolidation, a repair) writes the edge and no support row,
 *    which is the UNKNOWN case the retirement predicate is built to protect: an edge with no rows
 *    at all is never retired.
 * 2. FAIL CLOSED. A support write that cannot be recorded ABORTS the edge instead of leaving one
 *    behind. That is also the observable proof that both writes share one transaction: the edge
 *    upsert has already run when the support insert fails, and only a rollback removes it.
 * 3. ONE TABLE, TWO COPIES. `db/schema.sql` (the container's init script) and the operator
 *    migration declare the same catalogue, tenancy included. Every other KG table's mirror is
 *    compared by `test/schema/kg-contradiction-findings-mirror.test.ts`, which is specialised to
 *    the contradiction tables; this one is compared here, for the table this unit creates.
 *
 * ## Why the rows are read with SQL and not from a return value
 *
 * The effect under test is a stored row nothing returns. Each case reads `relationship_source_documents`
 * joined to `stack_documents` and to `ontology_relationships`, so a case names the edge, the
 * document and the Stack it observed rather than trusting a caller.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { afterAll, describe, expect, it } from "vitest";

import { createDatabase } from "../db.js";
import type { Database } from "../db.js";
import { FixtureStacks } from "../routes/fixture-tenant.js";
import { createSuiteDatabase, withClient } from "../testing/per-run-database.js";
import type { SuiteDatabase } from "../testing/per-run-database.js";
import { suiteDatabase } from "../testing/suite-database.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRows,
  registerDocumentRow,
} from "./document-consolidation.js";
import type { ExtractedEntity, ExtractedRelationship } from "./extraction.js";

/** This process's database, and the gate for every block below. */
const probe = await suiteDatabase("Relationship attribution needs a Postgres database.");

/** Every Stack this file created, dropped before it ends. */
const stacks = new FixtureStacks();

/** Databases minted for the two-copies comparison, dropped before the file ends. */
const copies: SuiteDatabase[] = [];

/** Repository root, from this file, so the caller's cwd cannot decide which file is read. */
const REPO_ROOT = fileURLToPath(new URL("../../../../..", import.meta.url));

/** The relation this whole file is about. */
const TABLE = "relationship_source_documents";

/** The container's init script: one copy of the DDL. */
const SCHEMA = "packages/llmwiki-kg/db/schema.sql";

/** The operator migration: the other copy. */
const MIGRATION = "packages/llmwiki-kg/db/migration_relationship_source_documents.sql";

afterAll(async () => {
  await withClient(probe.url, (client) => stacks.deleteAll(createDatabase(client)));
  for (const copy of copies.splice(0)) await copy.drop();
});

/** One extracted entity. */
function entityNamed(name: string): ExtractedEntity {
  return { name, type: "concept", description: "", confidence: 0.9, sourceChunkIndices: [] };
}

/** One extracted edge between two named entities. */
function edgeBetween(from: string, to: string): ExtractedRelationship {
  return {
    fromEntityName: from,
    toEntityName: to,
    type: "RELATES_TO",
    description: "",
    confidence: 0.7,
    sourceChunkIndices: [],
  };
}

/** Runs `work` inside one transaction on this process's database. */
function inTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
  return withClient(probe.url, async (client) => createDatabase(client).transaction(work));
}

/** A unique source identity, so no case can reach another case's rows. */
function sourceOf(): string {
  return `https://relationship-support.test/${randomUUID()}.md`;
}

/** One Stack to write into, so no two cases can read each other's rows. */
async function newStack(): Promise<string> {
  const stackId = randomUUID();
  const name = `rel-support-${stackId.slice(0, 8)}`;
  await inTransaction((tx) =>
    tx.execute(sql`insert into stacks (id, name, domain) values (${stackId}, ${name}, ${name})`),
  );
  stacks.add(stackId);
  return stackId;
}

/**
 * Register one document and the two entities every case needs, exactly as the ingest path does.
 *
 * @param stackId - Stack to write into.
 * @param source - Source identity to register.
 * @returns The entity name→id map, which carries the document id the way the ingest path's does.
 */
async function seedEntities(
  stackId: string,
  source: string,
): Promise<ReadonlyMap<string, string>> {
  return inTransaction(async (tx) => {
    const documentId = await registerDocumentRow(tx, {
      stackId,
      source,
      body: `body of ${source}`,
      title: "Doc",
    });
    return consolidateEntityRows(tx, stackId, documentId, [entityNamed("Alpha"), entityNamed("Beta")]);
  });
}

/** `from->to by <storage_path>` for every stored support row of this Stack, sorted. */
async function supportRows(stackId: string): Promise<string[]> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<{ label: string }>(sql`
      select source.name || '->' || target.name || ' by ' || document.storage_path as label
      from relationship_source_documents support
      join ontology_relationships edge on edge.id = support.relationship_id
      join ontology_entities source on source.id = edge.from_entity_id
      join ontology_entities target on target.id = edge.to_entity_id
      join stack_documents document on document.id = support.document_id
      where support.stack_id = ${stackId}
      order by label
    `),
  );
  return rows.map((row) => row.label);
}

/** `from->to` labels of every edge this Stack holds, in insertion order. */
async function edges(stackId: string): Promise<string[]> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<{ label: string }>(sql`
      select source.name || '->' || target.name as label
      from ontology_relationships edge
      join ontology_entities source on source.id = edge.from_entity_id
      join ontology_entities target on target.id = edge.to_entity_id
      where edge.stack_id = ${stackId}
      order by edge.created_at
    `),
  );
  return rows.map((row) => row.label);
}

/** Write one edge through the shipped consolidator. */
async function writeEdge(
  stackId: string,
  names: ReadonlyMap<string, string>,
  from: string,
  to: string,
): Promise<void> {
  await inTransaction((tx) => consolidateRelationshipRows(tx, stackId, [edgeBetween(from, to)], names));
}

describe.skipIf(probe.skipReason !== false)("the write seam", () => {
  it("records the support row in the call that upserts the edge", async () => {
    const stackId = await newStack();
    const source = sourceOf();
    const names = await seedEntities(stackId, source);
    expect(await supportRows(stackId)).toEqual([]);

    await writeEdge(stackId, names, "Alpha", "Beta");

    // ONE call wrote both rows, and the attribution names the document the entity pass used.
    expect(await edges(stackId)).toEqual(["Alpha->Beta"]);
    expect(await supportRows(stackId)).toEqual([`Alpha->Beta by ${source}`]);
  });

  it("records no second support row when the same document states the edge again", async () => {
    const stackId = await newStack();
    const source = sourceOf();
    const names = await seedEntities(stackId, source);
    await writeEdge(stackId, names, "Alpha", "Beta");

    await writeEdge(stackId, names, "Alpha", "Beta");

    // A re-ingest is a REPLAY: one row per (edge, document), which is the primary key.
    expect(await supportRows(stackId)).toEqual([`Alpha->Beta by ${source}`]);
  });

  it("writes the edge and no attribution when the caller holds no document", async () => {
    const stackId = await newStack();
    const names = await seedEntities(stackId, sourceOf());
    // A path with no document in scope — a backfeed, a consolidation, a repair — passes the map
    // it built, which carries no document id. The edge is still written; its attribution is
    // UNKNOWN, and the retirement predicate never treats unknown as ownership.
    await writeEdge(stackId, new Map(names), "Alpha", "Beta");

    expect(await edges(stackId)).toEqual(["Alpha->Beta"]);
    expect(await supportRows(stackId)).toEqual([]);
  });
});

describe.skipIf(probe.skipReason !== false)("fail closed", () => {
  it("aborts instead of writing an edge whose attribution cannot be recorded", async () => {
    const stackId = await newStack();
    const source = sourceOf();
    const names = await seedEntities(stackId, source);
    await writeEdge(stackId, names, "Alpha", "Beta");
    expect(await edges(stackId)).toEqual(["Alpha->Beta"]);

    // A document id in scope that no `stack_documents` row holds: the support insert violates
    // its foreign key AFTER the edge upsert has run, on the same transaction.
    const unrecordable = Object.assign(new Map(names), {
      documentId: randomUUID(),
      rejectedRows: 0,
    });

    await expect(writeEdge(stackId, unrecordable, "Beta", "Alpha")).rejects.toThrow(
      /relationship_source_documents/,
    );

    // The second edge is GONE, which is the proof there is no second pass and no separate
    // transaction: the upsert ran, and only the rollback of the shared transaction removed it.
    expect(await edges(stackId)).toEqual(["Alpha->Beta"]);
    expect(await supportRows(stackId)).toEqual([`Alpha->Beta by ${source}`]);
  });
});

/** Every catalogue line of `table` in one database, sorted: what a reader of the table observes. */
async function catalogOf(client: Sql, table: string): Promise<string[]> {
  const columns = await client<{ line: string }[]>`
    select a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' ||
           case when a.attnotnull then 'not null' else 'nullable' end as line
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = ${table} and a.attnum > 0 and not a.attisdropped
  `;
  const constraints = await client<{ line: string }[]>`
    select pg_get_constraintdef(oid) as line from pg_constraint
    where conrelid = (${`public.${table}`})::regclass
  `;
  const indexes = await client<{ line: string }[]>`
    select indexdef as line from pg_indexes where schemaname = 'public' and tablename = ${table}
  `;
  const security = await client<{ line: string }[]>`
    select 'rls=' || c.relrowsecurity::text || ' force=' || c.relforcerowsecurity::text as line
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = ${table}
  `;
  const policies = await client<{ line: string }[]>`
    select cmd || ' using ' || coalesce(qual, '-') || ' check ' || coalesce(with_check, '-') as line
    from pg_policies where schemaname = 'public' and tablename = ${table}
  `;
  return [columns, constraints, indexes, security, policies]
    .flat()
    .map((row) => row.line)
    .sort();
}

/**
 * Catalog {@link TABLE} after ONE copy of the DDL re-created it.
 *
 * The suite database is built from every registered file, the table is dropped, and `copy` is the
 * only thing that creates it again — so a divergence belongs to the two copies and to nothing else.
 *
 * @param label - Suite-database label, so a provisioning failure names its purpose.
 * @param copy - The SQL that must re-create the table on its own.
 * @returns The catalogue, sorted.
 */
async function catalogFromCopy(label: string, copy: string): Promise<string[]> {
  const suite = await createSuiteDatabase(probe.url, label);
  copies.push(suite);
  try {
    return await withClient(suite.url, async (client) => {
      await client.unsafe(`drop table if exists ${TABLE} cascade`);
      await client.unsafe(copy);
      return catalogOf(client, TABLE);
    });
  } finally {
    await suite.drop();
  }
}

describe.skipIf(probe.skipReason !== false)("the two copies of the DDL", () => {
  it("declare the same catalogue, tenancy included, whichever one creates the table", async () => {
    const fromSchema = await catalogFromCopy(
      "rel-support-schema",
      await readFile(path.join(REPO_ROOT, SCHEMA), "utf-8"),
    );
    const fromMigration = await catalogFromCopy(
      "rel-support-migration",
      await readFile(path.join(REPO_ROOT, MIGRATION), "utf-8"),
    );

    expect(fromMigration).toEqual(fromSchema);
    // And the agreement is not two copies of "no tenancy": the row-level security is FORCED,
    // which is what binds the table owner, and the policy is the id-only one every KG table uses.
    expect(fromSchema).toContain("rls=true force=true");
    expect(fromSchema.some((line) => line.includes("app.stack_id"))).toBe(true);
  });
});
