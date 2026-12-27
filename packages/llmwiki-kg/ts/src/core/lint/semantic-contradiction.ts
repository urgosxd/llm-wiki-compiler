/**
 * @file packages/llmwiki-kg/ts/src/core/lint/semantic-contradiction.ts
 * @description The lint rule over the contradiction engine: one contradiction the engine reports
 * becomes one KG finding, carrying the severity and threat the model's own judgement implies and the
 * model's confidence, classification, band and explanation (S1, S2, S3, S6).
 *
 * ## The blocking tier is DERIVED now, and this module only applies it
 *
 * Both axes used to be literals here: every judged contradiction was `error` and blocking, whatever
 * the model answered, so the Score answer and the confidence were paid for, carried this far and
 * thrown away. `threatForSeverity` (`packages/foundation/src/lint-threat.ts`) has no blocking arm
 * and this unit may not add one — widening it would promote every existing `warning` rule at once —
 * so a rule still states the tier on its own findings rather than inheriting it. What changed is
 * WHERE the value comes from: {@link judgedThreat} (`./semantic-judgement.ts`) reads the band the
 * model answered for the severity and the confidence it answered for the blocking arm, and
 * {@link axesOf} below spreads the result onto every finding these rules produce. A judgement the
 * model called a wording difference is reported and does not block; one it called a contradiction it
 * was confident about still does, which is what keeps `lintVerdict`'s `review` meaningful instead of
 * constant.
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
 * apart. There is one guard and one projection of it, never two guards.
 *
 * Read-only (S1): the retrieval and the verdict are `select`s and one HTTP call; nothing is written.
 */
import type { GraphChange, RelationshipEdge } from "../contradiction/types.js";
import type { RelationshipEdgeSource } from "../contradiction/neighbourhood.js";
import { affectedRowsOfNodePair, affectedRowsOfPair } from "../contradiction/affected-rows.js";
import type { AffectedRowInput } from "../contradiction/affected-rows.js";
import {
  entityNodesOnTransaction,
  relationshipEdgesOnTransaction,
} from "../contradiction/neighbourhood-on-transaction.js";
import { runContradictionEngine } from "../contradiction/evaluate.js";
import type {
  BilledEvaluation,
  BilledEvaluationKind,
  CandidateAssessment,
  CandidateTruncation,
  NodeCandidateAssessment,
} from "../contradiction/evaluate.js";
import type { GraphNode, NodeCandidate, NodeClassVocabulary } from "../contradiction/node-candidates.js";
import type { TransactionRunner } from "../../db.js";
import { bindCallerStack } from "../stack_resolver.js";
import type { ContradictionCandidate } from "../contradiction/types.js";
import type { ContradictionRuntime } from "./contradiction-runtime.js";
import { stampFindingIds } from "./finding-id.js";
import { compareText } from "./findings.js";
import type { KgFinding, KgIdentifiedFinding } from "./findings.js";
import type { Threat } from "@repo/foundation";
import { judgedThreat } from "./semantic-judgement.js";
import { assessmentFailureCauseOf } from "./assessment-failure-cause.js";
import type { ContradictionFailureCause } from "./assessment-failure-cause.js";
import type { ContradictionVerdictInput } from "./contradiction-verdict-store.js";
import type { SemanticClassification, SemanticConflictAssessment } from "../semantic/types.js";
import type { SeverityGateRecord } from "../contradiction/severity.js";

/** The rule id a consumer filters on. */
export const KG_SEMANTIC_CONTRADICTION_RULE = "kg.semantic-contradiction";

/** The rule id of a contradiction between a node and its declared class (S3). */
export const KG_SEMANTIC_TYPE_MISMATCH_RULE = "kg.semantic-type-mismatch";

/** How two statements in one message are separated: a conjunction, never a comma list. */
const STATEMENT_SEPARATOR = " and ";

/** What one run of the rule needs besides the change set. */
interface SemanticContradictionDeps {
  /** Where the compile's neighbourhood is read from — the port, injected so this module opens none. */
  readonly source: RelationshipEdgeSource;
  /** The engine's client, model and switch, or `undefined` when JEV is unconfigured (S4). */
  readonly runtime?: ContradictionRuntime | undefined;
  /** The change set's entity rows, when the caller projected them; absent means no node rules (S1). */
  readonly nodes?: readonly GraphNode[];
  /**
   * Where the entity rows are READ when the caller holds no projection.
   *
   * The compile path cannot supply `nodes`: a name and a class live in a row, and the change set
   * carries row ids. The read is deferred to here rather than performed by the caller so it runs
   * AFTER the unconfigured guard — an engine that will not run must open no transaction — and on
   * the same short read as the edges.
   */
  readonly readNodes?: (change: GraphChange) => Promise<readonly GraphNode[]>;
  /** The Stack's declared classes; absent means no `node-ontology` pair can be formed (S3). */
  readonly classVocabulary?: NodeClassVocabulary;
  /** The Stack's declared antisymmetric relationship types, forwarded to the candidate selector. */
  readonly antisymmetricRelationshipTypes?: readonly string[];
}

/**
 * The force suffix one stored assertion carries, when the row states any.
 *
 * Two edges differing only in force render as two different assertions, so the sentence can name
 * what tells them apart. Each axis falls back to `unstated` when the row stored only the other;
 * a row that states neither carries NO suffix, keeping the shape the statement had before force
 * was rendered at all.
 *
 * @param edge - One stored assertion.
 * @returns The bracketed `[polarity/modality]` suffix, or the empty string when no force is stored.
 */
function forceSuffixOf(edge: RelationshipEdge): string {
  if (edge.polarity === undefined && edge.modality === undefined) return "";
  return ` [${edge.polarity ?? "unstated"}/${edge.modality ?? "unstated"}]`;
}

/**
 * One edge as a reader recognizes it: names when the source supplied them, ids when it did not.
 *
 * @param edge - One stored assertion.
 * @returns Its subject and object, quoted, with the predicate and any stored force.
 */
function statementOf(edge: RelationshipEdge): string {
  const subject = edge.fromName ?? edge.fromEntityId;
  const object = edge.toName ?? edge.toEntityId;
  return `"${subject}" ${edge.type} "${object}"${forceSuffixOf(edge)}`;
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
 * The relation phrase a finding's sentence names for the classification the gate kept.
 *
 * `direct_contradiction` keeps the exact wording existing ids and tests pin; a
 * `partial_conflict` says what it is instead of overstating it as a contradiction (S1).
 */
const JUDGED_RELATION: Readonly<Record<SemanticClassification, string>> = Object.freeze({
  compatible: "a compatible difference",
  equivalent: "an equivalent statement",
  direct_contradiction: "a direct contradiction",
  temporal_change: "a temporal change",
  context_mismatch: "a context mismatch",
  partial_conflict: "a partial conflict",
  inverted_ordering: "an inverted ordering",
  insufficient_information: "an under-specified pair",
});

/**
 * The sentence one contradiction reports, built from the two STORED edges only.
 *
 * The two statements are sorted by code unit, so the sentence is a property of the pair rather than
 * of the order retrieval happened to return — which is what keeps the derived id stable (S6).
 *
 * @param candidate - The pair the classifier judged.
 * @param classification - The classification the gate kept for it.
 * @returns The message.
 */
function messageOf(candidate: ContradictionCandidate, classification: SemanticClassification): string {
  const statements = [statementOf(candidate.touchedEdge), statementOf(candidate.peerEdge)].sort(
    compareText,
  );
  return (
    `relationship type "${candidate.touchedEdge.type}" makes two assertions about ` +
    `"${subjectOf(candidate)}" that the semantic classifier judged ` +
    `${JUDGED_RELATION[classification]}: ${statements.join(STATEMENT_SEPARATOR)}`
  );
}

/**
 * A finding whose blocking class is DECLARED rather than inherited from a default.
 *
 * `KgFinding.threat` stays optional because the deterministic detectors legitimately assign no tier
 * and say so by omitting the field. A JUDGEMENT never has that excuse: `judgedThreat`
 * (`./semantic-judgement.js`) answers `HIGH` or `MEDIUM` from the model's own band and confidence, so
 * every finding these rules compose carries a tier. This alias states that fact in the type instead
 * of leaving it to a reader's memory, and the write boundary (`./contradiction-store.js`) requires it.
 */
export type JudgedFinding = KgFinding & { readonly threat: Threat };

/** One judged finding as the report serves it: its declared tier, plus the id its content earns. */
type IdentifiedJudgedFinding = JudgedFinding & { readonly id: string };

/**
 * Projects one kept assessment into the rule's finding.
 *
 * @param row - The pair and the classifier's assessment of it.
 * @returns The finding, with the tier, the engine, and the severity and threat the judgement implies.
 */
export function findingOf(row: CandidateAssessment): JudgedFinding {
  return {
    rule: KG_SEMANTIC_CONTRADICTION_RULE,
    ...axesOf(row.assessment),
    tier: "provider-judgement",
    class: "relationship",
    // The pair's own order-independent identity, so the id names the contradiction and not a row.
    subject: row.candidate.key,
    message: messageOf(row.candidate, row.assessment.classification),
    engine: "semantic",
    // The finding states what two STORED assertions cannot both be; it claims nothing about a value
    // the graph did not store, so absence is not evidence for it.
    assumption: "open-world",
  };
}

/**
 * The axes a judged finding inherits from the assessment that produced it (S3).
 *
 * One composition, shared by the edge rule and the node rule: the severity and the threat are
 * DERIVED from the model's band and confidence (`./semantic-judgement.js`), and the band, the
 * classification, the confidence and the explanation travel as the model's own words so a reader —
 * and the store — can weigh the judgement instead of taking a literal's word for it.
 *
 * `threat` is re-declared REQUIRED over the `Pick` because `KgFinding`'s own field is optional for the
 * deterministic rules' sake; `judgedThreat` always answers one, and the write boundary needs to see
 * that in the type rather than re-check it at runtime after a write.
 *
 * @param judgement - The classifier's assessment of one pair.
 * @returns The axes, ready to spread into a `KgFinding`.
 */
function axesOf(judgement: SemanticConflictAssessment): Pick<
  KgFinding,
  "severity" | "confidence" | "classification" | "severityBand" | "explanation"
> & { readonly threat: Threat } {
  return {
    ...judgedThreat(judgement),
    confidence: judgement.confidence,
    classification: judgement.classification,
    severityBand: judgement.severityBand,
    explanation: judgement.explanation,
  };
}

/**
 * The sentence one node pair reports, built from the two STORED claims only.
 *
 * Sorted by code unit like the edge message, so the same pair states the same sentence on every
 * run: the finding's id is derived from this text, and a model's confidence never enters it.
 *
 * @param candidate - The pair the classifier judged.
 * @param classification - The classification the gate kept for it.
 * @returns The message.
 */
function nodeMessageOf(candidate: NodeCandidate, classification: SemanticClassification): string {
  const statements = [candidate.left.statement, candidate.right.statement].sort(compareText);
  const subject =
    `entity "${candidate.leftName}" is declared "${candidate.left.predicate}", which its class ` +
    `declaration contradicts`;
  return (
    `${subject}: the semantic classifier judged these statements ` +
    `${JUDGED_RELATION[classification]}: ${statements.join(STATEMENT_SEPARATOR)}`
  );
}

/**
 * Projects one kept NODE assessment into the rule's finding (S3).
 *
 * The node rule walks the entity table, so it carries `class: "entity"` — a count that mixes it
 * with the relationship rule's findings would be a number whose unit is unknown. Its subject is
 * the single entity whose stored class its own declaration contradicts; a human acts on one
 * entity, and naming a peer would send them looking for a node that no longer exists.
 *
 * @param row - The node pair and the classifier's assessment of it.
 * @returns The finding, with the tier, the engine, and the severity and threat the judgement implies.
 */
export function nodeFindingOf(row: NodeCandidateAssessment): JudgedFinding {
  const { candidate } = row;
  return {
    rule: KG_SEMANTIC_TYPE_MISMATCH_RULE,
    ...axesOf(row.assessment),
    tier: "provider-judgement",
    class: "entity",
    subject: candidate.leftName,
    message: nodeMessageOf(candidate, row.assessment.classification),
    engine: "semantic",
    // A stored class is a declaration the graph made; nothing here reads an absent value as
    // evidence of anything, so the reading is open-world.
    assumption: "open-world",
  };
}

/**
 * The rule one pass's candidates would raise a finding under.
 *
 * Two passes, two rules, and the mapping is stated here because this module already owns the two
 * rule ids: a verdict row reads in the same vocabulary a finding does, so a client that has read
 * one surface can name the other without a second table of names.
 *
 * @param kind - Which pass produced the evaluation.
 * @returns The rule id that pass raises its findings under.
 */
function ruleOf(kind: BilledEvaluationKind): string {
  switch (kind) {
    case "edge-pair":
      return KG_SEMANTIC_CONTRADICTION_RULE;
    case "node-ontology":
      return KG_SEMANTIC_TYPE_MISMATCH_RULE;
  }
}

/**
 * The two relationship rows one billed evaluation was about, or two NULLs.
 *
 * ONLY `edge-pair` may name a claim, and the narrowing is the compiler's rather than a cast's: that
 * arm of {@link BilledEvaluation} carries a `ContradictionCandidate`, whose `touchedEdge` / `peerEdge`
 * are the pair the retrieval produced, so the ids are the ones that were judged and not a
 * re-derivation of them.
 *
 * The node arm is filled with NULL, deliberately. A `node-ontology` candidate's right side is the
 * literal `class:<Name>` (`contradiction/node-candidates.ts`), which is not a row of any table. An
 * id written into `claim_a_id` would join to NOTHING, silently, because the column carries no
 * foreign key and no check (it must, so a verdict can outlive the edge it judged) — and the read
 * would render the anchor as a false absence rather than as the kind it was.
 *
 * The order is the candidate's own: the touched edge is `a`, its peer is `b`. It is NOT
 * canonicalised here — the registry's `contradiction_cases` is what sorts a pair, and this column
 * records which rows were held, not which order they should be read in.
 *
 * @param row - The candidate the classifier was asked about.
 * @returns The pair's ids, or two NULLs for a node pass.
 */
function claimPairOf(row: BilledEvaluation): Pick<ContradictionVerdictInput, "claimAId" | "claimBId"> {
  return row.kind === "edge-pair"
    ? { claimAId: row.candidate.touchedEdge.id, claimBId: row.candidate.peerEdge.id }
    : { claimAId: null, claimBId: null };
}

/**
 * Projects one billed evaluation into the row the verdict store records (S3).
 *
 * Everything but the four identity and decision fields is the model's verbatim answer, and every
 * absent one becomes `null` rather than a zero: a verdict whose answer carried no band was never
 * asked the question, and `0` would read as an answer nobody gave.
 *
 * @param row - The candidate the classifier was asked about, with the gate's decision.
 * @param finding - The stored finding, when the gate kept the evaluation.
 * @returns The verdict row.
 */
function verdictOf(
  row: BilledEvaluation,
  finding: KgIdentifiedFinding | undefined,
): ContradictionVerdictInput {
  return {
    ...claimPairOf(row),
    candidateKey: row.candidate.key,
    kind: row.kind,
    rule: ruleOf(row.kind),
    classification: row.assessment.classification,
    severityBand: row.assessment.severityBand ?? null,
    confidence: row.assessment.confidence,
    sufficiency: row.assessment.sufficiency ?? null,
    explanation: row.assessment.explanation ?? null,
    becameFinding: finding !== undefined,
    findingId: finding?.id ?? null,
  };
}

/**
 * The rows one billed evaluation affects, projected off the candidate the classifier judged (S3).
 *
 * The ids are the ones the candidate already carried — a stored relationship row, a stored entity
 * row — so nothing re-reads the graph and nothing parses the change set's fingerprint, which is a
 * hash and could not answer this question anyway.
 *
 * @param evaluation - The candidate the classifier was asked about.
 * @returns The relationship ids of an edge pair, the entity ids of a node pair.
 */
function affectedRowsOf(evaluation: BilledEvaluation): readonly AffectedRowInput[] {
  return evaluation.kind === "edge-pair"
    ? affectedRowsOfPair(evaluation.candidate)
    : affectedRowsOfNodePair(evaluation.candidate);
}

/**
 * Pairs every identified finding with the rows its own evaluation affects.
 *
 * Positional because `stampFindingIds` preserves the order it was handed, and that order is the
 * `reported` subset of the evaluation list: a finding that came back without its evaluation would
 * mean the two lists disagreed, which is a defect to state rather than a case to paper over.
 *
 * @param identified - The stamped findings, in the order the evaluations produced them.
 * @param kept - The evaluations the gate kept, in that same order.
 * @returns The findings, each carrying the rows it affects.
 */
function withAffectedRows(
  identified: readonly IdentifiedJudgedFinding[],
  kept: readonly BilledEvaluation[],
): readonly ContradictionFindingRecord[] {
  return identified.map((finding, index) => {
    const evaluation = kept[index];
    if (evaluation === undefined) {
      throw new Error(`finding ${finding.id} was identified without the evaluation that made it`);
    }
    return { ...finding, affectedRows: affectedRowsOf(evaluation) };
  });
}

/**
 * The findings the severity gate kept and one verdict row per BILLED evaluation (S3).
 *
 * One pass over one list, so the finding a reader gets and the verdict the audit trail keeps can
 * never disagree about which candidate fell on which side of the gate: the kept findings are the
 * `reported` subset of the same list, in the same order, and the id each one carries is written onto
 * its verdict rather than re-derived there.
 *
 * A candidate a heuristic or a ceiling removed before the request is not in the list at all — hence
 * no verdict row: nothing was paid for it and no model judged it.
 *
 * @param stackId - The Stack the change set belongs to, which the ids are stamped with.
 * @param evaluations - Every candidate the classifier was asked about, in pass order.
 * @returns The identified findings, and the verdict rows for every evaluation.
 */
function findingsAndVerdicts(
  stackId: string,
  evaluations: readonly BilledEvaluation[],
): {
  readonly findings: readonly ContradictionFindingRecord[];
  readonly verdicts: readonly ContradictionVerdictInput[];
} {
  const kept = evaluations.filter((row) => row.reported);
  const identified = stampFindingIds(
    stackId,
    kept.map((row) => (row.kind === "edge-pair" ? findingOf(row) : nodeFindingOf(row))),
  );
  const findings = withAffectedRows(identified, kept);
  let cursor = 0;
  const verdicts = evaluations.map((row) => {
    const finding = row.reported ? findings[cursor] : undefined;
    if (row.reported) cursor += 1;
    return verdictOf(row, finding);
  });
  return { findings, verdicts };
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
type SemanticContradictionOutcome =
  | {
      /** The engine ran: these are the findings the severity gate kept, and what the budget did. */
      readonly kind: "assessed";
      readonly findings: readonly ContradictionFindingRecord[];
      readonly truncation: CandidateTruncation;
      /** What the NODE pair budget removed, reported beside the edge budget (S2, S3). */
      readonly nodeTruncation: CandidateTruncation;
      /**
       * What the severity gate withheld, and what a cardinality declaration settled for free (S3).
       *
       * `assessedFindings = keptFindings + droppedFindings` holds inside the record, so this is the
       * fact that stops a rejected candidate vanishing: before it travelled here, a pair the gate
       * dropped and a graph that disagreed nowhere produced the same empty finding list.
       */
      readonly severity: SeverityGateRecord;
      /** Candidates a caller's multi-valued declaration settled without a request. */
      readonly suppressedCandidates: number;
      /** One row per BILLED evaluation, kept or withheld, for the caller's transaction (S3). */
      readonly verdicts: readonly ContradictionVerdictInput[];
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
async function assessSemanticContradictions(
  change: GraphChange,
  deps: SemanticContradictionDeps,
): Promise<SemanticContradictionOutcome> {
  const runtime = deps.runtime;
  // S4: unconfigured JEV, or the engine's switch off, means the rule is ABSENT — and the
  // neighbourhood is never read, so an unconfigured deployment pays neither a query nor a request.
  if (runtime === undefined || !runtime.config.enabled) {
    return { kind: "not-assessed", reason: CONTRADICTION_ENGINE_UNCONFIGURED };
  }
  // The node projection: the caller's own list when it has one, the change set's rows otherwise.
  // Deferred to this point so nothing is read for an engine that will not run.
  const nodes = deps.readNodes === undefined ? deps.nodes : await deps.readNodes(change);
  const result = await runContradictionEngine(
    {
      change,
      source: deps.source,
      ...(nodes === undefined ? {} : { nodes }),
      ...(deps.classVocabulary === undefined ? {} : { classVocabulary: deps.classVocabulary }),
      ...(deps.antisymmetricRelationshipTypes === undefined
        ? {}
        : { antisymmetricRelationshipTypes: deps.antisymmetricRelationshipTypes }),
    },
    {
      config: runtime.config,
      client: runtime.client,
      model: runtime.model,
    },
  );
  // One stamping pass over the billed evaluations: the findings are the gate's kept subset of that
  // same list, so the report and the audit trail cannot disagree about a candidate.
  const { findings, verdicts } = findingsAndVerdicts(change.stackId, result.evaluations);
  return {
    kind: "assessed",
    findings,
    verdicts,
    truncation: result.truncation,
    nodeTruncation: result.nodeTruncation,
    severity: result.severity,
    suppressedCandidates: result.suppressedCandidates,
  };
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

/** One finding the contradiction engine kept, with the rows the candidate it came from affects. */
export interface ContradictionFindingRecord extends KgIdentifiedFinding {
  /**
   * The blocking class this judgement declared, REQUIRED here and optional on `KgFinding`.
   *
   * The narrowing is what the store's `insert` needs: `kg_contradiction_findings.threat` is
   * `text not null` with no default, so a row cannot hold "no tier", and the write path refuses such
   * a finding at runtime only because the type used to let one through. Declared there, the chain
   * from `judgedThreat` (`./semantic-judgement.js`, always `HIGH` or `MEDIUM`) reaches the insert
   * without a cast and without a default.
   */
  readonly threat: Threat;
  /**
   * The stored rows this finding affects, off the candidate the classifier judged (S3).
   *
   * Carried ON the finding rather than beside it, because a caller that stores the finding and a
   * caller that would quarantine its rows must be reading one value: two lists could disagree about
   * which candidate produced which finding, and that disagreement would quarantine the wrong rows.
   */
  readonly affectedRows: readonly AffectedRowInput[];
}

/** An assessment that ran: these are its findings, and how much of the diff the ceiling dropped. */
export interface ContradictionAssessedFindings {
  /** The findings the severity gate kept, each already carrying its stable `kgf:` id. */
  readonly kind: "assessed";
  /** The findings themselves. An empty list means judged and CLEAR, never "not looked at". */
  readonly findings: readonly ContradictionFindingRecord[];
  /** Candidate pairs the ceiling removed before they were judged: a PARTIAL assessment says so. */
  readonly truncated: number;
  /**
   * Candidate pairs the severity gate looked at and withheld (S3).
   *
   * The judgement was MADE and BILLED, so the finding is not missing — it was rejected, and this
   * count is the only thing that tells the two apart. Recording each rejection is a separate unit;
   * until it lands, this number is where the loss is visible.
   */
  readonly withheld: number;
  /** Candidate pairs a caller's multi-valued declaration settled without a request (S15). */
  readonly suppressed: number;
  /**
   * One row per BILLED evaluation, kept or withheld (S3).
   *
   * The findings above are the kept subset of this list, so a candidate the severity gate rejected
   * is still here — which is the whole difference between "paid for and refused" and "never asked".
   */
  readonly verdicts: readonly ContradictionVerdictInput[];
}

/** An assessment that did not run, or did not run to a result, and why. */
export interface ContradictionNotAssessed {
  /** Discriminant against {@link ContradictionAssessedFindings}. */
  readonly kind: "not-assessed";
  /** Which degrade class stopped it. */
  readonly reason: ContradictionNotAssessedReason;
  /** The failure text or the budget arithmetic; absent when the reason needs no detail. */
  readonly detail?: string;
  /**
   * The CAUSE CLASS behind {@link ContradictionNotAssessed.reason}, when there is one to name.
   *
   * `reason` says which arm of this seam stopped the assessment; this says which class of problem
   * that arm was, in the words a caller publishes. They are two facts on purpose: the tag is stable
   * enough to branch on and is already a wire value of the compile route, while the class is the
   * operator's question. ABSENT only for {@link CONTRADICTION_ENGINE_UNCONFIGURED}, which is not a
   * failure at all — nobody asked the engine to run.
   */
  readonly cause?: ContradictionFailureCause;
}

/** What one ingest-path assessment produced: the findings, or the reason there are none. */
export type ContradictionAssessment = ContradictionAssessedFindings | ContradictionNotAssessed;

/** What the ingest path owns and the rule needs: the engine's runtime and a transaction opener. */
export interface CommittedAssessmentDeps {
  /** The engine's runtime, or `undefined` when the deployment configured none (S4). */
  readonly runtime?: ContradictionRuntime | undefined;
  /** How this deployment opens a short transaction; used for the neighbourhood read ONLY. */
  readonly run: TransactionRunner;
  /**
   * The change set's entity rows, when the caller already projected them (S1, S2).
   *
   * Absent is the COMPILE path, and it is not "no node rules": the assessment then reads the rows
   * itself, on the same short transaction it reads the edges on, because the change set names row
   * ids and a name and a class live in a row. A caller holding the projection (a suite, or a later
   * caller that loaded them for another reason) passes `nodes` and no read happens.
   */
  readonly nodes?: readonly GraphNode[] | undefined;
  /** The Stack's declared classes; a `TypeCatalog` satisfies this as-is (S3). */
  readonly classVocabulary?: NodeClassVocabulary | undefined;
  /** The Stack's declared antisymmetric relationship types, forwarded to the candidate selector. */
  readonly antisymmetricRelationshipTypes?: readonly string[] | undefined;
}

/**
 * The ingress-path entry point: assess one COMMITTED change set with no transaction across a call.
 *
 * ## Why this is not the rule's own composition
 *
 * The ingest path has two requirements the assessment does not answer for itself: the neighbourhood
 * must be read from a transaction the caller does not already hold (the compile's write transaction
 * has closed by then), and the failure of a BILLED call must be reported rather than thrown, because
 * the document is already committed and an exception would turn a vendor outage into a failed
 * compile of a stored document. Both are answered here, and the assessment itself is the same one.
 *
 * ## How the read is separated from the billed calls
 *
 * The engine retrieves before it evaluates: `runContradictionEngine` awaits `source.edgesFor(change)`
 * ONCE and only then asks the classifier per candidate (`evaluate.ts`). The source below therefore
 * opens its own short read transaction on its first read and finishes it before returning, so no
 * lock and no connection is held across a network call (S44) — and the node read
 * ({@link entityNodesOnTransaction}) is performed INSIDE that same transaction, because the entity
 * rows and the edges are two projections of one committed diff and a second snapshot could answer
 * them from two different states. The tenant is bound on that read because a fresh transaction
 * carries no `app.stack_id` and every detector query hits a FORCE-RLS table: an unbound read would
 * answer an empty neighbourhood and clear a graph it never inspected.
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
    const neighbourhood = neighbourhoodInShortTransaction(deps.run);
    const assessed = await assessSemanticContradictions(change, {
      source: neighbourhood,
      ...(deps.runtime === undefined ? {} : { runtime: deps.runtime }),
      // The compile path holds no projection, so the rows are read on the assessment's own
      // transaction; a caller that already has them supplies the list and reads nothing.
      ...(deps.nodes === undefined ? { readNodes: neighbourhood.nodesFor } : { nodes: deps.nodes }),
      ...(deps.classVocabulary === undefined ? {} : { classVocabulary: deps.classVocabulary }),
      ...(deps.antisymmetricRelationshipTypes === undefined
        ? {}
        : { antisymmetricRelationshipTypes: deps.antisymmetricRelationshipTypes }),
    });
    if (assessed.kind === "not-assessed") return assessed;
    const { truncation, nodeTruncation } = assessed;
    // The ceilings removed EVERY candidate: nothing was judged, and "assessed with no findings"
    // would be a clear verdict over a diff the engine never looked at. Both pair sources count,
    // because an unjudged node set is not one whit more assessed than an unjudged edge set.
    const dropped = truncation.droppedCandidates + nodeTruncation.droppedCandidates;
    const kept = truncation.keptCandidates + nodeTruncation.keptCandidates;
    if (dropped > 0 && kept === 0) {
      return {
        kind: "not-assessed",
        reason: "budget-exhausted",
        detail: budgetDetail(truncation, nodeTruncation),
        // A ceiling is a configuration to raise, not a vendor outage: it says nothing was JUDGED,
        // which is a different claim from a provider that answered badly.
        cause: "budget-exhausted",
      };
    }
    return {
      kind: "assessed",
      findings: assessed.findings,
      truncated: dropped,
      withheld: assessed.severity.droppedFindings,
      suppressed: assessed.suppressedCandidates,
      verdicts: assessed.verdicts,
    };
  } catch (error) {
    // Every failure on this stage is REPORTED: never rethrown, and never read as zero findings.
    return failedAssessmentOf(error);
  }
}

/**
 * The `not-assessed` answer a caught failure becomes, in the ONE shape both its tag and its class use.
 *
 * Split out of the catch because the two facts are one statement — a failure is `assessment-failed`
 * AND it has a cause class — and a second site that reports a failure must not be able to state one
 * without the other.
 *
 * @param error - What the assessment caught.
 * @returns The not-assessed outcome, the vendor's text bounded beside the class that explains it.
 */
function failedAssessmentOf(error: unknown): ContradictionNotAssessed {
  return {
    kind: "not-assessed",
    reason: "assessment-failed",
    detail: failureDetail(error),
    cause: assessmentFailureCauseOf(error),
  };
}

/**
 * The engine's neighbourhood source: the edges and the entity rows, read in ONE short transaction.
 *
 * The two reads are projections of one diff, so they share one transaction and one tenant binding,
 * and the transaction is opened LAZILY — on the first read, which is the engine's `edgesFor`, or
 * the deferred node read that precedes it. Opening it here rather than eagerly is what keeps an
 * unconfigured engine free: the guard runs before either read is asked for, so no transaction and
 * no statement exist for it. The second read hits the memo, so a run reads the graph once.
 *
 * A change set that touched nothing answers both reads empty WITHOUT a transaction, which is the
 * discipline `neighbourhood-on-transaction.ts:74` already keeps inside the port: every candidate
 * needs a touched endpoint, so the read could only be discarded.
 *
 * @param run - How this deployment opens a short transaction.
 * @returns The port the engine reads edges through, plus the node read beside it.
 */
function neighbourhoodInShortTransaction(run: TransactionRunner): AssessmentNeighbourhood {
  let read: Promise<Neighbourhood> | undefined;
  const reads = (change: GraphChange): Promise<Neighbourhood> => {
    if (change.touchedEntityIds.length === 0) return Promise.resolve(NOTHING_TO_READ);
    read ??= run(async (tx) => {
      await bindCallerStack(tx, change.stackId, null);
      return {
        edges: await relationshipEdgesOnTransaction(tx).edgesFor(change),
        nodes: await entityNodesOnTransaction(tx).nodesFor(change),
      };
    });
    return read;
  };
  return {
    edgesFor: async (change) => (await reads(change)).edges,
    nodesFor: async (change) => (await reads(change)).nodes,
  };
}

/**
 * The engine's edge source, plus the node read that shares its transaction.
 *
 * The node read cannot travel on `RelationshipEdgeSource`: the engine takes its nodes as a value,
 * because a node claim is a projection and not a retrieval. Both are answered here so the read
 * exists once.
 */
interface AssessmentNeighbourhood extends RelationshipEdgeSource {
  /** The change set's entity rows, read on the transaction `edgesFor` is read on. */
  nodesFor(change: GraphChange): Promise<readonly GraphNode[]>;
}

/** What one short read answers: the edges the engine judges and the nodes it projects. */
interface Neighbourhood {
  readonly edges: readonly RelationshipEdge[];
  readonly nodes: readonly GraphNode[];
}

/** A change set that touched nothing: both reads are empty, and no transaction is opened. */
const NOTHING_TO_READ: Neighbourhood = { edges: [], nodes: [] };

/**
 * The arithmetic behind a ceiling that admitted nothing, spelled once so the report and its test
 * read the same sentence.
 *
 * The node ceiling is named only when the diff actually had node candidates, so a run with no node
 * pairs reads exactly as it did before the node rules existed: an operator is told about the
 * ceilings that applied to THEIR diff, not about one that removed nothing.
 *
 * @param truncation - What the edge budget admitted and what it removed.
 * @param nodeTruncation - What the node budget admitted and what it removed.
 * @returns The detail a `budget-exhausted` outcome carries.
 */
function budgetDetail(truncation: CandidateTruncation, nodeTruncation: CandidateTruncation): string {
  const total = truncation.totalCandidates + nodeTruncation.totalCandidates;
  if (nodeTruncation.totalCandidates === 0) {
    return (
      `the pair ceiling (maxPairs ${String(truncation.maxPairs)}) admitted none of this diff's ` +
      `${String(total)} candidate pairs`
    );
  }
  return (
    `the pair ceilings (maxPairs ${String(truncation.maxPairs)}, node maxPairs ` +
    `${String(nodeTruncation.maxPairs)}) admitted none of this diff's ${String(total)} candidate pairs`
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
