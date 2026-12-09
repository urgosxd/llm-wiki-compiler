/**
 * @file test/dimensions/kg-rls-tenant-catalog.test.ts
 * @description The CATALOG half of tenant isolation: every relation keyed by `stack_id` really
 * has row-level security ENABLED, really has it FORCED, and really carries a policy set that
 * covers both `INSERT` and `UPDATE`.
 *
 * ## Why these properties cannot be proven by a write probe
 *
 * `kg-rls-write-refusal.test.ts` proves the same relations refuse a cross-tenant write when the
 * statements run as `llmwiki_app`. Two defects survive that probe, which is why they are read
 * from the catalog here instead:
 *
 *  - a relation that lost `FORCE ROW LEVEL SECURITY` still refuses a cross-tenant write from
 *    `llmwiki_app`, because FORCE is about the table OWNER and the application role is not the
 *    owner. The flag is invisible to a behavioural probe and can only be read from the catalog;
 *  - a relation that lost a write-capable policy can still refuse an INSERT — a table with no
 *    applicable permissive policy refuses one anyway — so the write probe answers a different
 *    question than "is this write governed".
 *
 * Both defects have the same failure shape if the derivation is allowed to filter on them: the
 * relation leaves the population and the suite stays green. The population therefore comes from
 * `test/fixtures/rls-catalog.ts`, which asks about a `stack_id` COLUMN and nothing else, and the
 * flags are asserted per relation so the failure names the relation that lost one.
 *
 * ## Why the population is derived rather than baked
 *
 * A baked list of names stops covering the table somebody adds tomorrow, and it does so
 * silently. The catalog is asked instead, and the first case below fails when that answer is
 * empty so nothing here can pass over an empty set.
 *
 * ## Why there are TWO shapes, and why the append-only one is declared by name
 *
 * The INSERT + UPDATE rule says "a write to this relation is governed by a policy". That is true of
 * every mutable tenant relation and FALSE of an append-only one: `public.graph_events` is the log a
 * read model is rebuilt from, an event is never updated and never deleted, and the migration that
 * creates it drops its UPDATE policy on purpose. The rule was written as though one shape covered
 * every `stack_id` relation, so it now has two: mutable (INSERT + UPDATE) and append-only (INSERT,
 * with neither UPDATE nor DELETE, plus the privilege half of the same guarantee).
 *
 * The append-only shape is declared in {@link APPEND_ONLY_RELATIONS}, by hand, with no name pattern
 * and no heuristic: adding a relation to it is a reviewer's decision, and taking one out breaks the
 * build twice over -- the mutable rule then demands the UPDATE coverage the log no longer has, and
 * the append-only case fails on the missing entry it was told to expect.
 *
 * ## Why `public.stacks` needs its own case
 *
 * The derivation asks about a `stack_id` COLUMN, and `public.stacks` carries its tenant as its
 * own primary key, so no derivation keyed on that column can reach the bootstrap table. Folded
 * into the loop it would assert nothing; left out entirely, dropping `FORCE ROW LEVEL SECURITY`
 * on it stays green. So its two flags are read from the catalog by name, in a case that fails
 * with `public.stacks` in the message.
 *
 * ## The three database conditions, identical to the write-refusal suite
 *
 * `createKgPostgresHarness` decides whether a database exists and owns the wording
 * (`test/fixtures/kg-postgres.ts` -> `missingTestDatabase`). An unreachable database WITHOUT the
 * documented opt-out `LLMWIKI_TEST_ALLOW_NO_DATABASE=1` throws that actionable failure before a
 * single case is collected; with the opt-out it warns with the same text and reports
 * `reachable === false`, and this file registers itself as SKIPPED instead of asserting nothing.
 * A reachable database is never skipped.
 */

import { afterAll, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";

import { createKgPostgresHarness } from "../fixtures/kg-postgres.js";
import { APP_ROLE } from "../fixtures/rls-probe.js";
import {
  readTenantRelations,
  uncoveredWriteCommands,
  type DerivedRelation,
} from "../fixtures/rls-catalog.js";

const harness = await createKgPostgresHarness("kg-rls-tenant-catalog");
const { db, reachable } = harness;

/** Run one catalog query on the harness connection, which bypasses RLS. */
async function onCatalog<T>(query: SQL): Promise<T[]> {
  // The driver's result type is a `RowList` of generic rows; each query above names the shape
  // it selected, which is why the cast is the narrowest honest statement available.
  return (await db.execute(query)) as unknown as T[];
}

/** The derived population, read once; empty only when this file has no database. */
const RELATIONS: readonly DerivedRelation[] = reachable ? await readTenantRelations(onCatalog) : [];

/** The one tenant relation the `stack_id` derivation cannot reach: it keys on its own id. */
const SELF_TENANT_RELATION = "public.stacks";

/**
 * The tenant relations that are append-only BY DESIGN, and therefore carry the other policy shape.
 *
 * THIS LIST IS THE ONLY PLACE THAT SHAPE IS DECLARED. There is no pattern, no `_log` suffix and no
 * heuristic behind it: a relation joins it when a reviewer decides its rows are never updated, and
 * the two cases below hold it to that decision in both directions.
 *
 * `public.kg_classification_log` is the relation a reader could most easily confuse with
 * `public.graph_events` -- both are called a log and both record what a run did -- and it is
 * deliberately NOT listed: it carries an UPDATE policy and is treated as mutable, so the difference
 * between the two tables is a decision recorded here rather than an inference from a name.
 *
 * `public.projection_checkpoints`, the other table the event-store migration creates, is mutable by
 * design (a checkpoint is a row meant to be overwritten) and is not listed either.
 */
const APPEND_ONLY_RELATIONS: readonly string[] = ["public.graph_events"];

/** Whether `identifier` is one of the declared append-only relations. */
function isAppendOnly(identifier: string): boolean {
  return APPEND_ONLY_RELATIONS.includes(identifier);
}

/** The two RLS flags on {@link SELF_TENANT_RELATION}, read from `pg_class` and nowhere else. */
const SELF_TENANT_FLAGS_QUERY = sql`
  select c.relrowsecurity as "rowSecurityEnabled",
         c.relforcerowsecurity as "rowSecurityForced"
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relname = 'stacks'
    and c.relkind = 'r'
`;

/** One {@link SELF_TENANT_FLAGS_QUERY} row. */
interface RowSecurityFlags {
  readonly rowSecurityEnabled: boolean;
  readonly rowSecurityForced: boolean;
}

/** One {@link appendOnlyGrantsQuery} row: what the application role may do to one relation. */
interface AppendOnlyGrants {
  readonly canInsert: boolean;
  readonly canUpdate: boolean;
  readonly canDelete: boolean;
}

/**
 * The application role's effective privileges on one relation.
 *
 * `has_table_privilege` answers with the privileges the role ACTUALLY holds, including any it
 * inherited or was granted through a group, which is what "revoke cannot be assumed to have worked"
 * has to be asserted against.
 *
 * @param identifier - The schema-qualified relation, bound as a parameter.
 * @returns A query selecting one {@link AppendOnlyGrants} row.
 */
function appendOnlyGrantsQuery(identifier: string): SQL {
  return sql`
    select has_table_privilege(${APP_ROLE}, ${identifier}, 'INSERT') as "canInsert",
           has_table_privilege(${APP_ROLE}, ${identifier}, 'UPDATE') as "canUpdate",
           has_table_privilege(${APP_ROLE}, ${identifier}, 'DELETE') as "canDelete"
  `;
}

afterAll(async () => {
  await harness.cleanup();
});

it.skipIf(!reachable)("derives a non-empty, duplicate-free relation set", async () => {
  expect(
    RELATIONS.length,
    "the catalog must report at least one table with a live stack_id column, or every case " +
      "below asserts nothing",
  ).toBeGreaterThan(0);
  const identifiers = RELATIONS.map((relation) => relation.identifier);
  expect(new Set(identifiers).size, "the derivation must not report a relation twice").toBe(
    identifiers.length,
  );
}, 60_000);

it.skipIf(!reachable)("enables and FORCES row-level security on every derived relation", async () => {
  for (const relation of RELATIONS) {
    // Asserted HERE rather than used to filter the derivation: a flag that filtered the set
    // would make a dropped `force row level security` reduce the iteration count instead of
    // failing, which is the defect this pair of suites was rewritten to remove.
    expect(
      relation.rowSecurityEnabled,
      `${relation.identifier}: row-level security must be ENABLED (pg_class.relrowsecurity) on ` +
        `every relation keyed by stack_id, or nothing refuses a tenant write to it`,
    ).toBe(true);
    expect(
      relation.rowSecurityForced,
      `${relation.identifier}: row-level security must be FORCED (pg_class.relforcerowsecurity), ` +
        `or the policies do not bind the table owner`,
    ).toBe(true);
  }
}, 60_000);

it.skipIf(!reachable)("enables and FORCES row-level security on public.stacks itself", async () => {
  const [stacksTable] = await onCatalog<RowSecurityFlags>(SELF_TENANT_FLAGS_QUERY);
  // A missing row would make both assertions below vacuous, so it fails here instead of
  // reading as a database that simply has nothing to check.
  expect(
    stacksTable,
    `${SELF_TENANT_RELATION}: pg_class reports no such relation, so its row-level security ` +
      `cannot be asserted at all`,
  ).toBeDefined();
  expect(
    stacksTable?.rowSecurityEnabled,
    `${SELF_TENANT_RELATION}: row-level security must be ENABLED (pg_class.relrowsecurity), ` +
      `or its tenant_isolation policy governs nothing it writes`,
  ).toBe(true);
  expect(
    stacksTable?.rowSecurityForced,
    `${SELF_TENANT_RELATION}: row-level security must be FORCED (pg_class.relforcerowsecurity), ` +
      `or its tenant_isolation policy would not bind the table owner`,
  ).toBe(true);
}, 60_000);

it.skipIf(!reachable)("covers both INSERT and UPDATE on every mutable derived relation", async () => {
  for (const relation of RELATIONS) {
    // The append-only shape is asserted by the two cases below, which hold it to a STICTER rule
    // than this one: an INSERT policy, no UPDATE policy and no DELETE policy. Skipping it here is
    // therefore a narrowing of the population to the shape this rule describes, never an exemption
    // from being governed at all.
    if (isAppendOnly(relation.identifier)) continue;
    // Coverage, not `cmd = 'ALL'`: splitting one `FOR ALL` policy into `FOR INSERT` plus `FOR
    // UPDATE` is equally strong and must not fail here. `SELECT` alone fails, and so does
    // `SELECT` plus `INSERT` — the update half would be governed by no policy at all.
    const uncovered = uncoveredWriteCommands(relation.commands);
    expect(
      uncovered,
      `${relation.identifier}: no policy covers ${uncovered.join(" and ")}, so that write is ` +
        `ungoverned; its policy commands are [${relation.commands.join(", ")}], and it needs ` +
        `either one ALL policy or one INSERT plus one UPDATE policy`,
    ).toHaveLength(0);
  }
}, 60_000);

it.skipIf(!reachable)("gives an append-only relation an INSERT policy and no UPDATE one", async () => {
  const byIdentifier = new Map(RELATIONS.map((relation) => [relation.identifier, relation]));
  for (const identifier of APPEND_ONLY_RELATIONS) {
    const relation = byIdentifier.get(identifier);
    // A declared relation the catalog does not report is a STALE declaration, not a pass: it would
    // leave the shape unasserted for a table that was renamed, dropped or never created.
    expect(
      relation,
      `${identifier}: declared in APPEND_ONLY_RELATIONS but the catalog reports no stack_id ` +
        `relation by that name, so remove the entry or restore the relation`,
    ).toBeDefined();
    expect(
      relation?.commands,
      `${identifier}: an append-only log needs an INSERT policy, or nothing can append to it; ` +
        `its policy commands are [${relation?.commands.join(", ") ?? ""}]`,
    ).toContain("INSERT");
    for (const command of ["UPDATE", "DELETE"]) {
      expect(
        relation?.commands,
        `${identifier}: an append-only log must carry NO ${command} policy -- its rows are never ` +
          `rewritten or erased, a correction is a new event -- so drop the ${command} policy; its ` +
          `policy commands are [${relation?.commands.join(", ") ?? ""}]`,
      ).not.toContain(command);
    }
  }
}, 60_000);

it.skipIf(!reachable)("grants the application role no UPDATE and no DELETE on an append-only relation", async () => {
  for (const identifier of APPEND_ONLY_RELATIONS) {
    const [grants] = await onCatalog<AppendOnlyGrants>(appendOnlyGrantsQuery(identifier));
    // The privilege is the OTHER barrier: a policy that permits nothing still cannot help a session
    // the table refuses, and a grant this role should not hold is exactly the state the migration's
    // `revoke` exists to end. Both halves are asserted, because either one alone can regress.
    expect(
      grants,
      `${identifier}: pg_class reports no such relation, so its grants cannot be asserted`,
    ).toBeDefined();
    expect(
      grants?.canInsert,
      `${identifier}: ${APP_ROLE} must be able to INSERT an event, or the append path is closed`,
    ).toBe(true);
    for (const privilege of ["canUpdate", "canDelete"] as const) {
      expect(
        grants?.[privilege],
        `${identifier}: ${APP_ROLE} must not hold ${privilege === "canUpdate" ? "UPDATE" : "DELETE"} ` +
          `-- the migration revokes it, and no later grant may bring it back; re-run the revoke`,
      ).toBe(false);
    }
  }
}, 60_000);
