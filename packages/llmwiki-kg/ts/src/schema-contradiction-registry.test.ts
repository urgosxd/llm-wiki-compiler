/**
 * @file packages/llmwiki-kg/ts/src/schema-contradiction-registry.test.ts
 * @description What the contradiction-registry tables REFUSE, once the schema is applied.
 *
 * ## The defect this file pins
 *
 * `contradiction_acceptances` carries `case_id` AND its own `stack_id`, and the first version of
 * these tables tied them to nothing: the foreign key covered `case_id` alone and was validated
 * without row-level security, while the tenant policy checked only the acceptance's own
 * `stack_id`. So a session bound to Stack A could insert
 * `(case_id = <Stack B's case>, stack_id = A)`. The policy passed, the row landed on another
 * tenant's case, it took the single live-acceptance slot (`unique_acceptance_per_case` then
 * refused Stack B's real acceptance), and `on delete restrict` made B's case undeletable. One
 * Stack's row silenced another Stack's disagreement — silently, which is the hazard the whole
 * registry exists to avoid.
 *
 * The fix is structural: `contradiction_cases` gains `unique (id, stack_id)` and the acceptance
 * references the PAIR, so a duplicated tenant column can no longer disagree with its case.
 *
 * ## Five assertions, one per property
 *
 * - the cross-tenant acceptance is refused by the database itself (SQLSTATE `23503`);
 * - the two files that declare these tables agree by CATALOGUE — columns, types, nullability,
 *   defaults, indexes and constraint definitions — because a text diff of two `create table`
 *   blocks is not a gate and would miss a divergence in either file;
 * - all four tables are RLS-enabled AND RLS-forced, `relforcerowsecurity` included: dropping
 *   that one word from a table would otherwise pass every check in the repository;
 * - a case with history cannot be deleted, which is S3's "a case is never deleted" as a
 *   structural property rather than a code convention;
 * - the S6 cache's unique slot is the whole key, so two rows cannot answer one question.
 *
 * The catalogue and forced-RLS cases read {@link REGISTRY_TABLES}, so the cache added in T6 is
 * covered by them without a second copy of the expectations, and a table that stopped being
 * declared in one of the two files fails the parity case by name.
 *
 * Nothing here asserts internal storage it has not queried. There are no `describe` groups
 * because the house rule caps a function at 39 code lines and a wrapper would exceed it.
 */
import { readFile } from "node:fs/promises";

import type { Sql } from "postgres";
import { expect, it } from "vitest";

import { freshDatabaseUrl, newStack, serverUrl } from "./schema-open-classification-harness.js";
import { createSuiteDatabase, withClient } from "./testing/per-run-database.js";

/** The four tables this feature adds, in dependency order. */
const REGISTRY_TABLES = [
  "contradiction_cases",
  "contradiction_case_transitions",
  "contradiction_acceptances",
  "semantic_assessment_cache",
] as const;

/** SQLSTATE for a foreign-key violation: what the database raises instead of accepting a row. */
const FOREIGN_KEY_VIOLATION = "23503";

/** SQLSTATE for a unique violation: the cache's one-row-per-key rule refusing a second answer. */
const UNIQUE_VIOLATION = "23505";

/** SQLSTATE for a failed check: a value outside a closed vocabulary, refused at the write. */
const CHECK_VIOLATION = "23514";

/** Returned by {@link sqlState} when the statement was accepted, so RED prints a word. */
const ACCEPTED = "accepted";

/**
 * Run one write and report its SQLSTATE, or {@link ACCEPTED} when the database took it.
 *
 * Returning the code instead of asserting inside the helper keeps the failure message readable:
 * a RED run prints `accepted` where the test expects `23503`, which says what went wrong.
 */
async function sqlState(write: () => Promise<unknown>): Promise<string> {
  try {
    await write();
    return ACCEPTED;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  }
}

/** Inserts one case and returns its id. */
async function insertCase(client: Sql, stackId: string, key: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into contradiction_cases (stack_id, contradiction_key, classification, confidence,
      claim_a_id, claim_b_id)
    values (${stackId}, ${key}, 'direct_contradiction', 0.9, 'claim-a', 'claim-b') returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("case insert returned no row");
  return id;
}

/** One column, as the catalogue reports its shape. */
interface ColumnShape {
  readonly column_name: string;
  readonly data_type: string;
  readonly is_nullable: string;
  readonly column_default: string | null;
}

/** Everything about one table that the two declaring files must agree on. */
async function tableShape(client: Sql, table: string): Promise<string> {
  const columns = await client<ColumnShape[]>`
    select column_name, data_type, is_nullable, column_default
    from information_schema.columns
    where table_schema = 'public' and table_name = ${table}
    order by column_name`;
  const indexes = await client<{ indexname: string; indexdef: string }[]>`
    select indexname, indexdef from pg_indexes
    where schemaname = 'public' and tablename = ${table} order by indexname`;
  const constraints = await client<{ conname: string; contype: string; definition: string }[]>`
    select conname, contype, pg_get_constraintdef(oid) as definition from pg_constraint
    where conrelid = ${`public.${table}`}::regclass order by conname`;
  return JSON.stringify({ columns, indexes, constraints });
}

/** Every registry table's shape, keyed by table name. */
async function registryShape(client: Sql): Promise<Record<string, string>> {
  const shape: Record<string, string> = {};
  for (const table of REGISTRY_TABLES) shape[table] = await tableShape(client, table);
  return shape;
}

/**
 * Drops the four registry tables, children first, and then applies ONE copy of their DDL.
 *
 * Both parity databases are minted through {@link createSuiteDatabase}, which pre-applies the
 * whole registered file set -- so the four tables already exist and `create table if not exists`
 * is a no-op. Applying a file on top of that proves only that the END STATE matches: a
 * constraint present in `schema.sql` and absent from `migration_contradiction_registry.sql` (or
 * the reverse) would leave two identical catalogues and a green that means nothing, which is
 * exactly what happened when the schema mirror's CHECK was reverted to seven values. Dropping
 * what the schema declared and then applying the file is the only way to read its text as DDL,
 * and it is why each branch below isolates its own copy.
 *
 * @param client - The connection to the parity database.
 * @param ddl - The copy's SQL text.
 */
async function applyIsolated(client: Sql, ddl: string): Promise<void> {
  for (const table of [...REGISTRY_TABLES].reverse()) {
    await client.unsafe(`drop table if exists ${table}`);
  }
  await client.unsafe(ddl);
}

it("refuses an acceptance whose tenant disagrees with its case's tenant", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const owner = await newStack(client, "registry-owner");
    const intruder = await newStack(client, "registry-intruder");
    const caseId = await insertCase(client, owner, "cck:00000000000000a1");
    // The hazard: the intruder's tenant on the owner's case. No tenant column is checked
    // against the case, so only a composite reference can refuse this.
    const crossTenant = await sqlState(
      () => client`insert into contradiction_acceptances (case_id, stack_id, evidence_ids,
          evidence_fingerprint) values (${caseId}, ${intruder}, '["ev-a"]'::jsonb, 'ev1:deadbeef')`,
    );
    expect({ crossTenant }).toEqual({ crossTenant: FOREIGN_KEY_VIOLATION });
    // The write that AGREES with its case is still accepted, and takes the only slot.
    await client`insert into contradiction_acceptances (case_id, stack_id, evidence_ids,
        evidence_fingerprint) values (${caseId}, ${owner}, '["ev-a"]'::jsonb, 'ev1:deadbeef')`;
    const accepted = await client<{ stack_id: string }[]>`
      select stack_id from contradiction_acceptances where case_id = ${caseId}`;
    expect(accepted).toEqual([{ stack_id: owner }]);
  });
});

it("declares the same catalogue shape in schema.sql, in the migration and in the file set", async () => {
  // Two databases of their own, minted through the package's one per-run helper: the catalogues
  // below are read off the four registry tables, so the two copies must differ in nothing else.
  const schemaOnly = await createSuiteDatabase(serverUrl("postgres"), "registry-parity-schema");
  const migrationOnly = await createSuiteDatabase(serverUrl("postgres"), "registry-parity-migration");
  try {
    const schemaSql = await readFile(new URL("../../db/schema.sql", import.meta.url), "utf-8");
    const migrationSql = await readFile(
      new URL("../../db/migration_contradiction_registry.sql", import.meta.url),
      "utf-8",
    );
    // EACH copy builds the four tables ALONE, over a database that already held them, so neither
    // branch can pass on the other's or on the file set's DDL (see {@link applyIsolated}).
    await withClient(schemaOnly.url, (client) => applyIsolated(client, schemaSql));
    await withClient(migrationOnly.url, (client) => applyIsolated(client, migrationSql));
    const fromSchemaFile = await withClient(schemaOnly.url, (client) => registryShape(client));
    const fromMigrationFile = await withClient(migrationOnly.url, (client) => registryShape(client));
    const fromFileSet = await withClient(freshDatabaseUrl(), (client) => registryShape(client));
    // Column, index and constraint equality across all three: a text diff would not catch a
    // default that differs, and would not catch a constraint that exists in one file only.
    expect(fromMigrationFile).toEqual(fromSchemaFile);
    expect(fromMigrationFile).toEqual(fromFileSet);
  } finally {
    await schemaOnly.drop().catch(() => undefined);
    await migrationOnly.drop().catch(() => undefined);
  }
});

it("forces row-level security on all four registry tables", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const rows = await client<{ relname: string; enabled: boolean; forced: boolean }[]>`
      select c.relname, c.relrowsecurity as enabled, c.relforcerowsecurity as forced
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = any(${[...REGISTRY_TABLES]}) order by c.relname`;
    // Forced, not merely enabled: `force` is what binds the owner too, and one missing word
    // would leave every suite in this repository green. The query sorts by name, so the
    // expectation is sorted the same way rather than in declaration order.
    expect(rows).toEqual(
      [...REGISTRY_TABLES]
        .sort()
        .map((relname) => ({ relname, enabled: true, forced: true })),
    );
  });
});

it("refuses to delete a case that has history", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, "registry-history");
    const caseId = await insertCase(client, stackId, "cck:00000000000000b2");
    await client`insert into contradiction_case_transitions (case_id, from_state, to_state, reason)
      values (${caseId}, null, 'detected', 'assessment opened the case')`;
    await client`insert into contradiction_acceptances (case_id, stack_id, evidence_ids,
      evidence_fingerprint) values (${caseId}, ${stackId}, '["ev-a"]'::jsonb, 'ev1:deadbeef')`;
    const deleted = await sqlState(() => client`delete from contradiction_cases where id = ${caseId}`);
    expect({ deleted }).toEqual({ deleted: FOREIGN_KEY_VIOLATION });
    const survivors = await client<{ n: number }[]>`
      select count(*)::int as n from contradiction_cases where id = ${caseId}`;
    expect(survivors).toEqual([{ n: 1 }]);
  });
});

it("accepts an inverted_ordering cache row and still refuses a value outside the vocabulary", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, "registry-cache-ordering");
    const write = (key: string, classification: string) => () =>
      client`insert into semantic_assessment_cache (stack_id, contradiction_key, claim_a_id,
          claim_b_id, model_version, policy_version, classification, confidence, recommendation,
          evidence_ids)
        values (${stackId}, ${key}, 'claim-a', 'claim-b', 'jev-model', 'policy-v1', ${classification},
                0.9, 'human_review', '["ev-a"]'::jsonb)`;
    // `valid_cache_classification` mirrors the CLOSED union `SemanticClassification`
    // (`core/semantic/types.ts`), which has eight members since `inverted_ordering` joined it. A
    // row the union admits but the CHECK refuses makes `recordAssessment`/`assessPairWithCache`
    // (both typed on the union) fail at the write with 23514.
    const ordering = await sqlState(write("cck:00000000000000d5", "inverted_ordering"));
    expect({ ordering }).toEqual({ ordering: ACCEPTED });
    const stored = await client<{ classification: string }[]>`
      select classification from semantic_assessment_cache where stack_id = ${stackId}`;
    expect(stored).toEqual([{ classification: "inverted_ordering" }]);
    // Widened, never opened: a value outside the eight is still refused by the database.
    const outside = await sqlState(write("cck:00000000000000d6", "probably_fine"));
    expect({ outside }).toEqual({ outside: CHECK_VIOLATION });
    const rows = await client<{ n: number }[]>`
      select count(*)::int as n from semantic_assessment_cache where stack_id = ${stackId}`;
    expect(rows).toEqual([{ n: 1 }]);
  });
});

it("refuses a second cache row for one pair, model and policy, and a verdict outside the vocabulary", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, "registry-cache");
    // The tuple IS the cache key: a second row for it would be two answers to one question.
    const write = (key: string, classification: string) => () =>
      client`insert into semantic_assessment_cache (stack_id, contradiction_key, claim_a_id,
          claim_b_id, model_version, policy_version, classification, confidence, recommendation,
          evidence_ids)
        values (${stackId}, ${key}, 'claim-a', 'claim-b', 'jev-model', 'policy-v1', ${classification},
                0.9, 'human_review', '["ev-a"]'::jsonb)`;
    await write("cck:00000000000000c3", "direct_contradiction")();
    const duplicate = await sqlState(write("cck:00000000000000c3", "compatible"));
    expect({ duplicate }).toEqual({ duplicate: UNIQUE_VIOLATION });
    // A cached classification is SERVED back as a verdict, so the database closes the vocabulary
    // rather than letting a reader discover an uninterpretable value later.
    const outside = await sqlState(write("cck:00000000000000c4", "probably_fine"));
    expect({ outside }).toEqual({ outside: CHECK_VIOLATION });
    const stored = await client<{ n: number }[]>`
      select count(*)::int as n from semantic_assessment_cache where stack_id = ${stackId}`;
    expect(stored).toEqual([{ n: 1 }]);
  });
});
