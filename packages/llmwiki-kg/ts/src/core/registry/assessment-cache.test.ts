/**
 * @file packages/llmwiki-kg/ts/src/core/registry/assessment-cache.test.ts
 * @description S6, asserted on a real database: an assessment is cached on the canonical pair key,
 * the model version and the policy version; a changed claim invalidates exactly the assessments that
 * pair it; and every miss names the key component that produced it.
 *
 * ## Why the assessor's CALL COUNT is the assertion and not just the outcome
 *
 * "Cache the assessment so re-compiling costs no JEV call" is a claim about how many times the
 * vendor was asked. A test that only compared the returned classification would pass against an
 * implementation that called the assessor on every compile and returned the same answer — the exact
 * waste S6 exists to stop — so the assessor here is a counter and the counts are pinned: three pairs
 * cost three calls, a warm pass costs none, and after one claim changes exactly one pair costs one.
 *
 * ## Why "affected" is provable at all
 *
 * A cache row records the two claim ids it assessed, so invalidation is membership: tombstone the
 * rows whose `claim_a_id` or `claim_b_id` is one of the changed claims. The three pairs below share
 * no claim, which is what makes the assertion sharp — invalidating `claim-one` must tombstone ONE
 * row, and the other two pairs must still answer from the cache with zero calls behind them.
 *
 * ## Why the rows are also counted
 *
 * Invalidation is a TOMBSTONE, not a delete: the row stays, with `invalidated_at` set, so the audit
 * trail of when a verdict stopped counting survives. A delete would pass every behavioural assertion
 * below except {@link cacheRowCount}, and `./graph-immutability-sources.test.ts` refuses a `delete`
 * in this directory as well — the count is the local half of that proof.
 */
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import type { Database } from "../../db.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import {
  POLICY_VERSION,
  assessPairWithCache,
  cachedAssessmentOf,
  invalidateAssessmentsForClaims,
  recordAssessment,
} from "./assessment-cache.js";
import type { AssessPairOutcome, CachedAssessmentLookup } from "./assessment-cache.js";
import { inTransaction as inTransactionOn, newStack } from "./case-harness.js";
import type { SemanticConflictAssessment } from "../semantic/types.js";

/** This process's database, and the gate for every test below. */
const probe = await suiteDatabase("The semantic assessment cache needs a Postgres database.");

/** The three pairs the S6 case uses. They share no claim, so one change can only touch one of them. */
const PAIRS = [
  ["claim-one", "claim-two"],
  ["claim-three", "claim-four"],
  ["claim-five", "claim-six"],
] as const;

/** The model id every assessment below is recorded against: the `model` a Jev request carries. */
const MODEL_VERSION = "jev-model-2026-01";

/** The policy version every assessment below is recorded against. */
const RECORDED_POLICY = POLICY_VERSION;

/** A different model, one release later: the vendor changed, the question did not. */
const NEXT_MODEL = "jev-model-2026-02";

/** A different policy, after a threshold moved: the same pair must not be trusted. */
const NEXT_POLICY = "semantic-policy-next";

/** One assessor invocation, counted so a cache hit with a call behind it cannot pass. */
interface CountingAssessor {
  /** What `assessPairWithCache` injects where a real JEV client would be. */
  readonly assess: (claimAId: string, claimBId: string) => Promise<SemanticConflictAssessment>;
  /** How many times the assessor has been asked so far. */
  readonly calls: () => number;
}

/** Run `work` in its own transaction on this process's database. */
async function inTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
  return await inTransactionOn(probe.url, work);
}

/**
 * The assessment a scripted assessor answers with.
 *
 * The pair ids follow the caller's order, exactly as `core/semantic/types.ts` says an assessment's
 * two ids do, so the cache is never handed a differently-shaped value than the real one.
 */
function assessmentOf(claimAId: string, claimBId: string): SemanticConflictAssessment {
  return {
    claimAId,
    claimBId,
    classification: "direct_contradiction",
    confidence: 0.92,
    evidenceIds: ["evidence-one", "evidence-two"],
    explanation: "the two claims deny each other in one context",
    recommendation: "human_review",
  };
}

/** An assessor that counts its invocations, which is what "no JEV call" is measured against. */
function countingAssessor(): CountingAssessor {
  let calls = 0;
  return {
    calls: () => calls,
    assess: async (claimAId, claimBId) => {
      calls += 1;
      return assessmentOf(claimAId, claimBId);
    },
  };
}

/** How many cache rows this Stack holds: unchanged when a row was tombstoned, lower when deleted. */
async function cacheRowCount(tx: Database, stackId: string): Promise<number> {
  const rows = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from semantic_assessment_cache where stack_id = ${stackId}
  `);
  return Number(rows[0]?.n ?? -1);
}

/** One pair through the cache, with the fixture versions and the assessor under test. */
async function learn(
  tx: Database,
  stackId: string,
  assessor: CountingAssessor,
  pair: readonly [string, string],
  modelVersion = MODEL_VERSION,
  policyVersion = RECORDED_POLICY,
): Promise<AssessPairOutcome> {
  return await assessPairWithCache(tx, {
    stack: { id: stackId },
    claimAId: pair[0],
    claimBId: pair[1],
    modelVersion,
    policyVersion,
    assess: assessor.assess,
  });
}

/** One lookup of one pair, so a case states the key components it varies and nothing else. */
async function lookup(
  tx: Database,
  stackId: string,
  pair: readonly [string, string],
  modelVersion = MODEL_VERSION,
  policyVersion = RECORDED_POLICY,
): Promise<CachedAssessmentLookup> {
  return await cachedAssessmentOf(tx, {
    stack: { id: stackId },
    claimAId: pair[0],
    claimBId: pair[1],
    modelVersion,
    policyVersion,
  });
}

/** A lookup reduced to one word, so `toEqual` prints `hit` where it expected a miss reason. */
function verdictOf(result: CachedAssessmentLookup): string {
  return result.status === "hit" ? "hit" : result.reason;
}

it("invalidates only the assessments the changed claim takes part in", async () => {
  await inTransaction(async (tx) => {
    const stackId = await newStack(tx);
    const assessor = countingAssessor();
    for (const pair of PAIRS) await learn(tx, stackId, assessor, pair);
    for (const pair of PAIRS) expect((await learn(tx, stackId, assessor, pair)).cached).toBe(true);
    // Three pairs, three calls, and a fully warm second pass adding none.
    expect({ calls: assessor.calls() }).toEqual({ calls: PAIRS.length });

    const tombstoned = await invalidateAssessmentsForClaims(tx, { id: stackId }, ["claim-one"]);
    // One row tombstoned and all three still stored: invalidation is a tombstone, not a delete.
    expect({ tombstoned, rows: await cacheRowCount(tx, stackId) }).toEqual({ tombstoned: 1, rows: 3 });

    const changed = await learn(tx, stackId, assessor, PAIRS[0] as readonly [string, string]);
    expect({ calls: assessor.calls(), cached: changed.cached, miss: changed.miss }).toEqual({
      calls: 4,
      cached: false,
      miss: "invalidated",
    });
    for (const pair of PAIRS.slice(1)) {
      expect({ pair, cached: (await learn(tx, stackId, assessor, pair)).cached }).toEqual({
        pair,
        cached: true,
      });
    }
    // The two untouched pairs answered from the cache: the re-assessment cost ZERO further calls.
    expect({ calls: assessor.calls() }).toEqual({ calls: 4 });
  });
});

it("keys a pair the same way whichever direction it arrives in", async () => {
  await inTransaction(async (tx) => {
    const stackId = await newStack(tx);
    const assessor = countingAssessor();
    const forward = await learn(tx, stackId, assessor, ["claim-three", "claim-four"]);
    const backward = await learn(tx, stackId, assessor, ["claim-four", "claim-three"]);
    expect({
      calls: assessor.calls(),
      cached: backward.cached,
      sameKey: forward.assessment.contradictionKey === backward.assessment.contradictionKey,
      rows: await cacheRowCount(tx, stackId),
    }).toEqual({ calls: 1, cached: true, sameKey: true, rows: 1 });
    // A hit answers about the caller's pair, in the caller's order, exactly as a miss would.
    expect([backward.assessment.claimAId, backward.assessment.claimBId]).toEqual([
      "claim-four",
      "claim-three",
    ]);
  });
});

it("names the key component that produced the miss", async () => {
  await inTransaction(async (tx) => {
    const stackId = await newStack(tx);
    const pair = PAIRS[0] as readonly [string, string];
    const recorded = await recordAssessment(tx, {
      stack: { id: stackId },
      assessment: assessmentOf(...pair),
      modelVersion: MODEL_VERSION,
      policyVersion: RECORDED_POLICY,
    });
    expect({ reason: verdictOf(await lookup(tx, stackId, pair)) }).toEqual({ reason: "hit" });
    expect({ reason: verdictOf(await lookup(tx, stackId, pair, NEXT_MODEL)) }).toEqual({
      reason: "model_version_mismatch",
    });
    expect({ reason: verdictOf(await lookup(tx, stackId, pair, MODEL_VERSION, NEXT_POLICY)) }).toEqual(
      { reason: "policy_version_mismatch" },
    );
    expect({ reason: verdictOf(await lookup(tx, stackId, PAIRS[1])) }).toEqual({ reason: "no_row" });
    // A miss is debuggable: it carries the versions the cache does hold for this pair.
    const missed = await lookup(tx, stackId, pair, NEXT_MODEL);
    const stored = missed.status === "miss" ? missed.storedKeys : [];
    expect(stored).toEqual([
      {
        contradictionKey: recorded.contradictionKey,
        modelVersion: MODEL_VERSION,
        policyVersion: RECORDED_POLICY,
      },
    ]);
  });
});

it("tombstones instead of deleting, and revives the slot when the pair is recomputed", async () => {
  await inTransaction(async (tx) => {
    const stackId = await newStack(tx);
    const pair = PAIRS[0] as readonly [string, string];
    const assessor = countingAssessor();
    await learn(tx, stackId, assessor, pair);
    expect(await invalidateAssessmentsForClaims(tx, { id: stackId }, [pair[0]])).toBe(1);
    expect({ reason: verdictOf(await lookup(tx, stackId, pair)), rows: await cacheRowCount(tx, stackId) })
      .toEqual({ reason: "invalidated", rows: 1 });
    // A row that already stopped counting is not tombstoned twice.
    expect(await invalidateAssessmentsForClaims(tx, { id: stackId }, [pair[0]])).toBe(0);
    await recordAssessment(tx, {
      stack: { id: stackId },
      assessment: assessmentOf(...pair),
      modelVersion: MODEL_VERSION,
      policyVersion: RECORDED_POLICY,
    });
    expect({ reason: verdictOf(await lookup(tx, stackId, pair)), rows: await cacheRowCount(tx, stackId) })
      .toEqual({ reason: "hit", rows: 1 });
  });
});
