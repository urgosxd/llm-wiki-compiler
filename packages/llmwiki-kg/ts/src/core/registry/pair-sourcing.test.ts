/**
 * @file packages/llmwiki-kg/ts/src/core/registry/pair-sourcing.test.ts
 * @description S7, behaviourally: the registry assesses the pairs the CALLER hands over, and creates
 * one case per pair handed over — never one per pair among the claims.
 *
 * ## Why the assessor's CALL COUNT is the assertion
 *
 * "Retrieval is iteration 3 and out of scope; do not compare all pairs" is a claim about how many
 * questions the registry asks. Five claims and three caller-supplied pairs must cost three assessor
 * calls and three cases, while an implementation that compared everything would cost C(5,2) = 10 of
 * each — and it would return the SAME verdicts for the three pairs that were supplied, so an
 * assertion on the outcomes alone cannot tell the two designs apart. The count can.
 *
 * ## Why the supplied pairs overlap
 *
 * They share a claim (`claim-two`) and leave two claims unpaired, so "every pair the caller
 * mentioned" and "every pair among the claims" differ in more than one direction. A registry that
 * paired the claims it had seen would answer about pairs nobody handed over, and the extra calls and
 * rows below are what makes that visible.
 *
 * ## What is NOT asserted here
 *
 * Which pairs SHOULD be assessed. That is retrieval's question and it belongs to iteration 3; this
 * file asserts only that whatever the caller supplies is exactly what the registry does.
 */
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import type { Database } from "../../db.js";
import type { SemanticConflictAssessment } from "../semantic/types.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import { OPEN_REASON, inTransaction as inTransactionOn, newStack, storedCases } from "./case-harness.js";
import {
  POLICY_VERSION,
  assessPairWithCache,
  contradictionKeyForPair,
  openCase,
} from "./index.js";
import type { AssessPairOutcome } from "./index.js";

/** This process's database, and the gate for every test below. */
const probe = await suiteDatabase("Caller-supplied pair sourcing needs a Postgres database.");

/** The claims a real ingest could hold. The registry stores them as identities and nothing else. */
const FIVE_CLAIMS = ["claim-one", "claim-two", "claim-three", "claim-four", "claim-five"] as const;

/** The three pairs the caller supplies among those five, in ascending order. */
const SUPPLIED_PAIRS: readonly (readonly [string, string])[] = [
  ["claim-one", "claim-two"],
  ["claim-two", "claim-three"],
  ["claim-four", "claim-five"],
];

/** The model every assessment below is recorded against. */
const MODEL_VERSION = "jev-model-2026-01";

/** One assessor noticeable by the caller: it counts its invocations, and remembers the pairs. */
interface RecordingAssessor {
  /** What `assessPairWithCache` injects where a real JEV client would be. */
  readonly assess: (claimAId: string, claimBId: string) => Promise<SemanticConflictAssessment>;
  /** How many times the assessor has been asked so far. */
  readonly calls: () => number;
  /** Which pairs it was asked about, in the order it was asked. */
  readonly asked: () => readonly (readonly [string, string])[];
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

/** An assessor that counts its invocations, which is what "three calls" is measured against. */
function recordingAssessor(): RecordingAssessor {
  const asked: (readonly [string, string])[] = [];
  let calls = 0;
  return {
    asked: () => asked,
    calls: () => calls,
    assess: async (claimAId, claimBId) => {
      calls += 1;
      asked.push([claimAId, claimBId]);
      return assessmentOf(claimAId, claimBId);
    },
  };
}

/**
 * Every pair the claims form, computed by the TEST so the expected C(5,2) is not a number this file
 * remembered. Nothing in the registry builds this list, and nothing in the registry may.
 */
function everyPairAmong(claims: readonly string[]): readonly (readonly [string, string])[] {
  const pairs: (readonly [string, string])[] = [];
  for (let left = 0; left < claims.length; left += 1) {
    for (let right = left + 1; right < claims.length; right += 1) {
      pairs.push([claims[left] as string, claims[right] as string]);
    }
  }
  return pairs;
}

/** One caller-supplied pair through the cache, with the assessor under test. */
async function learn(
  tx: Database,
  stackId: string,
  assessor: RecordingAssessor,
  pair: readonly [string, string],
): Promise<AssessPairOutcome> {
  return await assessPairWithCache(tx, {
    stack: { id: stackId },
    claimAId: pair[0],
    claimBId: pair[1],
    modelVersion: MODEL_VERSION,
    policyVersion: POLICY_VERSION,
    assess: assessor.assess,
  });
}

/**
 * One pair through the cache and then into a case, which is what a caller does with a pair it
 * retrieved and the registry only accepts.
 *
 * @returns `true` when this call is what opened the case.
 */
async function assessAndOpen(
  tx: Database,
  stackId: string,
  assessor: RecordingAssessor,
  pair: readonly [string, string],
): Promise<boolean> {
  await learn(tx, stackId, assessor, pair);
  const opened = await openCase(tx, { id: stackId }, {
    claimAId: pair[0],
    claimBId: pair[1],
    classification: "direct_contradiction",
    confidence: 0.92,
    reason: OPEN_REASON,
  });
  if (!opened.ok) throw new Error(`openCase refused: ${opened.refusal.message}`);
  return opened.opened;
}

/** The `cck:` keys this Stack's cache holds, ascending: the pairs it was actually asked about. */
async function cachedKeys(tx: Database, stackId: string): Promise<readonly string[]> {
  const rows = await tx.execute<{ contradiction_key: string }>(sql`
    select contradiction_key from semantic_assessment_cache
    where stack_id = ${stackId} order by contradiction_key
  `);
  return rows.map((row) => row.contradiction_key);
}

/** The keys the supplied pairs must mint, ascending, computed from the public derivation. */
const SUPPLIED_KEYS = SUPPLIED_PAIRS.map((pair) => contradictionKeyForPair(pair[0], pair[1])).sort();

it("assesses the three caller-supplied pairs among five claims, not the ten they form", async () => {
  await inTransaction(async (tx) => {
    const stackId = await newStack(tx);
    const assessor = recordingAssessor();
    const opened: boolean[] = [];
    for (const pair of SUPPLIED_PAIRS) opened.push(await assessAndOpen(tx, stackId, assessor, pair));
    // A warm second pass over the same three pairs: the cache answers every one of them.
    for (const pair of SUPPLIED_PAIRS) {
      expect({ pair, cached: (await learn(tx, stackId, assessor, pair)).cached }).toEqual({
        pair,
        cached: true,
      });
    }
    const cases = (await storedCases(tx, stackId)).map((row) => row.contradiction_key);

    expect({
      calls: assessor.calls(),
      assessments: await cachedKeys(tx, stackId),
      opened,
      cases,
    }).toEqual({
      calls: SUPPLIED_PAIRS.length,
      assessments: SUPPLIED_KEYS,
      opened: [true, true, true],
      cases: SUPPLIED_KEYS,
    });
  });
});

it("asks the assessor about exactly the pairs the caller handed over", async () => {
  await inTransaction(async (tx) => {
    const stackId = await newStack(tx);
    const assessor = recordingAssessor();
    for (const pair of SUPPLIED_PAIRS) await assessAndOpen(tx, stackId, assessor, pair);
    // The seven pairs nobody supplied are the ones an all-pairs registry would have added.
    const unsupplied = everyPairAmong(FIVE_CLAIMS).filter(
      (pair) => !SUPPLIED_KEYS.includes(contradictionKeyForPair(pair[0], pair[1])),
    );

    expect({ asked: assessor.asked(), unsupplied: unsupplied.length }).toEqual({
      asked: SUPPLIED_PAIRS,
      unsupplied: 7,
    });
  });
});
