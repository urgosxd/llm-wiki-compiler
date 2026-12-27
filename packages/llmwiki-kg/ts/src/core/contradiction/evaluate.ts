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
 * ## Nodes are ADAPTED into the same evaluation, never given a second one (S2, S3)
 *
 * A contradiction is always between two elements, so the compile's graph nodes are
 * projected into claims and paired by `node-candidates.ts`, then judged by
 * {@link assessNodeCandidates} — the SAME `assessSemanticConflict` call, the same
 * evidence set, the same guards and the same severity gate. The node pass adds a
 * second pair SOURCE and nothing else: no second request builder, no second billing
 * site, no second finding type. Its results travel in
 * {@link EngineRunResult.nodeAssessments} rather than being merged into
 * {@link EngineRunResult.assessments}, because an edge pair and a node pair are
 * different shapes and a caller that has to name one must be able to tell which it
 * holds; what they share is the assessment, which is what the contract names.
 *
 * The node pass runs only when the caller projects the change set's entity rows. A
 * caller that supplies none gets edge evaluation exactly as before, and the
 * node-ontology pairs additionally need the Stack's declared classes with a real
 * definition (a bare name or generated placeholder is skipped), so a caller with no
 * vocabulary gets no node candidate at all.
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
 * `multiValuedPredicates` declaration is what makes the engine report ZERO for a
 * DISTINCT-OBJECT pair, and it does so WITHOUT a request — a declared multi-valued
 * distinct-object pair is skipped before `assessSemanticConflict` is reached, because a
 * structural non-contradiction cannot be improved by paying a vendor to agree with it.
 * A SAME-object pair is never skipped: the cardinality branch applies only to distinct
 * objects, and a same-object pair is admitted for its asserted opposition and decided
 * `direct_contradiction` by `opposed_polarity` (`core/semantic/guards.ts:490-491`), which
 * no declaration can override.
 *
 * ## Both declarations come from the parsed configuration (S14, S15)
 *
 * `runContradictionEngine` reads both lists from `deps.config` and nowhere else, because one
 * deployment states a predicate's cardinality ONCE and the engine must not have a second,
 * divergent answer. `config.exclusivePredicates` comes from
 * `LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES` and `config.multiValuedPredicates` from
 * `LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES` (`engine-config.ts`), and BOTH flow
 * unchanged into the suppression below — which skips only a DISTINCT-object collision — and
 * into `assessSemanticConflict` →
 * `buildSemanticConflictRequest` → `predicateCardinalityOf`, so the guard, the skip and the
 * rendered `predicateCardinality` cannot disagree. Precedence is the guards' and the renderer's:
 * a predicate named on both lists is single-valued. The NODE pass forwards NEITHER list, because
 * a node claim's predicate is its declared class rather than a relationship type.
 *
 * `EvaluateCandidatesDeps` keeps both fields as optional inputs for a caller that drives
 * `evaluateCandidates` directly; the run above the two passes has one authority.
 *
 * ## The antisymmetric declaration reaches the GUARD, and it outranks multi-valued
 *
 * `antisymmetricRelationshipTypes` is the Stack ontology's axiom and it was already the switch
 * that let a reversal become a CANDIDATE (`candidates.ts`, the unordered endpoint-set pass). It
 * is forwarded here unchanged into `assessSemanticConflict` -> `evaluateSemanticGuards`, because a
 * candidate is not a verdict: without the guard the pair reached the classifier and the model's
 * own answer stood, so the measured CU-01 reversal produced whatever the vendor guessed instead
 * of `inverted_ordering`. The axiom never comes from this module — an undeclared type stays
 * unpaired and unjudged.
 *
 * One precedence is decided HERE rather than in the guards, because the skip below runs before
 * they do: an inverted pair's two objects always differ, so a type declared BOTH antisymmetric
 * and multi-valued would be suppressed as a multi-valued collision and the guard would never see
 * it. `suppressesAsMultiValued` therefore exempts an inverted pair of a declared antisymmetric
 * type, using the guard's own `isInvertedOrdering` so the two cannot disagree about what an
 * inverted pair is: the antisymmetric declaration wins, and the pair is judged.
 */

import { assessSemanticConflict } from "../semantic/assess.js";
import type { SemanticAssessmentDeps } from "../semantic/assess.js";
import { isDeclaredMultiValued, isExclusivePredicate, isInvertedOrdering } from "../semantic/guards.js";
import type { SemanticConflictAssessment } from "../semantic/types.js";
import type { JevDecisionClient } from "../jev/types.js";
import { DEFAULT_MAX_CANDIDATE_PAIRS, selectCandidatePairs } from "./candidates.js";
import type { DroppedByClass } from "./candidates.js";
import { selectNodeCandidates } from "./node-candidates.js";
import type {
  GraphNode,
  NodeCandidate,
  NodeCandidateSelection,
  NodeClassVocabulary,
} from "./node-candidates.js";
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
   * A DISTINCT-OBJECT collision whose predicate is declared multi-valued is a structural
   * non-contradiction, so it is skipped before the classifier is asked: the guard would
   * override the answer anyway, which would make the request pure cost. A same-object pair
   * is never skipped, because the cardinality branch does not apply to it. Absent and
   * empty both mean NO declaration, i.e. unknown cardinality, which reaches the model.
   */
  readonly multiValuedPredicates?: readonly string[];
  /**
   * The relationship types the Stack declares ANTISYMMETRIC, passed verbatim to the guards (S2).
   *
   * The same declaration the pair selector reads: it decides whether a reversal becomes a
   * CANDIDATE, and the guard decides whether that candidate is an ordering contradiction. Absent
   * and empty both declare nothing, which leaves a reversal open for the judgement.
   */
  readonly antisymmetricPredicates?: readonly string[];
}

/** One candidate together with the classifier's opinion about it. */
export interface CandidateAssessment {
  /** The pair as retrieval produced it. */
  readonly candidate: ContradictionCandidate;
  /** The classifier's assessment of the pair, carried through unchanged. */
  readonly assessment: SemanticConflictAssessment;
}

/** One NODE candidate together with the classifier's opinion about it (S2, S3). */
export interface NodeCandidateAssessment {
  /** The pair as the node projection produced it. */
  readonly candidate: NodeCandidate;
  /** The classifier's assessment of the pair, carried through unchanged. */
  readonly assessment: SemanticConflictAssessment;
}

/**
 * Which pass a billed evaluation came from (S3).
 *
 * The two are closed because a verdict row names one of them: `edge-pair` is the relationship
 * pass, and `node-ontology` is the node projection's own, so a stored verdict's `kind` column reads
 * as the same vocabulary this engine uses rather than a second one invented at the store. The
 * historical `node-node` member lives only in the store's own vocabulary
 * (`contradiction-verdict-store.ts`, `StoredVerdictKind`), never as a current pass.
 */
export type BilledEvaluationKind = "edge-pair" | NodeCandidate["kind"];

/**
 * One candidate the classifier was ASKED about, with the answer and the gate's decision (S3).
 *
 * This is the audit trail the counters could not be: `severity.droppedFindings` says how many
 * assessments were withheld and this says WHICH candidate, with what classification, band and
 * confidence, and whether it became a finding. It exists only for candidates that reached
 * `assessSemanticConflict` — a candidate a heuristic or a ceiling removed before the request never
 * appears here, because nothing was paid for it and no model judged it.
 *
 * The candidate itself travels rather than its key alone, so the caller that builds a finding from
 * one of these rows uses the SAME projection the report uses instead of re-deriving it; `reported`
 * is the severity gate's answer, recorded here so one list answers both questions.
 */
export type BilledEvaluation = {
  /** The relationship pass. */
  readonly kind: "edge-pair";
  /** The pair as retrieval produced it. */
  readonly candidate: ContradictionCandidate;
  /** What the classifier answered. */
  readonly assessment: SemanticConflictAssessment;
  /** Whether the severity gate kept it as a finding. */
  readonly reported: boolean;
} | {
  /** The node pass. */
  readonly kind: NodeCandidate["kind"];
  /** The pair as the node projection produced it. */
  readonly candidate: NodeCandidate;
  /** What the classifier answered. */
  readonly assessment: SemanticConflictAssessment;
  /** Whether the severity gate kept it as a finding. */
  readonly reported: boolean;
};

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
  /**
   * What the ceiling removed, BY CLASS, so the number above can be read rather than counted.
   *
   * `decidable + undecidable === droppedCandidates` holds by construction. Without it, "we dropped
   * twelve" cannot be told apart from "we dropped the one pair a declaration could decide", which is
   * the difference between a bill and a lost contradiction — and the ranked selection
   * (`selectCandidatePairs`) is what makes `decidable` zero on a bounded run instead of whatever the
   * key order happened to reach first.
   */
  readonly droppedByClass: DroppedByClass;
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
  /**
   * The NODE rules' findings: one assessment per judged node candidate the gate kept.
   *
   * Separate from {@link EngineRunResult.assessments} because a node pair is a different value
   * from an edge pair, and a caller reporting a finding has to say which it holds. The
   * ASSESSMENT inside each row is the same type, produced by the same call, gated by the same
   * gate — there is no second evaluation path.
   */
  readonly nodeAssessments: readonly NodeCandidateAssessment[];
  /** What the pair budget admitted and what it removed. */
  readonly truncation: CandidateTruncation;
  /** What the NODE pair budget admitted and what it removed (S2). */
  readonly nodeTruncation: CandidateTruncation;
  /**
   * Every candidate the classifier was asked about, in pass order, kept or withheld (S3).
   *
   * The two finding lists above are the KEPT subset of this one, so a caller that records what the
   * run paid for reads it here and a candidate a heuristic skipped before the request is absent by
   * construction rather than by a filter somebody has to remember.
   */
  readonly evaluations: readonly BilledEvaluation[];
  /** Candidates a cardinality declaration settled without a request (S15). */
  readonly suppressedCandidates: number;
  /** What the severity gate kept and what it withheld (S17). */
  readonly severity: SeverityGateRecord;
}

/**
 * One assessment and the gate's decision about it.
 *
 * `row` rather than a flattened copy, so the caller that projects a finding from a kept assessment
 * and the caller that records the verdict about a withheld one read the SAME value.
 */
interface GateDecision<T> {
  /** The assessment the classifier produced. */
  readonly row: T;
  /** Whether the severity gate kept it as a finding. */
  readonly reported: boolean;
}

/**
 * Applies the severity gate to the assessments and reports what it removed (S17).
 *
 * Applied AFTER the spend, deliberately: this is a reporting decision, so it can never
 * change what a run costs — only what it says. Keeping that separation is what lets the
 * gate's default stay permissive without making the spend depend on a threshold.
 *
 * `decisions` is the ONE reading of the gate: the kept list is its `reported` subset and the
 * billed-evaluation list is every member, so a count and a row can never disagree about which
 * side a candidate fell on.
 *
 * @param assessments - The assessments the classifier produced, in candidate order.
 * @param minConfidence - The floor a reported finding must reach.
 * @returns The findings the gate kept, every decision, and the counts that reconcile them.
 */
function gateBySeverity<T extends { readonly assessment: SemanticConflictAssessment }>(
  assessments: readonly T[],
  minConfidence: number,
): {
  readonly findings: readonly T[];
  readonly record: SeverityGateRecord;
  readonly decisions: readonly GateDecision<T>[];
} {
  const decisions = assessments.map((row) => ({
    row,
    reported: keepsFinding(row.assessment, minConfidence),
  }));
  const findings = decisions.filter((decision) => decision.reported).map((decision) => decision.row);
  return {
    findings,
    decisions,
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
  return {
    maxPairs,
    totalCandidates: 0,
    keptCandidates: 0,
    droppedCandidates: 0,
    droppedByClass: { decidable: 0, undecidable: 0 },
  };
}

/**
 * The result of a run that judged nothing, which still reports the ceiling it would have applied.
 *
 * Both truncation records carry the ONE resolved ceiling, the same value the selection path would
 * have been given. A report that stated a second default here would tell an operator who
 * configured `1` that the node side ran at `200` — a number the code never used, which is the
 * reading this run exists to avoid rather than a separate cosmetic problem.
 *
 * @param maxPairs - The ceiling the configuration carries.
 * @param minConfidence - The floor the run would have reported findings against.
 * @returns The zeroed result.
 */
function nothingAssessed(maxPairs: number, minConfidence: number): EngineRunResult {
  return {
    assessments: [],
    nodeAssessments: [],
    evaluations: [],
    truncation: nothingTruncated(maxPairs),
    nodeTruncation: nothingTruncated(maxPairs),
    suppressedCandidates: 0,
    severity: { minConfidence, assessedFindings: 0, keptFindings: 0, droppedFindings: 0 },
  };
}

/** What one run of the engine evaluates (S1). */
export interface RunContradictionEngineInput {
  /** The compile's change set: the only part of the graph this run may look at. */
  readonly change: GraphChange;
  /** Where the compile's neighbourhood is read from. */
  readonly source: RelationshipEdgeSource;
  /**
   * The change set's entity rows, when the caller projected them (S1, S2).
   *
   * Absent means the node rules are absent: the change set carries entity ROW IDS and nothing
   * else, so this module cannot read a node's name or class without the caller's projection. An
   * absent node list is therefore not an empty graph, it is a caller that did not supply one.
   */
  readonly nodes?: readonly GraphNode[];
  /** The Stack's declared classes, when the caller has them; absent means no `node-ontology` pair. */
  readonly classVocabulary?: NodeClassVocabulary;
  /**
   * The Stack's declared antisymmetric relationship types, forwarded to the pair selector.
   *
   * Absent means no axiom is declared, so the unordered endpoint-set pass is OFF and the candidate
   * set is byte-identical to the subject-grouped pass alone.
   */
  readonly antisymmetricRelationshipTypes?: readonly string[];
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
  /**
   * The confidence floor a reported finding must reach (S17).
   *
   * Defaults to {@link DEFAULT_MIN_REPORTED_CONFIDENCE}, which is the reported-confidence
   * threshold (0.7): the gate exists to keep only the most severe findings while
   * precision is unproven, so a caller that wants a stricter floor asks for one and
   * nothing here guesses it.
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
 * Both cardinality declarations and the antisymmetric axiom travel only when this caller actually
 * supplied one: the semantic input declares the fields optional, an empty array and an absent field
 * are the same input to the guards and the renderer, so the absent form is the honest one. Where
 * they come from is the caller's business — `evaluateAdmitted` receives the run's parsed
 * configuration list and the Stack's declared antisymmetric types, and a direct caller of
 * `evaluateCandidates` supplies its own.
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
  const antisymmetricPredicates = deps.antisymmetricPredicates ?? [];
  return assessSemanticConflict(
    {
      claimA: normalizeEdge(touchedEdge, touchedEdge.stackId),
      claimB: normalizeEdge(peerEdge, peerEdge.stackId),
      evidenceIds,
      ...(exclusivePredicates.length === 0 ? {} : { exclusivePredicates }),
      ...(multiValuedPredicates.length === 0 ? {} : { multiValuedPredicates }),
      ...(antisymmetricPredicates.length === 0 ? {} : { antisymmetricPredicates }),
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

/** The predicate declarations that decide whether a distinct-object collision is suppressed. */
interface PredicateDeclarations {
  /** The predicates declared single-valued; they keep precedence over the multi-valued list. */
  readonly exclusivePredicates?: readonly string[] | undefined;
  /** The predicates declared multi-valued; a distinct-object collision is skipped under them. */
  readonly multiValuedPredicates?: readonly string[] | undefined;
  /** The antisymmetric axiom, whose inverted pairs outrank the multi-valued skip. */
  readonly antisymmetricPredicates?: readonly string[] | undefined;
}

/**
 * Whether a candidate is a DISTINCT-OBJECT collision its predicate's declaration settles.
 *
 * The cardinality branch this skip mirrors applies only when the two objects differ
 * (`core/semantic/guards.ts:473-481`): a same-object pair is admitted for its asserted
 * opposition and decided `direct_contradiction` by `opposed_polarity`, which no declaration
 * can override, so matching on the predicate name alone would bury a HIGH contradiction.
 * The exclusive declaration keeps its precedence: a predicate on both lists is
 * single-valued and never skipped.
 *
 * Exported so the assessment-driven auto-retirement sweep asks the SAME suppression question
 * (`./contradiction-retirement.ts`) instead of keeping a second copy of the precedence.
 *
 * @param pair - The pair admission is deciding about (the two edges only; no key needed).
 * @param declarations - The exclusive, multi-valued and antisymmetric declarations in force.
 * @returns `true` only when the pair is settled without a request.
 */
export function suppressesAsMultiValued(
  pair: Pick<ContradictionCandidate, "touchedEdge" | "peerEdge">,
  declarations: PredicateDeclarations,
): boolean {
  const { touchedEdge, peerEdge } = pair;
  if (touchedEdge.toEntityId === peerEdge.toEntityId) return false;
  if (isExclusivePredicate(touchedEdge.type, declarations.exclusivePredicates)) return false;
  // An inverted pair of a declared antisymmetric type is an ordering contradiction, and its two
  // objects always differ, so the multi-valued skip would swallow it before the guard ran. The
  // antisymmetric declaration outranks the multi-valued one here, using the guard's own test so
  // the skip and the guard cannot disagree about what an inverted pair is.
  if (
    isInvertedOrdering(
      normalizeEdge(touchedEdge, touchedEdge.stackId),
      normalizeEdge(peerEdge, peerEdge.stackId),
      declarations.antisymmetricPredicates,
    )
  ) {
    return false;
  }
  return isDeclaredMultiValued(touchedEdge.type, declarations.multiValuedPredicates);
}

/**
 * Evaluates the candidates the ceiling admits, skipping the ones a declaration settles.
 *
 * The ceiling is applied first, so the spend bound is a bound on REQUESTS. Suppression
 * comes second and is the one skip this module performs without asking anybody: a
 * DISTINCT-OBJECT pair the caller declared multi-valued is a structural non-contradiction,
 * and the guards would override whatever the model answered, so the request would buy
 * nothing. It is a DECLARATION rather than a heuristic, which is why it is not a confidence
 * threshold in disguise and why it cannot quietly hide a broken guard: a caller who has
 * declared nothing suppresses nothing.
 *
 * The precedence is the guards' own: a predicate the caller declared single-valued is
 * NEVER skipped here, even when the same name also appears on the multi-valued list,
 * because `exclusivePredicates` wins. A same-object pair is never skipped either — the
 * cardinality branch is about distinct objects (`suppressesAsMultiValued`).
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
  const spendable = admitted.filter((candidate) => !suppressesAsMultiValued(candidate, deps));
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
  // Two reasons to judge nothing, and one answer: the switch is off, or the compile touched no
  // entity at all. Both must leave the neighbourhood UNOPENED — a diff with nothing touched makes
  // every candidate impossible (retrieval drops every edge whose endpoints were not written), so
  // the query would be a round-trip bought only to be discarded. Neither is a behaviour change for
  // a diff that DID touch something: retrieval alone decides nothing about a pair.
  if (!deps.config.enabled || input.change.touchedEntityIds.length === 0) {
    return nothingAssessed(deps.config.maxPairs, minConfidence);
  }
  const edges = await input.source.edgesFor(input.change);
  const selection = selectCandidatePairs(edges, input.change, {
    maxPairs: deps.config.maxPairs,
    antisymmetricRelationshipTypes: input.antisymmetricRelationshipTypes ?? [],
  });
  const evaluation = await evaluateAdmitted(selection.candidates, {
    client: deps.client,
    model: deps.model,
    maxPairs: deps.config.maxPairs,
    ...(deps.selectEvidence === undefined ? {} : { selectEvidence: deps.selectEvidence }),
    ...(deps.evidenceIds === undefined ? {} : { evidenceIds: deps.evidenceIds }),
    exclusivePredicates: deps.config.exclusivePredicates,
    multiValuedPredicates: deps.config.multiValuedPredicates,
    antisymmetricPredicates: input.antisymmetricRelationshipTypes ?? [],
  });
  // The node pass comes after the edge pass so the report's order is one composition of two
  // deterministic lists rather than a function of which source answered first.
  const nodes = await runNodePass(input, deps, deps.evidenceIds ?? []);
  const gate = gateBySeverity(evaluation.assessments, minConfidence);
  const nodeGate = gateBySeverity(nodes.assessments, minConfidence);
  return {
    assessments: gate.findings,
    nodeAssessments: nodeGate.findings,
    evaluations: billedEvaluations(gate.decisions, nodeGate.decisions),
    truncation: truncationOf(selection),
    nodeTruncation: truncationOf(nodes.selection),
    suppressedCandidates: evaluation.suppressedCandidates,
    severity: mergeSeverity(gate.record, nodeGate.record),
  };
}

/**
 * Evaluates retrieved NODE candidates, one classifier request each (S2, S3).
 *
 * The request goes through `assessSemanticConflict` with the same dependencies the edge pass uses:
 * a node claim is a claim, so the guards, the policy and the reconciliation apply unchanged, and
 * the only thing this function decides is which two claims are asked about.
 *
 * Sequential for the reason the edge loop is: the count of requests must equal the count of
 * candidates, and the report's order must be the retrieved order. `exclusivePredicates` and
 * `multiValuedPredicates` are deliberately NOT forwarded — both are declarations about a
 * relationship TYPE, and a node claim's predicate is its declared class, so passing them would
 * answer a question about predicates nobody declared.
 *
 * @param candidates - The node candidates the ceiling admitted, in report order.
 * @param deps - The classifier's dependencies, already built for this run.
 * @param evidenceIds - The caller's already-validated evidence ids.
 * @returns One assessment per candidate, in candidate order.
 */
async function assessNodeCandidates(
  candidates: readonly NodeCandidate[],
  deps: SemanticAssessmentDeps,
  evidenceIds: readonly string[],
): Promise<readonly NodeCandidateAssessment[]> {
  const assessments: NodeCandidateAssessment[] = [];
  for (const candidate of candidates) {
    const assessment = await assessSemanticConflict(
      { claimA: candidate.left, claimB: candidate.right, evidenceIds },
      deps,
    );
    assessments.push({ candidate, assessment });
  }
  return assessments;
}

/**
 * The classifier's dependencies of one whole run, shared by the edge and the node passes.
 *
 * @param deps - The run's dependencies.
 * @returns The dependencies `assessSemanticConflict` expects.
 */
function runClassifierDeps(deps: RunContradictionEngineDeps): SemanticAssessmentDeps {
  return {
    client: deps.client,
    model: deps.model,
    ...(deps.selectEvidence === undefined ? {} : { selectEvidence: deps.selectEvidence }),
  };
}

/** What the node pass produced: the assessments, and the selection the budget is read from. */
interface NodePass {
  /** One assessment per candidate the classifier was asked about, in candidate order. */
  readonly assessments: readonly NodeCandidateAssessment[];
  /** What retrieval selected, so the node budget can be reported beside the edge one. */
  readonly selection: NodeCandidateSelection;
}

/**
 * Retrieves and judges the change set's node candidates (S2, S3).
 *
 * The projection and the declared classes come from `node-candidates.ts`; this function owns only
 * the order — retrieve, then ask — which is the order the edge pass keeps and the reason a diff
 * with no node candidate costs no request.
 *
 * The cap is the ONE the configuration carries, the same value the edge pass is given, because
 * `LLMWIKI_CONTRADICTION_MAX_PAIRS` names pairs and not edge pairs: a ceiling that bounded one pass
 * would let a configured `1` buy an edge pair plus a full default node allowance. An unset variable
 * leaves the configuration at `DEFAULT_MAX_CANDIDATE_PAIRS`, which is also the default
 * `node-candidates.ts` applies to an optionless call, so the engine and a direct caller resolve one
 * number and there is no second default that could drift away from it.
 *
 * @param input - The change set and the caller's projected nodes and vocabulary.
 * @param deps - The run's dependencies, whose configuration carries the cap and whose client and
 *   model every request carries.
 * @param evidenceIds - The caller's already-validated evidence ids.
 * @returns The assessments and the selection they came from.
 */
async function runNodePass(
  input: RunContradictionEngineInput,
  deps: RunContradictionEngineDeps,
  evidenceIds: readonly string[],
): Promise<NodePass> {
  const selection = selectNodeCandidates(
    input.nodes ?? [],
    input.change,
    input.classVocabulary,
    { maxPairs: deps.config.maxPairs },
  );
  const assessments = await assessNodeCandidates(
    selection.candidates,
    runClassifierDeps(deps),
    evidenceIds,
  );
  return { assessments, selection };
}

/**
 * The billed evaluations of one run, in pass order, each carrying the gate's decision (S3).
 *
 * Two compositions and not one merged list, because the report's order is edge pass then node pass
 * and the two passes produce different candidate shapes; what they share is the assessment, which
 * is what the verdict store records.
 *
 * @param edges - The edge pass's assessments, gated.
 * @param nodes - The node pass's assessments, gated.
 * @returns One row per candidate the classifier was asked about.
 */
function billedEvaluations(
  edges: readonly GateDecision<CandidateAssessment>[],
  nodes: readonly GateDecision<NodeCandidateAssessment>[],
): readonly BilledEvaluation[] {
  return [
    ...edges.map(({ row, reported }) => ({
      kind: "edge-pair" as const,
      candidate: row.candidate,
      assessment: row.assessment,
      reported,
    })),
    ...nodes.map(({ row, reported }) => ({
      kind: row.candidate.kind,
      candidate: row.candidate,
      assessment: row.assessment,
      reported,
    })),
  ];
}

/**
 * Folds the two passes' gate records into the ONE record a run reports.
 *
 * The gate is the same gate applied to both pair sources, so the run's report is their sum: a
 * caller told "three assessments, two reported" must not be reading the edge half alone.
 *
 * @param gate - The edge pass's record.
 * @param nodeGate - The node pass's record.
 * @returns The record for the whole run; identical to `gate` when no node candidate existed.
 */
function mergeSeverity(
  gate: SeverityGateRecord,
  nodeGate: SeverityGateRecord,
): SeverityGateRecord {
  return {
    minConfidence: gate.minConfidence,
    assessedFindings: gate.assessedFindings + nodeGate.assessedFindings,
    keptFindings: gate.keptFindings + nodeGate.keptFindings,
    droppedFindings: gate.droppedFindings + nodeGate.droppedFindings,
  };
}

/**
 * The budget record of one retrieval, from what the cap admitted and what it removed.
 *
 * @param selection - The candidates the ordering produced and the cap admitted.
 * @returns The record, whose counts reconcile by construction.
 */
function truncationOf(selection: {
  readonly candidates: readonly unknown[];
  readonly totalCandidates: number;
  readonly maxPairs: number;
  readonly droppedByClass?: DroppedByClass;
}): CandidateTruncation {
  const dropped = selection.totalCandidates - selection.candidates.length;
  return {
    maxPairs: selection.maxPairs,
    totalCandidates: selection.totalCandidates,
    keptCandidates: selection.candidates.length,
    droppedCandidates: dropped,
    // The NODE pass has no decidable class — a node-ontology pair compares a node against its
    // class declaration, and no declaration on a row settles it — so its drop is undecidable by
    // construction rather than by a default that hides a fact. The edge pass always answers.
    droppedByClass: selection.droppedByClass ?? { decidable: 0, undecidable: dropped },
  };
}
