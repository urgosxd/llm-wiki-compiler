/**
 * @file packages/llmwiki-kg/ts/src/core/registry/acceptance-store.test.ts
 * @description What an acceptance records and when it stops covering its case (S4), asserted on the
 * rows a real database stores.
 *
 * ## Why every pin here is on a ROW and not on a return value
 *
 * The rule S4 states is about what the registry REMEMBERS: an acceptance records the evidence set it
 * covered, and that set is what decides later whether the decision still holds. A return value that
 * agreed with itself would prove nothing about the row a later compilation reads, so each test
 * writes through the public path and then reads `contradiction_acceptances` and
 * `contradiction_cases` back — the fingerprint, the canonical identity list, the case's state and
 * the append-only history.
 *
 * ## Why the fingerprint is asserted against the published derivation
 *
 * `evidenceFingerprintOfIdentities` is the ONE derivation in the tree (`@repo/foundation`), the same
 * one the wiki resolution store compares against. The test computes the expected value with that
 * function rather than with a literal, because the pin that matters is "the registry stores the
 * shared derivation's answer", not "the registry stores a constant this file also holds". A second
 * hash in the registry would satisfy a literal here and fail this.
 *
 * ## Why the unchanged case asserts the transition COUNT
 *
 * "Re-presenting the same evidence appends nothing" is an assertion about absence, and absence of an
 * appended row is only visible as a count that did not move. Without it, a store that appended a
 * record on every live re-presentation would report `live` and pass every other assertion here while
 * turning the history into noise.
 */
import { evidenceFingerprintOfIdentities } from "@repo/foundation";
import { expect, it } from "vitest";

import type { Database } from "../../db.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import { acceptanceStateOf, acceptCase, refreshCase } from "./acceptance-store.js";
import {
  inTransaction as inTransactionOn,
  newStack,
  openFixedCase,
  storedAcceptances,
  storedCases,
} from "./case-harness.js";
import { listTransitions } from "./case-store.js";
import type { AcceptanceVerdict, CaseTransition } from "./types.js";

/** This process's database, and the gate for every test below. */
const probe = await suiteDatabase(
  "The contradiction acceptance store needs a Postgres database.",
);

/** One evidence identity behind the fixed pair. */
const EVIDENCE_ONE = "evidence-one";

/** The second evidence identity behind the fixed pair. */
const EVIDENCE_TWO = "evidence-two";

/** An identity that arrives AFTER an acceptance was taken. */
const EVIDENCE_THREE = "evidence-three";

/** The reason every acceptance below records. */
const ACCEPT_REASON = "the human ruled on the disagreement over exactly this evidence";

/** Run `work` in its own transaction on this process's database. */
async function inTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
  return await inTransactionOn(probe.url, work);
}

/** The verdict for one case and one evidence list, so a test does not repeat the call shape. */
async function verdictOf(
  tx: Database,
  stackId: string,
  caseId: string,
  evidenceIds: readonly string[],
): Promise<AcceptanceVerdict> {
  return await acceptanceStateOf(tx, { id: stackId }, caseId, evidenceIds);
}

/** Accept a case in this transaction, failing loudly when the store refuses. */
async function accept(
  tx: Database,
  stackId: string,
  caseId: string,
  evidenceIds: readonly string[],
): Promise<void> {
  const outcome = await acceptCase(tx, { id: stackId }, {
    caseId,
    evidenceIds,
    reason: ACCEPT_REASON,
  });
  if (!outcome.ok) throw new Error(`acceptCase refused: ${outcome.refusal.message}`);
}

/**
 * Open the fixed pair in a fresh Stack, accept it over `evidenceIds`, and hand the caller the
 * transaction, the Stack and the case id to read whatever it needs.
 *
 * Four tests below start exactly this way — bind a tenant, open the case, decide it — and the five
 * lines of that prologue are the clone fallow's dupes gate reports when they are written out four
 * times. The assertion each test makes is untouched: only the setup moved.
 *
 * @param evidenceIds - The evidence the acceptance covers.
 * @param observe - What the test reads once the case is decided.
 * @returns Whatever `observe` returned, after the commit.
 */
async function acceptInFreshStack<T>(
  evidenceIds: readonly string[],
  observe: (tx: Database, stackId: string, caseId: string) => Promise<T>,
): Promise<T> {
  return await inTransaction(async (tx) => {
    const stackId = await newStack(tx);
    const opened = await openFixedCase(tx, stackId);
    await accept(tx, stackId, opened.id, evidenceIds);
    return await observe(tx, stackId, opened.id);
  });
}

/** Every stored record whose destination is `to`, so a test can count what one call appended. */
function recordsInto(transitions: readonly CaseTransition[], to: string): CaseTransition[] {
  return transitions.filter((row) => row.toState === to);
}

it("stores the canonical evidence set and the shared fingerprint an acceptance covered", async () => {
  const observed = await acceptInFreshStack(
    [EVIDENCE_TWO, EVIDENCE_ONE],
    async (tx, stackId, caseId) => ({
      caseId,
      rows: await storedAcceptances(tx, stackId),
      cases: await storedCases(tx, stackId),
    }),
  );

  const row = observed.rows[0];
  expect(observed.rows.length).toBe(1);
  expect(row?.case_id).toBe(observed.caseId);
  expect(row?.evidence_ids).toEqual([EVIDENCE_ONE, EVIDENCE_TWO]);
  expect(row?.evidence_fingerprint).toBe(
    evidenceFingerprintOfIdentities([EVIDENCE_ONE, EVIDENCE_TWO]),
  );
  expect(row?.evidence_fingerprint.startsWith("ev1:")).toBe(true);
  expect(observed.cases.map((stored) => stored.state)).toEqual(["resolved"]);
});

it("reads the same evidence live in another order with a duplicate, appending nothing", async () => {
  const observed = await acceptInFreshStack(
    [EVIDENCE_ONE, EVIDENCE_TWO],
    async (tx, stackId, caseId) => {
      const before = await listTransitions(tx, { id: stackId }, caseId);
      const verdict = await verdictOf(tx, stackId, caseId, [
        EVIDENCE_TWO,
        EVIDENCE_ONE,
        EVIDENCE_ONE,
      ]);
      return {
        verdict,
        before,
        after: await listTransitions(tx, { id: stackId }, caseId),
        rows: await storedAcceptances(tx, stackId),
      };
    },
  );

  expect(observed.verdict.status).toBe("live");
  expect(observed.verdict.mustReport).toBe(false);
  expect(observed.after.length).toBe(observed.before.length);
  expect(observed.rows[0]?.evidence_ids).toEqual([EVIDENCE_ONE, EVIDENCE_TWO]);
});

it("reads stale once one identity is added, and refreshes the case to reopened exactly once", async () => {
  const grown = [EVIDENCE_ONE, EVIDENCE_TWO, EVIDENCE_THREE];
  const observed = await acceptInFreshStack(
    [EVIDENCE_ONE, EVIDENCE_TWO],
    async (tx, stackId, caseId) => {
      const staleVerdict = await verdictOf(tx, stackId, caseId, grown);
      const before = await listTransitions(tx, { id: stackId }, caseId);
      const refreshed = await refreshCase(tx, { id: stackId }, caseId, grown);
      return {
        staleVerdict,
        before,
        refreshed,
        after: await listTransitions(tx, { id: stackId }, caseId),
        cases: await storedCases(tx, stackId),
        rereadVerdict: await verdictOf(tx, stackId, caseId, grown),
      };
    },
  );

  expect(observed.staleVerdict.status).toBe("stale");
  expect(observed.staleVerdict.mustReport).toBe(true);
  if (!observed.refreshed.ok) throw new Error("refreshCase refused");
  expect(observed.refreshed.refreshed).toBe(true);
  expect(observed.refreshed.case.state).toBe("reopened");
  expect(observed.refreshed.verdict.mustReport).toBe(true);
  const appended = observed.refreshed.transition;
  expect(appended?.fromState).toBe("resolved");
  expect(appended?.toState).toBe("reopened");
  expect(appended?.reason).toContain("1 identity added");
  expect(appended?.reason).toContain(EVIDENCE_THREE);
  expect(recordsInto(observed.after, "reopened").length).toBe(1);
  expect(observed.after.length).toBe(observed.before.length + 1);
  expect(observed.cases.map((stored) => stored.state)).toEqual(["reopened"]);
  expect(observed.rereadVerdict.status).toBe("stale");
});

it("reports no acceptance at all for a case nobody accepted, which is not stale", async () => {
  const observed = await inTransaction(async (tx) => {
    const stackId = await newStack(tx);
    const opened = await openFixedCase(tx, stackId);
    return {
      verdict: await verdictOf(tx, stackId, opened.id, [EVIDENCE_ONE, EVIDENCE_TWO]),
      rows: await storedAcceptances(tx, stackId),
    };
  });

  expect(observed.verdict.status).toBe("absent");
  expect(observed.verdict.status).not.toBe("stale");
  expect(observed.verdict.mustReport).toBe(true);
  expect(observed.rows).toEqual([]);
});

it("replaces the single acceptance row on a second accept, and the case is resolved again", async () => {
  const observed = await acceptInFreshStack([EVIDENCE_ONE], async (tx, stackId, caseId) => {
    await refreshCase(tx, { id: stackId }, caseId, [EVIDENCE_ONE, EVIDENCE_TWO]);
    await accept(tx, stackId, caseId, [EVIDENCE_ONE, EVIDENCE_TWO]);
    return {
      rows: await storedAcceptances(tx, stackId),
      cases: await storedCases(tx, stackId),
      verdict: await verdictOf(tx, stackId, caseId, [EVIDENCE_TWO, EVIDENCE_ONE]),
      transitions: await listTransitions(tx, { id: stackId }, caseId),
    };
  });

  expect(observed.rows.length).toBe(1);
  expect(observed.rows[0]?.evidence_ids).toEqual([EVIDENCE_ONE, EVIDENCE_TWO]);
  expect(observed.rows[0]?.evidence_fingerprint).toBe(
    evidenceFingerprintOfIdentities([EVIDENCE_ONE, EVIDENCE_TWO]),
  );
  expect(observed.cases.map((stored) => stored.state)).toEqual(["resolved"]);
  expect(observed.verdict.status).toBe("live");
  expect(observed.verdict.mustReport).toBe(false);
  const last = observed.transitions[observed.transitions.length - 1];
  expect(last?.toState).toBe("resolved");
  expect(last?.reason).toBe(ACCEPT_REASON);
});
