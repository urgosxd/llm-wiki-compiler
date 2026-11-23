/**
 * @file packages/llmwiki-kg/ts/src/core/registry/assessment-cache.ts
 * @description S6: the verdict a pair already received, kept so re-compiling does not pay for it
 * again — keyed on the canonical pair key, the model version and the policy version, and
 * invalidated by CLAIM ID MEMBERSHIP so one changed claim never costs a full flush.
 *
 * ## The problem this exists for
 *
 * A compilation re-assesses every pair the caller hands it. The assessor is a vendor call per pair,
 * so a second compile over unchanged claims pays again for answers it already has, and a large Stack
 * pays for all of them. This table remembers the answer under a key that is only reused while the
 * question is the same, and the caller's assessor is invoked exactly once per uncached answer.
 *
 * ## The key, and why each component is in it
 *
 * `(stack_id, contradiction_key, model_version, policy_version)` — the unique slot in
 * `db/schema.sql`, and the tuple this module's reads and writes agree on.
 *
 * 1. **`stack_id`** — one Stack's cache is not another's. Two Stacks holding the same claims hold
 *    two disagreements, and a shared row would let one tenant's verdict answer the other's question.
 * 2. **`contradiction_key`** — the `cck:` minted by `./case-key.js`, which is the ONE derivation in
 *    the tree (`@repo/foundation`), so the cache is keyed by exactly the identity a case is opened
 *    under. Nothing here hashes anything.
 * 3. **`model_version`** — the `model` a Jev request carries (`SemanticAssessmentDeps.model` in
 *    `../semantic/assess.ts`). A different model is a different opinion about the same pair, so its
 *    answer may not be served from the previous model's row.
 * 4. **`policy_version`** — the recommendation policy. See {@link POLICY_VERSION}.
 *
 * ## Why invalidation is a tombstone over claim ids, and never a delete
 *
 * The row records both claim ids it assessed, in canonical order. "Affected" is therefore
 * membership: {@link invalidateAssessmentsForClaims} takes the claims that changed and stamps
 * `invalidated_at` on exactly the rows naming one of them. No source sweep, no heuristic, no flush —
 * and no `delete`, which S3's "a case is never deleted" and this package's graph-immutability source
 * guard both refuse. Keeping the row also keeps the audit trail: a tombstone says WHEN a verdict
 * stopped counting, which a delete would destroy.
 *
 * ## Why a miss names its component
 *
 * A cache that can only say "miss" cannot be debugged: a model upgrade, a policy change and a pair
 * that was never assessed all look identical, and the caller who needed to know which of the three
 * it was has no way to find out. So the lookup answers with
 * {@link AssessmentCacheMissReason} and carries the versions the cache DOES hold for this pair.
 *
 * ## Why the assessor is a parameter
 *
 * This module imports no vendor client: the assessment arrives as a function, exactly as
 * `core/semantic/assess.ts` takes its decision client. That is what lets a suite count invocations
 * and prove "cache hit costs zero calls" instead of asserting it in prose.
 *
 * ## Why the pair ids on a returned assessment follow the CALLER's order
 *
 * `core/semantic/types.ts` fixes it: an assessment's `claimAId`/`claimBId` answer a question about
 * the caller's A and B. The ROW stores the canonical pair (that is what the key is derived from and
 * what invalidation matches on), and every function here returns the assessment with the ids the
 * caller handed over, so a hit and a miss are shaped identically.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import type { SemanticClassification, SemanticConflictAssessment } from "../semantic/types.js";
import { bindTenant } from "../stack_resolver.js";
import { caseIdentityOf } from "./case-key.js";
import type { CaseIdentity } from "./case-key.js";
import type { RegistryStack } from "./types.js";

/**
 * The recommendation-policy version the cache key includes.
 *
 * Searched `core/semantic/` for an existing policy identity before declaring this: the policy has
 * two named thresholds (`SUFFICIENCY_THRESHOLD`, `SEVERITY_ESCALATION_BAND` in
 * `../semantic/policy.ts`) and the question texts live in `../semantic/questions.ts`, but NO version
 * string exists anywhere in that directory — so there is no rival to reuse and this is the single
 * declaration.
 *
 * IT MUST MOVE WHEN THE POLICY CHANGES: a threshold moved, a table row changed, or a question
 * reworded all make an old verdict an answer to a question nobody asks any more. Bump this in the
 * same commit as the change, and every stored assessment becomes a `policy_version_mismatch` instead
 * of a silently stale answer.
 */
export const POLICY_VERSION = "semantic-policy-v1";

/** The cache columns every read and write returns, so one mapper covers all of them. */
const CACHE_COLUMNS = [
  "contradiction_key",
  "claim_a_id",
  "claim_b_id",
  "model_version",
  "policy_version",
  "classification",
  "confidence",
  "recommendation",
  "evidence_ids",
  "explanation",
  "computed_at",
  "invalidated_at",
].join(", ");

/**
 * One `semantic_assessment_cache` row as the driver hands it back, before mapping.
 *
 * An ALIAS rather than an interface, for the reason `./case-rows.js` states: drizzle's `execute`
 * constrains its row type to `Record<string, unknown>`, which only object-type aliases satisfy
 * implicitly.
 */
type CacheRow = {
  readonly contradiction_key: string;
  readonly claim_a_id: string;
  readonly claim_b_id: string;
  readonly model_version: string;
  readonly policy_version: string;
  readonly classification: string;
  readonly confidence: number;
  readonly recommendation: string;
  readonly evidence_ids: readonly string[];
  readonly explanation: string | null;
  readonly computed_at: string;
  readonly invalidated_at: string | null;
};

/** A stored verdict, as a reader sees it. */
export interface CachedAssessment {
  /** The `cck:` key over the canonical pair. */
  readonly contradictionKey: string;
  /** One claim of the pair, in the CALLER's order. */
  readonly claimAId: string;
  /** The other claim of the pair, in the CALLER's order. */
  readonly claimBId: string;
  /** The model that produced this verdict. */
  readonly modelVersion: string;
  /** The recommendation-policy version this verdict was produced under. */
  readonly policyVersion: string;
  /** How the two claims relate, as the classifier concluded. */
  readonly classification: SemanticClassification;
  /** How confident the classifier was; carried for the reader, never a gate. */
  readonly confidence: number;
  /** What the policy recommended, as it was recorded. */
  readonly recommendation: SemanticConflictAssessment["recommendation"];
  /** The evidence identities the conclusion rests on, in the order the assessment listed them. */
  readonly evidenceIds: readonly string[];
  /** Why the classification was chosen, when the assessment said something. */
  readonly explanation: string | undefined;
  /** When the verdict was computed; it does not move when the row is tombstoned. */
  readonly computedAt: string;
}

/**
 * Why a lookup did not answer from the cache.
 *
 * Four outcomes, one word each, so a log line says which of the four happened:
 * - `no_row` — this pair has never been assessed for this Stack under ANY model or policy;
 * - `model_version_mismatch` — it has, other models' rows exist, and none carries this one;
 * - `policy_version_mismatch` — this model's rows exist, and none carries this policy;
 * - `invalidated` — the exact slot exists and was tombstoned; it must be recomputed to count again.
 */
export type AssessmentCacheMissReason =
  | "no_row"
  | "model_version_mismatch"
  | "policy_version_mismatch"
  | "invalidated";

/** The key a verdict is looked up and stored under, minus the tenant. */
export interface AssessmentCacheKey {
  /** The `cck:` key over the canonical pair. */
  readonly contradictionKey: string;
  /** The model the answer is wanted from. */
  readonly modelVersion: string;
  /** The policy the answer is wanted under. */
  readonly policyVersion: string;
}

/** What a lookup found: the stored verdict, or the component that stopped it from answering. */
export type CachedAssessmentLookup =
  | {
      /** The exact slot exists, is not tombstoned, and answers. */
      readonly status: "hit";
      /** The stored verdict. */
      readonly assessment: CachedAssessment;
    }
  | {
      /** No usable row: the caller must assess. */
      readonly status: "miss";
      /** Which of the four happened. */
      readonly reason: AssessmentCacheMissReason;
      /** The key that missed, so the caller logs what it asked for. */
      readonly key: AssessmentCacheKey;
      /** Every key this pair IS cached under, so a miss explains itself instead of only refusing. */
      readonly storedKeys: readonly AssessmentCacheKey[];
    };

/** What a lookup needs from the caller. */
export interface CacheLookupInput {
  /** The Stack the pair belongs to. */
  readonly stack: RegistryStack;
  /** One claim of the pair, in whatever order the caller has it. */
  readonly claimAId: string;
  /** The other claim of the pair. */
  readonly claimBId: string;
  /** The model the caller is asking for. */
  readonly modelVersion: string;
  /** The policy the caller is asking under. */
  readonly policyVersion: string;
}

/** What recording a verdict needs from the caller. */
export interface RecordAssessmentInput {
  /** The Stack the pair belongs to. */
  readonly stack: RegistryStack;
  /** The assessment, with its pair ids in the caller's order. */
  readonly assessment: SemanticConflictAssessment;
  /** The model the answer came from. */
  readonly modelVersion: string;
  /** The policy it was produced under. */
  readonly policyVersion: string;
}

/** What assessing one pair through the cache needs from the caller. */
export interface AssessPairWithCacheInput extends CacheLookupInput {
  /** The assessor to call on a miss. Invoked at most once per call, never on a hit. */
  readonly assess: (claimAId: string, claimBId: string) => Promise<SemanticConflictAssessment>;
}

/** What assessing one pair through the cache produced. */
export interface AssessPairOutcome {
  /** The verdict: the stored one on a hit, the freshly computed and recorded one on a miss. */
  readonly assessment: CachedAssessment;
  /** `true` when the assessor was NOT called. */
  readonly cached: boolean;
  /** Which key component missed; `undefined` on a hit. */
  readonly miss: AssessmentCacheMissReason | undefined;
}

/**
 * Map one stored cache row.
 *
 * The caller re-assigns the two ids to its own order; the row's canonical pair is what the key and
 * the invalidation predicate are about, and it is not restated here.
 *
 * @param row - The driver's row.
 * @param claimAId - The first claim as the CALLER handed it over.
 * @param claimBId - The second claim as the CALLER handed it over.
 * @returns The stored verdict.
 */
function asCachedAssessment(
  row: CacheRow,
  claimAId: string,
  claimBId: string,
): CachedAssessment {
  return {
    contradictionKey: row.contradiction_key,
    claimAId,
    claimBId,
    modelVersion: row.model_version,
    policyVersion: row.policy_version,
    classification: row.classification as SemanticClassification,
    confidence: Number(row.confidence),
    recommendation: row.recommendation as SemanticConflictAssessment["recommendation"],
    evidenceIds: [...row.evidence_ids],
    explanation: row.explanation ?? undefined,
    computedAt: row.computed_at,
  };
}

/**
 * Every row this Stack holds for one canonical pair, under any model or policy.
 *
 * The claim ids are part of the predicate as well as the key, which is what makes a `cck:` hash
 * collision a MISS rather than a verdict served about a different pair: a colliding row would name
 * other claims, and this read would not find it. The pair is the only filter, so the model policy of
 * the caller is compared in {@link cachedAssessmentOf} where the difference can be NAMED.
 */
async function readPairRows(
  tx: Database,
  stackId: string,
  identity: CaseIdentity,
): Promise<readonly CacheRow[]> {
  return await tx.execute<CacheRow>(sql`
    select ${sql.raw(CACHE_COLUMNS)}
    from semantic_assessment_cache
    where stack_id = ${stackId}
      and contradiction_key = ${identity.contradictionKey}
      and claim_a_id = ${identity.claimAId}
      and claim_b_id = ${identity.claimBId}
    order by model_version, policy_version
  `);
}

/**
 * The stored verdict for a pair, or why there is none the caller may use.
 *
 * @param tx - Transaction the lookup runs in, with this Stack's content only.
 * @param input - The pair, the tenant, and the model and policy the caller wants.
 * @returns A hit carrying the verdict, or a miss naming the component that differed.
 */
export async function cachedAssessmentOf(
  tx: Database,
  input: CacheLookupInput,
): Promise<CachedAssessmentLookup> {
  await bindTenant(tx, input.stack.id, null);
  const identity = caseIdentityOf(input.claimAId, input.claimBId);
  const key: AssessmentCacheKey = {
    contradictionKey: identity.contradictionKey,
    modelVersion: input.modelVersion,
    policyVersion: input.policyVersion,
  };
  const rows = await readPairRows(tx, input.stack.id, identity);
  const storedKeys = rows.map((row) => ({
    contradictionKey: row.contradiction_key,
    modelVersion: row.model_version,
    policyVersion: row.policy_version,
  }));
  const exact = rows.find(
    (row) =>
      row.model_version === input.modelVersion && row.policy_version === input.policyVersion,
  );
  if (exact !== undefined) {
    return exact.invalidated_at === null
      ? { status: "hit", assessment: asCachedAssessment(exact, input.claimAId, input.claimBId) }
      : { status: "miss", reason: "invalidated", key, storedKeys };
  }
  if (rows.length === 0) return { status: "miss", reason: "no_row", key, storedKeys };
  // The model is named first when both components differ; `storedKeys` carries the rest, so a
  // caller upgrading a model AND a policy still sees every version the cache holds.
  const sameModel = rows.some((row) => row.model_version === input.modelVersion);
  return {
    status: "miss",
    reason: sameModel ? "policy_version_mismatch" : "model_version_mismatch",
    key,
    storedKeys,
  };
}

/**
 * Record a verdict on its unique slot, clearing any tombstone.
 *
 * `on conflict ... do update` rather than a second live row: the tuple IS the cache key, so a
 * recomputed verdict REPLACES the tombstoned one and `invalidated_at` returns to null, which is what
 * makes the slot usable again without a delete. The canonical pair is deliberately NOT rewritten on
 * conflict: it is functionally determined by the key, and leaving it alone means a hash collision
 * shows up as a miss in {@link cachedAssessmentOf} instead of silently re-pointing a stored row.
 *
 * @param tx - Transaction the verdict is recorded in, with this Stack's content only.
 * @param input - The assessment, the pair it answers, and the two versions of the question.
 * @returns The verdict as stored.
 */
export async function recordAssessment(
  tx: Database,
  input: RecordAssessmentInput,
): Promise<CachedAssessment> {
  await bindTenant(tx, input.stack.id, null);
  const identity = caseIdentityOf(input.assessment.claimAId, input.assessment.claimBId);
  const { assessment } = input;
  const rows = await tx.execute<CacheRow>(sql`
    insert into semantic_assessment_cache
      (stack_id, contradiction_key, claim_a_id, claim_b_id, model_version, policy_version,
       classification, confidence, recommendation, explanation, evidence_ids, computed_at,
       invalidated_at)
    values (${input.stack.id}, ${identity.contradictionKey}, ${identity.claimAId},
            ${identity.claimBId}, ${input.modelVersion}, ${input.policyVersion},
            ${assessment.classification}, ${assessment.confidence},
            ${assessment.recommendation}, ${assessment.explanation ?? null},
            ${JSON.stringify(assessment.evidenceIds)}::jsonb, clock_timestamp(), null)
    on conflict (stack_id, contradiction_key, model_version, policy_version) do update
      set classification = excluded.classification,
          confidence = excluded.confidence,
          recommendation = excluded.recommendation,
          explanation = excluded.explanation,
          evidence_ids = excluded.evidence_ids,
          computed_at = excluded.computed_at,
          invalidated_at = null
    returning ${sql.raw(CACHE_COLUMNS)}
  `);
  const row = rows[0];
  if (row === undefined) throw new Error("the cached assessment was not stored");
  return asCachedAssessment(row, assessment.claimAId, assessment.claimBId);
}

/**
 * Tombstone every assessment one of `claimIds` takes part in, and nothing else.
 *
 * This is what S6's "invalidate only the affected assessments" means concretely: affected is
 * membership in the changed set, matched against the two claim ids the row recorded. Rows already
 * tombstoned are left alone, so the count returned is the number of verdicts that stopped counting
 * ON THIS CALL rather than a running total.
 *
 * @param tx - Transaction the invalidation runs in, with this Stack's content only.
 * @param stack - The Stack whose cache is being invalidated.
 * @param claimIds - The claims that changed. An empty set tombstones nothing.
 * @returns How many rows this call tombstoned.
 */
export async function invalidateAssessmentsForClaims(
  tx: Database,
  stack: RegistryStack,
  claimIds: readonly string[],
): Promise<number> {
  await bindTenant(tx, stack.id, null);
  if (claimIds.length === 0) return 0;
  const changed = sql.join(
    claimIds.map((claimId) => sql`${claimId}`),
    sql`, `,
  );
  const rows = await tx.execute<{ id: string }>(sql`
    update semantic_assessment_cache
    set invalidated_at = clock_timestamp()
    where stack_id = ${stack.id}
      and invalidated_at is null
      and (claim_a_id in (${changed}) or claim_b_id in (${changed}))
    returning id
  `);
  return rows.length;
}

/**
 * The verdict for a pair: from the cache when it still holds, otherwise from one assessor call.
 *
 * The assessor is called at most once and only on a miss, and its answer is recorded before it is
 * returned, so the next compile over the same pair pays nothing.
 *
 * @param tx - Transaction the assessment runs in, with this Stack's content only.
 * @param input - The pair, the versions of the question, and the assessor to call on a miss.
 * @returns The verdict, whether it came from the cache, and which component missed.
 */
export async function assessPairWithCache(
  tx: Database,
  input: AssessPairWithCacheInput,
): Promise<AssessPairOutcome> {
  const cached = await cachedAssessmentOf(tx, input);
  if (cached.status === "hit") return { assessment: cached.assessment, cached: true, miss: undefined };
  const fresh = await input.assess(input.claimAId, input.claimBId);
  const assessment = await recordAssessment(tx, {
    stack: input.stack,
    assessment: fresh,
    modelVersion: input.modelVersion,
    policyVersion: input.policyVersion,
  });
  return { assessment, cached: false, miss: cached.reason };
}
