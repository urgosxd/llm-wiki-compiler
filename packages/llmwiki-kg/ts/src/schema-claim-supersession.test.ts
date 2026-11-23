/**
 * @file packages/llmwiki-kg/ts/src/schema-claim-supersession.test.ts
 * @description What the claim-supersession designation ALLOWS, once the schema is applied.
 *
 * The Semantic Contradiction Engine must be able to retire a claim a later extraction
 * contradicted WITHOUT deleting it: "A contradiction confirmed should not delete the old
 * knowledge. If a claim was valid previously, it can be marked as superseded." That needs a
 * current-version designation on the row, and until this change there was none — no
 * `is_current`, no `superseded`, no version unique over `storage_path`.
 *
 * So this file asserts, through the same public SQL surface every writer and reader uses:
 *
 * - the designation exists on `stack_documents` and `ontology_relationships`, is nullable and
 *   carries NO default, which is what makes `add column` a catalog-only change that rewrites
 *   no row and leaves every existing row current;
 * - current is `superseded_at is null`, so there is exactly ONE source of truth and no second
 *   boolean column can disagree with it;
 * - a marked row is still there, still identifiable as superseded from its own columns, absent
 *   from a current-only read and present in an unfiltered as-of read — as-of queries and
 *   history recovery stay possible;
 * - the designation is scoped to claims: entities and evidence are facts about what a document
 *   said, not claims that go out of date, and no uniqueness is imposed over `storage_path`,
 *   because one current row per path is the engine's job once it marks rows.
 *
 * `verified` is deliberately not used as the designation: flipping it changes
 * `?verified_only=true` export membership, so it is neither supersession nor reversible, and
 * the relationship case below proves a marking leaves it alone.
 *
 * Every assertion reads the database it just wrote; nothing here asserts internal storage it
 * has not queried. There are no `describe` groups because the house rule caps a function at 39
 * code lines and a group wrapper around these cases would exceed it.
 */
import type { Sql } from "postgres";
import { expect, it } from "vitest";

import {
  columnNames,
  freshDatabaseUrl,
  newStack,
  twoEntities,
} from "./schema-open-classification-harness.js";
import { withClient } from "./testing/per-run-database.js";

/** The designation, as the schema file `scripts/apply-schemas.sh` applies declares it. */
const DESIGNATION_COLUMNS = ["superseded_at", "superseded_by", "superseded_reason"];

/** Tables that hold a CLAIM, and therefore get the designation. */
const CLAIM_TABLES = ["stack_documents", "ontology_relationships"] as const;

/** Which of {@link CLAIM_TABLES} a helper or case is working on. */
type ClaimTable = (typeof CLAIM_TABLES)[number];

/** Tables the supersession decision scopes OUT: entities and evidence are not claims. */
const NON_CLAIM_TABLES = ["ontology_entities", "kg_evidence", "entity_source_documents"] as const;

/** One column's declared shape, as the catalog reports it. */
interface ColumnShape {
  readonly column_name: string;
  readonly data_type: string;
  readonly is_nullable: string;
  readonly column_default: string | null;
}

/** Every designation column's shape: nullable, no default, nothing else. */
const EXPECTED_DESIGNATION: readonly ColumnShape[] = [
  { column_name: "superseded_at", data_type: "timestamp with time zone", is_nullable: "YES", column_default: null },
  { column_name: "superseded_by", data_type: "text", is_nullable: "YES", column_default: null },
  { column_name: "superseded_reason", data_type: "text", is_nullable: "YES", column_default: null },
];

/** The instant the fixtures mark a row with, and the epoch it must round-trip to. */
const SUPERSEDED_AT_ISO = "2026-01-02T03:04:05Z";
const SUPERSEDED_AT_EPOCH = Date.UTC(2026, 0, 2, 3, 4, 5) / 1000;

/** Why the relationship fixture is superseded: the contradiction the engine would record. */
const CONTRADICTION = "contradicted by a newer extraction";

/** Why the document fixture is superseded: a later version of the same path replaced it. */
const REPLACED = "replaced by a later version of the same path";

/** Every column one `public` table declares, with the shape the catalog reports. */
async function columnShapes(client: Sql, table: string): Promise<ColumnShape[]> {
  return client<ColumnShape[]>`
    select column_name, data_type, is_nullable, column_default
    from information_schema.columns
    where table_schema = 'public' and table_name = ${table}
    order by column_name`;
}

/** Inserts one document row and returns its id. */
async function insertDocument(
  client: Sql,
  stackId: string,
  storagePath: string,
  sourceHash: string = `hash-${storagePath}`,
): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
    values (${stackId}, ${storagePath}, ${storagePath}, 12, ${sourceHash}) returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("document insert returned no row");
  return id;
}

/** Inserts one relationship row (over two fresh entities) and returns its id. */
async function insertRelationship(client: Sql, stackId: string): Promise<string> {
  const [from, to] = await twoEntities(client, stackId, ["Subject A", "Object B"]);
  const rows = await client<{ id: string }[]>`
    insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
    values (${stackId}, ${from}, ${to}, 'requires') returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("relationship insert returned no row");
  return id;
}

/** How many rows one claim table holds for a Stack: the count a marking must not change. */
async function countForStack(client: Sql, table: ClaimTable, stackId: string): Promise<number> {
  const rows =
    table === "stack_documents"
      ? await client<{ n: number }[]>`
          select count(*)::int as n from stack_documents where stack_id = ${stackId}`
      : await client<{ n: number }[]>`
          select count(*)::int as n from ontology_relationships where stack_id = ${stackId}`;
  const n = rows[0]?.n;
  if (n === undefined) throw new Error("count returned no row");
  return n;
}

/** Marks one row superseded the way the engine will: the three columns, and nothing else. */
async function markSuperseded(
  client: Sql,
  table: ClaimTable,
  id: string,
  by: string,
  reason: string,
): Promise<void> {
  if (table === "stack_documents") {
    await client`
      update stack_documents set superseded_at = ${SUPERSEDED_AT_ISO},
        superseded_by = ${by}, superseded_reason = ${reason} where id = ${id}`;
    return;
  }
  await client`
    update ontology_relationships set superseded_at = ${SUPERSEDED_AT_ISO},
      superseded_by = ${by}, superseded_reason = ${reason} where id = ${id}`;
}

it("declares the designation on every claim table, nullable and without a default", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    for (const table of CLAIM_TABLES) {
      const designation = (await columnShapes(client, table)).filter((row) =>
        DESIGNATION_COLUMNS.includes(row.column_name),
      );
      // Nullable with NO default: the column arrives without rewriting a single row.
      expect({ table, designation }).toEqual({ table, designation: EXPECTED_DESIGNATION });
    }
  });
});

it("adds no is_current flag beside the timestamp", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    for (const table of CLAIM_TABLES) {
      expect({ table, isCurrent: (await columnNames(client, table)).includes("is_current") }).toEqual({
        table,
        isCurrent: false,
      });
    }
  });
});

it("gives the current-row filter a partial, non-unique index on each claim table", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const indexes = await client<{ indexname: string; indexdef: string }[]>`
      select indexname, indexdef from pg_indexes
      where schemaname = 'public' and indexname in ('idx_docs_current', 'idx_rels_current')
      order by indexname`;
    expect(indexes.map((row) => row.indexname)).toEqual(["idx_docs_current", "idx_rels_current"]);
    for (const { indexname, indexdef } of indexes) {
      expect({ indexname, partial: indexdef.includes("WHERE (superseded_at IS NULL)") }).toEqual({
        indexname,
        partial: true,
      });
      // A current-row index must never become a uniqueness rule over the version.
      expect({ indexname, unique: indexdef.includes("UNIQUE") }).toEqual({ indexname, unique: false });
    }
  });
});

it("reads a freshly inserted row as current with no writer touching it", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, "supersede-fresh");
    const documentId = await insertDocument(client, stackId, "fresh.md");
    const relationshipId = await insertRelationship(client, stackId);
    const documents = await client<{ id: string; at: number | null }[]>`
      select id, extract(epoch from superseded_at)::float8 as at from stack_documents
      where id = ${documentId} and superseded_at is null`;
    expect(documents).toEqual([{ id: documentId, at: null }]);
    const relationships = await client<{ id: string; at: number | null }[]>`
      select id, extract(epoch from superseded_at)::float8 as at from ontology_relationships
      where id = ${relationshipId} and superseded_at is null`;
    expect(relationships).toEqual([{ id: relationshipId, at: null }]);
  });
});

it("keeps a superseded relationship present, identifiable and out of the current read", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, "supersede-relationship");
    const id = await insertRelationship(client, stackId);
    const before = await countForStack(client, "ontology_relationships", stackId);
    const by = `relationship:${id}`;
    await markSuperseded(client, "ontology_relationships", id, by, CONTRADICTION);
    // Not one row left the table: supersession is a marking, never a deletion.
    expect(await countForStack(client, "ontology_relationships", stackId)).toBe(before);
    const marked = await client<
      { epoch: number | null; superseded_by: string | null; superseded_reason: string | null; verified: boolean }[]
    >`
      select extract(epoch from superseded_at)::float8 as epoch, superseded_by, superseded_reason,
             verified
      from ontology_relationships where id = ${id}`;
    // Identifiable as superseded from its OWN columns, and `verified` keeps what it had.
    expect(marked).toEqual([
      { epoch: SUPERSEDED_AT_EPOCH, superseded_by: by, superseded_reason: CONTRADICTION, verified: false },
    ]);
    const current = await client<{ id: string }[]>`
      select id from ontology_relationships where stack_id = ${stackId} and superseded_at is null`;
    expect(current.map((row) => row.id)).not.toContain(id);
    const asOf = await client<{ id: string; at: number | null }[]>`
      select id, extract(epoch from superseded_at)::float8 as at
      from ontology_relationships where stack_id = ${stackId} order by id`;
    expect(asOf).toContainEqual({ id, at: SUPERSEDED_AT_EPOCH });
  });
});

it("keeps a superseded document present, identifiable and out of the current read", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, "supersede-document");
    const id = await insertDocument(client, stackId, "superseded.md");
    const before = await countForStack(client, "stack_documents", stackId);
    const by = `document:${id}`;
    await markSuperseded(client, "stack_documents", id, by, REPLACED);
    expect(await countForStack(client, "stack_documents", stackId)).toBe(before);
    const marked = await client<
      { epoch: number | null; superseded_by: string | null; superseded_reason: string | null }[]
    >`
      select extract(epoch from superseded_at)::float8 as epoch, superseded_by, superseded_reason
      from stack_documents where id = ${id}`;
    expect(marked).toEqual([{ epoch: SUPERSEDED_AT_EPOCH, superseded_by: by, superseded_reason: REPLACED }]);
    const current = await client<{ id: string }[]>`
      select id from stack_documents where stack_id = ${stackId} and superseded_at is null`;
    expect(current.map((row) => row.id)).not.toContain(id);
    const asOf = await client<{ id: string; at: number | null }[]>`
      select id, extract(epoch from superseded_at)::float8 as at
      from stack_documents where stack_id = ${stackId} order by id`;
    expect(asOf).toContainEqual({ id, at: SUPERSEDED_AT_EPOCH });
  });
});

it("leaves the non-claim tables alone and adds no uniqueness over storage_path", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    for (const table of NON_CLAIM_TABLES) {
      const columns = await columnNames(client, table);
      expect({ table, designation: columns.filter((c) => DESIGNATION_COLUMNS.includes(c)) }).toEqual({
        table,
        designation: [],
      });
    }
    const stackId = await newStack(client, "supersede-scope");
    await insertDocument(client, stackId, "same-path.md");
    // A second version at the same path must be insertable: marking the older one is the
    // engine's job, so the schema must not refuse the write that precedes it.
    await insertDocument(client, stackId, "same-path.md", "hash-second-version");
    const versions = await client<{ storage_path: string }[]>`
      select storage_path from stack_documents where stack_id = ${stackId}`;
    expect(versions.map((row) => row.storage_path)).toEqual(["same-path.md", "same-path.md"]);
    // The pre-existing per-Stack content uniqueness is untouched by this change.
    await expect(insertDocument(client, stackId, "third.md", "hash-second-version")).rejects.toThrow(
      /unique_hash_per_stack/,
    );
    expect(await countForStack(client, "stack_documents", stackId)).toBe(2);
  });
});
