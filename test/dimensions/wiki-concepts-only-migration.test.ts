/**
 * @file test/dimensions/wiki-concepts-only-migration.test.ts
 * @description Prove what `migration_wiki_concepts_only.sql` claims: the `queries` rows
 * are really DELETED, the narrowed `page_directory` CHECK really REFUSES the category
 * afterwards, an operator can run the file twice, and a failure raised inside the file
 * leaves the database exactly as it was.
 *
 * ## The ruling this file pins
 *
 * Existing `queries` pages are deleted -- not reclassified into `concepts`, not
 * archived, not flagged `deprecated` -- on the human's own words ("no importan las
 * páginas queries elimínalas", `odd/tasks/wiki-concepts-only.md` S3). So the shape
 * under test is "the rows are gone and the value is a rejected input", not "the rows
 * moved somewhere else". A migration that reclassified them would fail the count
 * arithmetic below, which is the point.
 *
 * ## Why the pre-migration database is built by re-opening the OLD constraint
 *
 * `schema.sql` is the schema of RECORD and it is already narrowed, so a database this
 * suite builds from it cannot hold a `queries` row at all -- and a test that cannot
 * even create the row it is supposed to see deleted proves nothing. The pre-state is
 * therefore constructed explicitly: {@link reopenQueriesCategory} puts back the exact
 * two-value CHECK this migration replaces (the one still frozen at
 * `test/fixtures/wiki-schema-pre-db-parity.sql:103`), and every test ASSERTS the row is
 * there before it migrates. Nothing is derived from the file under test.
 *
 * The frozen fixture is deliberately NOT edited: it is the pre-migration snapshot
 * `db-parity-migration.test.ts` diffs a migrated database against, and rewriting it to
 * match the new constraint would remove the only copy of the shape an operator really
 * has. That suite keeps passing because it applies every file `scripts/apply-schemas.sh`
 * lists -- this migration included -- to the database built from that snapshot, so the
 * snapshot is honest about the past and the migrated catalogue still equals a fresh
 * install.
 *
 * ## Why one test hands the table to the application role
 *
 * `wiki.pages` is enabled AND forced with a policy reading `app.stack_id`, and a
 * migration binds no Stack. Under FORCE that binds the table OWNER too, so an unbound
 * session matches no row and `delete from wiki.pages where page_directory = 'queries'`
 * deletes nothing while reporting success -- a silent no-op, which is the failure this
 * whole file exists to catch. A superuser connection bypasses RLS and cannot see the
 * bug, so the second test runs the migration as `llmwiki_app` after making it the owner.
 */
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SuiteDatabase } from "../fixtures/per-run-database.js";
import { createSuiteDatabase } from "../fixtures/per-run-database.js";

/** Repository root, from this file, so the caller's cwd cannot matter. */
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The migration under test. */
const MIGRATION = "packages/wiki/src/dimensions/wiki/migration_wiki_concepts_only.sql";

/** The state check the migration replaces, and the snapshot file that still records it. */
const PRE_MIGRATION_FIXTURE = "test/fixtures/wiki-schema-pre-db-parity.sql";

/** The non-superuser role `migration_rls_tenancy.sql` creates; FORCE binds it as an owner. */
const APP_ROLE = "llmwiki_app";

/** The two directory values the pre-migration database accepted. */
const OLD_DIRECTORIES = "('concepts', 'queries')";

/** The statement that closes the category — the one a failure must never outlive the delete. */
const CONSTRAINT_ADD = "add constraint pages_page_directory_check";

/** This suite's own database; dropped in {@link afterAll}. */
let scratch: SuiteDatabase;

/** The Stack every page row in this file belongs to. */
const stackId = randomUUID();

/** Open a single-connection client with server NOTICEs silenced. */
function open(): Sql {
  return postgres(scratch.url, { max: 1, onnotice: () => undefined });
}

/** Run `work` against a fresh client, always closing it. */
async function withClient<T>(work: (client: Sql) => Promise<T>): Promise<T> {
  const client = open();
  try {
    return await work(client);
  } finally {
    await client.end({ timeout: 10 });
  }
}

/** Apply the migration exactly as a runner would: the whole file, one statement list. */
async function applyMigration(client: Sql): Promise<void> {
  const body = await readFile(path.join(REPO_ROOT, MIGRATION), "utf-8");
  await client.unsafe(body);
}

/**
 * Put the pre-migration database back: the OLD two-value CHECK, so a `queries` row can exist.
 *
 * This is what an operator's database looks like before the migration runs. It is
 * written here rather than read from `schema.sql` precisely because `schema.sql` is the
 * TARGET state, and a pre-state copied from the target would make the delete unobservable.
 */
async function reopenQueriesCategory(client: Sql): Promise<void> {
  await client.unsafe("alter table wiki.pages drop constraint if exists pages_page_directory_check");
  await client.unsafe(
    `alter table wiki.pages add constraint pages_page_directory_check ` +
      `check (page_directory in ${OLD_DIRECTORIES})`,
  );
}

/** The column-level CHECK a database built from the frozen snapshot still carries. */
async function preMigrationFixtureCarriesQueries(): Promise<boolean> {
  const body = await readFile(path.join(REPO_ROOT, PRE_MIGRATION_FIXTURE), "utf-8");
  return body.includes(`check (page_directory in ${OLD_DIRECTORIES})`);
}

/** Bind the tenant GUC the fixtures use, so writes are scoped exactly as the app scopes them. */
async function bindStack(client: Sql): Promise<void> {
  await client`select set_config('app.stack_id', ${stackId}, false)`;
}

/** Two saved-answer pages and one concept, the mixture the delete has to separate. */
async function seed(client: Sql): Promise<void> {
  await bindStack(client);
  await client`
    insert into wiki.pages (stack_id, page_directory, slug, title, summary, body) values
      (${stackId}, 'queries', 'what-is-alpha', 'What is alpha', 'A saved answer.', 'answer alpha'),
      (${stackId}, 'queries', 'what-is-beta', 'What is beta', 'Another saved answer.', 'answer beta'),
      (${stackId}, 'concepts', 'alpha', 'Alpha', 'The concept.', 'concept body')
  `;
}

/**
 * Empty this suite's Stack, so each test builds its own pre-state instead of inheriting one.
 *
 * Rows are deleted for THIS Stack only, and a test that reuses another test's leftover page
 * would be asserting on state it did not create -- the class of coupling that turns one
 * failure into two.
 */
async function resetPages(client: Sql): Promise<void> {
  await bindStack(client);
  await client`delete from wiki.pages where stack_id = ${stackId}`;
}

/** Page counts per directory for this suite's Stack. */
async function counts(client: Sql): Promise<Record<string, number>> {
  const rows = await client<{ directory: string; total: number }[]>`
    select page_directory as directory, count(*)::int as total
    from wiki.pages where stack_id = ${stackId} group by 1
  `;
  return Object.fromEntries(rows.map((row) => [row.directory, row.total]));
}

/**
 * The migration file with its constraint step REPLACED by a statement that always fails.
 *
 * Everything the file runs before that point is kept verbatim, including its own
 * `begin`/`commit`, so the question this asks is the one the file's own shape answers:
 * does a failure raised by the statements AFTER the delete — the constraint swap being
 * the first of them — undo that delete? A file that commits once, at its very end,
 * rolls the delete back; a file that commits the delete and only then touches the
 * constraint keeps it deleted. Nothing here is grepped: the assertion is on what the
 * database holds afterwards.
 */
async function migrationFailingAtTheConstraintStep(): Promise<string> {
  const body = await readFile(path.join(REPO_ROOT, MIGRATION), "utf-8");
  // Cut at the WHOLE statement, not at the clause: the file writes `alter table
  // wiki.pages` on one line and `add constraint ...` on the next, so a cut at the
  // clause alone would leave a dangling `alter table` behind.
  const clause = body.lastIndexOf(CONSTRAINT_ADD);
  const at = clause < 0 ? -1 : body.lastIndexOf("alter table wiki.pages", clause);
  if (clause < 0 || at < 0 || at > clause) {
    throw new Error(
      `${MIGRATION} no longer ends with a "${CONSTRAINT_ADD}" statement; this test cannot inject its failure`,
    );
  }
  return `${body.slice(0, at)}select 1 / 0 as injected_failure_at_the_constraint_step;`;
}

/**
 * Every definition of the `page_directory` CHECK Postgres records for `wiki.pages`.
 *
 * A list rather than a single value on purpose: an apply that stacked a second
 * constraint under the same name would leave two copies of the closed set behind, and
 * one slot would hide that.
 */
async function pageDirectoryConstraints(client: Sql): Promise<string[]> {
  const rows = await client<{ def: string }[]>`
    select pg_get_constraintdef(c.oid) as def
    from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'wiki' and t.relname = 'pages'
      and c.conname = 'pages_page_directory_check'
  `;
  return rows.map((row) => row.def);
}

/** Every page row for this suite's Stack, in a stable order. Bind the Stack before calling. */
async function pageRows(client: Sql): Promise<{ directory: string; slug: string }[]> {
  const rows = await client<{ directory: string; slug: string }[]>`
    select page_directory as directory, slug from wiki.pages
    where stack_id = ${stackId} order by page_directory, slug
  `;
  return rows.map((row) => ({ directory: row.directory, slug: row.slug }));
}

/** Every `wiki.pages` row in the database that still names the removed category. */
async function queriesRowsEverywhere(client: Sql): Promise<number> {
  const rows = await client<{ total: number }[]>`
    select count(*)::int as total from wiki.pages where page_directory = 'queries'
  `;
  return rows[0]?.total ?? -1;
}

/** True when `wiki.pages` still isolates its owner, as `schema.sql` requires. */
async function pagesForcesRls(client: Sql): Promise<boolean> {
  const rows = await client<{ forced: boolean }[]>`
    select c.relforcerowsecurity as forced
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'wiki' and c.relname = 'pages'
  `;
  return rows[0]?.forced ?? false;
}

/**
 * Seed the pre-migration state every delete case starts from: the OLD CHECK reopened,
 * then the mixture of `queries` and `concepts` rows the delete has to separate.
 *
 * The ORDER is the point, not an accident: {@link applyMigration} first so the database is
 * on the TARGET schema, {@link reopenQueriesCategory} second so the row CAN be created, and
 * {@link seed} last. Each case then asserts the row is really there before it migrates.
 */
async function seedPreMigrationState(client: Sql): Promise<void> {
  await resetPages(client);
  await applyMigration(client);
  await reopenQueriesCategory(client);
  await seed(client);
}

/** R5's first observation: the pre-state counts, then what one more apply leaves behind. */
async function observeQueriesDelete() {
  const before = await withClient(async (client) => {
    await seedPreMigrationState(client);
    const pre = await counts(client);
    // The pre-state is ASSERTED, not assumed: a delete that removes nothing can only
    // be told apart from a delete that works if the row was really there.
    expect(pre).toEqual({ queries: 2, concepts: 1 });
    return pre;
  });
  const after = await withClient(async (client) => {
    await applyMigration(client);
    return { counts: await counts(client), everywhere: await queriesRowsEverywhere(client) };
  });
  return { before, after };
}

/** R5's second observation: the concept row, as selected, after the delete ran. */
function keptConceptRows() {
  return withClient(async (client) => {
    await seedPreMigrationState(client);
    await applyMigration(client);
    return client`
      select title, summary, body, tags, links, orphaned, archived
      from wiki.pages
      where stack_id = ${stackId} and page_directory = 'concepts' and slug = 'alpha'
    `;
  });
}

/** R5's third observation: the delete under FORCE, where an unbound owner sees no row. */
async function observeForcedDelete() {
  return withClient(async (client) => {
    await seedPreMigrationState(client);
    expect((await counts(client)).queries).toBe(2);

    // A migration binds NO Stack, so unbind it here: an empty `app.stack_id` is the
    // session a runner really has.
    await client`select set_config('app.stack_id', '', false)`;
    // Hand the table to the application role: it is then the OWNER, and FORCE subjects
    // an owner to the policy, so this session matches nothing at all.
    await client.unsafe(`alter table wiki.pages owner to ${APP_ROLE}`);
    let visibleAsUnboundOwner = -1;
    try {
      await client.unsafe(`set role ${APP_ROLE}`);
      // The trap, measured rather than described: in this state the rows the migration
      // must delete are INVISIBLE, so a plain `delete` would silently remove nothing.
      const rows = await client<{ total: number }[]>`
        select count(*)::int as total from wiki.pages where page_directory = 'queries'
      `;
      visibleAsUnboundOwner = rows[0]?.total ?? -1;
      await applyMigration(client);
    } finally {
      await client.unsafe("reset role");
      await client.unsafe("alter table wiki.pages owner to current_user");
    }

    return {
      visibleAsUnboundOwner,
      counts: await counts(client),
      everywhere: await queriesRowsEverywhere(client),
      forced: await pagesForcesRls(client),
    };
  });
}

/** R6's first observation: a direct insert naming the removed category. */
async function observeQueriesInsert() {
  return withClient(async (client) => {
    await applyMigration(client);
    const before = await counts(client);
    const rejection = await client`
      insert into wiki.pages (stack_id, page_directory, slug, title)
      values (${stackId}, 'queries', 'what-is-gamma', 'What is gamma')
    `.then(
      () => undefined,
      (error: unknown) => error as Error & { code?: string },
    );
    return { before, after: await counts(client), code: rejection?.code, message: rejection?.message ?? "" };
  });
}

/** R6's second observation: an UPDATE moving a real page into the removed category. */
async function observeMoveToQueries() {
  return withClient(async (client) => {
    await applyMigration(client);
    await bindStack(client);
    await client`
      insert into wiki.pages (stack_id, page_directory, slug, title)
      values (${stackId}, 'concepts', 'beta', 'Beta')
      on conflict do nothing
    `;
    const rejection = await client`
      update wiki.pages set page_directory = 'queries'
      where stack_id = ${stackId} and page_directory = 'concepts' and slug = 'beta'
    `.then(
      () => undefined,
      (error: unknown) => error as Error & { code?: string },
    );
    const rows = await client<{ directory: string }[]>`
      select page_directory as directory from wiki.pages
      where stack_id = ${stackId} and slug = 'beta'
    `;
    await client`
      delete from wiki.pages
      where stack_id = ${stackId} and page_directory = 'concepts' and slug = 'beta'
    `;
    return { code: rejection?.code, rows: [...rows] };
  });
}

/** R6's third observation: the surviving category is still writable. */
async function observeConceptInsert() {
  return withClient(async (client) => {
    await applyMigration(client);
    await bindStack(client);
    const before = (await counts(client)).concepts;
    await client`
      insert into wiki.pages (stack_id, page_directory, slug, title)
      values (${stackId}, 'concepts', 'gamma', 'Gamma')
    `;
    const after = (await counts(client)).concepts;
    await client`
      delete from wiki.pages
      where stack_id = ${stackId} and page_directory = 'concepts' and slug = 'gamma'
    `;
    return { before, after };
  });
}

/** R7's observation: the seeded pre-state, then two consecutive applies, each measured. */
function observeDoubleApply() {
  return withClient(async (client) => {
    await seedPreMigrationState(client);
    await bindStack(client);
    const seeded = {
      rows: await pageRows(client),
      constraints: await pageDirectoryConstraints(client),
    };

    // The apply under test, then the same apply again: the second one has to
    // SUCCEED, not merely be tolerated, so neither call is wrapped in a rescue.
    await applyMigration(client);
    const first = {
      rows: await pageRows(client),
      constraints: await pageDirectoryConstraints(client),
      forced: await pagesForcesRls(client),
    };
    await applyMigration(client);
    const second = {
      rows: await pageRows(client),
      constraints: await pageDirectoryConstraints(client),
      forced: await pagesForcesRls(client),
    };
    return { seeded, first, second };
  });
}

/** R8's first observation: the file run with its constraint step replaced by a failure. */
async function observeConstraintStepFailure() {
  const failing = await migrationFailingAtTheConstraintStep();

  return withClient(async (client) => {
    await seedPreMigrationState(client);
    await bindStack(client);
    const before = {
      rows: await pageRows(client),
      constraints: await pageDirectoryConstraints(client),
    };
    const failure = await client.unsafe(failing).then(
      () => undefined,
      (error: unknown) => error as Error & { code?: string },
    );
    return { before, code: failure?.code, message: failure?.message ?? "" };
  });
}

/**
 * The database's own state, read from a FRESH session.
 *
 * An aborted transaction leaves the connection it ran on unusable, and "the rows
 * survived" is a claim about the database, not about one session's view of it.
 */
function databaseState() {
  return withClient(async (client) => {
    await bindStack(client);
    return {
      rows: await pageRows(client),
      constraints: await pageDirectoryConstraints(client),
      forced: await pagesForcesRls(client),
    };
  });
}

/** R8's last observation: a clean apply after the failure, and what it changes. */
function cleanApplyState() {
  return withClient(async (client) => {
    await applyMigration(client);
    await bindStack(client);
    return { rows: await pageRows(client), constraints: await pageDirectoryConstraints(client) };
  });
}

beforeAll(async () => {
  scratch = await createSuiteDatabase("wiki-concepts-only-migration");
  await withClient(async (client) => {
    await client`select set_config('app.stack_id', ${stackId}, false)`;
    await client`insert into public.stacks (id, name, domain)
      values (${stackId}, 'wiki-concepts-only', ${`wiki-concepts-only-${stackId.slice(0, 8)}`})`;
  });
}, 120_000);

afterAll(async () => {
  await scratch.drop();
}, 60_000);

describe("R5 — the delete actually deletes", () => {
  it("removes exactly the queries rows and leaves the concepts rows untouched", async () => {
    const { before, after } = await observeQueriesDelete();

    const beforeTotal = Object.values(before).reduce((sum, value) => sum + value, 0);
    const afterTotal = Object.values(after.counts).reduce((sum, value) => sum + value, 0);
    expect(after.counts).toEqual({ concepts: 1 });
    expect(beforeTotal - afterTotal).toBe(before.queries);
    expect(after.everywhere).toBe(0);
  });

  it("leaves the surviving concept row byte-for-byte unchanged", async () => {
    const kept = await keptConceptRows();

    expect([...kept]).toEqual([
      {
        title: "Alpha",
        summary: "The concept.",
        body: "concept body",
        tags: [],
        links: [],
        orphaned: false,
        archived: false,
      },
    ]);
  });
});

describe("R5 — the delete reaches the rows row-level security hides", () => {
  it("deletes under FORCE row-level security, where an unbound owner would see no row", async () => {
    const result = await observeForcedDelete();

    expect(result.visibleAsUnboundOwner).toBe(0);
    expect(result.counts).toEqual({ concepts: 1 });
    expect(result.everywhere).toBe(0);
    // The lift is scoped to the delete: isolation ends exactly where it started.
    expect(result.forced).toBe(true);
  });
});

describe("R6 — the schema refuses the category", () => {
  it("rejects an insert naming queries and leaves the row count unchanged", async () => {
    const observed = await observeQueriesInsert();

    expect(observed.code).toBe("23514");
    expect(observed.message).toContain('violates check constraint "pages_page_directory_check"');
    expect(observed.after).toEqual(observed.before);
    expect(observed.after.queries).toBeUndefined();
  });

  it("rejects moving an existing page into queries and keeps it where it was", async () => {
    const observed = await observeMoveToQueries();

    expect(observed.code).toBe("23514");
    expect(observed.rows).toEqual([{ directory: "concepts" }]);
  });

  it("still accepts concepts, so the CHECK refuses the category and not every write", async () => {
    const total = await observeConceptInsert();

    expect(total.after).toBe(total.before + 1);
  });

  it("replaces a constraint that really did accept queries before it ran", async () => {
    // The snapshot the parity suite migrates FROM still records the old closed set. If
    // it ever stopped, `reopenQueriesCategory` would be re-creating a constraint no
    // database ever had and the pre-state above would be fiction.
    expect(await preMigrationFixtureCarriesQueries()).toBe(true);
  });
});

describe("R7 — an operator can run the file twice", () => {
  it("applies twice and leaves the same rows and the same constraint", async () => {
    const observed = await observeDoubleApply();

    // The pre-state really was the wide one, so "the same constraint" means something.
    expect(observed.seeded.constraints).toHaveLength(1);
    expect(observed.seeded.constraints[0]).toContain("'queries'");
    expect(observed.seeded.rows).toEqual([
      { directory: "concepts", slug: "alpha" },
      { directory: "queries", slug: "what-is-alpha" },
      { directory: "queries", slug: "what-is-beta" },
    ]);

    expect(observed.first.rows).toEqual([{ directory: "concepts", slug: "alpha" }]);
    expect(observed.first.constraints).toHaveLength(1);
    expect(observed.first.constraints[0]).toContain("'concepts'");
    expect(observed.first.constraints[0]).not.toContain("'queries'");
    expect(observed.first.forced).toBe(true);
    // The second apply is a fixed point: same rows, same one constraint, still forced.
    expect(observed.second).toEqual(observed.first);
  });
});

describe("R8 — the delete commits with the constraint, or not at all", () => {
  it("keeps the queries rows and the wide constraint when the constraint step fails", async () => {
    const { before, code, message } = await observeConstraintStepFailure();
    const after = await databaseState();
    const cleaned = await cleanApplyState();

    expect(code).toBe("22012");
    expect(message).toContain("division by zero");
    expect(before.rows).toHaveLength(3);
    expect(before.constraints[0]).toContain("'queries'");

    // The whole point: the failure undid BOTH effects. The rows are still there and so
    // is the wide CHECK — not "rows gone, constraint still wide", which is the state
    // that cannot be repaired by re-running the file.
    expect(after.rows).toEqual(before.rows);
    expect(after.constraints).toEqual(before.constraints);
    expect(after.constraints).toHaveLength(1);
    expect(after.constraints[0]).toContain("'queries'");
    // FORCE is lifted only inside the transaction, so an abort puts it back too.
    expect(after.forced).toBe(true);

    expect(cleaned.rows).toEqual([{ directory: "concepts", slug: "alpha" }]);
    expect(cleaned.constraints).toHaveLength(1);
    expect(cleaned.constraints[0]).not.toContain("'queries'");
  });
});
