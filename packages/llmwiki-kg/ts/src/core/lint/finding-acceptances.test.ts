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
 */
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import {
  columnNames,
  drizzleColumnNames,
  freshDatabaseUrl,
  newStack,
} from "../../schema-open-classification-harness.js";
import { kgFindingAcceptances } from "../../schema.js";
import { withClient } from "../../testing/per-run-database.js";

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
