/**
 * @file packages/llmwiki-kg/ts/src/core/registry/case-store.test.ts
 * @description What the case store does to real rows in a real database (S2, S3).
 *
 * ## Why this file needs a database and the schema suites do not
 *
 * The store's whole value is what it PERSISTS: an idempotent open is only idempotent if a second
 * caller finds the first row, and a refused transition is only refused if the row did not move. A
 * fake in-memory table would assert the fake. So every test drives the public write path — `openCase`
 * and `transitionCase` — and then reads the stored rows back, because the pins that matter are on
 * the ROW: `claim_a_id`/`claim_b_id` in canonical order, the `state` column, and the append-only
 * transition history with its reasons.
 *
 * ## Why nothing is cleaned up
 *
 * Each test PROCESS gets its own database (`suiteDatabase`), and that database is dropped when the
 * process ends. Rows are therefore not deleted, which is also the honest shape for a registry whose
 * spec says a case is never deleted: `contradiction_case_transitions` references its case with
 * `on delete restrict`, so a Stack carrying history cannot be dropped either. Every test that needs
 * a Stack creates a fresh one, so no assertion can see another test's rows.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import type { Database } from "../../db.js";
import { bindCreatingStackDomain } from "../stack_resolver.js";
import { withClient } from "../../testing/per-run-database.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import { listTransitions, openCase, transitionCase } from "./case-store.js";
import type {
  CaseState,
  CaseTransition,
  ContradictionCase,
  RegistryRefusal,
} from "./types.js";

/** This process's database, and the gate for every test below. */
const probe = await suiteDatabase("The contradiction case store needs a Postgres database.");

/** One claim of the fixed pair; the other is {@link CLAIM_BETA}. */
const CLAIM_ALPHA = "claim-alpha";

/** The second claim of the fixed pair. */
const CLAIM_BETA = "claim-beta";

/** The key the fixed pair must mint, computed from the spec formula outside this module. */
const ALPHA_BETA_KEY = "cck:becf592cf82db91e";

/** The reason the opening transition of almost every case below records. */
const OPEN_REASON = "ingest assessed the pair as a direct contradiction";

/**
 * What a case row stores, as the database has it.
 *
 * An alias, not an interface, for the reason `case-store.ts` states: drizzle's `execute` constrains
 * its row type to `Record<string, unknown>`, which only object-type aliases satisfy implicitly.
 */
type StoredCaseRow = {
  readonly contradiction_key: string;
  readonly claim_a_id: string;
  readonly claim_b_id: string;
  readonly state: string;
}

/** How a case reaches each state from `detected`, as the matrix allows it. */
const PATH_TO: Readonly<Record<CaseState, readonly CaseState[]>> = {
  detected: [],
  under_review: ["under_review"],
  resolved: ["resolved"],
  unresolved: ["unresolved"],
  false_positive: ["false_positive"],
  reopened: ["resolved", "reopened"],
};

/** Every allowed transition, so the store is measured beside the same table the matrix is. */
const ALLOWED_EDGES: readonly (readonly [CaseState, CaseState])[] = [
  ["detected", "under_review"],
  ["detected", "resolved"],
  ["detected", "unresolved"],
  ["detected", "false_positive"],
  ["under_review", "resolved"],
  ["under_review", "unresolved"],
  ["under_review", "false_positive"],
  ["resolved", "reopened"],
  ["unresolved", "reopened"],
  ["false_positive", "reopened"],
  ["reopened", "under_review"],
];

/**
 * Run `work` in its own transaction on this process's database.
 *
 * The store takes a transaction, not a pool: `set_config(..., true)` is transaction-local, so a
 * tenant bound on one pooled connection is gone before the next statement lands on another.
 */
async function inTransaction<T>(work: (db: Database, tx: Database) => Promise<T>): Promise<T> {
  return await withClient(probe.url, async (client) => {
    const db = createDatabase(client);
    return await db.transaction(async (tx) => work(db, tx));
  });
}

/**
 * A fresh Stack, created inside the caller's transaction with its domain bound.
 *
 * The insert must run on the SAME transaction the store will use: a client is a one-connection pool
 * here, so opening a nested transaction would wait on a connection the outer one is holding. Binding
 * the domain is what `db/migration_rls_tenancy.sql` needs for a row that IS the tenant — the Stack is
 * what the insert is about to produce, so there is no `stack_id` to bind yet.
 */
async function newStack(tx: Database): Promise<string> {
  const stackId = randomUUID();
  const domain = `reg-${stackId.replace(/-/gu, "").slice(0, 16)}`;
  await bindCreatingStackDomain(tx, domain);
  await tx.execute(
    sql`insert into stacks (id, name, domain) values (${stackId}, ${domain}, ${domain})`,
  );
  return stackId;
}

/** The case rows this Stack holds, as the database stores them. */
async function storedCases(tx: Database, stackId: string): Promise<StoredCaseRow[]> {
  return await tx.execute<StoredCaseRow>(sql`
    select contradiction_key, claim_a_id, claim_b_id, state
    from contradiction_cases where stack_id = ${stackId} order by contradiction_key
  `);
}

/** Open the fixed pair in `stackId`, so a test starts from a live case. */
async function openFixedCase(tx: Database, stackId: string): Promise<ContradictionCase> {
  const outcome = await openCase(
    tx,
    { id: stackId },
    {
      claimAId: CLAIM_ALPHA,
      claimBId: CLAIM_BETA,
      classification: "direct_contradiction",
      confidence: 0.92,
      reason: OPEN_REASON,
    },
  );
  if (!outcome.ok) throw new Error(`openCase refused: ${outcome.refusal.message}`);
  return outcome.case;
}

/** Move a case to `to`, or fail with the refusal that was not expected. */
async function moveTo(
  tx: Database,
  stackId: string,
  caseId: string,
  to: CaseState,
  reason: string,
): Promise<ContradictionCase> {
  const outcome = await transitionCase(tx, { id: stackId }, { caseId, to, reason });
  if (!outcome.ok) throw new Error(`transitionCase refused: ${outcome.refusal.message}`);
  return outcome.case;
}

/** Walk a freshly opened case to `target` along the only path the matrix allows. */
async function walkTo(
  tx: Database,
  stackId: string,
  caseId: string,
  target: CaseState,
): Promise<void> {
  const path = PATH_TO[target];
  for (let index = 0; index < path.length; index += 1) {
    const to = path[index] as CaseState;
    await moveTo(tx, stackId, caseId, to, `step ${index} towards ${target}`);
  }
}

/** The refusal `outcome` carries, or a failure saying no refusal arrived. */
function refusalOf(outcome: { ok: boolean; refusal?: RegistryRefusal }): RegistryRefusal {
  if (outcome.refusal === undefined) throw new Error("expected a refusal, got a success");
  return outcome.refusal;
}

it("stores one case for a pair, identically whichever direction the caller passes it", async () => {
  const observed = await inTransaction(async (db, tx) => {
    const stackId = await newStack(tx);
    const forward = await openCase(tx, { id: stackId }, {
      claimAId: CLAIM_ALPHA,
      claimBId: CLAIM_BETA,
      classification: "direct_contradiction",
      confidence: 0.92,
      reason: OPEN_REASON,
    });
    const backward = await openCase(tx, { id: stackId }, {
      claimAId: CLAIM_BETA,
      claimBId: CLAIM_ALPHA,
      classification: "direct_contradiction",
      confidence: 0.92,
      reason: OPEN_REASON,
    });
    return { forward, backward, rows: await storedCases(tx, stackId) };
  });

  if (!observed.forward.ok || !observed.backward.ok) throw new Error("openCase refused");
  expect(observed.forward.case.id).toBe(observed.backward.case.id);
  expect(observed.forward.case.contradictionKey).toBe(ALPHA_BETA_KEY);
  expect(observed.backward.case.contradictionKey).toBe(ALPHA_BETA_KEY);
  expect(observed.rows).toEqual([
    {
      contradiction_key: ALPHA_BETA_KEY,
      claim_a_id: CLAIM_ALPHA,
      claim_b_id: CLAIM_BETA,
      state: "detected",
    },
  ]);
});

it("opens one case and one opening transition for one pair, and none for the repeat", async () => {
  const stackId = await inTransaction(async (_db, tx) => newStack(tx));
  const first = await inTransaction(async (_db, tx) => openFixedCase(tx, stackId));
  const repeat = await inTransaction(async (_db, tx) => {
    const outcome = await openCase(tx, { id: stackId }, {
      claimAId: CLAIM_ALPHA,
      claimBId: CLAIM_BETA,
      classification: "direct_contradiction",
      confidence: 0.92,
      reason: "a second ingest saw the same pair",
    });
    return { outcome, transitions: await listTransitions(tx, { id: stackId }, first.id) };
  });

  if (!repeat.outcome.ok) throw new Error("the repeat open was refused");
  expect(repeat.outcome.case.id).toBe(first.id);
  expect(repeat.outcome.opened).toBe(false);
  expect(repeat.transitions.length).toBe(1);
  expect(repeat.transitions[0]?.fromState).toBeNull();
  expect(repeat.transitions[0]?.toState).toBe("detected");
  expect(repeat.transitions[0]?.reason).toBe(OPEN_REASON);
});

it("gives the same pair a different case in a different Stack", async () => {
  const observed = await inTransaction(async (db, tx) => {
    const firstStack = await newStack(tx);
    const secondStack = await newStack(tx);
    return {
      first: await openFixedCase(tx, firstStack),
      second: await openFixedCase(tx, secondStack),
    };
  });

  expect(observed.first.id).not.toBe(observed.second.id);
  expect(observed.first.contradictionKey).toBe(observed.second.contradictionKey);
  expect(observed.first.stackId).not.toBe(observed.second.stackId);
});

it("records every state change with its reason, in the order it happened", async () => {
  const observed = await inTransaction(async (db, tx) => {
    const stackId = await newStack(tx);
    const opened = await openFixedCase(tx, stackId);
    const steps: readonly (readonly [CaseState, string])[] = [
      ["under_review", "a human picked it up"],
      ["resolved", "the newer claim wins on the evidence"],
      ["reopened", "a third source arrived"],
      ["under_review", "re-examined with the new evidence"],
    ];
    for (const step of steps) await moveTo(tx, stackId, opened.id, step[0], step[1]);
    const transitions: readonly CaseTransition[] = await listTransitions(
      tx,
      { id: stackId },
      opened.id,
    );
    return { opened, transitions };
  });

  expect(observed.transitions.map((row) => [row.fromState, row.toState, row.reason])).toEqual([
    [null, "detected", OPEN_REASON],
    ["detected", "under_review", "a human picked it up"],
    ["under_review", "resolved", "the newer claim wins on the evidence"],
    ["resolved", "reopened", "a third source arrived"],
    ["reopened", "under_review", "re-examined with the new evidence"],
  ]);
  const recorded = observed.transitions.map((row) => row.recordedAt);
  expect([...recorded].sort()).toEqual(recorded);
  expect(new Set(recorded).size).toBe(recorded.length);
});

it("sets the case's updated_at to the instant it records the transition at", async () => {
  const observed = await inTransaction(async (db, tx) => {
    const stackId = await newStack(tx);
    const opened = await openFixedCase(tx, stackId);
    const moved = await moveTo(tx, stackId, opened.id, "under_review", "picked up");
    const transitions = await listTransitions(tx, { id: stackId }, opened.id);
    return { opened, moved, transitions };
  });

  expect(observed.moved.updatedAt).toBe(observed.transitions[1]?.recordedAt);
  expect(observed.transitions[1]?.recordedAt).not.toBe(observed.opened.updatedAt);
  expect(observed.transitions[1]?.recordedAt).not.toBe(observed.transitions[0]?.recordedAt);
});

it("moves a case along every transition the spec allows", async () => {
  for (const [from, to] of ALLOWED_EDGES) {
    const observed = await inTransaction(async (db, tx) => {
      const stackId = await newStack(tx);
      const opened = await openFixedCase(tx, stackId);
      await walkTo(tx, stackId, opened.id, from);
      const before = await listTransitions(tx, { id: stackId }, opened.id);
      const moved = await moveTo(tx, stackId, opened.id, to, `${from} to ${to}`);
      return { before, moved };
    });
    expect(observed.moved.state).toBe(to);
    expect(observed.before[observed.before.length - 1]?.toState).toBe(from);
    expect(observed.before.length).toBe(PATH_TO[from].length + 1);
  }
});

it("refuses an illegal transition and leaves the state and the history untouched", async () => {
  const observed = await inTransaction(async (db, tx) => {
    const stackId = await newStack(tx);
    const opened = await openFixedCase(tx, stackId);
    await walkTo(tx, stackId, opened.id, "resolved");
    const before = await listTransitions(tx, { id: stackId }, opened.id);
    const outcome = await transitionCase(tx, { id: stackId }, {
      caseId: opened.id,
      to: "under_review",
      reason: "back to review without going through reopened",
    });
    const after = await listTransitions(tx, { id: stackId }, opened.id);
    return { before, after, outcome, rows: await storedCases(tx, stackId) };
  });

  expect(observed.outcome.ok).toBe(false);
  expect(refusalOf(observed.outcome)).toMatchObject({
    code: "illegal_transition",
    from: "resolved",
    to: "under_review",
  });
  expect(refusalOf(observed.outcome).message).toContain("resolved");
  expect(refusalOf(observed.outcome).message).toContain("under_review");
  expect(observed.after.length).toBe(observed.before.length);
  expect(observed.rows.map((row) => row.state)).toEqual(["resolved"]);
});

it("refuses a blank reason and writes nothing, on opening and on moving", async () => {
  const observed = await inTransaction(async (db, tx) => {
    const stackId = await newStack(tx);
    const refusedOpen = await openCase(tx, { id: stackId }, {
      claimAId: CLAIM_ALPHA,
      claimBId: CLAIM_BETA,
      classification: "direct_contradiction",
      confidence: 0.92,
      reason: "  \n\t ",
    });
    const afterOpen = await storedCases(tx, stackId);
    const opened = await openFixedCase(tx, stackId);
    const before = await listTransitions(tx, { id: stackId }, opened.id);
    const refusedMove = await transitionCase(tx, { id: stackId }, {
      caseId: opened.id,
      to: "under_review",
      reason: "   ",
    });
    const after = await listTransitions(tx, { id: stackId }, opened.id);
    return { refusedOpen, afterOpen, refusedMove, before, after, rows: await storedCases(tx, stackId) };
  });

  expect(observed.refusedOpen.ok).toBe(false);
  expect(refusalOf(observed.refusedOpen)).toMatchObject({ code: "blank_reason" });
  expect(observed.afterOpen).toEqual([]);
  expect(observed.refusedMove.ok).toBe(false);
  expect(refusalOf(observed.refusedMove)).toMatchObject({ code: "blank_reason" });
  expect(observed.after.length).toBe(observed.before.length);
  expect(observed.rows.map((row) => row.state)).toEqual(["detected"]);
});
