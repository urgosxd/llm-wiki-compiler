/**
 * @file test/dimensions/wiki-concepts-only-candidates-migration.test.ts
 * @description Prove the second half of `migration_wiki_concepts_only.sql`: the stored
 * `queries` REVIEW CANDIDATES are deleted, their destination CHECK closes to `concepts`,
 * and a failure later in the same file undoes that delete too.
 *
 * ## Why this is a second file and not more of the first
 *
 * `test/dimensions/wiki-concepts-only-migration.test.ts` owns the `wiki.pages` half and
 * already sits at the house `max-lines` ceiling. The two halves are independent claims
 * about two tables, so they are two suites rather than one overgrown one. Both apply the
 * SAME file: the migration is one story in one transaction, and the split is in the
 * evidence, not in the DDL.
 *
 * ## The ruling this pins
 *
 * A candidate is the durable half of a saved answer: the row that proposes the page an
 * approval then writes. Once `query --save` is REFUSED and the publication path refuses
 * the destination (`odd/tasks/wiki-concepts-only.md` S6), a candidate naming `queries`
 * can never be published -- it is a dead proposal that would sit in a reviewer's queue
 * forever. So it is DELETED, on the same ruling that deletes the pages (S3: "no importan
 * las páginas queries elimínalas"), and NOT reclassified: filing a saved answer under
 * `concepts` is the one outcome that ruling rules out.
 *
 * The tolerant READER is deliberately untouched -- a stored candidate row still parses --
 * because this narrows what can be WRITTEN, not what can be read.
 *
 * ## Why the pre-migration queue is built by re-opening the OLD constraint
 *
 * `wiki.review_candidates` is created by `migration_wiki_candidates.sql`, and any
 * database this suite builds has already run the file under test over it. A `queries`
 * candidate therefore cannot exist unless the two-value CHECK this migration replaces is
 * put back first, so {@link reopenQueriesCandidateCategory} restores exactly that. Every
 * case then ASSERTS the row is there before it migrates: a delete that removed nothing
 * can only be told apart from one that works if the pre-state really held the row.
 */
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  conceptsOnlySuite,
  MIGRATION,
  OLD_DIRECTORIES,
} from "../fixtures/wiki-concepts-only-suite.js";

/** The candidate CHECK the migration replaces, by the name Postgres derived for it. */
const CANDIDATE_CONSTRAINT = "review_candidates_target_directory_check";

/** The statement that closes the destination — the one a failure must never outlive the delete. */
const CANDIDATE_CONSTRAINT_ADD = `add constraint ${CANDIDATE_CONSTRAINT}`;

/** This suite's database, its Stack, and the scaffolding the pages half shares with it. */
const suite = conceptsOnlySuite({
  database: "wiki-concepts-only-candidates",
  stack: "wiki-concepts-only-candidates",
});

/** The scaffolding, named locally so each case below reads as a claim about the queue. */
const { stackId, withClient, applyMigration, bindStack, migrationText } = suite;

/** One candidate row, with every column the delete must not touch. */
interface CandidateRow {
  id: string;
  directory: string;
  title: string;
  slug: string;
  summary: string;
  body: string;
  mode: string;
  generatedAt: string;
}

/**
 * Put the pre-migration CANDIDATE CHECK back, so a `queries` candidate row can exist.
 *
 * This is what an operator's queue looks like before the migration runs, and it is
 * written here rather than read from `migration_wiki_candidates.sql` because that file is
 * the starting declaration while the file under test is the one closing it.
 */
async function reopenQueriesCandidateCategory(client: Sql): Promise<void> {
  await client.unsafe(
    `alter table wiki.review_candidates drop constraint if exists ${CANDIDATE_CONSTRAINT}`,
  );
  await client.unsafe(
    `alter table wiki.review_candidates add constraint ${CANDIDATE_CONSTRAINT} ` +
      `check (target_directory in ${OLD_DIRECTORIES})`,
  );
}

/** Candidate rows for this suite's Stack, every comparable column read as text. */
async function candidateRows(client: Sql): Promise<CandidateRow[]> {
  await bindStack(client);
  const rows = await client<
    {
      id: string;
      directory: string;
      title: string;
      slug: string;
      summary: string;
      body: string;
      mode: string;
      generated_at: string;
    }[]
  >`
    select candidate_id as id, target_directory as directory, title, slug, summary, body,
           review_mode as mode, generated_at::text as generated_at
    from wiki.review_candidates where stack_id = ${stackId} order by candidate_id
  `;
  return rows.map((row) => ({
    id: row.id,
    directory: row.directory,
    title: row.title,
    slug: row.slug,
    summary: row.summary,
    body: row.body,
    mode: row.mode,
    generatedAt: row.generated_at,
  }));
}

/** Two saved-answer candidates and one concept candidate: the mixture the delete separates. */
async function seedCandidates(client: Sql): Promise<void> {
  await bindStack(client);
  await client`
    insert into wiki.review_candidates
      (stack_id, candidate_id, target_directory, title, slug, summary, body, review_mode, generated_at)
    values
      (${stackId}, 'answer-alpha', 'queries', 'What is alpha', 'what-is-alpha',
       'A saved answer.', 'answer alpha', 'forced', '2026-01-01T00:00:00Z'),
      (${stackId}, 'answer-beta', 'queries', 'What is beta', 'what-is-beta',
       'Another saved answer.', 'answer beta', 'forced', '2026-01-02T00:00:00Z'),
      (${stackId}, 'concept-alpha', 'concepts', 'Alpha', 'alpha',
       'The concept.', 'concept body', 'policy', '2026-01-03T00:00:00Z')
  `;
}

/** Empty this suite's queue, so each case builds its own pre-state instead of inheriting one. */
async function resetCandidates(client: Sql): Promise<void> {
  await bindStack(client);
  await client`delete from wiki.review_candidates where stack_id = ${stackId}`;
}

/** Every candidate row in the database that still names the removed destination. */
async function queriesCandidatesEverywhere(client: Sql): Promise<number> {
  const rows = await client<{ total: number }[]>`
    select count(*)::int as total from wiki.review_candidates where target_directory = 'queries'
  `;
  return rows[0]?.total ?? -1;
}

/** Every definition of the candidate CHECK Postgres records, so a stacked duplicate cannot hide. */
async function candidateConstraints(client: Sql): Promise<string[]> {
  const rows = await client<{ def: string }[]>`
    select pg_get_constraintdef(c.oid) as def
    from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'wiki' and t.relname = 'review_candidates'
      and c.conname = ${CANDIDATE_CONSTRAINT}
  `;
  return rows.map((row) => row.def);
}

/** True when `wiki.review_candidates` still isolates its owner, as its own migration requires. */
async function candidatesForceRls(client: Sql): Promise<boolean> {
  const rows = await client<{ forced: boolean }[]>`
    select c.relforcerowsecurity as forced
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'wiki' and c.relname = 'review_candidates'
  `;
  return rows[0]?.forced ?? false;
}

/**
 * The pre-migration state every case starts from: the target schema, the OLD candidate
 * CHECK re-opened so the row CAN exist, then the candidate mixture.
 */
async function seedPreMigrationQueue(client: Sql): Promise<void> {
  await resetCandidates(client);
  await applyMigration(client);
  await reopenQueriesCandidateCategory(client);
  await seedCandidates(client);
}

/**
 * The file with its candidate constraint step REPLACED by a statement that always fails.
 *
 * Everything before it — both deletes and the pages narrowing — is kept verbatim,
 * including the file's own `begin`/`commit`, so this asks whether the single `commit` at
 * the end covers the SECOND delete. A file that committed the candidate delete before
 * closing the destination would leave a queue emptied by a failed apply, which is the
 * unrecoverable state the one-transaction shape exists to prevent.
 */
async function migrationFailingAtTheCandidateStep(): Promise<string> {
  const body = await migrationText();
  const clause = body.lastIndexOf(CANDIDATE_CONSTRAINT_ADD);
  // Cut at the WHOLE statement: the file writes `alter table wiki.review_candidates` on
  // one line and `add constraint ...` on the next, so a cut at the clause alone would
  // leave a dangling `alter table` behind.
  const at = clause < 0 ? -1 : body.lastIndexOf("alter table wiki.review_candidates", clause);
  if (clause < 0 || at < 0) {
    throw new Error(
      `${MIGRATION} no longer contains a "${CANDIDATE_CONSTRAINT_ADD}" statement; ` +
        "this test cannot inject its failure",
    );
  }
  return `${body.slice(0, at)}select 1 / 0 as injected_failure_at_the_candidate_step;`;
}

/** Insert one candidate through the public table, returning the database's verdict instead of throwing. */
async function insertCandidate(directory: string, candidateId: string) {
  return withClient(async (client) => {
    await applyMigration(client);
    const before = await candidateRows(client);
    const rejection = await client`
      insert into wiki.review_candidates
        (stack_id, candidate_id, target_directory, title, slug, body, review_mode, generated_at)
      values (${stackId}, ${candidateId}, ${directory}, 'Fresh', ${`fresh-${candidateId}`},
              'fresh body', 'policy', '2026-01-04T00:00:00Z')
    `.then(
      () => undefined,
      (error: unknown) => error as Error & { code?: string },
    );
    return {
      before,
      after: await candidateRows(client),
      code: rejection?.code,
      message: rejection?.message ?? "",
    };
  });
}

/** The queue as this migration found it, and as one more apply left it. */
async function observeDelete() {
  const before = await withClient(async (client) => {
    await seedPreMigrationQueue(client);
    return { rows: await candidateRows(client), constraints: await candidateConstraints(client) };
  });
  const after = await withClient(async (client) => {
    await applyMigration(client);
    return {
      rows: await candidateRows(client),
      everywhere: await queriesCandidatesEverywhere(client),
      constraints: await candidateConstraints(client),
      forced: await candidatesForceRls(client),
    };
  });
  return { before, after };
}

/** The queue and CHECK after the delete, with a failure injected AFTER the delete ran. */
async function observeCandidateStepFailure() {
  const before = await withClient(async (client) => {
    await seedPreMigrationQueue(client);
    return { rows: await candidateRows(client), constraints: await candidateConstraints(client) };
  });
  const failure = await withClient(async (client) => {
    const rejected = await client.unsafe(await migrationFailingAtTheCandidateStep()).then(
      () => undefined,
      (error: unknown) => error as Error & { code?: string },
    );
    return { code: rejected?.code, message: rejected?.message ?? "" };
  });
  // A FRESH session: an aborted transaction leaves the one it ran on unusable, and
  // "the rows survived" is a claim about the database, not about one session's view.
  const after = await withClient(async (client) => ({
    rows: await candidateRows(client),
    constraints: await candidateConstraints(client),
    forced: await candidatesForceRls(client),
  }));
  return { before, failure, after };
}

beforeAll(async () => {
  await suite.create();
}, 120_000);

afterAll(async () => {
  await suite.drop();
}, 60_000);

describe("R9 — the candidate destination closes with the pages category", () => {
  it("deletes exactly the queries candidates and leaves the concepts candidate unchanged", async () => {
    const { before, after } = await observeDelete();

    // The pre-state is ASSERTED, not assumed: a queue that never held a `queries`
    // candidate would make every assertion below pass for the wrong reason.
    expect(before.rows.filter((row) => row.directory === "queries")).toHaveLength(2);
    expect(before.rows.filter((row) => row.directory === "concepts")).toHaveLength(1);
    expect(before.constraints).toHaveLength(1);
    expect(before.constraints[0]).toContain("'queries'");

    expect(after.rows).toEqual(before.rows.filter((row) => row.directory !== "queries"));
    expect(after.everywhere).toBe(0);
    // The concept candidate survives BYTE for byte: every column was compared above.
    expect(after.rows).toHaveLength(1);
    // Isolation ends exactly where the exemption started.
    expect(after.forced).toBe(true);
  });

  it("narrows the candidate CHECK to the surviving category alone", async () => {
    const { after } = await observeDelete();

    expect(after.constraints).toHaveLength(1);
    expect(after.constraints[0]).toContain("'concepts'");
    expect(after.constraints[0]).not.toContain("'queries'");
  });
});

describe("R9 — the closed destination refuses the category and commits nothing on failure", () => {
  it("rejects a new queries candidate with the database's own error surface", async () => {
    const observed = await insertCandidate("queries", "rejected-candidate");

    expect(observed.code).toBe("23514");
    expect(observed.message).toContain(`violates check constraint "${CANDIDATE_CONSTRAINT}"`);
    expect(observed.after).toEqual(observed.before);
    expect(observed.after.map((row) => row.directory)).not.toContain("queries");
  });

  it("still accepts a concepts candidate, so the CHECK refuses the category and not every write", async () => {
    await withClient(seedPreMigrationQueue);
    const observed = await insertCandidate("concepts", "accepted-candidate");

    expect(observed.code).toBeUndefined();
    expect(observed.after).toHaveLength(observed.before.length + 1);
    expect(observed.after.map((row) => row.id)).toContain("accepted-candidate");
  });

  it("keeps the queries candidates and the wide CHECK when a later step fails", async () => {
    const { before, failure, after } = await observeCandidateStepFailure();

    expect(failure.code).toBe("22012");
    expect(failure.message).toContain("division by zero");
    expect(before.rows).toHaveLength(3);

    // The delete ran before the injected failure and the single `commit` at the end of
    // the file undid it: the queue is exactly as it was and the destination is still open.
    expect(after.rows).toEqual(before.rows);
    expect(after.constraints).toEqual(before.constraints);
    expect(after.constraints[0]).toContain("'queries'");
    expect(after.forced).toBe(true);
  });
});
