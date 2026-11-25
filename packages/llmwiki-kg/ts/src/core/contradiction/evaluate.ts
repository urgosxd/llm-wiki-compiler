/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/evaluate.ts
 * @description The one place in the engine that can spend money: evaluate the
 * retrieved candidates by asking the semantic classifier once per pair, and only when
 * the caller switched the engine on and injected a client (S6, S8, S10, S12).
 *
 * ## REUSE, never re-implement (S6)
 *
 * Every classification comes from `assessSemanticConflict`
 * (`core/semantic/assess.ts:323`) with `deps = { client, model }`. This module does
 * NOT call `client.decide` directly, does NOT build the request, does NOT select
 * evidence and does NOT evaluate the guards or the policy: those live in
 * `questions.ts`, `evidence.ts`, `guards.ts` and `policy.ts`, they are tested there,
 * and a second copy here would be a second opinion about what a contradiction is.
 * What this module contributes is exactly the thing the semantic unit declares it
 * lacks — a PAIR SOURCE (`assess.ts` says "there is no pair source"). Retrieval
 * supplies the pairs; the classifier judges them.
 *
 * ## Nothing bills without a caller (S8)
 *
 * No client is constructed here and `TYPESAFE_API_KEY` is never read: the client is
 * injected, so the only billing gate that exists is the one at
 * `core/jev/client.ts:239-244` on the env-construction path, plus the caller's own
 * choice to pass a client at all.
 *
 * ## The switch, and the order of the two economies (S10)
 *
 * Disabled means NO work, not "work whose result is discarded": the neighbourhood is
 * not even read, because retrieval is the first thing that costs an operator a
 * database round-trip and the first thing a disabled engine must not do. Enabled
 * means retrieval first and classification second, so a neighbourhood with no
 * colliding pair costs nothing at all — retrieval, not the classifier, decides the
 * spend. `maxPairs` is applied BEFORE the first request for the same reason.
 *
 * ## Evidence is empty in MVP 1, and that is not a defect (S7)
 *
 * There is no evidence store, so `evidenceIds` defaults to `[]` and the classifier is
 * asked to judge on structure alone. Attaching evidence is phase 4, deferred to
 * MVP 2 (S13); an empty set is a valid, honest input, and the assessment still names
 * the pair.
 *
 * ## Why the loop is sequential
 *
 * Results must preserve the candidate input order (the candidate key is the identity
 * a later registry stores), and one ingest issuing its whole neighbourhood's requests
 * at once turns a bound on REQUESTS into a bound on CONCURRENCY against a shared
 * vendor quota. Sequential keeps the order, keeps the request count equal to the
 * candidate count, and keeps a failure attributable to one pair.
 *
 * ## The exclusivity declaration, and why the engine can honestly report zero (S14)
 *
 * Every candidate this module evaluates is same-subject/same-predicate/different-object,
 * and for that shape the semantic guards decide `compatible` unless the caller
 * declared the predicate exclusive (`core/semantic/guards.ts:449-456`, re-verified
 * against `e12c12ef`); a decided verdict then overrides the model outright, which is
 * `reconcile` at `core/semantic/assess.ts:265-268` with its `decided` branch at
 * `assess.ts:266`. Note the order, because it decides who pays: the guards are
 * evaluated AFTER `deps.client.decide` (`assess.ts:348`), so a decided verdict does not
 * save a request — it discards an answer that was already billed. So
 * the declaration is not a refinement of the verdict — it is the difference between an
 * engine that CAN report a contradiction and one that structurally cannot. This module
 * threads it through unchanged and never re-derives it from the graph: which relations
 * are single-valued is the caller's declaration, and with none declared the engine
 * reports zero contradictions, which is correct behaviour rather than a defect.
 *
 * ## And why that branch now has THREE states instead of two (S15)
 *
 * The reasoning above is what MVP 1 shipped, and it had one arm too few: an undeclared
 * predicate fell into `compatible`, so "nobody declared anything" was silently read as
 * "declared multi-valued". The guards no longer guess. An undeclared predicate is
 * UNKNOWN, and unknown opens the pair for the model to judge with `compatible` and
 * `equivalent` excluded. The consequence here is the opposite of the one above: a
 * caller-supplied `multiValuedPredicates` list is what makes the engine report ZERO
 * for a pair, and it does so WITHOUT a request — a declared multi-valued pair is
 * skipped before `assessSemanticConflict` is reached, because a structural
 * non-contradiction cannot be improved by paying a vendor to agree with it.
 */

import { assessSemanticConflict } from "../semantic/assess.js";
import type { SemanticAssessmentDeps } from "../semantic/assess.js";
import { isDeclaredMultiValued } from "../semantic/guards.js";
import type { SemanticConflictAssessment } from "../semantic/types.js";
import type { JevDecisionClient } from "../jev/types.js";
import { DEFAULT_MAX_CANDIDATE_PAIRS, selectCandidatePairs } from "./candidates.js";
import { DEFAULT_MIN_REPORTED_CONFIDENCE, keepsFinding } from "./severity.js";
import type { SeverityGateRecord } from "./severity.js";
import type { ContradictionEngineConfig } from "./engine-config.js";
import type { RelationshipEdgeSource } from "./neighbourhood.js";
import { normalizeEdge } from "./normalize.js";
import type { ContradictionCandidate, GraphChange } from "./types.js";

/** Everything the evaluation needs besides the candidates (S8, S12). */
export interface EvaluateCandidatesDeps {
  /** The decision client: the HTTP adapter in production, the scripted double in tests. */
  readonly client: JevDecisionClient;
  /** The model id every Jev request carries. */
  readonly model: string;
  /** Optional subset selection over the provided evidence, passed straight through (S6). */
  readonly selectEvidence?: (ids: readonly string[]) => readonly string[];
  /** Evidence the caller already validated; empty in MVP 1, which has no evidence store (S7). */
  readonly evidenceIds?: readonly string[];
  /** Ceiling on candidates handed to the classifier; defaults to the house bound. */
  readonly maxPairs?: number;
  /**
   * The predicates the caller declares single-valued, passed verbatim to the guards (S14).
   *
   * The guards outrank the model: with this empty or absent, every retrieved pair is
   * assessed `compatible` however the model voted, so the declaration is what makes a
   * contradiction detectable and the empty default is why a shipped engine reports
   * zero. Absent and empty are the same input to the guards.
   */
  readonly exclusivePredicates?: readonly string[];
  /**
   * The predicates the caller declares MULTI-VALUED, passed verbatim to the guards and
   * to the spend (S15).
   *
   * A pair whose predicate is declared multi-valued is a structural
   * non-contradiction, so it is skipped before the classifier is asked: the guard would
   * override the answer anyway, which would make the request pure cost. Absent and
   * empty both mean NO declaration, i.e. unknown cardinality, which reaches the model.
   */
  readonly multiValuedPredicates?: readonly string[];
}

/** One candidate together with the classifier's opinion about it. */
export interface CandidateAssessment {
  /** The pair as retrieval produced it. */
  readonly candidate: ContradictionCandidate;
  /** The classifier's assessment of the pair, carried through unchanged. */
  readonly assessment: SemanticConflictAssessment;
}

/**
 * How the pair budget treated one change set's candidates (S16).
 *
 * A record rather than a count because the four numbers are read together: the cap
 * that was applied, what the ordering produced, what it admitted and what it removed.
 * `totalCandidates = keptCandidates + droppedCandidates` holds by construction, so a
 * caller can reconcile the report instead of trusting it.
 */
export interface CandidateTruncation {
  /** The ceiling that was applied to this run's candidates. */
  readonly maxPairs: number;
  /** How many candidates the total order produced BEFORE the ceiling. */
  readonly totalCandidates: number;
  /** How many the ceiling admitted; the most this run could have been billed for. */
  readonly keptCandidates: number;
  /** How many the ceiling removed — reported, never silently dropped. */
  readonly droppedCandidates: number;
}

/** What one run of the engine produced (S16, S17). */
export interface EngineRunResult {
  /**
   * The FINDINGS: one assessment per evaluated candidate that the severity gate kept,
   * in the candidate input order.
   *
   * Fewer than `truncation.keptCandidates` when a caller declaration settled a pair for
   * free ({@link EngineRunResult.suppressedCandidates}) or the gate withheld an
   * assessment ({@link EngineRunResult.severity}). The three counts reconcile, so no
   * candidate is ever dropped without a number saying so.
   */
  readonly assessments: readonly CandidateAssessment[];
  /** What the pair budget admitted and what it removed. */
  readonly truncation: CandidateTruncation;
  /** Candidates a cardinality declaration settled without a request (S15). */
  readonly suppressedCandidates: number;
  /** What the severity gate kept and what it withheld (S17). */
  readonly severity: SeverityGateRecord;
}

/**
 * Applies the severity gate to the assessments and reports what it removed (S17).
 *
 * Applied AFTER the spend, deliberately: this is a reporting decision, so it can never
 * change what a run costs — only what it says. Keeping that separation is what lets the
 * gate's default stay permissive without making the spend depend on a threshold.
 *
 * @param assessments - The assessments the classifier produced, in candidate order.
 * @param minConfidence - The floor a reported finding must reach.
 * @returns The findings the gate kept, plus the counts that reconcile them.
 */
function gateBySeverity(
  assessments: readonly CandidateAssessment[],
  minConfidence: number,
): { readonly findings: readonly CandidateAssessment[]; readonly record: SeverityGateRecord } {
  const findings = assessments.filter((row) => keepsFinding(row.assessment, minConfidence));
  return {
    findings,
    record: {
      minConfidence,
      assessedFindings: assessments.length,
      keptFindings: findings.length,
      droppedFindings: assessments.length - findings.length,
    },
  };
}

/**
 * The truncation record of a run that retrieved nothing, which still reports its cap.
 *
 * A disabled engine and an empty neighbourhood differ in what they COST, not in what
 * they found, and both have to state the cap they would have applied — otherwise the
 * cost contract is only visible on runs that had work to do.
 *
 * @param maxPairs - The ceiling the configuration carries.
 * @returns A zeroed truncation record carrying that ceiling.
 */
function nothingTruncated(maxPairs: number): CandidateTruncation {
  return { maxPairs, totalCandidates: 0, keptCandidates: 0, droppedCandidates: 0 };
}

/** What one run of the engine evaluates (S1). */
export interface RunContradictionEngineInput {
  /** The compile's change set: the only part of the graph this run may look at. */
  readonly change: GraphChange;
  /** Where the compile's neighbourhood is read from. */
  readonly source: RelationshipEdgeSource;
}

/** What one run of the engine needs besides its input (S8, S10, S12). */
export interface RunContradictionEngineDeps {
  /** The parsed configuration; `enabled: false` makes the run a no-op. */
  readonly config: ContradictionEngineConfig;
  /** The decision client, injected so this module constructs none (S8). */
  readonly client: JevDecisionClient;
  /** The model id every Jev request carries. */
  readonly model: string;
  /** Optional subset selection over the provided evidence. */
  readonly selectEvidence?: (ids: readonly string[]) => readonly string[];
  /** Evidence the caller already validated; empty in MVP 1 (S7). */
  readonly evidenceIds?: readonly string[];
  /** The caller's exclusivity declaration, passed through unchanged (S14). */
  readonly exclusivePredicates?: readonly string[];
  /**
   * The caller's multi-valued declaration, passed through unchanged (S15).
   *
   * Read from the dependencies rather than the parsed configuration because no
   * environment setting exists for it yet: it is an additive caller parameter, and
   * absent means unknown cardinality, which is the shipped behaviour.
   */
  readonly multiValuedPredicates?: readonly string[];
  /**
   * The confidence floor a reported finding must reach (S17).
   *
   * Defaults to {@link DEFAULT_MIN_REPORTED_CONFIDENCE}, which is 0 and keeps every
   * contradiction: the gate exists to keep only the most severe findings while
   * precision is unproven, not to hide them, so a caller that wants a strict floor
   * asks for one and nothing here guesses it.
   */
  readonly minReportedConfidence?: number;
}

/**
 * Builds the classifier's dependencies, omitting a selector the caller did not supply.
 *
 * @param deps - The evaluation dependencies.
 * @returns The dependencies `assessSemanticConflict` expects.
 */
function classifierDeps(deps: EvaluateCandidatesDeps): SemanticAssessmentDeps {
  return {
    client: deps.client,
    model: deps.model,
    ...(deps.selectEvidence === undefined ? {} : { selectEvidence: deps.selectEvidence }),
  };
}

/**
 * Asks the classifier about one candidate.
 *
 * The two claims are the pair's own edges, normalized with the stack those edges
 * belong to, so the context of both sides is the stack the compile wrote into.
 *
 * `exclusivePredicates` is forwarded only when the caller actually declared one: the
 * semantic input declares the field optional, and an empty array and an absent field
 * are the same input to the guards, so the absent form is the honest one.
 *
 * @param candidate - The pair to assess.
 * @param deps - The evaluation dependencies.
 * @param evidenceIds - The caller's already-validated evidence ids.
 * @returns The classifier's assessment, unmodified.
 */
function assessCandidate(
  candidate: ContradictionCandidate,
  deps: EvaluateCandidatesDeps,
  evidenceIds: readonly string[],
): Promise<SemanticConflictAssessment> {
  const { touchedEdge, peerEdge } = candidate;
  const exclusivePredicates = deps.exclusivePredicates ?? [];
  const multiValuedPredicates = deps.multiValuedPredicates ?? [];
  return assessSemanticConflict(
    {
      claimA: normalizeEdge(touchedEdge, touchedEdge.stackId),
      claimB: normalizeEdge(peerEdge, peerEdge.stackId),
      evidenceIds,
      ...(exclusivePredicates.length === 0 ? {} : { exclusivePredicates }),
      ...(multiValuedPredicates.length === 0 ? {} : { multiValuedPredicates }),
    },
    classifierDeps(deps),
  );
}

/** What one pass over a candidate list produced: the assessments and the free skips (S15). */
interface CandidateEvaluation {
  /** One assessment per candidate the classifier was asked about, in candidate order. */
  readonly assessments: readonly CandidateAssessment[];
  /** Candidates a caller declaration settled without a request; reported, never silent. */
  readonly suppressedCandidates: number;
}

/**
 * Evaluates the candidates the ceiling admits, skipping the ones a declaration settles.
 *
 * The ceiling is applied first, so the spend bound is a bound on REQUESTS. Suppression
 * comes second and is the one skip this module performs without asking anybody: a
 * predicate the caller declared multi-valued is a structural non-contradiction, and the
 * guards would override whatever the model answered, so the request would buy nothing.
 * It is a DECLARATION rather than a heuristic, which is why it is not a confidence
 * threshold in disguise and why it cannot quietly hide a broken guard: a caller who has
 * declared nothing suppresses nothing.
 *
 * @param candidates - The candidates retrieval produced, in the order they must be reported.
 * @param deps - The injected client, model, evidence, ceiling and declarations.
 * @returns The assessments, plus how many candidates were settled for free.
 */
async function evaluateAdmitted(
  candidates: readonly ContradictionCandidate[],
  deps: EvaluateCandidatesDeps,
): Promise<CandidateEvaluation> {
  const limit = Math.max(0, deps.maxPairs ?? DEFAULT_MAX_CANDIDATE_PAIRS);
  const evidenceIds = deps.evidenceIds ?? [];
  const admitted = candidates.slice(0, limit);
  const spendable = admitted.filter(
    (candidate) => !isDeclaredMultiValued(candidate.touchedEdge.type, deps.multiValuedPredicates),
  );
  const assessments: CandidateAssessment[] = [];
  for (const candidate of spendable) {
    assessments.push({ candidate, assessment: await assessCandidate(candidate, deps, evidenceIds) });
  }
  return { assessments, suppressedCandidates: admitted.length - spendable.length };
}

/**
 * Evaluates retrieved candidates, one classifier request each (S6, S8).
 *
 * @param candidates - The candidates retrieval produced, in the order they must be reported.
 * @param deps - The injected client, model, evidence and ceiling.
 * @returns One assessment per evaluated candidate, in the candidate input order.
 */
export async function evaluateCandidates(
  candidates: readonly ContradictionCandidate[],
  deps: EvaluateCandidatesDeps,
): Promise<readonly CandidateAssessment[]> {
  const evaluation = await evaluateAdmitted(candidates, deps);
  return evaluation.assessments;
}

/**
 * One run of the engine over one compile's change set (S1, S10, S16).
 *
 * @param input - The change set and the neighbourhood source.
 * @param deps - The configuration and the injected classifier dependencies.
 * @returns The findings the severity gate kept, plus what the budget, the declarations
 * and the gate did to the candidate set; a zeroed result when the engine is off or the
 * neighbourhood holds no colliding pair.
 */
export async function runContradictionEngine(
  input: RunContradictionEngineInput,
  deps: RunContradictionEngineDeps,
): Promise<EngineRunResult> {
  const minConfidence = deps.minReportedConfidence ?? DEFAULT_MIN_REPORTED_CONFIDENCE;
  if (!deps.config.enabled) {
    return {
      assessments: [],
      truncation: nothingTruncated(deps.config.maxPairs),
      suppressedCandidates: 0,
      severity: { minConfidence, assessedFindings: 0, keptFindings: 0, droppedFindings: 0 },
    };
  }
  const edges = await input.source.edgesFor(input.change);
  const selection = selectCandidatePairs(edges, input.change, { maxPairs: deps.config.maxPairs });
  const evaluation = await evaluateAdmitted(selection.candidates, {
    client: deps.client,
    model: deps.model,
    maxPairs: deps.config.maxPairs,
    ...(deps.selectEvidence === undefined ? {} : { selectEvidence: deps.selectEvidence }),
    ...(deps.evidenceIds === undefined ? {} : { evidenceIds: deps.evidenceIds }),
    exclusivePredicates: deps.config.exclusivePredicates,
    ...(deps.multiValuedPredicates === undefined ? {} : { multiValuedPredicates: deps.multiValuedPredicates }),
  });
  const gate = gateBySeverity(evaluation.assessments, minConfidence);
  return {
    assessments: gate.findings,
    truncation: {
      maxPairs: selection.maxPairs,
      totalCandidates: selection.totalCandidates,
      keptCandidates: selection.candidates.length,
      droppedCandidates: selection.totalCandidates - selection.candidates.length,
    },
    suppressedCandidates: evaluation.suppressedCandidates,
    severity: gate.record,
  };
}
