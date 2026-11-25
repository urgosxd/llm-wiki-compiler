/**
 * @file packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.ts
 * @description The lint rule over the contradiction engine: one contradiction the engine reports
 * becomes one KG finding, carrying an explicit `HIGH` threat and the report's own stable id
 * (S1, S2, S3, S6).
 *
 * ## Why `HIGH` is WRITTEN here rather than derived
 *
 * `threatForSeverity` (`packages/foundation/src/lint-threat.ts:94-98`) maps `info` to `LOW` and
 * both `warning` and `error` to `MEDIUM`; it has NO `HIGH` arm, and this unit may not add one —
 * widening it would silently promote every existing `warning` rule at once. So the blocking tier
 * arrives the way `kg.relationship-cycle` declares it (`core/lint/graph-cycles.ts:129`): a rule
 * that writes `threat: "HIGH"` on its own findings. `threatOf` then reads the written threat and
 * `lintVerdict` turns it into a `review`, which is the whole reason an ingest can be refused for a
 * contradiction.
 *
 * ## Why the tier is `provider-judgement`
 *
 * The finding records what a MODEL asserted about two stored edges. Two runs over the same graph can
 * disagree, because a vendor answered them separately — that is what the tier field exists to say,
 * and it is the first rule in this package to answer anything but `deterministic`. `engine` is
 * `semantic` for the same reason: the reasoning system was judgement, not a declared constraint.
 *
 * ## Why the id is stable, and what it may not depend on
 *
 * `stampFindingIds` derives the id from `[stackId, rule, class, subject, message, occurrence]`, and
 * this module supplies a subject from the pair's own key (`stackId|subject|predicate|objectA|objectB`,
 * order-independent, built by `candidates.ts`) and a message built from the two stored edges only.
 * Neither carries a timestamp, a retrieval position, nor the vendor's `confidence` or explanation:
 * a model that answered 0.91 and then 0.88 about the same pair describes the SAME contradiction, and
 * an id that moved with the number would stop naming it (S6).
 *
 * ## Why an unconfigured engine answers `[]` before anything else
 *
 * The engine bills one request per candidate and `createJevHttpClientFromEnv` throws when no
 * credential is configured, so the rule's first statement is the unconfigured case: no runtime, or
 * the engine switch off, means NO findings and NO retrieval. Nothing is caught, nothing is matched
 * on an error message, and the neighbourhood port is never opened — which the suite measures on the
 * port's own read counter (S4).
 *
 * The same guard is stated as an OUTCOME by {@link assessSemanticContradictions}, which is what a
 * caller that has to report WHY it has no findings reads: an unconfigured deployment is not the
 * same fact as a graph that was judged and cleared, and a caller holding only `[]` cannot tell them
 * apart. There is one guard and two projections of it, never two guards.
 *
 * Read-only (S1): the retrieval and the verdict are `select`s and one HTTP call; nothing is written.
 */
import type { GraphChange, RelationshipEdge } from "../contradiction/types.js";
import type { RelationshipEdgeSource } from "../contradiction/neighbourhood.js";
import { relationshipEdgesOnTransaction } from "../contradiction/neighbourhood-on-transaction.js";
import { runContradictionEngine } from "../contradiction/evaluate.js";
import type { CandidateAssessment, CandidateTruncation } from "../contradiction/evaluate.js";
import type { TransactionRunner } from "../../db.js";
import { bindCallerStack } from "../stack_resolver.js";
import type { ContradictionCandidate } from "../contradiction/types.js";
import type { ContradictionRuntime } from "./contradiction-runtime.js";
import { stampFindingIds } from "./finding-id.js";
import { compareText } from "./findings.js";
import type { KgFinding, KgIdentifiedFinding } from "./findings.js";

/** The rule id a consumer filters on. */
export const KG_SEMANTIC_CONTRADICTION_RULE = "kg.semantic-contradiction";

/** How two statements in one message are separated: a conjunction, never a comma list. */
const STATEMENT_SEPARATOR = " and ";

/** What one run of the rule needs besides the change set. */
export interface SemanticContradictionDeps {
  /** Where the compile's neighbourhood is read from — the port, injected so this module opens none. */
  readonly source: RelationshipEdgeSource;
  /** The engine's client, model and switch, or `undefined` when JEV is unconfigured (S4). */
  readonly runtime?: ContradictionRuntime | undefined;
  /** Predicates the caller declares multi-valued; absent means unknown cardinality (S15). */
  readonly multiValuedPredicates?: readonly string[];
}

/**
 * One edge as a reader recognizes it: names when the source supplied them, ids when it did not.
 *
 * @param edge - One stored assertion.
 * @returns Its subject and object, quoted, with the predicate between them.
 */
function statementOf(edge: RelationshipEdge): string {
  const subject = edge.fromName ?? edge.fromEntityId;
  const object = edge.toName ?? edge.toEntityId;
  return `"${subject}" ${edge.type} "${object}"`;
}

/**
 * The identity a reader recognizes: the subject the two assertions share.
 *
 * @param candidate - The pair.
 * @returns The subject's name, or its row id when the source resolved no name.
 */
function subjectOf(candidate: ContradictionCandidate): string {
  return candidate.touchedEdge.fromName ?? candidate.touchedEdge.fromEntityId;
}

/**
 * The sentence one contradiction reports, built from the two STORED edges only.
 *
 * The two statements are sorted by code unit, so the sentence is a property of the pair rather than
 * of the order retrieval happened to return — which is what keeps the derived id stable (S6).
 *
 * @param candidate - The pair the classifier judged contradictory.
 * @returns The message.
 */
function messageOf(candidate: ContradictionCandidate): string {
  const statements = [statementOf(candidate.touchedEdge), statementOf(candidate.peerEdge)].sort(
    compareText,
  );
  return (
    `relationship type "${candidate.touchedEdge.type}" makes two assertions about ` +
    `"${subjectOf(candidate)}" that the semantic classifier judged a direct contradiction: ` +
    statements.join(STATEMENT_SEPARATOR)
  );
}

/**
 * Projects one kept assessment into the rule's finding.
 *
 * @param row - The pair and the classifier's assessment of it.
 * @returns The finding, with the tier, the engine and the `HIGH` threat this rule declares.
 */
function findingOf(row: CandidateAssessment): KgFinding {
  return {
    rule: KG_SEMANTIC_CONTRADICTION_RULE,
    // The wiki's vocabulary for "bad if true"; the blocking tier is the `threat` below, never this.
    severity: "error",
    tier: "provider-judgement",
    class: "relationship",
    // The pair's own order-independent identity, so the id names the contradiction and not a row.
    subject: row.candidate.key,
    message: messageOf(row.candidate),
    engine: "semantic",
    // The finding states what two STORED assertions cannot both be; it claims nothing about a value
    // the graph did not store, so absence is not evidence for it.
    assumption: "open-world",
    threat: "HIGH",
  };
}

/**
 * The reason an unconfigured engine reports instead of findings (S4).
 *
 * A constant rather than a literal at each site, because it travels: the compile's report, its
 * response and the suite that pins the outcome all name the same string.
 */
export const CONTRADICTION_ENGINE_UNCONFIGURED = "engine-unconfigured";

/**
 * What one run of the rule produced: the findings and the budget record, or why it produced none.
 *
 * Discriminated rather than `findings | undefined`, for the reason `VerdictOutcome` states in
 * `routes/ingest/verdict-gate.ts`: "the engine reported no contradiction" and "the engine never
 * ran" used to travel as the same empty list, and a caller that has to tell a user which happened
 * cannot read the difference out of a value neither state carries.
 */
export type SemanticContradictionOutcome =
  | {
      /** The engine ran: these are the findings the severity gate kept, and what the budget did. */
      readonly kind: "assessed";
      readonly findings: readonly KgIdentifiedFinding[];
      readonly truncation: CandidateTruncation;
    }
  | {
      /** The engine never ran, and this is the one reason this module can answer for it. */
      readonly kind: "not-assessed";
      readonly reason: typeof CONTRADICTION_ENGINE_UNCONFIGURED;
    };

/**
 * Runs the contradiction engine over one compile's change set and reports what it found.
 *
 * The truncation record travels with the findings because a caller that reports an assessment owes
 * its user the difference between "this diff holds no contradiction" and "the pair ceiling stopped
 * before the whole diff was judged": `totalCandidates = keptCandidates + droppedCandidates` holds,
 * so the caller can say how much of the change set was never asked about.
 *
 * @param change - The diff the compile produced; the engine's ONLY input (S2).
 * @param deps - The neighbourhood port and the engine's runtime, absent when unconfigured (S4).
 * @returns The findings the severity gate kept and the budget record; or `not-assessed` with the
 *   unconfigured reason, in which case the neighbourhood port was never opened.
 */
export async function assessSemanticContradictions(
  change: GraphChange,
  deps: SemanticContradictionDeps,
): Promise<SemanticContradictionOutcome> {
  const runtime = deps.runtime;
  // S4: unconfigured JEV, or the engine's switch off, means the rule is ABSENT — and the
  // neighbourhood is never read, so an unconfigured deployment pays neither a query nor a request.
  if (runtime === undefined || !runtime.config.enabled) {
    return { kind: "not-assessed", reason: CONTRADICTION_ENGINE_UNCONFIGURED };
  }
  const result = await runContradictionEngine(
    { change, source: deps.source },
    {
      config: runtime.config,
      client: runtime.client,
      model: runtime.model,
      ...(deps.multiValuedPredicates === undefined
        ? {}
        : { multiValuedPredicates: deps.multiValuedPredicates }),
    },
  );
  return {
    kind: "assessed",
    findings: stampFindingIds(change.stackId, result.assessments.map(findingOf)),
    truncation: result.truncation,
  };
}

/**
 * The findings alone, for a caller that has nothing to report about the run itself.
 *
 * One body, two entry points: this is a projection of {@link assessSemanticContradictions}, never a
 * second copy of the unconfigured guard, so a caller reading `[]` and a caller reading
 * `not-assessed` can never disagree about whether the engine ran.
 *
 * @param change - The diff the compile produced; the engine's ONLY input (S2).
 * @param deps - The neighbourhood port and the engine's runtime, absent when unconfigured (S4).
 * @returns One finding per contradiction the severity gate kept, each carrying its own id; an empty
 *   list when the engine is unconfigured, switched off, or the neighbourhood holds no contradiction.
 */
export async function detectSemanticContradictions(
  change: GraphChange,
  deps: SemanticContradictionDeps,
): Promise<readonly KgIdentifiedFinding[]> {
  const outcome = await assessSemanticContradictions(change, deps);
  return outcome.kind === "assessed" ? outcome.findings : [];
}

/**
 * Why an ingest-path assessment was not produced.
 *
 * Three tags and not a prose sentence, because the three are answered differently: an unconfigured
 * engine is a deployment fact nobody has to fix, a failed assessment is a fault to look at, and an
 * exhausted ceiling is a configuration to raise. {@link ContradictionNotAssessed.detail} carries the
 * vendor's own words where they exist, so the tag stays stable enough to branch on.
 */
export type ContradictionNotAssessedReason =
  | typeof CONTRADICTION_ENGINE_UNCONFIGURED
  | "assessment-failed"
  | "budget-exhausted";

/** An assessment that ran: these are its findings, and how much of the diff the ceiling dropped. */
export interface ContradictionAssessedFindings {
  /** The findings the severity gate kept, each already carrying its stable `kgf:` id. */
  readonly kind: "assessed";
  /** The findings themselves. An empty list means judged and CLEAR, never "not looked at". */
  readonly findings: readonly KgIdentifiedFinding[];
  /** Candidate pairs the ceiling removed before they were judged: a PARTIAL assessment says so. */
  readonly truncated: number;
}

/** An assessment that did not run, or did not run to a result, and why. */
export interface ContradictionNotAssessed {
  /** Discriminant against {@link ContradictionAssessedFindings}. */
  readonly kind: "not-assessed";
  /** Which degrade class stopped it. */
  readonly reason: ContradictionNotAssessedReason;
  /** The failure text or the budget arithmetic; absent when the reason needs no detail. */
  readonly detail?: string;
}

/** What one ingest-path assessment produced: the findings, or the reason there are none. */
export type ContradictionAssessment = ContradictionAssessedFindings | ContradictionNotAssessed;

/** What the ingest path owns and the rule needs: the engine's runtime and a transaction opener. */
export interface CommittedAssessmentDeps {
  /** The engine's runtime, or `undefined` when the deployment configured none (S4). */
  readonly runtime?: ContradictionRuntime | undefined;
  /** How this deployment opens a short transaction; used for the neighbourhood read ONLY. */
  readonly run: TransactionRunner;
}

/**
 * The ingress-path entry point: assess one COMMITTED change set with no transaction across a call.
 *
 * ## Why this is not `detectSemanticContradictions`
 *
 * The ingest path has two requirements the bare rule does not: the neighbourhood must be read from
 * a transaction the caller does not already hold (the compile's write transaction has closed by
 * then), and the failure of a BILLED call must be reported rather than thrown, because the document
 * is already committed and an exception would turn a vendor outage into a failed compile of a
 * stored document. Both are answered here, and the assessment itself is the same one.
 *
 * ## How the read is separated from the billed calls
 *
 * The engine retrieves before it evaluates: `runContradictionEngine` awaits `source.edgesFor(change)`
 * ONCE and only then asks the classifier per candidate (`evaluate.ts`). The source below therefore
 * opens its own short read transaction inside `edgesFor` and finishes it before returning, so no
 * lock and no connection is held across a network call (S44). The tenant is bound on that read
 * because a fresh transaction carries no `app.stack_id` and every detector query hits a FORCE-RLS
 * table: an unbound read would answer an empty neighbourhood and clear a graph it never inspected.
 *
 * This function writes nothing. The findings it returns are the caller's to persist, in whatever
 * transaction it already has open.
 *
 * @param change - The committed change set: the Stack and the entity rows the compile wrote.
 * @param deps - The engine's runtime and the runner that opens the read transaction.
 * @returns The findings and the budget record, or `not-assessed` with one of the three reasons.
 */
export async function assessCommittedContradictions(
  change: GraphChange,
  deps: CommittedAssessmentDeps,
): Promise<ContradictionAssessment> {
  try {
    const assessed = await assessSemanticContradictions(change, {
      source: edgesInShortTransaction(deps.run),
      ...(deps.runtime === undefined ? {} : { runtime: deps.runtime }),
    });
    if (assessed.kind === "not-assessed") return assessed;
    const { truncation } = assessed;
    // The ceiling removed EVERY candidate: nothing was judged, and "assessed with no findings"
    // would be a clear verdict over a diff the engine never looked at.
    if (truncation.droppedCandidates > 0 && truncation.keptCandidates === 0) {
      return { kind: "not-assessed", reason: "budget-exhausted", detail: budgetDetail(truncation) };
    }
    return { kind: "assessed", findings: assessed.findings, truncated: truncation.droppedCandidates };
  } catch (error) {
    // Every failure on this stage is REPORTED: never rethrown, and never read as zero findings.
    return { kind: "not-assessed", reason: "assessment-failed", detail: failureDetail(error) };
  }
}

/**
 * The engine's neighbourhood source, reading its edges in a transaction of its own.
 *
 * `edgesFor` is called once, before the first billed request, so the transaction opened here is
 * finished by the time the classifier is asked anything. A caller already inside a transaction
 * passes `relationshipEdgesOnTransaction(tx)` directly instead.
 *
 * @param run - How this deployment opens a short transaction.
 * @returns The port, with the tenant bound for each read.
 */
function edgesInShortTransaction(run: TransactionRunner): RelationshipEdgeSource {
  return {
    edgesFor: (change) =>
      run(async (tx) => {
        await bindCallerStack(tx, change.stackId, null);
        return relationshipEdgesOnTransaction(tx).edgesFor(change);
      }),
  };
}

/**
 * The arithmetic behind a ceiling that admitted nothing, spelled once so the report and its test
 * read the same sentence.
 *
 * @param truncation - What the budget admitted and what it removed.
 * @returns The detail a `budget-exhausted` outcome carries.
 */
function budgetDetail(truncation: CandidateTruncation): string {
  return (
    `the pair ceiling (maxPairs ${String(truncation.maxPairs)}) admitted none of this diff's ` +
    `${String(truncation.totalCandidates)} candidate pairs`
  );
}

/**
 * One failure's own words, kept verbatim so the reason a caller reports is the reason that happened.
 *
 * @param error - What was thrown.
 * @returns The message of an `Error`, or the value stringified.
 */
function failureDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
