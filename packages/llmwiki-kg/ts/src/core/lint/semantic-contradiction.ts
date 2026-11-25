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
 * Read-only (S1): the retrieval and the verdict are `select`s and one HTTP call; nothing is written.
 */
import type { GraphChange, RelationshipEdge } from "../contradiction/types.js";
import type { RelationshipEdgeSource } from "../contradiction/neighbourhood.js";
import { runContradictionEngine } from "../contradiction/evaluate.js";
import type { CandidateAssessment } from "../contradiction/evaluate.js";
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
 * Runs the contradiction engine over one compile's change set and reports what it found as findings.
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
  const runtime = deps.runtime;
  // S4: unconfigured JEV, or the engine's switch off, means the rule is ABSENT — and the
  // neighbourhood is never read, so an unconfigured deployment pays neither a query nor a request.
  if (runtime === undefined || !runtime.config.enabled) return [];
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
  return stampFindingIds(change.stackId, result.assessments.map(findingOf));
}
