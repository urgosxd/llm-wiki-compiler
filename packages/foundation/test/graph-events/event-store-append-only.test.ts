/**
 * @file packages/foundation/test/graph-events/event-store-append-only.test.ts
 * @description The append-only log, as the DATABASE enforces it: two independent barriers, each
 * proven on its own, against a real server.
 *
 * ## Why two barriers and not one assertion
 *
 * `migration_graph_events.sql` refuses an UPDATE and a DELETE at two layers, and a suite that only
 * proved one of them would leave the other unverified while reading as if the log were protected:
 *
 * 1. **PRIVILEGE.** The migration REVOKES `update` and `delete` from `llmwiki_app`, because the
 *    tenancy migration's `grant select, insert, update, delete on all tables` (and its `alter
 *    default privileges`) already handed them over and no later `grant` can subtract them. A session
 *    without the privilege gets SQLSTATE `42501` from the parser, before any policy is consulted.
 * 2. **POLICY.** Row-level security is enabled and FORCED and there is no UPDATE policy and no
 *    DELETE policy, so a session that DOES hold the privilege still matches no row. That barrier is
 *    proven with a probe role this suite grants the privilege back to on purpose: if the policy were
 *    also missing, the statement would succeed instead of affecting `0` rows, and this file would
 *    fail. Neither barrier can be inferred from the other, which is why both are here.
 *
 * The role the migration names is the real one: `llmwiki_app` is created by the tenancy migration in
 * the harness's own schema run, so this suite measures the shipped SQL rather than a copy of it.
 */
import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createEventStore, type EventStore } from "@repo/foundation/graph-events";
import {
  APP_ROLE,
  countEvents,
  graphEvent,
  inRoleTransaction,
  inTransaction,
  startEventStoreHarness,
  sqlStateOf,
  type EventStoreHarness,
} from "./event-store-harness.js";

/** A role this suite grants the two write privileges back to, to test the policy barrier alone. */
const PRIVILEGED_PROBE = "graph_events_privileged_probe";

/** The SQLSTATE Postgres raises for a missing table privilege. */
const INSUFFICIENT_PRIVILEGE = "42501";

/** The harness this suite owns, and the store built over it. */
let harness: EventStoreHarness;
let store: EventStore;

beforeAll(async () => {
  harness = await startEventStoreHarness();
  store = createEventStore(harness.db);
  await inTransaction(harness, (tx) => store.append(tx, [graphEvent("append-only-subject", 1)]));
  await harness.db.execute(sql.raw(`create role ${PRIVILEGED_PROBE} nologin`));
  await harness.db.execute(sql.raw(`grant usage on schema public to ${PRIVILEGED_PROBE}`));
  await harness.db.execute(
    sql.raw(
      `grant select, insert, update, delete on public.graph_events to ${PRIVILEGED_PROBE}`,
    ),
  );
}, 120_000);

afterAll(async () => {
  await harness.stop();
}, 60_000);

/** Every message in a thrown value's cause chain, joined: drizzle wraps the driver's own sentence. */
function messagesOf(error: unknown): string {
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && typeof current === "object"; depth += 1) {
    const candidate = current as { message?: unknown; cause?: unknown };
    if (typeof candidate.message === "string") messages.push(candidate.message);
    current = candidate.cause;
  }
  return messages.join(" | ");
}

/** Run one statement and hand back either its rows or what it threw, without narrowing to `any`. */
async function attempt(
  run: () => Promise<unknown>,
): Promise<{ value?: unknown; error?: unknown }> {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
}

/**
 * Run one write as the role that holds the privilege, and report how many rows it touched.
 *
 * The count is the whole assertion for the policy barrier: a session that matched no policy reaches
 * no row and affects `0`, while a session that matched one would affect `1` and this file would say
 * so. An error is not swallowed -- it propagates, because a refusal here would be the privilege
 * barrier answering a question about the policy one.
 *
 * @param statement - The write to attempt.
 * @returns The number of rows it affected.
 */
async function rowsAffectedBy(statement: SQL): Promise<number | undefined> {
  const result = (await inRoleTransaction(harness, PRIVILEGED_PROBE, (tx) =>
    tx.execute(statement),
  )) as unknown as { count?: number };
  return result.count;
}

/**
 * Attempt one write as the application role and hand back the refusal Postgres raised.
 *
 * @param statement - The write to attempt.
 * @returns Whatever the write threw.
 */
async function privilegeRefusalFor(statement: SQL): Promise<unknown> {
  const { error } = await attempt(() =>
    inRoleTransaction(harness, APP_ROLE, (tx) => tx.execute(statement)),
  );
  return error;
}

/**
 * Assert the refusal is the privilege layer's own answer, not a policy's empty result.
 *
 * Both halves matter: the SQLSTATE says Postgres refused before any row was considered, and the
 * sentence names the table, so a failure here tells the reader which barrier answered.
 *
 * @param error - The refusal.
 */
function expectPrivilegeDenial(error: unknown): void {
  expect(sqlStateOf(error)).toBe(INSUFFICIENT_PRIVILEGE);
  expect(messagesOf(error)).toContain("permission denied for table graph_events");
}

describe("the shipped policies and grants", () => {
  it("grants the application role SELECT and INSERT on the log and nothing else", async () => {
    const rows = await harness.db.execute<{ privilege_type: string }>(sql`
      select privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and table_name = 'graph_events' and grantee = ${APP_ROLE}
      order by privilege_type`);

    expect(rows.map((row) => row.privilege_type)).toEqual(["INSERT", "SELECT"]);
  });

  it("declares a SELECT and an INSERT policy on the log, and no UPDATE or DELETE policy", async () => {
    const rows = await harness.db.execute<{ cmd: string }>(sql`
      select cmd from pg_policies
      where schemaname = 'public' and tablename = 'graph_events'
      order by cmd`);

    expect(rows.map((row) => row.cmd)).toEqual(["INSERT", "SELECT"]);
  });
});

describe("the application role", () => {
  it("appends and reads its own Stack's log", async () => {
    const stored = await inRoleTransaction(harness, APP_ROLE, (tx) =>
      store.append(tx, [graphEvent("append-only-app", 1)]),
    );

    expect(stored).toHaveLength(1);
    const rows = await inRoleTransaction(harness, APP_ROLE, () =>
      store.readStream(harness.stackId, "node", "append-only-app"),
    );
    expect(rows.map((row) => row.streamKey)).toEqual(["append-only-app"]);
  });

  it("is refused a DELETE by the missing privilege, and the row survives", async () => {
    const before = await countEvents(harness);
    const error = await privilegeRefusalFor(sql`delete from public.graph_events`);

    expectPrivilegeDenial(error);
    expect(await countEvents(harness)).toBe(before);
  });

  it("is refused an UPDATE by the missing privilege, and the event is unchanged", async () => {
    const error = await privilegeRefusalFor(sql`update public.graph_events set event_type = 'tampered'`);

    expectPrivilegeDenial(error);
    expect(await store.readStream(harness.stackId, "node", "append-only-subject")).toMatchObject([
      { eventType: "node.declared" },
    ]);
  });
});

describe("a role granted the privilege back", () => {
  it("updates no row, because no UPDATE policy exists", async () => {
    const updated = await rowsAffectedBy(sql`update public.graph_events set event_type = 'tampered'`);

    expect(updated).toBe(0);
    expect(await store.readStream(harness.stackId, "node", "append-only-subject")).toMatchObject([
      { eventType: "node.declared" },
    ]);
  });

  it("deletes no row, because no DELETE policy exists", async () => {
    const before = await countEvents(harness);
    const deleted = await rowsAffectedBy(sql`delete from public.graph_events`);

    expect(deleted).toBe(0);
    expect(await countEvents(harness)).toBe(before);
  });
});
