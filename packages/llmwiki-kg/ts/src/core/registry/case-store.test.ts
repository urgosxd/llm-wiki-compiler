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
 *
 * The transaction helper, the fixture Stack, the fixed pair and the row readers come from
 * `./case-harness.js`, which the acceptance suite uses too: one copy of plumbing two suites walk.
 */
import { expect, it } from "vitest";

import type { Database } from "../../db.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import {
  ALPHA_BETA_KEY,
  CLAIM_ALPHA,
  CLAIM_BETA,
  OPEN_REASON,
  PATH_TO,
  inTransaction as inTransactionOn,
  moveTo,
  newStack,
  openFixedCase,
  storedCases,
  walkTo,
} from "./case-harness.js";
import { listTransitions, openCase, transitionCase } from "./case-store.js";
import type { CaseState, CaseTransition, RegistryRefusal } from "./types.js";

/** This process's database, and the gate for every test below. */
const probe = await suiteDatabase("The contradiction case store needs a Postgres database.");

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
async function inTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
  return await inTransactionOn(probe.url, work);
}

/** The refusal `outcome` carries, or a failure saying no refusal arrived. */
function refusalOf(outcome: { ok: boolean; refusal?: RegistryRefusal }): RegistryRefusal {
  if (outcome.refusal === undefined) throw new Error("expected a refusal, got a success");
  return outcome.refusal;
}

it("stores one case for a pair, identically whichever direction the caller passes it", async () => {
  const observed = await inTransaction(async (tx) => {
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
  const stackId = await inTransaction(async (tx) => newStack(tx));
  const first = await inTransaction(async (tx) => openFixedCase(tx, stackId));
  const repeat = await inTransaction(async (tx) => {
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
  const observed = await inTransaction(async (tx) => {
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
  const observed = await inTransaction(async (tx) => {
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
  const observed = await inTransaction(async (tx) => {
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
    const observed = await inTransaction(async (tx) => {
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
  const observed = await inTransaction(async (tx) => {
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
  const observed = await inTransaction(async (tx) => {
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
