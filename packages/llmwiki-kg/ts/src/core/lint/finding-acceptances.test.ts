/**
 * @file packages/llmwiki-kg/ts/src/core/lint/finding-acceptances.test.ts
 * @description S1 and S7: the migration that gives a human "I accept this finding" decision
 * somewhere to live. This file pins the DATABASE and its typed mirror — the store module's own
 * behaviour is pinned by the tasks that write through it.
 *
 * ## What is asserted here, and why each one is a rule rather than a shape
 *
 * - The primary key is `(stack_id, finding_id)`, in that order. S1 says the acceptance is
 *   Stack-scoped "even though the id may exclude `stackId`", so the Stack is part of what makes
 *   an acceptance unique and the pin is the constraint's own column list. A key on
 *   `finding_id` alone would let one Stack's decision silence another's, and no insert-level
 *   test would notice.
 * - A second acceptance of the same finding in the same Stack is REFUSED by the database, and
 *   an `on conflict (stack_id, finding_id) do nothing` insert absorbs it. Those are the same
 *   fact read twice: the first proves the constraint exists, the second proves the conflict
 *   target the store will use resolves to it. A store that inferred its target from a key that
 *   was never there would fail at runtime on every accept; here it fails in one query.
 * - The column list is compared EXACTLY. S4 records that `verified` is not an acceptance store,
 *   so its absence is part of the contract, and an exact list is the only assertion that can
 *   state an absence and a presence at once.
 * - Two findings of one rule are two decisions, and the same finding in two Stacks is two
 *   decisions. S6 calls an acceptance that silences a whole rule a bug; the row count is what
 *   makes "one decision, one finding" checkable before any report filters on it.
 * - Deleting the Stack takes its acceptances with it. An acceptance is a decision about one
 *   Stack's graph; a row that outlived its Stack would be read back against whatever graph
 *   reused the id.
 * - The typed mirror carries the same columns as the database. `schema.ts` is a mirror, and a
 *   mirror nobody compares is a second definition of the table.
 *
 * ## Why the per-run database
 *
 * `createSuiteDatabase` replays `scripts/apply-schemas.sh`'s file list, which is the same list a
 * real install uses, so a table this file finds absent or present is absent or present for an
 * operator too. Every value here is a literal: no row this file writes can be seen by another
 * suite, and no fixture in another suite can make it pass.
 *
 * ## What the store module's own cases add (S1, S2, S3)
 *
 * The rows above prove the TABLE; the cases after them prove the STORE that writes it, through its
 * public functions and read back with SQL. Three rules drive them:
 *
 * - S1: an acceptance is stack-scoped, so the same finding accepted by Stack A is absent from
 *   Stack B's read. The two Stacks share a `finding_id` on purpose — a store that looked one up by
 *   `finding_id` alone would pass every single-Stack case and fail exactly this one.
 * - S2: the lock is transaction-scoped and rides the inserting handle, so nothing is held once the
 *   call resolves and nothing is held when the insert fails. This file states that structurally
 *   (how many advisory locks this DATABASE holds); the cross-database parity pin is T6's, because
 *   a second pool is what that case needs and it is not a claim about this module's behaviour.
 * - S3: `acceptedCount + 1` has to hold literally, so the count a call answers is the Stack's
 *   TOTAL after its insert, read inside the same transaction — not the number of rows this call
 *   happened to write, which is 0 on the idempotent second call and would break the contract by
 *   answering 0 there.
 * - S1 at the DATABASE level: the table carries the same forced `tenant_isolation` policy its
 *   sibling tenant tables do, so the store must establish `app.stack_id` before it writes or
 *   reads. The case for that runs as `llmwiki_app`, because the shared per-run database is reached
 *   as a SUPERUSER with `BYPASSRLS` under which the policy is inert: without the role drop, an
 *   unbound store would pass here and fail only in a deployment that cannot bypass.
 */
import { randomUUID } from "node:crypto";

import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import type { Database } from "../../db.js";
import {
  columnNames,
  drizzleColumnNames,
  freshDatabaseUrl,
  newStack,
} from "../../schema-open-classification-harness.js";
import { kgFindingAcceptances } from "../../schema.js";
import { withClient } from "../../testing/per-run-database.js";
import {
  acceptanceLockKey,
  countAcceptances as storedAcceptanceCount,
  isFindingId,
  loadAcceptedFindingIds,
  MalformedFindingIdError,
  recordAcceptance,
} from "./finding-acceptances.js";
import { deriveFindingId } from "./finding-id.js";
import type { KgFinding } from "./findings.js";

/** The table an acceptance lives in. */
const TABLE = "kg_finding_acceptances";

/** The index the report reads acceptances back through: rule within Stack. */
const RULE_INDEX = "idx_kg_finding_acceptances_rule";

/** A well-formed id: `kgf:` and the sixteen hex characters `deriveFindingId` emits. */
const FINDING_ID = "kgf:0123456789abcdef";

/** A second id of the same rule, so "one decision is one finding" is assertable. */
const OTHER_FINDING_ID = "kgf:fedcba9876543210";

/** The rule both ids above belong to. */
const RULE = "kg.orphan-entity";

/** The exact column list: S4's absence is only assertable as an exact list. */
const EXACT_COLUMNS = ["accepted_at", "finding_id", "rule", "stack_id"];

/** A Stack id the id predicate case needs; the derivation only requires *a* Stack string. */
const STACK_ID = "00000000-0000-4000-8000-000000000000";

/**
 * A finding the derivation can really hash.
 *
 * The predicate case derives its id from THIS rather than comparing a literal: the predicate's job
 * is to agree with the derivation, and a hand-written id would only prove they agree with a
 * constant somebody typed twice.
 */
const REAL_FINDING: KgFinding = {
  rule: RULE,
  severity: "error",
  tier: "deterministic",
  class: "entity",
  subject: "Orphan",
  message: "Orphan names an entity no relationship references.",
  engine: "deterministic",
  assumption: "closed-world",
};

/** Run `work` against this process's per-run database, through the drizzle handle the store takes. */
async function onFreshStore(
  work: (database: Database, client: Sql) => Promise<void>,
): Promise<void> {
  await withClient(freshDatabaseUrl(), (client) => work(createDatabase(client), client));
}

/**
 * The SQLSTATE a refusal carried, wherever the driver and the ORM put it.
 *
 * drizzle wraps a driver error in its own, so the code a test wants is on the cause; reading both
 * keeps this helper honest about that without pinning which layer wrapped what.
 */
function sqlStateOf(error: unknown): string | undefined {
  const own = (error as { code?: string }).code;
  return own ?? (error as { cause?: { code?: string } }).cause?.code;
}

/**
 * How many advisory locks THIS database holds right now, of any key and any scope.
 *
 * Deliberately not filtered by key: a session-level lock left behind would be a different key's
 * problem to nobody, and this file's database belongs to this process alone, so "zero" is the
 * honest reading of "this call released what it took".
 */
async function advisoryLockCount(client: Sql): Promise<number> {
  const rows = await client<{ n: number }[]>`
    select count(*)::int as n
    from pg_locks l
    join pg_database d on d.oid = l.database
    where l.locktype = 'advisory' and d.datname = current_database()`;
  return rows[0]?.n ?? 0;
}

/** Run `work` against this process's fully-migrated per-run database. */
async function onFreshDatabase(work: (client: Sql) => Promise<void>): Promise<void> {
  await withClient(freshDatabaseUrl(), work);
}

/** One acceptance, as the store will insert it: the timestamp is the database's to supply. */
async function accept(client: Sql, stackId: string, findingId: string): Promise<void> {
  await client`
    insert into kg_finding_acceptances (stack_id, finding_id, rule)
    values (${stackId}, ${findingId}, ${RULE})`;
}

/** One acceptance, absorbed if it is already there: the store's idempotent shape. */
async function acceptOnce(client: Sql, stackId: string, findingId: string): Promise<void> {
  await client`
    insert into kg_finding_acceptances (stack_id, finding_id, rule)
    values (${stackId}, ${findingId}, ${RULE})
    on conflict (stack_id, finding_id) do nothing`;
}

/** How many acceptances the Stack holds, for "the refused insert wrote nothing". */
async function acceptedCount(client: Sql, stackId: string): Promise<number> {
  const rows = await client<{ n: number }[]>`
    select count(*)::int as n from kg_finding_acceptances where stack_id = ${stackId}`;
  return rows[0]?.n ?? 0;
}

/** The columns of one index on {@link TABLE}, in the order the index is built over them. */
async function indexColumns(client: Sql, index: string): Promise<string[]> {
  const rows = await client<{ name: string }[]>`
    select a.attname as name
    from pg_index i
    join pg_class t on t.oid = i.indexrelid
    join pg_namespace n on n.oid = t.relnamespace
    join unnest(i.indkey) with ordinality as k(attnum, ord) on true
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
    where n.nspname = 'public' and t.relname = ${index}
    order by k.ord`;
  return rows.map((row) => row.name);
}

/** The columns of {@link TABLE}'s primary key, in the order the key is declared. */
async function primaryKeyColumns(client: Sql): Promise<string[]> {
  const rows = await client<{ name: string }[]>`
    select a.attname as name
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    join unnest(c.conkey) with ordinality as k(attnum, ord) on true
    join pg_attribute a on a.attrelid = t.oid and a.attnum = k.attnum
    where n.nspname = 'public' and t.relname = ${TABLE} and c.contype = 'p'
    order by k.ord`;
  return rows.map((row) => row.name);
}

describe("the acceptance table's shape", () => {
  it("carries the four columns a decision needs and nothing else", async () => {
    await onFreshDatabase(async (client) => {
      expect(await columnNames(client, TABLE)).toEqual(EXACT_COLUMNS);
    });
  });

  it("is keyed by the Stack and the finding id, never by the id alone", async () => {
    await onFreshDatabase(async (client) => {
      expect(await primaryKeyColumns(client)).toEqual(["stack_id", "finding_id"]);
    });
  });

  it("indexes a Stack's acceptances by rule, which is how a report reads them back", async () => {
    await onFreshDatabase(async (client) => {
      expect(await indexColumns(client, RULE_INDEX)).toEqual(["stack_id", "rule"]);
    });
  });

  it("has a typed mirror carrying exactly the columns the database has", async () => {
    await onFreshDatabase(async (client) => {
      expect(drizzleColumnNames(kgFindingAcceptances)).toEqual(await columnNames(client, TABLE));
    });
  });
});

describe("one finding, one decision", () => {
  it("refuses a second acceptance of the same finding in the same Stack", async () => {
    await onFreshDatabase(async (client) => {
      const stackId = await newStack(client, "t2-duplicate");
      await accept(client, stackId, FINDING_ID);
      const refusal = await accept(client, stackId, FINDING_ID).then(
        () => undefined,
        (error: unknown) => (error as { code?: string }).code,
      );
      expect(refusal).toBe("23505");
      expect(await acceptedCount(client, stackId)).toBe(1);
    });
  });

  it("absorbs the duplicate of an on-conflict insert, so accepting twice is one row", async () => {
    await onFreshDatabase(async (client) => {
      const stackId = await newStack(client, "t2-idempotent");
      await acceptOnce(client, stackId, FINDING_ID);
      await acceptOnce(client, stackId, FINDING_ID);
      expect(await acceptedCount(client, stackId)).toBe(1);
    });
  });
});

describe("a decision is scoped to one Stack and one finding", () => {
  it("keeps one Stack's acceptance from silencing the same finding in another", async () => {
    await onFreshDatabase(async (client) => {
      const first = await newStack(client, "t2-stack-one");
      const second = await newStack(client, "t2-stack-two");
      await accept(client, first, FINDING_ID);
      await acceptOnce(client, second, FINDING_ID);
      expect(await acceptedCount(client, first)).toBe(1);
      expect(await acceptedCount(client, second)).toBe(1);
    });
  });

  it("accepts two findings of one rule, because one decision is one finding", async () => {
    await onFreshDatabase(async (client) => {
      const stackId = await newStack(client, "t2-two-findings");
      await acceptOnce(client, stackId, FINDING_ID);
      await acceptOnce(client, stackId, OTHER_FINDING_ID);
      expect(await acceptedCount(client, stackId)).toBe(2);
    });
  });
});

describe("an acceptance does not outlive its Stack", () => {
  it("takes a Stack's acceptances with it when the Stack is deleted", async () => {
    await onFreshDatabase(async (client) => {
      const stackId = await newStack(client, "t2-cascade");
      await accept(client, stackId, FINDING_ID);
      await client`delete from stacks where id = ${stackId}`;
      expect(await acceptedCount(client, stackId)).toBe(0);
    });
  });
});

describe("the store records one decision per finding", () => {
  it("answers one for a first acceptance and one for a repeated one, over one row", async () => {
    await onFreshStore(async (database, client) => {
      const stackId = await newStack(client, "t3-idempotent");
      const input = { stackId, findingId: FINDING_ID, rule: RULE };

      expect(await recordAcceptance(database, input)).toBe(1);
      expect(await recordAcceptance(database, input)).toBe(1);
      expect(await acceptedCount(client, stackId)).toBe(1);
    });
  });

  it("answers the Stack's total after the insert, which is what S3 adds one to", async () => {
    await onFreshStore(async (database, client) => {
      const stackId = await newStack(client, "t3-two-findings");

      const first = await recordAcceptance(database, {
        stackId,
        findingId: FINDING_ID,
        rule: RULE,
      });
      const second = await recordAcceptance(database, {
        stackId,
        findingId: OTHER_FINDING_ID,
        rule: RULE,
      });

      // Two findings of ONE rule are two decisions: an acceptance silences a finding, not a rule.
      expect([first, second]).toEqual([1, 2]);
      expect(await storedAcceptanceCount(database, stackId)).toBe(2);
    });
  });
});

describe("the store reads a decision back only for the Stack that made it", () => {
  it("does not hand one Stack's acceptance to another Stack naming the same finding", async () => {
    await onFreshStore(async (database, client) => {
      const first = await newStack(client, "t3-stack-one");
      const second = await newStack(client, "t3-stack-two");
      await recordAcceptance(database, { stackId: first, findingId: FINDING_ID, rule: RULE });

      expect([...(await loadAcceptedFindingIds(database, first))]).toEqual([FINDING_ID]);
      expect(await loadAcceptedFindingIds(database, second)).toEqual(new Set());
    });
  });

  it("answers an empty set, never an absent one, for a Stack that accepted nothing", async () => {
    await onFreshStore(async (database, client) => {
      const stackId = await newStack(client, "t3-empty");

      const accepted = await loadAcceptedFindingIds(database, stackId);

      expect(accepted).toBeInstanceOf(Set);
      expect(accepted.size).toBe(0);
      expect(await storedAcceptanceCount(database, stackId)).toBe(0);
    });
  });
});

describe("a malformed finding id is refused by the writer, not by the database", () => {
  it("throws the named error for an id the derivation cannot emit, and stores nothing", async () => {
    await onFreshStore(async (database, client) => {
      const stackId = await newStack(client, "t3-malformed");

      const failure = await recordAcceptance(database, {
        stackId,
        findingId: "kgf:not-a-finding-id",
        rule: RULE,
      }).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(MalformedFindingIdError);
      expect((failure as MalformedFindingIdError).name).toBe("MalformedFindingIdError");
      expect(await acceptedCount(client, stackId)).toBe(0);
    });
  });
});

describe("the id predicate knows exactly the format the derivation emits", () => {
  it("accepts a real derived id and refuses a wrong prefix and a truncated id", () => {
    const real = deriveFindingId(STACK_ID, REAL_FINDING, 0);

    expect(isFindingId(real)).toBe(true);
    expect(isFindingId(real.replace("kgf:", "kgx:"))).toBe(false);
    expect(isFindingId(real.slice(0, -1))).toBe(false);
    expect(isFindingId(`${real}0`)).toBe(false);
    expect(isFindingId(real.toUpperCase())).toBe(false);
  });

  it("names the acceptance lock after the Stack, so two writers of one Stack serialize", () => {
    expect(acceptanceLockKey(STACK_ID)).toBe(`kg-finding-accept:${STACK_ID}`);
  });
});

describe("the acceptance lock rides the transaction that inserts", () => {
  it("holds no advisory lock once the acceptance has committed", async () => {
    await onFreshStore(async (database, client) => {
      const stackId = await newStack(client, "t3-lock-released");

      expect(await recordAcceptance(database, { stackId, findingId: FINDING_ID, rule: RULE })).toBe(
        1,
      );
      expect(await acceptedCount(client, stackId)).toBe(1);
      // A transaction-scoped lock ends with its transaction; a session-scoped one would survive it.
      expect(await advisoryLockCount(client)).toBe(0);
    });
  });

  it("holds no advisory lock when the insert fails, so a refusal leaks nothing", async () => {
    await onFreshStore(async (database, client) => {
      const unknownStack = randomUUID();

      const failure = await recordAcceptance(database, {
        stackId: unknownStack,
        findingId: FINDING_ID,
        rule: RULE,
      }).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(sqlStateOf(failure)).toBe("23503");
      expect(await acceptedCount(client, unknownStack)).toBe(0);
      expect(await advisoryLockCount(client)).toBe(0);
    });
  });
});

/**
 * The application role: created by `migration_rls_tenancy.sql`, and neither a superuser nor
 * `BYPASSRLS`, so a policy on this table really runs against it.
 */
const APP_ROLE = "llmwiki_app";

/**
 * Run `work` on a connection whose SESSION role is {@link APP_ROLE}.
 *
 * `set role` is session-scoped where `set_config(..., true)` is transaction-scoped, so it
 * survives into every transaction the store opens on this connection — which is what makes the
 * policy run at all. Without it this file could not tell a tenant-bound store from an unbound
 * one: the shared per-run database is reached as `aks`, a SUPERUSER with `BYPASSRLS`, under
 * which every policy here is inert and an unbound insert would pass for the wrong reason.
 *
 * @param work - What to run as the application role.
 */
async function onAppRole(work: (client: Sql) => Promise<void>): Promise<void> {
  await withClient(freshDatabaseUrl(), async (client) => {
    await client.unsafe(`set role ${APP_ROLE}`);
    await work(client);
  });
}

describe("the store establishes the tenant its policy reads", () => {
  it("writes and reads back one Stack's acceptance as the policy-bound role, seeing no other Stack's", async () => {
    // The Stacks are made by the bypassing connection: a Stack is the tenant, so creating one is
    // a write of the row that IS the tenant rather than a tenanted write.
    const stacks = await withClient(freshDatabaseUrl(), async (client) => ({
      own: await newStack(client, "t11-own-tenant"),
      other: await newStack(client, "t11-other-tenant"),
    }));

    await onAppRole(async (client) => {
      const database = createDatabase(client);
      const input = { stackId: stacks.own, findingId: FINDING_ID, rule: RULE };

      // The write: `force row level security` binds the owner too, so an insert that did not bind
      // `app.stack_id` is refused with 42501 rather than silently stored elsewhere.
      expect(await recordAcceptance(database, input)).toBe(1);
      // And both readers: an unbound read matches no row, which would answer 0 acceptances and
      // report every accepted finding again.
      expect([...(await loadAcceptedFindingIds(database, stacks.own))]).toEqual([FINDING_ID]);
      expect(await storedAcceptanceCount(database, stacks.own)).toBe(1);
      // The policy still refuses the other Stack: binding one tenant is not a licence for all.
      expect([...(await loadAcceptedFindingIds(database, stacks.other))]).toEqual([]);
      expect(await storedAcceptanceCount(database, stacks.other)).toBe(0);
    });

    // Read back from outside the policy-bound session, so the row is shown to exist rather than
    // the test merely not having thrown: one decision, in the Stack that made it and no other.
    const stored = await withClient(freshDatabaseUrl(), async (client) => ({
      own: await acceptedCount(client, stacks.own),
      other: await acceptedCount(client, stacks.other),
    }));
    expect(stored).toEqual({ own: 1, other: 0 });
  });
});
