/**
 * @file packages/llmwiki-kg/ts/src/schema-contradiction-case-claim-indexes.test.ts
 * @description The pin for the claim-id indexes on `contradiction_cases` (T4a of
 * `odd/tasks/contradiction-surfaces.md`).
 *
 * ## Why this reads the CATALOG and not the DDL file
 *
 * An index is the one kind of DDL that cannot fail visibly: a statement that silently does not
 * apply leaves every read correct and merely slow, and no gate in this repository looks. Measured:
 * `scripts/schema-parity-check.ts` compares tables and columns and does NOT compare indexes, and
 * `test/schema/merge-union-registry.test.ts` records that whole-registry membership has no
 * witness at all. A text assertion over the migration file would pin what the file SAYS, which is
 * exactly what a forgotten registration leaves intact. So every case below asks PostgreSQL.
 *
 * The database is the one `testing/per-run-database.ts` builds by parsing `SCHEMA_FILES=(...)`
 * out of `scripts/apply-schemas.sh`, so a passing case is also the observation that the new
 * migration is registered and applied by the runner the suites use.
 *
 * ## What the index is for, and the shape it must have
 *
 * The join this feature needs is "every case whose claim is edge X". `contradiction_cases` holds
 * `claim_a_id` / `claim_b_id` as `text` and until now carried ONE index,
 * `idx_cases_stack_state (stack_id, state)`, which answers no part of that predicate. The two
 * indexes added here lead with `stack_id`, exactly as `idx_assessment_cache_claim_a` /
 * `idx_assessment_cache_claim_b` do on the sibling cache table and for the same reason, so the
 * Stack predicate and the claim predicate are served by the same index rather than by two.
 *
 * ## Additive, and proven so
 *
 * The case that pins `idx_cases_stack_state` is not decoration: the cheap way to "fix" this would
 * be to REPLACE the existing index with a claim-leading one, which would quietly punish every
 * `(stack_id, state)` read the registry already performs. This file therefore pins the old shape
 * as loudly as the new ones, and idempotency is proven the way an operator meets it --
 * `scripts/apply-schemas.sh` replays every registered file on every apply, so the migration is
 * applied a SECOND time here and the catalog must be byte-identical afterwards.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Sql } from "postgres";
import { expect, it } from "vitest";

import { freshDatabaseUrl } from "./schema-open-classification-harness.js";
import { withClient } from "./testing/per-run-database.js";

/** The two indexes this task adds, as PostgreSQL deparses them: table, method and both columns. */
const EXPECTED_INDEXES: readonly string[] = [
  "CREATE INDEX idx_cases_claim_a ON public.contradiction_cases USING btree (stack_id, claim_a_id)",
  "CREATE INDEX idx_cases_claim_b ON public.contradiction_cases USING btree (stack_id, claim_b_id)",
];

/** The index that already existed, pinned so the change stays additive instead of a replacement. */
const EXISTING_INDEX =
  "CREATE INDEX idx_cases_stack_state ON public.contradiction_cases USING btree (stack_id, state)";

/** The operator upgrade, read from the path an operator would run. */
const MIGRATION_FILE = "../../db/migration_contradiction_case_claim_indexes.sql";

/** The operator upgrade's statements, comments and blank lines removed. */
function migrationSql(): string {
  return readFileSync(fileURLToPath(new URL(MIGRATION_FILE, import.meta.url)), "utf8");
}

/** The two new indexes' definitions, in name order, so a wrong column order is readable. */
async function claimIndexes(client: Sql): Promise<string[]> {
  const rows = await client<{ indexdef: string }[]>`
    select indexdef from pg_indexes
    where schemaname = 'public'
      and indexname in ('idx_cases_claim_a', 'idx_cases_claim_b')
    order by indexname`;
  return rows.map((row) => row.indexdef);
}

/** Every index on `contradiction_cases`, as one comparable snapshot of the catalog. */
async function caseIndexSnapshot(client: Sql): Promise<string> {
  const rows = await client<{ fact: string }[]>`
    select indexname || ' :: ' || indexdef as fact
    from pg_indexes
    where schemaname = 'public' and tablename = 'contradiction_cases'
    order by indexname`;
  return JSON.stringify(rows.map((row) => row.fact));
}

it("indexes each claim column on stack_id, on the right table and in the right order", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    expect(await claimIndexes(client)).toEqual(EXPECTED_INDEXES);
  });
});

it("keeps idx_cases_stack_state, so the change is additive and not a replacement", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const rows = await client<{ indexdef: string }[]>`
      select indexdef from pg_indexes
      where schemaname = 'public' and indexname = 'idx_cases_stack_state'`;
    expect(rows.map((row) => row.indexdef)).toEqual([EXISTING_INDEX]);
  });
});

it("re-applies as a no-op, the way the runner replays every registered file", async () => {
  await withClient(freshDatabaseUrl(), async (client) => {
    const before = await caseIndexSnapshot(client);
    await client.unsafe(migrationSql());
    await client.unsafe(migrationSql());
    expect(await caseIndexSnapshot(client)).toEqual(before);
  });
});
