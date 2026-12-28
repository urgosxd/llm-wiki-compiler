/**
 * @file packages/llmwiki-kg/ts/src/mcp/rule-axis-binding.ts
 * @description S2: every rule the KG lint can fire is BOUND here — either to the health axis that
 * measures it, or to a declared ABSENCE that states why no axis can measure it. Nothing else.
 *
 * ## Why an absence has to be declared rather than left unmentioned
 *
 * `kg.relationship-unattributed-result` appears in `lint_kg` findings and in no axis state at all,
 * and that was invisible: to a reader of the report, and to every test, a rule nobody bound looks
 * exactly like a rule that was considered and excluded. The two are opposite facts — "we did not
 * get to it" and "counting it here would be wrong" — and only one of them is allowed to ship. So
 * the absence arm carries a `reason`, and each reason below cites the code that emits the rule
 * rather than a rationale invented for this file.
 *
 * ## Why the axis ids are IMPORTED from the axis modules and never retyped
 *
 * A second literal is how a report's record quietly becomes a second record of the same name: the
 * declaration would keep naming `A10-graph-cycles` after the axis module renamed itself, the
 * binding would go on reading as covered, and the drift would be invisible until a consumer keyed
 * on the old id found nothing. The axis modules are the owners of those strings (see
 * `core/lint/axis-identity.ts` for A5 and A6, and each axis module for its own), so this module
 * imports them. A test beside this file pins each binding against the module that exports the id,
 * and pins that each id appears in the axes of a real served report, so a dead declaration fails.
 *
 * ## Why the record is total over `RuleId`, and why it lives on the MCP side
 *
 * `Readonly<Record<RuleId, RuleAxisBinding>>` is the guard: a rule added to the union
 * (`mcp/accept-finding.ts:179-187`) with no entry here is a compile error, and the only way to fix
 * it is to say, in code, whether an axis measures the rule or why none does. `RuleId` and the
 * anchor registry beside it already live on the MCP side, so this declaration does too: `core/`
 * imports nothing from `mcp/`, and the direction that would create that cycle is the one this
 * placement avoids.
 *
 * ## Which rules are covered, and by what — measured at head, not assumed
 *
 * Five modules select findings by rule, and six rules are covered through them:
 *
 * - `core/lint/orphan-entity-axis.ts:53` → `kg.orphan-entity`, axis `A5-orphan-entity`.
 * - `core/lint/missing-relation-axis.ts:77` → `kg.missing-relation`, axis `A6-missing-relation`.
 * - `core/lint/relationship-consistency-axis.ts:83` → `kg.relationship-domain-range`, axis
 *   `A9-relationship-domain-range`.
 * - `core/lint/cycle-axis.ts:96` → `kg.relationship-cycle`, axis `A10-graph-cycles`.
 * - `core/lint/type-consistency-axis.ts:95` filters by the `rule` its caller passes and is
 *   instantiated for `kg.type-undeclared` and `kg.type-unused` (`:136-137`), axes
 *   `A8-type-undeclared` and `A8-type-unused`.
 *
 * No sixth site exists: `core/lint/duplicate-entity-axis.ts` and
 * `core/lint/type-composition-axis.ts` declare no rule id at all, and the one remaining rule
 * filter in the package (`routes/ingest/compile-verdict-refusal-fixtures.ts:263`) builds a
 * fixture, not an axis. The rules left over are the absences below, each with its reason.
 *
 * Read-only data: no statement, no handle, nothing that can differ between two runs.
 */
import { MISSING_RELATION_AXIS, ORPHAN_ENTITY_AXIS } from "../core/lint/axis-identity.js";
import { GRAPH_CYCLES_AXIS } from "../core/lint/cycle-axis.js";
import { KG_MISSING_RELATION_RULE } from "../core/lint/missing-relation.js";
import {
  KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE,
  KG_ORPHAN_ENTITY_RULE,
} from "../core/lint/orphan-entity.js";
import { KG_RELATIONSHIP_DOMAIN_RANGE_RULE } from "../core/lint/relationship-consistency.js";
import { RELATIONSHIP_CONSISTENCY_AXIS } from "../core/lint/relationship-consistency-axis.js";
import {
  KG_ONTOLOGY_ACYCLICITY_RULE,
  KG_TYPE_UNDECLARED_RULE,
  KG_TYPE_UNUSED_RULE,
} from "../core/lint/type-consistency.js";
import { TYPE_UNDECLARED_AXIS, TYPE_UNUSED_AXIS } from "../core/lint/type-consistency-axis.js";
import {
  KG_RELATIONSHIP_CYCLE_RULE,
  KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE,
  KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
  KG_RELATIONSHIP_UNATTRIBUTED_RULE,
} from "../core/rdf/rules.js";
import { KG_PROSE_CONTRADICTION_RULE } from "../core/lint/prose-contradiction-rule.js";
import { KG_SEMANTIC_CONTRADICTION_RULE } from "../core/lint/semantic-contradiction.js";
import { KG_SEMANTIC_TYPE_MISMATCH_RULE } from "../core/lint/semantic-contradiction.js";
import type { RuleId } from "./accept-finding.js";

/** A rule an axis MEASURES: the finding this rule fires is the axis record's numerator. */
export interface AxisBinding {
  /** The arm this binding is; the discriminant, so a reader needs no cast to tell them apart. */
  readonly kind: "axis";
  /** The axis id, imported from the module that emits the record — never a copy of the string. */
  readonly axis: string;
}

/** A rule NO axis measures, with the sentence that says why counting it would be wrong. */
export interface AbsenceBinding {
  /** The arm this binding is; the discriminant, so a reader needs no cast to tell them apart. */
  readonly kind: "absence";
  /**
   * Why no axis measures this rule, grounded in the code that emits it.
   *
   * Not a policy statement and not a placeholder: the reason names the emitting module, so a
   * reader who doubts it can open the file, and a future axis that DOES measure the rule makes
   * this sentence false rather than merely stale.
   */
  readonly reason: string;
}

/** Every rule is one of exactly two things: measured by an axis, or excluded with a reason. */
export type RuleAxisBinding = AxisBinding | AbsenceBinding;

/**
 * The rule → axis classification: one entry per `RuleId`, no entry left to the reader's memory.
 *
 * The keys are the detectors' own exported rule ids rather than repeats of those strings, so a
 * renamed rule cannot leave this map describing a rule the lint no longer emits, and the type is
 * `Record<RuleId, …>` rather than a `Partial`, so a new rule id is a compile error here until its
 * axis or its absence is declared.
 *
 * The absences carry the reasons S2 requires, and each is grounded in the emitting code:
 *
 * `kg.relationship-unattributed-result` is emitted by the shapes adapter over a result it could
 * not resolve — the builder is `core/rdf/rules.ts:132` and the results are folded into
 * findings at `core/rdf/validate.ts:247` — and its subject is the focus node of that result, a node
 * this projection does not hold. The prose justification is `core/rdf/rules.ts:16-29`, which says
 * the same thing in the module that owns the id: it is "a diagnostic about coverage, never a
 * verdict about a declaration, so it names no axis of its own".
 *
 * `kg.relationship-required-missing` is the third shapes-engine rule
 * (`core/rdf/rules.ts`, emitted from `core/rdf/validate.ts` for a result whose constraint component
 * is min-count or max-count). No axis in this report measures a DECLARED CARDINALITY: every record
 * the report composes counts a population of stored rows beside a fixed question (`A5` connectivity,
 * `A6` co-occurrence without an edge, `A8` the declaration's own types, `A9` the pairs a type
 * admits, `A10` the paths a type may close), while this rule asks whether one Stack meets a count
 * ITS OWN ontology states. A denominator for it would have to be "entities of a declared type",
 * which no shipped record measures, and inventing an axis whose population nothing else reads would
 * put a number in an operator's report that answers a question the report never asked.
 *
 * `kg.ontology-acyclicity-undeclared` is declared at `core/lint/type-consistency.ts:92` and
 * emitted at `:241` by `acyclicityFindings` (`:265`), which fires only while the declaration names
 * no acyclic relationship type — the exact condition `A10` refuses under
 * (`core/lint/cycle-axis.ts:122-124`). An axis of its own would restate a refusal the report
 * already serves under a measured id, and its subject is the declaration rather than any row.
 *
 * `kg.semantic-contradiction` is this package's first `provider-judgement` rule
 * (`core/lint/semantic-contradiction.ts:130`), and it is assessed on the COMMITTED diff: the
 * ingest's first transaction closes before the assessment runs and no transaction is held across
 * it (`routes/ingest/compile-chunks.ts:393-397`), so every axis — each measured over the Stack's
 * stored rows — is composed before a judgement about those rows exists. Its subject is the PAIR key
 * of two stored assertions (`core/contradiction/candidates.ts:142`, used at `:168`), which no
 * single relationship row carries either.
 *
 * `kg.semantic-type-mismatch` is the node rule (`core/lint/semantic-contradiction.ts`), judged by
 * the same `provider-judgement` assessment on the same committed diff, so the same reasoning
 * applies unchanged: no axis is composed after a billed judgement exists. It names one entity, but
 * the disagreement is with the catalog's definition of its class, so the row it names is the thing
 * to RECLASSIFY rather than a population an axis counts beside a declaration. (The node-pair rule
 * `kg.semantic-node-conflict` was removed by `odd/tasks/node-pass-cull.md` S1.)
 *
 * `kg.orphan-entity-rejected-only` is emitted by the SAME detector as `kg.orphan-entity`
 * (`core/lint/orphan-entity.ts`) and is deliberately NOT counted into `A5-orphan-entity`: that
 * record's numerator is the findings of the orphan rule and nothing else
 * (`core/lint/orphan-entity-axis.ts`, the `finding.rule === KG_ORPHAN_ENTITY_RULE` filter), and
 * its served population label states the question as entities "checked for a relationship row on
 * either side" (`core/lint/axis-identity.ts`). This rule's subjects each carry at least one such
 * row, so adding them to that count would silently redefine a record the health report already
 * serves — a second answer to a question nobody asked. An axis of its own would need a population
 * of "entities whose edges were all refused", which no shipped record measures.
 */
export const RULE_AXIS_BINDING: Readonly<Record<RuleId, RuleAxisBinding>> = {
  [KG_ORPHAN_ENTITY_RULE]: { kind: "axis", axis: ORPHAN_ENTITY_AXIS },
  [KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE]: {
    kind: "absence",
    reason:
      "it is the same detector's SECOND state (core/lint/orphan-entity.ts, one read whose where " +
      "clause is the existence test and whose select list discriminates the two rules), and " +
      "A5-orphan-entity counts the findings of kg.orphan-entity alone " +
      "(core/lint/orphan-entity-axis.ts, the rule filter) beside a population label that states " +
      "the question as 'checked for a relationship row on either side' " +
      "(core/lint/axis-identity.ts) — every subject of this rule carries at least one such row, so " +
      "counting it into that numerator would redefine a record the health report already serves",
  },
  [KG_MISSING_RELATION_RULE]: { kind: "axis", axis: MISSING_RELATION_AXIS },
  [KG_RELATIONSHIP_DOMAIN_RANGE_RULE]: { kind: "axis", axis: RELATIONSHIP_CONSISTENCY_AXIS },
  [KG_TYPE_UNDECLARED_RULE]: { kind: "axis", axis: TYPE_UNDECLARED_AXIS },
  [KG_TYPE_UNUSED_RULE]: { kind: "axis", axis: TYPE_UNUSED_AXIS },
  [KG_RELATIONSHIP_CYCLE_RULE]: { kind: "axis", axis: GRAPH_CYCLES_AXIS },
  [KG_RELATIONSHIP_REQUIRED_MISSING_RULE]: {
    kind: "absence",
    reason:
      "it states that one Stack's stored graph does not meet a count its own ontology declares " +
      "(core/rdf/rules.ts, attributed at core/rdf/validate.ts from a min-count or max-count " +
      "component), and no shipped axis measures a declared cardinality: A5 counts connectivity, " +
      "A6 co-occurrence, A8 the declaration's own types, A9 the pairs a type admits and A10 the " +
      "paths it may close, so the only denominator this rule could be counted beside is a " +
      "population of entities of one declared type that no record measures",
  },
  [KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE]: {
    kind: "absence",
    reason:
      "it is its sibling's rule over the OTHER bound: it states that one Stack's stored graph " +
      "asserts more edges of a type than its own ontology permits (core/rdf/rules.ts, " +
      "maxCountExceededFinding, attributed at core/rdf/validate.ts from a max-count component), " +
      "and no shipped axis measures a declared cardinality: A5 counts connectivity, A6 " +
      "co-occurrence, A8 the declaration's own types, A9 the pairs a type admits and A10 the paths " +
      "it may close, so the only denominator it could be counted beside is a population of " +
      "entities of one declared type that no record measures",
  },
  [KG_RELATIONSHIP_UNATTRIBUTED_RULE]: {
    kind: "absence",
    reason:
      "the shapes adapter emits it for a result it could not resolve to a forbidden pair " +
      "(core/rdf/rules.ts:132, unattributedResultFinding, collected at core/rdf/validate.ts:247), and the subject is " +
      "that result's focus node — a node this projection does not hold — so there is no " +
      "population of stored rows an axis could be counted beside",
  },
  [KG_ONTOLOGY_ACYCLICITY_RULE]: {
    kind: "absence",
    reason:
      "it states the declaration's own silence while no relationship type is declared acyclic " +
      "(core/lint/type-consistency.ts:241, emitted only on that emptiness at :265), which is the " +
      "same condition A10 refuses under with its reason stated " +
      "(core/lint/cycle-axis.ts:122-124) — a second axis would count a declaration the report " +
      "already reports as unmeasurable, and the subject is not a row",
  },
  [KG_SEMANTIC_CONTRADICTION_RULE]: {
    kind: "absence",
    reason:
      "it is this package's first `provider-judgement` rule (core/lint/semantic-contradiction.ts:130) " +
      "and it runs on the COMMITTED diff, after the ingest's first transaction closes " +
      "(routes/ingest/compile-chunks.ts:393-397), so every axis the health report composes is " +
      "measured before a judgement about those rows exists; its subject is the PAIR key of two " +
      "stored assertions (core/contradiction/candidates.ts:142, used at :168), so no single row " +
      "carries it",
  },
  [KG_SEMANTIC_TYPE_MISMATCH_RULE]: {
    kind: "absence",
    reason:
      "it is the node-against-class arm of that same assessment, so it is also judged on the " +
      "committed diff and none of the axes — each measured over the Stack's stored rows — can be " +
      "composed after it; its subject is one entity name, but what disagrees is the catalog's " +
      "DEFINITION of that entity's class, which is a declaration and not a population of rows",
  },
  [KG_PROSE_CONTRADICTION_RULE]: {
    kind: "absence",
    reason:
      "it is the prose rule the semantic engine judges over a wiki page paragraph and the source " +
      "span its citation names (core/lint/prose-contradiction-rule.ts), and no axis this report " +
      "composes measures a page paragraph: every record counts a population of stored entity or " +
      "relationship rows (A5 connectivity, A6 co-occurrence, A8 the declaration's own types, A9 " +
      "the pairs a type admits, A10 the paths it may close), and this finding's subject is a page " +
      "line and its citation, which the KG schema does not hold",
  },
};
