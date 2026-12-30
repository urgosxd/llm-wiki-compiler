/**
 * @file test/schema/chunk-extractions-mirror.test.ts
 * @description Pin `public.chunk_extractions` declared in two places: the additive migration an
 * existing database runs (`migration_chunk_extractions.sql`) and the init script a fresh volume
 * gets (`schema.sql`, GROUP 22, appended at the end). The comparison is structural over the live
 * catalog through the shared `mirror-harness`, so reformatting, idempotent re-application and
 * tenancy are facts of the database rather than of the file text.
 *
 * The suite is database-backed and never skips: `beforeAll` throws when the server is unreachable.
 */
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createSuiteDatabase } from "../fixtures/per-run-database.js";
import { testDatabaseUrl } from "../fixtures/test-database.js";
import * as mirrorHarness from "./mirror-harness.js";

/** The two SQL copies and the relation they create. */
const SCHEMA = "packages/llmwiki-kg/db/schema.sql";
const MIGRATION = "packages/llmwiki-kg/db/migration_chunk_extractions.sql";
const TABLE = "chunk_extractions";

/** The shared catalog runner and the schema-qualified table name. */
const run = mirrorHarness.mirrorRun(TABLE);
const TABLE_ID = run.tableId;

let mirror: mirrorHarness.TableCatalog;
let migrated: mirrorHarness.TableCatalog;
let reformattedCatalog: mirrorHarness.TableCatalog;
let twiceApplied: mirrorHarness.TableCatalog;

beforeAll(async () => {
  testDatabaseUrl();
  mirror = await run.oneTable("chunk-cache-mirror", await mirrorHarness.sqlText(SCHEMA));
  const upgrade = await mirrorHarness.sqlText(MIGRATION);
  migrated = await run.oneTable("chunk-cache-migration", upgrade);
  reformattedCatalog = await run.oneTable("chunk-cache-reformatted", mirrorHarness.reformatted(upgrade));
  twiceApplied = await run.oneTable("chunk-cache-twice", `${upgrade}\n${upgrade}`);
}, 180_000);

afterAll(async () => {
  await run.dropAll();
}, 60_000);

describe(`${TABLE}, declared in schema.sql and in its migration`, () => {
  it("is created by each copy alone with the declared key and columns", () => {
    expect(mirror.table).toEqual([`${TABLE_ID} is present`]);
    expect(migrated.table).toEqual([`${TABLE_ID} is present`]);
    expect(mirror.primaryKey).toEqual([
      `${TABLE_ID} | primary key (stack_id,content_hash,model_version,prompt_version,ontology_version)`,
    ]);
    expect(mirror.columns).toEqual(
      expect.arrayContaining([
        `${TABLE_ID}.stack_id | uuid | not null | default -`,
        `${TABLE_ID}.content_hash | text | not null | default -`,
        `${TABLE_ID}.model_version | text | not null | default -`,
        `${TABLE_ID}.prompt_version | text | not null | default -`,
        `${TABLE_ID}.ontology_version | text | not null | default -`,
        `${TABLE_ID}.raw | jsonb | not null | default -`,
        `${TABLE_ID}.cached_at | timestamp with time zone | not null | default now()`,
      ]),
    );
    expect(mirror.rowSecurity).toEqual([`${TABLE_ID} | row security: rls=true force=true`]);
  });

  mirrorHarness.describeMirrorParity(() => ({
    mirror,
    migrated,
    reformatted: reformattedCatalog,
  }));

  it("is idempotent: applying the migration twice leaves the same catalog", () => {
    mirrorHarness.expectSameCatalog(twiceApplied, mirror, "a twice-applied migration vs the schema");
  });
});

/** Inserts one Stack and returns its id. */
async function insertStack(client: postgres.Sql, name: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into stacks (name, domain) values (${name}, ${name}) returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("stack insert returned no row");
  return id;
}

describe("the chunk extraction cache under tenant isolation", () => {
  it("shows a bound Stack its own rows and refuses a foreign Stack's write", async () => {
    const suite = await createSuiteDatabase("chunk-cache-tenant");
    run.suites.push(suite);
    const client = postgres(suite.url, { max: 1, onnotice: () => undefined });
    try {
      const own = await insertStack(client, "own");
      const foreign = await insertStack(client, "foreign");
      const raw = JSON.stringify({ triplets: [], entities: [] });
      await client`
        insert into chunk_extractions
          (stack_id, content_hash, model_version, prompt_version, ontology_version, raw)
        values (${own}, 'hash-own', 'm', 'p', 'o', ${raw}::jsonb),
               (${foreign}, 'hash-foreign', 'm', 'p', 'o', ${raw}::jsonb)`;
      const visible = await client.begin(async (tx) => {
        await tx`select set_config('app.stack_id', ${own}, true)`;
        await tx`set local role llmwiki_app`;
        return await tx<{ content_hash: string }[]>`
          select content_hash from chunk_extractions order by content_hash`;
      });
      expect(visible.map((row) => row.content_hash)).toEqual(["hash-own"]);
      await expect(
        client.begin(async (tx) => {
          await tx`select set_config('app.stack_id', ${own}, true)`;
          await tx`set local role llmwiki_app`;
          await tx`
            insert into chunk_extractions
              (stack_id, content_hash, model_version, prompt_version, ontology_version, raw)
            values (${foreign}, 'hash-bad', 'm', 'p', 'o', ${raw}::jsonb)`;
        }),
      ).rejects.toThrow();
    } finally {
      await client.end({ timeout: 10 });
    }
  }, 60_000);
});
