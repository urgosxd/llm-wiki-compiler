/**
 * @file packages/llmwiki-kg/ts/src/core/registry/case-harness.ts
 * @description The plumbing every registry suite was repeating: one transaction helper, one fixture
 * Stack, one fixed claim pair, and the row readers a test uses to look at what the database stores.
 *
 * ## Why this is a module and not a block in each suite
 *
 * The case suite and the acceptance suite walk the SAME lifecycle over the SAME fixed pair: open a
 * case, move it to a state, then assert on the stored row. Copying the transaction helper, the Stack
 * fixture and the fixed pair into the second suite is the fourth copy of a fact this package has
 * already been burned by (`../testing/suite-database.ts` records that measurement), and
 * `fallow --gate new-only` reports a copy as new duplication while the tests still pass — the gate
 * doing its job. So the plumbing lives here once and both suites import it.
 *
 * ## Why the transaction helper takes the URL
 *
 * `set_config(..., true)` is transaction-local, so every registry function takes a transaction and
 * not a pool. A suite therefore needs a real client, a real transaction, and a real commit, per
 * call — which is what {@link inTransaction} builds. It takes the probe's URL rather than closing
 * over one suite's, because the two suites hold their own probes.
 *
 * ## Why nothing here deletes anything
 *
 * Each test PROCESS owns its own database and that database is dropped when the process ends, which
 * is also the honest shape for a registry whose spec says a case is never deleted. Every test that
 * needs a Stack creates a fresh one, so no assertion can see another test's rows, and no cleanup
 * path has to exist inside the registry.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";

import { createDatabase } from "../../db.js";
import type { Database } from "../../db.js";
import { withClient } from "../../testing/per-run-database.js";
import { bindCreatingStackDomain } from "../stack_resolver.js";
import { openCase, transitionCase } from "./case-store.js";
import type { CaseState, ContradictionCase } from "./types.js";

/** One claim of the fixed pair; the other is {@link CLAIM_BETA}. */
export const CLAIM_ALPHA = "claim-alpha";

/** The second claim of the fixed pair. */
export const CLAIM_BETA = "claim-beta";

/** The key the fixed pair must mint, computed from the spec formula outside these modules. */
export const ALPHA_BETA_KEY = "cck:becf592cf82db91e";

/** The reason the opening transition of almost every case in these suites records. */
export const OPEN_REASON = "ingest assessed the pair as a direct contradiction";

/**
 * What a case row stores, as the database has it.
 *
 * An ALIAS, not an interface: drizzle's `execute` constrains its row type to
 * `Record<string, unknown>`, and only aliases of object types get TypeScript's implicit index
 * signature. An interface here is the same shape and does not type-check.
 */
export type StoredCaseRow = {
  readonly contradiction_key: string;
  readonly claim_a_id: string;
  readonly claim_b_id: string;
  readonly state: string;
};

/** What an acceptance row stores, as the database has it. */
export type StoredAcceptanceRow = {
  readonly case_id: string;
  readonly evidence_ids: readonly string[];
  readonly evidence_fingerprint: string;
};

/**
 * How a case reaches each state from `detected`, as the lifecycle matrix allows it.
 */
export const PATH_TO: Readonly<Record<CaseState, readonly CaseState[]>> = {
  detected: [],
  under_review: ["under_review"],
  resolved: ["resolved"],
  unresolved: ["unresolved"],
  false_positive: ["false_positive"],
  reopened: ["resolved", "reopened"],
};

/**
 * Every transition S3 allows, and the only ones, as the spec states them.
 *
 * A FIXTURE, not the store's matrix: `lifecycle.test.ts` drives the full cross product of states
 * against this table, and `case-store.test.ts` measures the store's acceptance beside the same
 * table. Reading it from the module under test would make both suites assert the implementation
 * against itself, which is why the table lives here, in the plumbing both suites already share,
 * instead of being written out twice.
 *
 * `detected` is reached by opening a case, never by a transition, so no edge targets it.
 */
export const ALLOWED_EDGES: readonly (readonly [CaseState, CaseState])[] = [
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
 * Run `work` in its own transaction on the suite database.
 *
 * @param url - The suite database's connection string.
 * @param work - The unit of work, given the transaction's handle.
 * @returns Whatever `work` returned, after the commit.
 */
export async function inTransaction<T>(
  url: string,
  work: (tx: Database) => Promise<T>,
): Promise<T> {
  return await withClient(url, async (client) => {
    const db = createDatabase(client);
    return await db.transaction(async (tx) => work(tx));
  });
}

/**
 * A fresh Stack, created inside the caller's transaction with its domain bound.
 *
 * The insert must run on the SAME transaction the suite will use: a client is a one-connection pool
 * here, so a nested transaction would wait on a connection the outer one is holding. Binding the
 * domain is what the tenancy migration needs for a row that IS the tenant — the Stack is what the
 * insert is about to produce, so there is no `stack_id` to bind yet.
 *
 * @param tx - The transaction the fixture Stack is created in.
 * @returns The new Stack's id.
 */
export async function newStack(tx: Database): Promise<string> {
  const stackId = randomUUID();
  const domain = `reg-${stackId.replace(/-/gu, "").slice(0, 16)}`;
  await bindCreatingStackDomain(tx, domain);
  await tx.execute(
    sql`insert into stacks (id, name, domain) values (${stackId}, ${domain}, ${domain})`,
  );
  return stackId;
}

/**
 * The case rows this Stack holds, as the database stores them.
 *
 * @param tx - The transaction the rows are read in.
 * @param stackId - The Stack whose cases are wanted.
 * @returns One row per case, ordered by key so the assertion is stable.
 */
export async function storedCases(tx: Database, stackId: string): Promise<StoredCaseRow[]> {
  return await tx.execute<StoredCaseRow>(sql`
    select contradiction_key, claim_a_id, claim_b_id, state
    from contradiction_cases where stack_id = ${stackId} order by contradiction_key
  `);
}

/**
 * The acceptance rows this Stack holds, as the database stores them.
 *
 * @param tx - The transaction the rows are read in.
 * @param stackId - The Stack whose acceptances are wanted.
 * @returns Every stored acceptance, ordered by the case it belongs to.
 */
export async function storedAcceptances(
  tx: Database,
  stackId: string,
): Promise<StoredAcceptanceRow[]> {
  return await tx.execute<StoredAcceptanceRow>(sql`
    select case_id, evidence_ids, evidence_fingerprint
    from contradiction_acceptances where stack_id = ${stackId} order by case_id
  `);
}

/**
 * Open the fixed pair in `stackId`, so a test starts from a live case.
 *
 * @param tx - The transaction the case is opened in.
 * @param stackId - The Stack the disagreement belongs to.
 * @returns The stored case.
 */
export async function openFixedCase(
  tx: Database,
  stackId: string,
): Promise<ContradictionCase> {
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

/**
 * Move a case to `to`, or fail with the refusal that was not expected.
 *
 * @param tx - The transaction the move runs in.
 * @param stackId - The Stack the case belongs to.
 * @param caseId - The case to move.
 * @param to - The state wanted.
 * @param reason - Why the case is moving.
 * @returns The case after the move.
 */
export async function moveTo(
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

/**
 * Walk a freshly opened case to `target` along the only path the matrix allows.
 *
 * @param tx - The transaction the walk runs in.
 * @param stackId - The Stack the case belongs to.
 * @param caseId - The case to walk.
 * @param target - The state to reach.
 */
export async function walkTo(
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
