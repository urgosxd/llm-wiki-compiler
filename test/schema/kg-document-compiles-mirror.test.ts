/**
 * @file test/schema/kg-document-compiles-mirror.test.ts
 * @description Pin the document compile ledger declared in two places: the additive migration an
 * existing database runs (`migration_kg_document_compiles.sql`) and the init script a fresh volume
 * gets (`schema.sql`, GROUP 21). Nothing failed if the copies drifted, so the drift would surface
 * only as "the upgraded deployment is missing the ledger" months later.
 *
 * ## Why the comparison is a CATALOG, never the file text
 *
 * A text diff fails on formatting and passes on a semantic change made identically in both files.
 * Each copy is applied to a real database and the catalog objects are read back out of
 * `pg_catalog` / `pg_policies`: columns, types, nullability, defaults, primary key, foreign keys,
 * constraints, indexes, row-level security and every policy. The last case applies a REFORMATTED
 * migration and demands the identical catalog, which is what a text test could not do.
 *
 * ## It must never skip
 *
 * A database-backed suite that skips asserts nothing. Nothing here catches an unreachable server:
 * `beforeAll` throws, the file fails, and the message carries the connection error. Every database
 * this suite mints is dropped in `afterAll`, by name, and never by pattern.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { testDatabaseUrl } from "../fixtures/test-database.js";
import * as mirrorHarness from "./mirror-harness.js";

/** The two SQL copies this suite compares. */
const SCHEMA = "packages/llmwiki-kg/db/schema.sql";
const MIGRATION = "packages/llmwiki-kg/db/migration_kg_document_compiles.sql";

/** The one compared relation and its schema-qualified name. */
const TABLE = "kg_document_compiles";
const run = mirrorHarness.mirrorRun(TABLE);
const TABLE_ID = run.tableId;

let mirror: mirrorHarness.TableCatalog;
let migrated: mirrorHarness.TableCatalog;
let reformattedCatalog: mirrorHarness.TableCatalog;

beforeAll(async () => {
  testDatabaseUrl();
  mirror = await run.oneTable("kg-compiles-mirror", await mirrorHarness.sqlText(SCHEMA));
  const upgrade = await mirrorHarness.sqlText(MIGRATION);
  migrated = await run.oneTable("kg-compiles-migration", upgrade);
  reformattedCatalog = await run.oneTable("kg-compiles-reformatted", mirrorHarness.reformatted(upgrade));
}, 180_000);

afterAll(async () => {
  await run.dropAll();
}, 60_000);

describe(`${TABLE}, declared in schema.sql and in its migration`, () => {
  it("is created by each copy alone, so the comparison cannot pass on two absent tables", () => {
    expect(mirror.table).toEqual([`${TABLE_ID} is present`]);
    expect(migrated.table).toEqual([`${TABLE_ID} is present`]);
    expect(mirror.columns.length).toBeGreaterThan(0);
    expect(migrated.columns.length).toBeGreaterThan(0);
  });

  mirrorHarness.describeMirrorParity(() => ({
    mirror,
    migrated,
    reformatted: reformattedCatalog,
  }));
});
