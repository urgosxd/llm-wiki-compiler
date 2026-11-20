/**
 * @file The db-suite scaffolding both `migration_wiki_concepts_only.sql` suites share.
 *
 * ## What is shared here, and why it has to be ONE copy
 *
 * `test/dimensions/wiki-concepts-only-migration.test.ts` owns the `wiki.pages` half of the
 * migration and `test/dimensions/wiki-concepts-only-candidates-migration.test.ts` owns the
 * `wiki.review_candidates` half. Both apply the SAME file -- one transaction, two tables --
 * to a database of their own, so both need the same five things before a case can run: a
 * per-run database, a Stack bound to it, a client that closes itself, the migration's own
 * text, and the tenant GUC bound the way the application binds it. `fallow` reported three
 * clone groups between the two files (28, 20 and 13 lines) while each carried its own copy.
 *
 * The fixtures layer is where the repository already puts this kind of sharing:
 * `probe-stack-suite.ts` states the rule and `category-rows.ts` was extracted for it.
 * Duplication in tests is duplication of intent -- a change to the tenant-GUC handshake or
 * to how a runner applies a file would have had to be made twice, and the second copy is
 * exactly where it gets forgotten.
 *
 * ## What this module deliberately does NOT own
 *
 * Any pre-state. Each suite builds the rows its own table needs and ASSERTS they are there
 * before it migrates, because a delete that removed nothing is only distinguishable from
 * one that works if the row really existed. The plumbing is shared; the claim never is.
 *
 * ## Why the database is created through `create()` instead of at import time
 *
 * A test module is imported by the runner before any hook runs, and provisioning a Postgres
 * container at import time would spend it on a file the runner may still skip. `create()` is
 * the `beforeAll` body and `drop()` the `afterAll` body, so a suite names its own lifecycle
 * and this module only makes it one step per half.
 */
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import type { Sql } from "postgres";

import type { SuiteDatabase } from "./per-run-database.js";
import { createSuiteDatabase } from "./per-run-database.js";

/** Repository root, from this module, so the caller's cwd cannot matter. */
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The migration both suites apply: one file, one transaction, two tables. */
export const MIGRATION = "packages/wiki/src/dimensions/wiki/migration_wiki_concepts_only.sql";

/**
 * The two directory values a pre-migration database accepted.
 *
 * One constant for both tables: `migration_wiki_candidates.sql` declares the candidate
 * destination as the same pair the pages CHECK carries, so a re-opened pre-state that used
 * a different pair would be describing a database no operator ever had.
 */
export const OLD_DIRECTORIES = "('concepts', 'queries')";

/** Read a repository-relative file, so a suite never resolves a path of its own. */
export async function readRepoFile(relativePath: string): Promise<string> {
  return readFile(path.join(REPO_ROOT, relativePath), "utf-8");
}

/** The names one suite gives the database and the Stack it provisions. */
export interface ConceptsOnlySuiteOptions {
  /** The per-run database's name; the fixtures make it unique per run. */
  database: string;
  /** The Stack's name. Its domain is this name plus a slice of the Stack id. */
  stack: string;
}

/** One suite's database, its Stack, and the steps that need both. */
export interface ConceptsOnlySuite {
  /** The Stack every row the suite seeds belongs to. */
  readonly stackId: string;
  /** Run `work` against a fresh client, always closing it. */
  withClient<T>(work: (client: Sql) => Promise<T>): Promise<T>;
  /** Create the database and its Stack. This is the suite's `beforeAll` body. */
  create(): Promise<void>;
  /** Drop the database. This is the suite's `afterAll` body. */
  drop(): Promise<void>;
  /** Apply the migration exactly as a runner would: the whole file, one statement list. */
  applyMigration(client: Sql): Promise<void>;
  /** Bind the tenant GUC the fixtures use, so rows are scoped as the app scopes them. */
  bindStack(client: Sql): Promise<void>;
  /** The migration file's own text, for the cases that inject a failure into it. */
  migrationText(): Promise<string>;
}

/** Where the provisioned database lives, so the client steps can be built before it exists. */
interface SuiteState {
  current: SuiteDatabase | undefined;
}

/** The provisioned database, or a failure that names the missing lifecycle step. */
function requiredDatabase(state: SuiteState): SuiteDatabase {
  if (!state.current) {
    throw new Error("conceptsOnlySuite: create() has not run, so there is no database yet");
  }
  return state.current;
}

/** The client steps: a self-closing client, the tenant GUC, and the file a runner applies. */
function clientSteps(state: SuiteState, stackId: string) {
  async function withClient<T>(work: (client: Sql) => Promise<T>): Promise<T> {
    const client = postgres(requiredDatabase(state).url, { max: 1, onnotice: () => undefined });
    try {
      return await work(client);
    } finally {
      await client.end({ timeout: 10 });
    }
  }

  async function bindStack(client: Sql): Promise<void> {
    await client`select set_config('app.stack_id', ${stackId}, false)`;
  }

  async function migrationText(): Promise<string> {
    return readRepoFile(MIGRATION);
  }

  async function applyMigration(client: Sql): Promise<void> {
    await client.unsafe(await migrationText());
  }

  return { withClient, bindStack, migrationText, applyMigration };
}

/**
 * Provision one concepts-only migration suite.
 *
 * The returned helpers are the whole contract: a suite that asks for a client, applies the
 * file, binds its Stack or tears itself down never touches `postgres` or `SuiteDatabase`
 * directly, which is what keeps the two halves' scaffolding identical instead of merely
 * similar.
 */
export function conceptsOnlySuite(options: ConceptsOnlySuiteOptions): ConceptsOnlySuite {
  const stackId = randomUUID();
  const state: SuiteState = { current: undefined };
  const { withClient, bindStack, migrationText, applyMigration } = clientSteps(state, stackId);

  async function create(): Promise<void> {
    state.current = await createSuiteDatabase(options.database);
    await withClient(async (client) => {
      await bindStack(client);
      await client`insert into public.stacks (id, name, domain)
        values (${stackId}, ${options.stack}, ${`${options.stack}-${stackId.slice(0, 8)}`})`;
    });
  }

  async function drop(): Promise<void> {
    const suite = requiredDatabase(state);
    state.current = undefined;
    await suite.drop();
  }

  return { stackId, withClient, create, drop, applyMigration, bindStack, migrationText };
}
