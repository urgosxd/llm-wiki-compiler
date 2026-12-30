/**
 * @file test/schema/kg-contradiction-findings-mirror.test.ts
 * @description Pin the tables that are declared in more than one place:
 * `public.kg_contradiction_findings` and `public.kg_contradiction_verdicts`, and the two tables a
 * quarantine needs, `public.kg_contradiction_affected_rows` and `public.kg_contradiction_blocks`,
 * exist in `packages/llmwiki-kg/db/schema.sql` (GROUPs 14 to 16, the container's init script,
 * which is all a fresh volume ever gets) and in the `migration_contradiction_*.sql` files (the
 * upgrades an existing database runs), with the findings table's later columns arriving through
 * `migration_contradiction_resolution.sql`, `migration_contradiction_judgement.sql`,
 * `migration_contradiction_quarantine.sql` and `migration_contradiction_prose.sql` — files of their
 * own because a migration an operator already ran is never rewritten. Nothing failed if the copies drifted, so the drift would be
 * discovered as "the upgraded deployment is missing the column" months later.
 *
 * A second table is a STRUCTURAL contract and not a content pin: the verdict table is declared by a
 * migration and mirrored by the init script, so the same catalogue comparison that guards the
 * findings table guards it, and the case list is derived from {@link TABLES} rather than repeated.
 *
 * ## Why the comparison is a CATALOG, never the file text
 *
 * A text diff fails on formatting and -- worse -- PASSES on a semantic change made identically in
 * both files, which is neither the invariant nor a useful signal. So each copy is applied to a
 * real database and the resulting catalog objects are read back out of `pg_catalog` /
 * `pg_policies`: column names, types, nullability, defaults, primary-key columns, foreign-key
 * target and `on delete` action, indexes, the row-level-security flags and every policy. Those are
 * the facts a reader of the table observes, and comment or whitespace edits cannot move them.
 *
 * ## How two independent catalogs are obtained
 *
 * Both databases start as the same complete schema (`createSuiteDatabase`), so everything except
 * the compared tables is identical by construction. In the first, the tables are dropped and
 * re-created by `schema.sql` alone -- the mirror copy. In the second they are dropped and
 * re-created by the migration files alone. Any divergence in a snapshot therefore belongs to the
 * two copies and to nothing else, and no snapshot can be contaminated by the other copy. Both
 * relations live in ONE database per copy, so a second table costs no second provision.
 *
 * ## What keeps it from passing vacuously, and from being a text test in disguise
 *
 * The first case fails if either copy stops creating a table at all (two absent tables compare
 * equal). The last case applies a REFORMATTED migration -- same statements, extra comments and
 * indentation -- and demands the identical catalog, which is what a text comparison could not do.
 * Sensitivity is the mirror image and was measured by mutation rather than shipped: changing
 * `tier text` to `tier integer` in the migration copy alone turns the parity case red, and the
 * failure names `public.kg_contradiction_findings.tier` with both types.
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
import {
  catalogFromCopy,
  expectSameCatalog,
  reformatted,
  sqlText,
  tableId,
} from "./mirror-harness.js";
import type { TableCatalog } from "./mirror-harness.js";

/** The container's init script: the mirror copy of the table. */
const SCHEMA = "packages/llmwiki-kg/db/schema.sql";

/** The operator migration: the other copy of the same table. */
const MIGRATION = "packages/llmwiki-kg/db/migration_contradiction_findings.sql";

/**
 * The LATER registered migration, which adds what the table gained after the file above ran
 * everywhere: today the resolution timestamp. Applied after {@link MIGRATION}, in the order
 * `scripts/apply-schemas.sh` registers the two, because that order is what an operator executes.
 */
const RESOLUTION = "packages/llmwiki-kg/db/migration_contradiction_resolution.sql";

/**
 * The LATEST registered migration, which adds the four judgement columns (S3): the model's
 * confidence, classification and severity band, and the assessor's explanation. Applied last, in the
 * order `scripts/apply-schemas.sh` registers the three files, because that order is what an
 * operator executes.
 */
const JUDGEMENT = "packages/llmwiki-kg/db/migration_contradiction_judgement.sql";

/**
 * The LAST registered migration, which declares the sibling VERDICT table. Applied last, in the
 * order `scripts/apply-schemas.sh` registers the four files, because that order is what an operator
 * executes.
 */
const VERDICTS = "packages/llmwiki-kg/db/migration_contradiction_verdicts.sql";

/**
 * The QUARANTINE migration: the findings table's nullable provenance column, and the two tables a
 * block is recorded in. Applied after every file that shapes the findings table, in the order
 * `scripts/apply-schemas.sh` registers them, because each of its statements either alters that table
 * or references it.
 */
const QUARANTINE = "packages/llmwiki-kg/db/migration_contradiction_quarantine.sql";

/**
 * The PROSE migration: the findings table's nullable `prose` jsonb column, registered immediately
 * after the quarantine file, in the order `scripts/apply-schemas.sh` registers them.
 */
const PROSE = "packages/llmwiki-kg/db/migration_contradiction_prose.sql";

/**
 * Everything the upgrade path applies to reach today's shape, in registration order.
 *
 * Concatenated rather than compared file by file: the catalog a database ends up with is the
 * property under test, and which file contributed which column is the migration list's business
 * (`scripts/apply-schemas.sh` names all six, in this order).
 */
async function upgradeCopy(): Promise<string> {
  const files = [MIGRATION, RESOLUTION, JUDGEMENT, VERDICTS, QUARANTINE, PROSE];
  const texts = await Promise.all(files.map((file) => sqlText(file)));
  return texts.join("\n");
}

/**
 * The relations this file compares, each declared twice (or, for the findings table, once plus the
 * migrations that later added its columns).
 *
 * Two entries and not one: a table declared in both a migration and the init script is a structural
 * contract, so the verdict table earns the same catalogue comparison the findings table has. The
 * quarantine's two tables earn it for the same reason, and they are what makes the comparison cover
 * a FOREIGN KEY into a compared table: the affected-rows and block rows hang off
 * `(stack_id, finding_id)`, so a copy that renamed either column would show up here.
 */
const TABLES = [
  "kg_contradiction_findings",
  "kg_contradiction_verdicts",
  "kg_contradiction_affected_rows",
  "kg_contradiction_blocks",
] as const;

/** One compared relation. */
type Table = (typeof TABLES)[number];

/** One database's whole catalog, for every relation in {@link TABLES}. */
type Catalog = { readonly [T in Table]: TableCatalog };

/** Every database this suite minted, so teardown drops exactly those. */
const suites: SuiteDatabase[] = [];

let mirror: Catalog;
let migrated: Catalog;
let reformattedCatalog: Catalog;

beforeAll(async () => {
  testDatabaseUrl();
  mirror = await catalogFromCopy("kg-findings-mirror", await sqlText(SCHEMA), TABLES, suites);
  const upgrade = await upgradeCopy();
  migrated = await catalogFromCopy("kg-findings-migration", upgrade, TABLES, suites);
  reformattedCatalog = await catalogFromCopy(
    "kg-findings-reformatted",
    reformatted(upgrade),
    TABLES,
    suites,
  );
}, 180_000);

afterAll(async () => {
  for (const suite of suites) await suite.drop();
}, 60_000);

describe.each(TABLES)("%s, declared in schema.sql and in its migration", (table: Table) => {
  it("is created by each copy alone, so the comparison cannot pass on two absent tables", () => {
    expect(mirror[table].table).toEqual([`${tableId(table)} is present`]);
    expect(migrated[table].table).toEqual([`${tableId(table)} is present`]);
    expect(mirror[table].columns.length).toBeGreaterThan(0);
    expect(migrated[table].columns.length).toBeGreaterThan(0);
  });

  it("has the same catalog objects whichever copy created it", () => {
    expectSameCatalog(migrated[table], mirror[table], "the migration copy vs the schema mirror");
  });

  it("is compared structurally: reformatting the migration changes no catalog object", () => {
    expectSameCatalog(
      reformattedCatalog[table],
      mirror[table],
      "a reformatted migration vs the schema mirror",
    );
  });
});
