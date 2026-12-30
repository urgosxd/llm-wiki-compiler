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

import type { SuiteDatabase } from "../fixtures/per-run-database.js";
import { testDatabaseUrl } from "../fixtures/test-database.js";
import * as mirrorHarness from "./mirror-harness.js";

/** The two SQL copies this suite compares. */
const SCHEMA = "packages/llmwiki-kg/db/schema.sql";
const MIGRATION = "packages/llmwiki-kg/db/migration_kg_document_compiles.sql";

/** The one compared relation and its schema-qualified name. */
const TABLE = "kg_document_compiles";
const TABLE_ID = mirrorHarness.tableId(TABLE);

/** Every database this suite minted, so teardown drops exactly those. */
const suites: SuiteDatabase[] = [];

/**
 * Catalogs the ledger after one copy created it.
 *
 * @param label - Suite-database label, for the failure text if provisioning fails.
 * @param copy - SQL to apply after the drop.
 * @returns The ledger's catalog.
 */
async function oneTable(
  label: string,
  copy: string,
): Promise<mirrorHarness.TableCatalog> {
  const catalogs = await mirrorHarness.catalogFromCopy(label, copy, [TABLE], suites);
  return catalogs[TABLE];
}

let mirror: mirrorHarness.TableCatalog;
let migrated: mirrorHarness.TableCatalog;
let reformattedCatalog: mirrorHarness.TableCatalog;

beforeAll(async () => {
  testDatabaseUrl();
  mirror = await oneTable("kg-compiles-mirror", await mirrorHarness.sqlText(SCHEMA));
  const upgrade = await mirrorHarness.sqlText(MIGRATION);
  migrated = await oneTable("kg-compiles-migration", upgrade);
  reformattedCatalog = await oneTable("kg-compiles-reformatted", mirrorHarness.reformatted(upgrade));
}, 180_000);

afterAll(async () => {
  for (const suite of suites) await suite.drop();
}, 60_000);

describe(`${TABLE}, declared in schema.sql and in its migration`, () => {
  it("is created by each copy alone, so the comparison cannot pass on two absent tables", () => {
    expect(mirror.table).toEqual([`${TABLE_ID} is present`]);
    expect(migrated.table).toEqual([`${TABLE_ID} is present`]);
    expect(mirror.columns.length).toBeGreaterThan(0);
    expect(migrated.columns.length).toBeGreaterThan(0);
  });

  it("has the same catalog objects whichever copy created it", () => {
    mirrorHarness.expectSameCatalog(migrated, mirror, "the migration copy vs the schema mirror");
  });

  it("is compared structurally: reformatting the migration changes no catalog object", () => {
    mirrorHarness.expectSameCatalog(
      reformattedCatalog,
      mirror,
      "a reformatted migration vs the schema mirror",
    );
  });
});
