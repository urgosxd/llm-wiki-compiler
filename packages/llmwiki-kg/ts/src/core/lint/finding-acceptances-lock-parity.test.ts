/**
 * @file packages/llmwiki-kg/ts/src/core/lint/finding-acceptances-lock-parity.test.ts
 * @description S2: the acceptance lock has to land in the database that does the work.
 *
 * ## The defect this pins
 *
 * A `pg_advisory_lock` taken in a different database than the work is NOT a weaker lock, it is
 * NO lock at all: nothing else contends for that session and that namespace, so the exclusion
 * does not exist and the defect surfaces as a race instead of an error. This repository already
 * paid for that once in `test/lock-advisory-database-parity.test.ts` (`lock.ts` resolved
 * `AKS_DATABASE_URL` alone while the work it guarded resolved `DATABASE_URL` first); this file
 * asks the same question of the acceptance store, whose lock rides whatever `Database` handle the
 * caller hands it.
 *
 * ## Why the assertion reads `pg_locks` and never a resolver
 *
 * Both halves of that old defect returned a perfectly good connection string, so asking either
 * one what it resolved would have passed on the broken code. The only question with an answer is
 * where the lock LANDED, which `pg_locks` reports per database. `pg_locks` is cluster-wide, so
 * every probe below filters on `database = (select oid from pg_database where datname =
 * current_database())`: an unfiltered count would report the sibling database's lock, and the
 * zero on the sibling — the whole point — would be unassertable.
 *
 * ## The two halves of S2, and which one is observed rather than argued
 *
 * - OBSERVED: an advisory lock is visible only in the database where it was taken. Case one
 *   holds the Stack's own `acceptanceLockKey` from a transaction on this database and reads one
 *   lock here, zero in the sibling database, and zero on both once the holder ends.
 * - OBSERVED, for the STORE's own lock: nothing outside can watch the middle of a transaction
 *   without polling, and polling is exactly the timing assertion this pin must not be. So an
 *   AFTER INSERT trigger on `kg_finding_acceptances` reads `pg_locks` INSIDE the inserting
 *   transaction and records how many of that Stack's acceptance locks were held in the database
 *   the row was being written to. That is S2's parity observed once per row, with no sleep and no
 *   window: a store that took its lock anywhere else records ZERO and this file fails.
 * - BY CONSTRUCTION: the lock is `pg_advisory_xact_lock` on the caller's own handle
 *   (`finding-acceptances.ts`), which no probe can undo; case two's release half adds that
 *   nothing survives the commit on either database, and `finding-acceptances.test.ts` pins the
 *   failed-insert half. Serialization itself is NOT asserted here: a blocking lock can only be
 *   shown to exclude with a wait, so what is pinned is the lock's DATABASE, not its timing.
 *
 * ## Why two real databases
 *
 * `createSuiteDatabase` replays the same file list a real install uses, so the sibling database
 * is a genuine second database rather than a second schema, and a shared one would make the zero
 * unassertable.
 *
 * ## Why the instrument's key comes from the production module
 *
 * `acceptanceLockKey("")` is the prefix and `acceptanceLockKey(stackId)` the whole key, so the
 * probe's SQL is fed the store's own spelling. A test that re-typed `kg-finding-accept:` would
 * agree with itself and with nothing the store does.
 */
import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import {
  TEST_SERVER_URL,
  freshDatabaseUrl,
  newStack,
} from "../../schema-open-classification-harness.js";
import { createSuiteDatabase, withClient } from "../../testing/per-run-database.js";
import type { SuiteDatabase } from "../../testing/per-run-database.js";
import {
  acceptanceLockKey,
  loadAcceptedFindingIds,
  recordAcceptance,
} from "./finding-acceptances.js";

/** The database the work here uses: this process's own, fully migrated one. */
const WORK_DATABASE = freshDatabaseUrl();

/** Fail-fast bound for this file's probe connections; a hang would read as a product defect. */
const CONNECT_TIMEOUT_SECONDS = 10;

/** A well-formed id in the shape `deriveFindingId` emits; the store refuses anything else. */
const FINDING_ID = "kgf:0123456789abcdef";

/** The rule the accepted finding belongs to. */
const RULE = "kg.orphan-entity";

/** Where the trigger records what it saw, so an insert cannot be asserted from inside itself. */
const PROBE_TABLE = "acceptance_lock_probe";

/**
 * Granted advisory locks in THIS database, of any key and any scope.
 *
 * Filtered to this database because `pg_locks` is cluster-wide and both databases here live on
 * one server. Unfiltered by key on purpose: the sibling database belongs to this file alone, so
 * "zero" is the honest reading of "this database holds nothing".
 */
const ADVISORY_IN_THIS_DATABASE = `
  select count(*)::int as held
    from pg_locks l
   where l.locktype = 'advisory'
     and l.granted
     and l.database = (select oid from pg_database where datname = current_database())
`;

/** The Stack's acceptance lock, taken for as long as the caller's transaction lives. */
const ACQUIRE_ACCEPTANCE_LOCK = "select pg_advisory_xact_lock(hashtext($1))";

/** The sibling database, created once for the whole file and dropped at the end. */
let sibling: SuiteDatabase;

/** A single-connection client that keeps the schema replay's notices out of this file's output. */
function openClient(url: string): postgres.Sql {
  return postgres(url, {
    max: 1,
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    onnotice: () => undefined,
  });
}

/**
 * How many advisory locks the database behind `url` reports for itself right now.
 *
 * From a connection of its own, so the answer is what a DIFFERENT session can see: a count
 * taken through the session that holds the lock would prove nothing about visibility.
 *
 * @param url - Connection string of the database to ask about.
 * @returns The number of granted advisory locks recorded in that database.
 */
async function advisoryLocksIn(url: string): Promise<number> {
  const probe = openClient(url);
  try {
    const rows = (await probe.unsafe(ADVISORY_IN_THIS_DATABASE)) as Array<{ held: number }>;
    return rows[0]?.held ?? -1;
  } finally {
    await probe.end({ timeout: 0 }).catch(() => undefined);
  }
}

/** A quote-safe SQL string literal, so a lock key can never break the instrument's DDL. */
function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * The instrument: a trigger that records, for every acceptance row, how many of that Stack's
 * acceptance locks were held IN THE DATABASE THE ROW WAS WRITTEN TO.
 *
 * `current_database()` is read inside the inserting transaction, so the number it counts is
 * exactly S2's question — is the lock in the database doing the work? — answered where the work
 * happens instead of afterwards, when a transaction-scoped lock is gone either way.
 *
 * @param prefix - `acceptanceLockKey`'s prefix, taken from the production function.
 * @returns The DDL to install on the working database.
 */
function lockProbeDdl(prefix: string): string {
  return `
create table if not exists ${PROBE_TABLE} (
    probe_id serial primary key,
    held_in_insert_database int not null
);
create or replace function record_acceptance_lock_probe() returns trigger
language plpgsql as $probe$
begin
  insert into ${PROBE_TABLE} (held_in_insert_database)
  select count(*)::int
    from pg_locks l
   where l.locktype = 'advisory'
     and l.granted
     and l.database = (select oid from pg_database where datname = current_database())
     and l.objid::int4 = hashtext(${sqlLiteral(prefix)} || NEW.stack_id::text)::int;
  return null;
end
$probe$;
drop trigger if exists record_acceptance_lock_probe on kg_finding_acceptances;
create trigger record_acceptance_lock_probe
  after insert on kg_finding_acceptances
  for each row execute function record_acceptance_lock_probe();
`;
}

/** What the instrument recorded, one entry per acceptance row inserted in this database. */
async function lockProbesIn(url: string): Promise<number[]> {
  return withClient(url, async (client) => {
    const rows = await client<{ held: number }[]>`
      select held_in_insert_database as held from acceptance_lock_probe order by probe_id`;
    return rows.map((row) => row.held);
  });
}

/** How many acceptance rows `stackId` holds in the database behind `url`. */
async function acceptanceRowsIn(url: string, stackId: string): Promise<number> {
  return withClient(url, async (client) => {
    const rows = await client<{ n: number }[]>`
      select count(*)::int as n from kg_finding_acceptances where stack_id = ${stackId}`;
    return rows[0]?.n ?? -1;
  });
}

/** The finding ids the store's own reader hands back for `stackId` in the database behind `url`. */
async function acceptedIdsIn(url: string, stackId: string): Promise<string[]> {
  return withClient(url, async (client) => [
    ...(await loadAcceptedFindingIds(createDatabase(client), stackId)),
  ]);
}

/** A transaction holding one Stack's acceptance lock, plus the signal that it is really held. */
interface AcceptanceLockHold {
  /** Resolves once the lock has been GRANTED, so no probe below can race the acquire. */
  readonly held: Promise<void>;
  /** End the transaction, releasing the lock; idempotent and awaitable once. */
  release(): Promise<void>;
}

/**
 * Take `stackId`'s acceptance lock from a transaction on `url` and keep the transaction open.
 *
 * The lock is transaction-scoped, so it lives exactly as long as the transaction does — which is
 * what makes it observable at all. Nothing here sleeps: {@link AcceptanceLockHold.held} resolves
 * from inside the transaction, after the acquire statement returned, so a caller that awaits it
 * knows the lock is already in `pg_locks`.
 *
 * @param url - Connection string of the database the holder locks in.
 * @param stackId - Stack whose acceptance lock is taken.
 * @returns The hold, once granted.
 */
async function holdAcceptanceLock(url: string, stackId: string): Promise<AcceptanceLockHold> {
  const client = openClient(url);
  let granted: () => void = () => undefined;
  let finish: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    granted = resolve;
  });
  const untilReleased = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const running = client.begin(async (tx) => {
    await tx.unsafe(ACQUIRE_ACCEPTANCE_LOCK, [acceptanceLockKey(stackId)]);
    granted();
    await untilReleased;
  });
  running.catch(() => undefined);
  return {
    held,
    release: async () => {
      finish();
      await running.catch(() => undefined);
      await client.end({ timeout: 0 }).catch(() => undefined);
    },
  };
}

beforeAll(async () => {
  sibling = await createSuiteDatabase(TEST_SERVER_URL, "finding-acceptances-lock-parity");
  await withClient(WORK_DATABASE, (client) => client.unsafe(lockProbeDdl(acceptanceLockKey(""))));
}, 120_000);

afterAll(async () => {
  await sibling.drop();
});

describe("an acceptance lock exists in one database only", () => {
  it("holds the Stack's lock here, leaves the sibling database at zero, and clears both", async () => {
    const stackId = randomUUID();
    const hold = await holdAcceptanceLock(WORK_DATABASE, stackId);
    try {
      await hold.held;
      expect(await advisoryLocksIn(WORK_DATABASE)).toBe(1);
      expect(await advisoryLocksIn(sibling.url)).toBe(0);
    } finally {
      await hold.release();
    }

    expect([await advisoryLocksIn(WORK_DATABASE), await advisoryLocksIn(sibling.url)]).toEqual([
      0, 0,
    ]);
  }, 60_000);
});

describe("the acceptance store's own lock rides the database its row lands in", () => {
  it("locks and writes the same database, writes no row in the sibling, and leaves no lock", async () => {
    const stackId = await withClient(WORK_DATABASE, (client) => newStack(client, "t6-lock-parity"));

    const accepted = await withClient(WORK_DATABASE, (client) =>
      recordAcceptance(createDatabase(client), { stackId, findingId: FINDING_ID, rule: RULE }),
    );

    expect(accepted).toBe(1);
    // S2, observed from inside the inserting transaction: one acceptance lock, in THIS database.
    expect(await lockProbesIn(WORK_DATABASE)).toEqual([1]);
    expect([await acceptanceRowsIn(WORK_DATABASE, stackId), await acceptanceRowsIn(sibling.url, stackId)])
      .toEqual([1, 0]);
    expect([await acceptedIdsIn(WORK_DATABASE, stackId), await acceptedIdsIn(sibling.url, stackId)])
      .toEqual([[FINDING_ID], []]);
    // The release pin: a transaction-scoped lock ends with its transaction, on both databases.
    expect([await advisoryLocksIn(WORK_DATABASE), await advisoryLocksIn(sibling.url)]).toEqual([
      0, 0,
    ]);
  }, 60_000);
});
