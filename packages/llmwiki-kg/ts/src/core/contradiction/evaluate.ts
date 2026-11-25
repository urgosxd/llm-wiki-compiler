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
 * declared the predicate exclusive (`core/semantic/guards.ts:388-393`); a decided
 * verdict then overrides the model outright (`core/semantic/assess.ts:252-253`). So
 * the declaration is not a refinement of the verdict — it is the difference between an
 * engine that CAN report a contradiction and one that structurally cannot. This module
 * threads it through unchanged and never re-derives it from the graph: which relations
 * are single-valued is the caller's declaration, and with none declared the engine
 * reports zero contradictions, which is correct behaviour rather than a defect.
 */

import { assessSemanticConflict } from "../semantic/assess.js";
import type { SemanticAssessmentDeps } from "../semantic/assess.js";
import type { SemanticConflictAssessment } from "../semantic/types.js";
import type { JevDecisionClient } from "../jev/types.js";
import { DEFAULT_MAX_CANDIDATE_PAIRS, candidatePairs } from "./candidates.js";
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
}

/** One candidate together with the classifier's opinion about it. */
export interface CandidateAssessment {
  /** The pair as retrieval produced it. */
  readonly candidate: ContradictionCandidate;
  /** The classifier's assessment of the pair, carried through unchanged. */
  readonly assessment: SemanticConflictAssessment;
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
  return assessSemanticConflict(
    {
      claimA: normalizeEdge(touchedEdge, touchedEdge.stackId),
      claimB: normalizeEdge(peerEdge, peerEdge.stackId),
      evidenceIds,
      ...(exclusivePredicates.length === 0 ? {} : { exclusivePredicates }),
    },
    classifierDeps(deps),
  );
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
  const limit = Math.max(0, deps.maxPairs ?? DEFAULT_MAX_CANDIDATE_PAIRS);
  const evidenceIds = deps.evidenceIds ?? [];
  const results: CandidateAssessment[] = [];
  for (const candidate of candidates.slice(0, limit)) {
    results.push({ candidate, assessment: await assessCandidate(candidate, deps, evidenceIds) });
  }
  return results;
}

/**
 * One run of the engine over one compile's change set (S1, S10).
 *
 * @param input - The change set and the neighbourhood source.
 * @param deps - The configuration and the injected classifier dependencies.
 * @returns One assessment per retrieved candidate, or nothing when the engine is off
 * or the neighbourhood holds no colliding pair.
 */
export async function runContradictionEngine(
  input: RunContradictionEngineInput,
  deps: RunContradictionEngineDeps,
): Promise<readonly CandidateAssessment[]> {
  if (!deps.config.enabled) return [];
  const edges = await input.source.edgesFor(input.change);
  const candidates = candidatePairs(edges, input.change, { maxPairs: deps.config.maxPairs });
  return evaluateCandidates(candidates, {
    client: deps.client,
    model: deps.model,
    maxPairs: deps.config.maxPairs,
    ...(deps.selectEvidence === undefined ? {} : { selectEvidence: deps.selectEvidence }),
    ...(deps.evidenceIds === undefined ? {} : { evidenceIds: deps.evidenceIds }),
    exclusivePredicates: deps.config.exclusivePredicates,
  });
}
