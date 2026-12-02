/**
 * @file packages/llmwiki-kg/ts/src/core/rdf/rules.ts
 * @description A9's own vocabulary in one module: the rule id a consumer filters on, the sentence
 * the rule states, and the second rule the shapes engine needs to report what it could not
 * attribute.
 *
 * ## Why the rule id and the sentence live here, and not in the lint module that used to own them
 *
 * The sentence has to exist ONCE. `detectRelationshipConsistency` used to build it, and the shapes
 * adapter needed the same words, so the migration had two copies of one string compared by a
 * differential that is now deleted — and a differential is only evidence while it runs. Keeping the
 * builder beside the rule it belongs to (this module) makes a drift between the two sides
 * impossible rather than detected, which is the point of deleting the comparison: one definition
 * outlives both the comparison and the TypeScript implementation it was written for.
 *
 * `core/lint/relationship-consistency.ts` re-exports {@link KG_RELATIONSHIP_DOMAIN_RANGE_RULE},
 * because four call sites (the axis measurement, the MCP acceptance registry and two suites) import
 * it from there and a rename of the import path is not part of this unit's subject. The DEFINITION
 * is here; the re-export is compatibility, not a second copy — a module cannot re-export a
 * different value from the one it names.
 *
 * ## Why the unattributable result is a rule of its own instead of a second A9 sentence
 *
 * A9's finding is a statement about a forbidden PAIR: this relationship type connects these two
 * kinds of thing. A result the adapter cannot resolve has no pair to state, so writing it under
 * A9's rule id would serve two different sentences to a consumer that filters on one rule id, and
 * would count it in A9's axis as if a pair had been named. A separate id keeps each rule's report
 * shaped like the claim it makes — and `kg.relationship-unattributed-result` is a diagnostic about
 * coverage, never a verdict about a declaration, so it names no axis of its own.
 *
 * The MAXIMUM is the fourth, and it is NOT a second sentence under the third's id: `sh:maxCount`
 * reports the opposite fact (the graph asserted MORE than the Stack permits), so an entity's excess
 * arrives as its own rule at the same `HIGH` band. Two counts, two rules, and each id receives only
 * the fact it names — see `core/rdf/validate.ts`, which reads the constraint COMPONENT to pick
 * between them and never re-derives the bound from the observed count.
 *
 * "Names no axis of its own" is a DECLARED exclusion, not only this paragraph:
 * `mcp/rule-axis-binding.ts` holds the exhaustive rule → axis declaration, in which this id carries
 * the absence arm and the grounded reason beside every rule an axis does measure. The claim and the
 * code that makes it testable sit one import apart, so a reader who doubts the sentence can run the
 * suite that pins it instead of trusting the prose.
 *
 * ## Why a missing declared requirement is a third rule here, and not an A9 verdict either
 *
 * A9 says a pair is forbidden; `kg.relationship-unattributed-result` says this projection could not
 * resolve a result. A missing requirement says something neither can: the Stack DECLARED that an
 * entity of this type must carry N relationships of that type, and this entity carries fewer. Its
 * subject is an ENTITY rather than a pair or a node, so folding it into either neighbour would
 * serve a sentence under a rule id that does not describe it — a consumer filtering on A9's id
 * would receive entity findings under a relationship verdict.
 *
 * The rule DECLARES `HIGH` rather than inheriting it
 * (`odd/tasks/ontology-cardinality-requirements.md` S2): `threatForSeverity` fills only what a rule
 * left absent, so a declared value wins, and the judgement is that a requirement a human wrote and
 * the graph does not meet is grave AND reproducible rather than semantic. The tier stays
 * `deterministic`: shapes generated from the declaration over stored rows, no model, no entailment.
 */
import type { Threat } from "@repo/foundation";

import type { KgFinding, KgSeverity, KgTier } from "../lint/findings.js";
import type { RelationshipConstraint } from "../ontology.js";
import type { RelationshipRequirement } from "../ontology-requirements.js";

/** S4's rule id: a pair the ontology does not permit for that relationship type. */
export const KG_RELATIONSHIP_DOMAIN_RANGE_RULE = "kg.relationship-domain-range";

/**
 * The rule id for a shapes result this projection cannot attribute to a forbidden pair.
 *
 * Declared beside A9's id because it is emitted by the same adapter over the same report, and
 * because a reader who filters on A9's id must be able to see that this id is NOT it: an
 * unattributable result is a defect in what the adapter could resolve, not a declared violation.
 */
export const KG_RELATIONSHIP_UNATTRIBUTED_RULE = "kg.relationship-unattributed-result";

/** One relationship reduced to the triple A9 reports: its type and its endpoints' types. */
export interface RelationshipPair {
  /** The relationship type the row holds, as stored. */
  readonly type: string;
  /** The stored entity type of the `ex:from` endpoint. */
  readonly fromType: string;
  /** The stored entity type of the `ex:to` endpoint. */
  readonly toType: string;
}

/**
 * The severity A9's finding speaks at: the wiki's vocabulary for "bad if true".
 *
 * Exported because the rule's row in `core/lint/rule-tier-census.test.ts` is read from HERE: a
 * census that retyped `warning` would describe the day it was written, not the code.
 */
export const KG_RELATIONSHIP_DOMAIN_RANGE_SEVERITY: KgSeverity = "warning";

/** A9's provenance tier: a declared constraint settles it, so re-running the lint reproduces it. */
export const KG_RELATIONSHIP_DOMAIN_RANGE_TIER: KgTier = "deterministic";

/**
 * The threat A9 DECLARES, which is `MEDIUM`.
 *
 * A relationship row whose endpoints fall outside the domain or range its own type is declared with
 * is the graph asserting an edge its model denies: the declaration says which classes this type may
 * connect, and the row connects others. That is the middle band by definition, and it is a property
 * of the ROW, not a judgement about the corpus.
 *
 * Typed `Threat` rather than `Threat | undefined` so a declared tier cannot be mistaken for the
 * omission beside it, and consumed by the builder as an ordinary property.
 */
export const KG_RELATIONSHIP_DOMAIN_RANGE_THREAT: Threat = "MEDIUM";

/**
 * The finding for one pair the declaration forbids, in A9's exact words.
 *
 * The wording is A9's, unchanged by the migration: a consumer that filtered on this sentence
 * yesterday must not have to relearn it today. Only the two label fields say what changed — the
 * engine that produced it and the assumption it rests on (S3).
 *
 * @param pair - The relationship type and the two endpoint types it joins.
 * @param constraint - The declaration the pair was judged against.
 * @returns A `warning` in the relationship class, subject the relationship type.
 */
export function relationshipDomainRangeFinding(
  pair: RelationshipPair,
  constraint: RelationshipConstraint,
): KgFinding {
  return {
    rule: KG_RELATIONSHIP_DOMAIN_RANGE_RULE,
    severity: KG_RELATIONSHIP_DOMAIN_RANGE_SEVERITY,
    tier: KG_RELATIONSHIP_DOMAIN_RANGE_TIER,
    class: "relationship",
    subject: pair.type,
    message:
      `relationship type "${pair.type}" connects ${pair.fromType} to ${pair.toType}, ` +
      `which the ontology does not permit: "${pair.type}" allows domains ` +
      `[${constraint.domains.join(", ")}] and ranges [${constraint.ranges.join(", ")}]`,
    // A shape states what the graph requires and reports what it did not find: absence is
    // evidence of absence here, never an entailment about a value that may exist elsewhere. The
    // constraint is what decides this finding, so the engine is the deterministic one; that a
    // shape expressed it rather than this package's code is not a different reasoning system.
    engine: "deterministic",
    assumption: "closed-world",
    threat: KG_RELATIONSHIP_DOMAIN_RANGE_THREAT,
  };
}

/**
 * A10's rule id: a cycle among the relationships of a type the ontology declares acyclic.
 *
 * Declared beside A9's ids because it is the other rule that speaks about relationship rows, and a
 * reader who filters on one must be able to tell it from the other: A9 judges a pair against a
 * domain and a range, while this one judges a PATH against an axiom, so the declaration it
 * violates is a different field of the same ontology.
 */
export const KG_RELATIONSHIP_CYCLE_RULE = "kg.relationship-cycle";

/** The subject an unattributed result carries when the engine named no focus node at all. */
const UNNAMED_FOCUS_SUBJECT = "a result the report attributed to no focus node";

/**
 * How one unattributed result names the node it landed on.
 *
 * @param focusNode - The result's focus node IRI, when the report carried one.
 * @returns The node in quotes, or the sentence standing in for an absent one.
 */
function focusLabel(focusNode: string | undefined): string {
  return focusNode === undefined ? UNNAMED_FOCUS_SUBJECT : `"${focusNode}"`;
}

/**
 * The severity the unattributed-result finding speaks at, read by the rule's census row.
 *
 * `warning` because it states a defect in what this projection could resolve, not a violation.
 */
export const KG_RELATIONSHIP_UNATTRIBUTED_SEVERITY: KgSeverity = "warning";

/** The unattributed result's provenance tier: the projection is pure, so it reproduces. */
export const KG_RELATIONSHIP_UNATTRIBUTED_TIER: KgTier = "deterministic";

/**
 * The threat this rule DECLARES, which is `LOW`: a coverage diagnostic about the projection.
 *
 * The finding says a result could not be ATTRIBUTED to an edge, not that an edge is wrong, so it
 * asserts nothing about the graph that the graph's model contradicts. It is information about what
 * this projection could resolve — the same band as `kg.missing-relation`, for the same reason.
 *
 * Typed `Threat` rather than `Threat | undefined` so a declared tier cannot be mistaken for the
 * omission beside it, and consumed by the builder as an ordinary property.
 */
export const KG_RELATIONSHIP_UNATTRIBUTED_THREAT: Threat = "LOW";

/** The rule id for an entity that does not carry the relationship count its ontology requires. */
export const KG_RELATIONSHIP_REQUIRED_MISSING_RULE = "kg.relationship-required-missing";

/**
 * The severity that rule speaks at: the wiki's vocabulary for "bad if true".
 *
 * `error` rather than `warning` because the finding is not a defect in coverage or a debatable
 * pair — the Stack stated a requirement in its own declaration, and the stored graph does not meet
 * it. It is the same severity every `error` in this package carries, and the tier is what makes it
 * reproducible rather than judged.
 */
export const KG_RELATIONSHIP_REQUIRED_MISSING_SEVERITY: KgSeverity = "error";

/** The rule's provenance tier: shapes generated from the declaration, so it reproduces. */
export const KG_RELATIONSHIP_REQUIRED_MISSING_TIER: KgTier = "deterministic";

/**
 * The threat the rule DECLARES, which is `HIGH` — the blocking class, written rather than derived.
 *
 * S2 of `odd/tasks/ontology-cardinality-requirements.md` chose this over the `LOW` its severity
 * would otherwise derive: an unmet declared requirement refuses every compile of the Stack, and a
 * threat nobody acts on would leave the compile reporting a graph as cleared while the declaration
 * says it is not. Typed `Threat` rather than `Threat | undefined` so the declaration cannot be
 * mistaken for the omission beside it, and consumed through an object property the census reads.
 */
export const KG_RELATIONSHIP_REQUIRED_MISSING_THREAT: Threat = "HIGH";

/**
 * The rule id for an entity that carries MORE of a relationship than its ontology permits.
 *
 * A `sh:minCount` result and a `sh:maxCount` result are two different facts about one declaration:
 * one says the graph asserted too few edges, the other that it asserted too many. Reporting the
 * second under the first rule's id would serve an excess in a sentence about a shortfall, which is
 * the one thing a rule id exists to prevent.
 */
export const KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE = "kg.relationship-max-count-exceeded";

/**
 * The severity that rule speaks at: `error`, the class its sibling's unmet declaration speaks at.
 *
 * An excess is not a defect in coverage or a debatable pair: the Stack stated a maximum in its own
 * declaration and the stored graph went past it.
 */
export const KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_SEVERITY: KgSeverity = "error";

/** The rule's provenance tier: shapes generated from the declaration, so it reproduces. */
export const KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_TIER: KgTier = "deterministic";

/**
 * The threat the rule DECLARES, which is `HIGH` — the same band, and by the same test, as the
 * unmet minimum beside it.
 *
 * The test is the one `core/lint/rule-catalog.ts` states for the blocking class: a finding whose
 * remedy requires a HUMAN RULING before an ingest may proceed. An entity that asserts more edges
 * than its Stack allows is a statement the declaration forbids, so the fix is a ruling on the
 * document being ingested — add no edge, drop one, or correct the declared `maxCount` — and no
 * automatic path settles it. The band is DECLARED rather than derived from the `error` severity for
 * the reason the sibling's is: severity states how loud a finding is, never who has to answer it.
 */
export const KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_THREAT: Threat = "HIGH";

/** One entity that does not carry what the declaration requires of it, and what it carries. */
export interface RequirementViolation {
  /** The entity's stored name, which is the finding's subject. */
  readonly entityName: string;
  /** The entity's own declared type, which may be a SUBTYPE of the requirement's type. */
  readonly entityType: string;
  /** The requirement the entity does not meet, as the declaration states it. */
  readonly requirement: RelationshipRequirement;
  /** How many distinct targets the entity's edges of that type reach today. */
  readonly observed: number;
}

/**
 * The noun for the edge count, so a count of one does not read as "1 relationships".
 *
 * @param observed - How many targets the entity reaches.
 * @returns The singular or the plural.
 */
function edgeNoun(observed: number): string {
  return observed === 1 ? "relationship" : "relationships";
}

/**
 * The sentence one MISSED minimum states, naming the bound and the two actions a reader can take.
 *
 * The two actions are named because a reader has to be able to tell them apart from the sentence
 * alone: the document may be missing an edge the requirement asked for, or the declaration may
 * state a count this graph was never meant to meet. This sentence states a SHORTFALL only — the
 * maximum has its own builder, {@link maxCountExceededFinding}, because a sentence that reads the
 * bound off the observed count can only GUESS which constraint the engine tested, and the adapter
 * already knows.
 *
 * @param violation - The entity, its count, and the requirement.
 * @returns The finding's message.
 */
function requirementSentence(violation: RequirementViolation): string {
  const { requirement, observed } = violation;
  return (
    `entity "${violation.entityName}" of type ${violation.entityType} carries ${observed} ` +
    `${edgeNoun(observed)} of type "${requirement.relationshipType}", below the minimum of ` +
    `${requirement.minCount} the ontology declares for ${requirement.entityType}: add the missing ` +
    `relationship, or correct the declared "minCount"`
  );
}

/**
 * The finding for an entity that does not carry the relationship count its ontology requires.
 *
 * The subject is the ENTITY's stored name, because that is what a reader acts on: the declaration
 * is not the defect here — the stored graph is — and naming the type instead would send a reviewer
 * to the ontology when the document is what is missing an edge. The message names both types, so a
 * requirement declared on a supertype still tells a reader which declaration it came from.
 *
 * @param violation - The entity, its count, and the requirement.
 * @returns An `error` in the entity class, subject the entity's name, threat `HIGH` by declaration.
 */
export function requiredRelationshipMissingFinding(violation: RequirementViolation): KgFinding {
  return {
    rule: KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
    severity: KG_RELATIONSHIP_REQUIRED_MISSING_SEVERITY,
    tier: KG_RELATIONSHIP_REQUIRED_MISSING_TIER,
    class: "entity",
    subject: violation.entityName,
    message: requirementSentence(violation),
    // A shape states what the graph requires and did not find: absence is evidence of absence
    // here, never an entailment about a value that may exist elsewhere. The declaration decides
    // this finding, so the engine is the deterministic one.
    engine: "deterministic",
    assumption: "closed-world",
    threat: KG_RELATIONSHIP_REQUIRED_MISSING_THREAT,
  };
}

/**
 * The sentence one EXCEEDED maximum states: what the graph asserted and the bound it went past.
 *
 * It states the FACT and stops. The count the graph asserted, the count the declaration permits,
 * and the difference between them are three numbers a reader needs; what to DO about them is the
 * reviewer's ruling, and a sentence that prescribed it would be the rule answering a question the
 * threat band says a human answers. Both counts are read from their own sources — `observed` from
 * the projection's derived edges, `maximum` from the declaration — so the sentence cannot invent
 * either one.
 *
 * @param violation - The entity, its count, and the requirement it exceeded.
 * @param maximum - The `maxCount` the declaration states, which the emitted shape was built from.
 * @returns The finding's message.
 */
function maxCountExceededSentence(violation: RequirementViolation, maximum: number): string {
  const { requirement, observed } = violation;
  return (
    `entity "${violation.entityName}" of type ${violation.entityType} asserts ${observed} ` +
    `${edgeNoun(observed)} of type "${requirement.relationshipType}", which is ` +
    `${observed - maximum} more than the maximum of ${maximum} the ontology declares for ` +
    `${requirement.entityType}`
  );
}

/**
 * The finding for an entity that asserts MORE of a relationship than its ontology permits.
 *
 * The sibling of {@link requiredRelationshipMissingFinding} and deliberately a separate rule: the
 * two report opposite facts about one declaration, so a consumer filtering on either id receives
 * only the fact that id names. The subject is the entity's stored name for the same reason — the
 * reader acts on the document, not on the declaration.
 *
 * @param violation - The entity, its count, and the requirement it exceeded.
 * @param maximum - The `maxCount` the declaration states.
 * @returns An `error` in the entity class, subject the entity's name, threat `HIGH` by declaration.
 */
export function maxCountExceededFinding(
  violation: RequirementViolation,
  maximum: number,
): KgFinding {
  return {
    rule: KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE,
    severity: KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_SEVERITY,
    tier: KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_TIER,
    class: "entity",
    subject: violation.entityName,
    message: maxCountExceededSentence(violation, maximum),
    // A shape states the most this graph may hold and reported that it holds more: the declaration
    // decides the finding, so the engine is the deterministic one, exactly as it is for a shortfall.
    engine: "deterministic",
    assumption: "closed-world",
    threat: KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_THREAT,
  };
}

/**
 * The finding for a shapes result the projection cannot resolve to a forbidden pair.
 *
 * S1's failure mode is a projection that silently drops rows, and the adapter's version of it is a
 * violation that vanishes into a counter. The engine said something failed on this node; the
 * adapter cannot say which pair, because the relationship or one of its endpoints states no entity
 * type in this Stack's projection — a cross-Stack endpoint, for instance, whose row exists but is
 * not projected here. Stating that, named by the focus node, is the honest report of what the
 * engine found and what this lint could not conclude from it.
 *
 * @param focusNode - The result's focus node IRI, when the report carried one.
 * @returns A `warning` in the relationship class, subject the focus node.
 */
export function unattributedResultFinding(focusNode: string | undefined): KgFinding {
  return {
    rule: KG_RELATIONSHIP_UNATTRIBUTED_RULE,
    severity: KG_RELATIONSHIP_UNATTRIBUTED_SEVERITY,
    tier: KG_RELATIONSHIP_UNATTRIBUTED_TIER,
    class: "relationship",
    subject: focusNode ?? UNNAMED_FOCUS_SUBJECT,
    message:
      `the shapes engine reported a violation on ${focusLabel(focusNode)} that this projection ` +
      "cannot attribute to a forbidden pair: the relationship or one of its endpoints states no " +
      "entity type in this Stack's projection",
    engine: "deterministic",
    assumption: "closed-world",
    threat: KG_RELATIONSHIP_UNATTRIBUTED_THREAT,
  };
}
