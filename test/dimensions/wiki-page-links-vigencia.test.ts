/**
 * @file test/dimensions/wiki-page-links-vigencia.test.ts
 * @description Pin the three rules `wiki.page_links` enforces by ITSELF — the tenant policy's two
 * halves, the vigencia check and the primary key — instead of trusting a catalogue diff to keep
 * them.
 *
 * ## The gap this closes
 *
 * `grep -rn "vigencia\|page_links" test/ scripts/ --include=*.ts` matched nothing before this file,
 * so the only thing standing behind these three rules was `db-parity-migration`'s catalogue
 * comparison — and that comparison reads a database built from the FROZEN fixture against one built
 * from `schema.sql`. A rule deleted from BOTH copies at once moves both sides of that comparison by
 * the same amount and is invisible to it. Mutation is what catches that, and mutation needs a test
 * that names the rule: this one.
 *
 * ## Why the policy is read from the CATALOG and not probed behaviourally
 *
 * A relation with row-level security enabled and NO policy at all refuses every write, so a passing
 * "the write was refused" test cannot tell a GOVERNED table from an UNGOVERNED one — measured, both
 * raise `42501`. The properties that distinguish them are only visible in `pg_policies`:
 *
 *  - the policy exists exactly once, and its `cmd` is `ALL` (reads and writes governed together);
 *  - `qual` is non-null, so reads are filtered rather than silently allowed;
 *  - `with_check` is non-null and EQUAL to `qual`, so a write that would move a row to another
 *    tenant is re-evaluated against the new row instead of falling back to `USING` or to nothing.
 *
 * The predicate TEXT is deliberately not asserted beyond that equality: Postgres deparses it
 * (`NULLIF(current_setting('app.stack_id'::text, true), ''::text)::uuid`), and a formatting
 * assertion would break on an engine upgrade while proving nothing a reviewer did not already read
 * in the DDL.
 *
 * ## Why the write assertions run as `llmwiki_app`
 *
 * The shared harness connects with `DATABASE_URL`, whose documented default is a SUPERUSER with
 * BYPASSRLS, under which every policy is inert — the trap `kg-runtime-app-role.ts` exists to close.
 * So the probes go through `asAppRole` (`set local role`), which is transaction-scoped and cannot
 * leak onto the pooled connection, with `app.stack_id` bound inside the SAME transaction as the
 * write: a setting made on another connection is a setting the policy never sees.
 *
 * ## The invariant every rejection test carries
 *
 * A refusal that still wrote its row is worse than an acceptance, so each rejection asserts the row
 * count for that Stack BEFORE and AFTER: unchanged. `expectRefused` is the one place that states it,
 * which is why no rejection case can quietly omit it.
 *
 * ## Mutation, not narrative
 *
 * The table already exists, so "fails because the table is absent" is not available as RED. The
 * assertions below were pinned by mutation on a scratch database: dropping
 * `page_links_vigencia_check` made the two interval cases fail by name, and dropping
 * `tenant_isolation` made the catalogue case fail with an empty policy set. Both were restored by
 * re-applying `migration_wiki_page_links.sql`, after which this file passes.
 *
 * ## The database, and when this file may skip
 *
 * Same three conditions as the sibling RLS suites: `createKgPostgresHarness` owns the "no database"
 * wording, throwing the actionable failure unless `LLMWIKI_TEST_ALLOW_NO_DATABASE=1`, and this file
 * registers itself as SKIPPED when the harness reports the database unreachable rather than
 * asserting nothing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";

import { createKgPostgresHarness } from "../fixtures/kg-postgres.js";
import { asAppRole, sqlStateOf, type AppRoleExecutor } from "./kg-runtime-app-role.js";

const harness = await createKgPostgresHarness("wiki-page-links-vigencia");
const { db, stackId, reachable } = harness;

/** The table every assertion here is about. */
const TABLE = "wiki.page_links";

/** The check that makes an interval well formed. */
const VIGENCIA_CONSTRAINT = "page_links_vigencia_check";

/** The key that makes a `(stack, from, to)` pair a single row. */
const PRIMARY_KEY = "page_links_pkey";

/** SQLSTATE for a violated `check` constraint. */
const CHECK_VIOLATION = "23514";

/** SQLSTATE for a violated unique or primary key. */
const UNIQUE_VIOLATION = "23505";

/** One `pg_policies` row, narrowed to the columns this file reads. */
interface PolicyRow {
  readonly policyname: string;
  readonly cmd: string;
  readonly qual: string | null;
  readonly withCheck: string | null;
}

/** One `pg_class` row, narrowed to the two row-level-security flags. */
interface FlagsRow {
  readonly rowSecurityEnabled: boolean;
  readonly rowSecurityForced: boolean;
}

/** One link row this file tries to store. Timestamps are ISO strings, cast in SQL. */
interface ProbeLink {
  readonly from: string;
  readonly to: string;
  readonly validFrom: string;
  readonly validTo: string | null;
}

/** A message from an unknown thrown value. */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Every message in an error's `cause` chain, joined.
 *
 * Drizzle re-throws driver failures as a generic wrapper and keeps the actionable text — the
 * constraint name Postgres reports — on `cause`, so the outer message alone cannot be matched.
 *
 * @param error - Whatever a rejected statement produced.
 * @returns The whole chain, so a constraint name can be found wherever it sits.
 */
function errorChainText(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current !== null && typeof current === "object"; depth += 1) {
    const message = (current as { message?: unknown }).message;
    if (typeof message === "string" && message !== "") parts.push(message);
    current = (current as { cause?: unknown }).cause;
  }
  return parts.length === 0 ? describeError(error) : parts.join(" | ");
}

/**
 * Run one statement on the harness connection, which bypasses row-level security.
 *
 * Bypassing is the POINT here: the count a rejection must leave unchanged has to see every row of
 * this Stack, and the catalogue reads are not tenant-scoped at all.
 *
 * @param query - Statement to run.
 * @returns Its rows.
 */
async function onHarness<T>(query: SQL): Promise<T[]> {
  // The driver's result type is a `RowList` of generic rows; each query names the shape it read.
  return (await db.execute(query)) as unknown as T[];
}

/** Bind the harness's Stack for the rest of the app-role transaction. */
async function bindTenant(tx: AppRoleExecutor): Promise<void> {
  await tx.execute(sql`select set_config('app.stack_id', ${stackId}, true)`);
}

/** A qualified page id no other case can collide with. */
function probeId(label: string): string {
  return `concepts/probe-${label}-${randomUUID().slice(0, 8)}`;
}

/** One INSERT of {@link ProbeLink}, every value bound as a parameter. */
function insertLink(tx: AppRoleExecutor, link: ProbeLink): Promise<unknown> {
  return tx.execute(sql`
    insert into wiki.page_links (stack_id, from_page_id, to_page_id, valid_from, valid_to)
    values (${stackId}::uuid, ${link.from}, ${link.to},
            ${link.validFrom}::timestamptz, ${link.validTo}::timestamptz)
  `);
}

/** Run `work` as the application role and return the error it raised, or `undefined`. */
async function attempted(work: (tx: AppRoleExecutor) => Promise<unknown>): Promise<unknown> {
  try {
    await asAppRole(harness, work);
    return undefined;
  } catch (error) {
    return error;
  }
}

/** Rows this Stack holds for one `from_page_id`, read on the bypassing connection. */
async function rowCountFor(from: string): Promise<number> {
  const rows = await onHarness<{ count: number }>(sql`
    select count(*)::int as count from wiki.page_links
    where stack_id = ${stackId}::uuid and from_page_id = ${from}
  `);
  return rows[0]?.count ?? -1;
}

/** One sentence naming the interval a failure is about. */
function linkLabel(link: ProbeLink): string {
  return `${TABLE} (${link.from} -> ${link.to}, ${link.validFrom} .. ${link.validTo ?? "null"})`;
}

/**
 * Assert the database REFUSES `link`, with `state`, naming `named`, and stored nothing.
 *
 * @param link - The row to attempt, as the application role with the tenant bound.
 * @param state - The SQLSTATE the refusal must carry.
 * @param named - Pattern that must match somewhere in the error chain (a constraint name).
 * @param why - The rule the caller is pinning, quoted into the failure.
 */
async function expectRefused(
  link: ProbeLink,
  state: string,
  named: RegExp,
  why: string,
): Promise<void> {
  const before = await rowCountFor(link.from);
  const error = await attempted((tx) => bindTenant(tx).then(() => insertLink(tx, link)));
  expect(
    error,
    `${linkLabel(link)} must be REFUSED (${why}) — ${String(named)} must hold — and was ACCEPTED`,
  ).toBeDefined();
  expect(sqlStateOf(error), `${linkLabel(link)}: expected SQLSTATE ${state} (${why}) — ${errorChainText(error)}`).toBe(state);
  expect(errorChainText(error), `${linkLabel(link)}: the refusal must name ${String(named)}`).toMatch(named);
  expect(await rowCountFor(link.from), `a refused write must leave ${TABLE} unchanged`).toBe(before);
}

/** Assert the database ACCEPTS `link` and stores exactly one more row for its `from`. */
async function expectAccepted(link: ProbeLink): Promise<void> {
  const before = await rowCountFor(link.from);
  const error = await attempted((tx) => bindTenant(tx).then(() => insertLink(tx, link)));
  expect(sqlStateOf(error), `${linkLabel(link)} must be ACCEPTED — ${errorChainText(error)}`).toBeUndefined();
  expect(await rowCountFor(link.from), `${linkLabel(link)} must be stored`).toBe(before + 1);
}

/** Two instants a fixed distance apart, so no interval depends on the clock. */
const EARLY = "2026-01-01T00:00:00.000Z";
const LATE = "2026-02-01T00:00:00.000Z";

afterAll(async () => {
  // Hygiene, not isolation: this process owns its database, and the delete cascades to every row
  // keyed by the Stack this file created, `wiki.page_links` included.
  await harness.cleanup();
});

it.skipIf(!reachable)("carries exactly one ALL policy whose using and with check halves agree", async () => {
  // A relation with RLS enabled and NO policy refuses every write with the same `42501` a correct
  // policy produces, so "the write was refused" cannot distinguish governed from ungoverned. Only
  // the catalogue can, which is why this case reads it.
  const policies = await onHarness<PolicyRow>(sql`
    select policyname, cmd, qual, with_check as "withCheck"
    from pg_policies where schemaname = 'wiki' and tablename = 'page_links'
  `);
  expect(policies.map((policy) => policy.policyname), `${TABLE} must have exactly one policy`).toEqual([
    "tenant_isolation",
  ]);
  const [policy] = policies;
  expect(policy?.cmd, `${TABLE}: the policy must govern reads and writes together`).toBe("ALL");
  expect(policy?.qual, `${TABLE}: a null USING half filters nothing`).not.toBeNull();
  expect(policy?.withCheck, `${TABLE}: a null WITH CHECK half leaves writes ungoverned`).not.toBeNull();
  // Equality, not text: Postgres deparses the predicate, and a formatting assertion would break on
  // an engine upgrade while proving nothing the DDL does not already state.
  expect(policy?.withCheck, `${TABLE}: WITH CHECK must re-evaluate the same predicate as USING`).toBe(
    policy?.qual,
  );
}, 60_000);

it.skipIf(!reachable)("has row-level security enabled AND forced", async () => {
  const rows = await onHarness<FlagsRow>(sql`
    select c.relrowsecurity as "rowSecurityEnabled",
           c.relforcerowsecurity as "rowSecurityForced"
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'wiki' and c.relname = 'page_links' and c.relkind = 'r'
  `);
  // A missing row would make both assertions vacuous, so it fails here instead of reading as a
  // table that simply has nothing to check.
  expect(rows, `${TABLE}: pg_class reports no such relation`).toHaveLength(1);
  expect(rows[0]?.rowSecurityEnabled, `${TABLE}: RLS must be ENABLED or nothing refuses a tenant read`).toBe(true);
  expect(rows[0]?.rowSecurityForced, `${TABLE}: RLS must be FORCED or the policies do not bind the owner`).toBe(
    true,
  );
}, 60_000);

it.skipIf(!reachable)("refuses a zero-length interval, naming the check constraint", async () => {
  await expectRefused(
    { from: probeId("zero"), to: probeId("target"), validFrom: EARLY, validTo: EARLY },
    CHECK_VIOLATION,
    new RegExp(VIGENCIA_CONSTRAINT),
    "valid_to must be strictly after valid_from",
  );
}, 60_000);

it.skipIf(!reachable)("refuses an inverted interval, naming the check constraint", async () => {
  await expectRefused(
    { from: probeId("inverted"), to: probeId("target"), validFrom: LATE, validTo: EARLY },
    CHECK_VIOLATION,
    new RegExp(VIGENCIA_CONSTRAINT),
    "an interval that ends before it starts is not an interval",
  );
}, 60_000);

it.skipIf(!reachable)("stores a bounded interval and an open one", async () => {
  const bounded = probeId("bounded");
  await expectAccepted({ from: bounded, to: probeId("target"), validFrom: EARLY, validTo: LATE });
  const open = probeId("open");
  await expectAccepted({ from: open, to: probeId("target"), validFrom: EARLY, validTo: null });
}, 60_000);

it.skipIf(!reachable)("refuses a second row for the same stack, from and to, naming the primary key", async () => {
  const from = probeId("duplicate");
  const link = { from, to: probeId("target"), validFrom: EARLY, validTo: null };
  await expectAccepted(link);
  // The second row differs ONLY in its validity, so the pair is what the key is about: one row per
  // (stack, from, to) is the projection's shape, and a withdrawal UPDATES it rather than adding one.
  await expectRefused(
    { ...link, validFrom: LATE },
    UNIQUE_VIOLATION,
    new RegExp(PRIMARY_KEY),
    "one row per (stack, from, to); a re-establishment rewrites the row",
  );
}, 60_000);
