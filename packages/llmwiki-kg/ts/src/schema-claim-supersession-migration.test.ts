/**
 * @file packages/llmwiki-kg/ts/src/schema-claim-supersession-migration.test.ts
 * @description The companion migration is non-destructive and idempotent — S1's invariant that
 * adding the designation rewrites and deletes no stored row.
 *
 * `db/schema.sql` is the container's init script, so an existing database is upgraded by
 * `db/migration_claim_supersession.sql`, which `scripts/apply-schemas.sh` applies immediately
 * after it. That file must therefore carry no statement that deletes or rewrites a row, and it
 * must be safe to run twice, because an operator re-running it may not lose data.
 */
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

import { freshDatabaseUrl, newStack, twoEntities } from "./schema-open-classification-harness.js";
import { withClient } from "./testing/per-run-database.js";

const MIGRATION_SQL = await readFile(
  new URL("../../db/migration_claim_supersession.sql", import.meta.url),
  "utf-8",
);

/** Every statement in the file that is neither a comment nor blank, normalized for matching. */
const STATEMENTS = MIGRATION_SQL.replace(/^--.*$/gm, "")
  .split(";")
  .map((statement) => statement.trim().replace(/\s+/g, " ").toLowerCase())
  .filter((statement) => statement !== "");

/** The two shapes this file is allowed to contain: an additive column and a partial index. */
const ADDITIVE = /^(alter table \w+ add column if not exists \w+ \w+|create index if not exists \w+ on \w+ \(.*|create index if not exists \w+ on \w+ \(stack_id\) where .*)$/;

it("carries no statement that deletes or rewrites a stored row", () => {
  expect(STATEMENTS.filter((s) => /^(delete|update|truncate|insert|drop) /.test(s))).toEqual([]);
  expect(STATEMENTS.filter((s) => !ADDITIVE.test(s))).toEqual([]);
});

it("re-applies without changing a stored row", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, "supersede-reapply");
    const [from, to] = await twoEntities(client, stackId, ["Subject A", "Object B"]);
    await client`
      insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
      values (${stackId}, 'reapply.md', 'reapply.md', 11, 'hash-reapply')`;
    await client`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${stackId}, ${from}, ${to}, 'requires')`;
    const snapshot = async () => ({
      documents: await client`select to_jsonb(d) as row from stack_documents d where stack_id = ${stackId}`,
      relationships: await client`select to_jsonb(r) as row from ontology_relationships r where stack_id = ${stackId}`,
    });
    const before = await snapshot();
    await client.unsafe(MIGRATION_SQL);
    await client.unsafe(MIGRATION_SQL);
    expect(await snapshot()).toEqual(before);
  });
});

it("reads a superseded row as of an instant before the marking", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, "supersede-as-of");
    const [from, to] = await twoEntities(client, stackId, ["Subject A", "Object B"]);
    const rows = await client<{ id: string }[]>`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${stackId}, ${from}, ${to}, 'requires') returning id`;
    const id = rows[0]?.id;
    if (id === undefined) throw new Error("relationship insert returned no row");
    await client`
      update ontology_relationships set superseded_at = '2026-01-02T03:04:05Z',
        superseded_by = ${`relationship:${id}`}, superseded_reason = 'contradicted'
      where id = ${id}`;
    const asOf = await client<{ id: string }[]>`
      select id from ontology_relationships
      where stack_id = ${stackId}
        and (superseded_at is null or superseded_at > '2026-01-01T00:00:00Z')`;
    expect(asOf.map((row) => row.id)).toContain(id);
    const now = await client<{ id: string }[]>`
      select id from ontology_relationships where stack_id = ${stackId} and superseded_at is null`;
    expect(now.map((row) => row.id)).not.toContain(id);
  });
});
