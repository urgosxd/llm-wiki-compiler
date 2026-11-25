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
 * "Names no axis of its own" is a DECLARED exclusion, not only this paragraph:
 * `mcp/rule-axis-binding.ts` holds the exhaustive rule → axis declaration, in which this id carries
 * the absence arm and the grounded reason beside every rule an axis does measure. The claim and the
 * code that makes it testable sit one import apart, so a reader who doubts the sentence can run the
 * suite that pins it instead of trusting the prose.
 */
import type { Threat } from "@repo/foundation";

import type { KgFinding, KgSeverity, KgTier } from "../lint/findings.js";
import type { RelationshipConstraint } from "../ontology.js";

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
 * The threat A9 writes, which is NONE: `warning` derives `MEDIUM` through `threatForSeverity`.
 *
 * Typed `Threat | undefined` rather than omitted so the census can read the decision instead of
 * guessing it, and consumed by the builder below through a spread of the empty object — writing
 * `threat: undefined` would put an own key on the finding that the rule does not emit today.
 */
export const KG_RELATIONSHIP_DOMAIN_RANGE_THREAT: Threat | undefined = undefined;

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
    ...(KG_RELATIONSHIP_DOMAIN_RANGE_THREAT === undefined
      ? {}
      : { threat: KG_RELATIONSHIP_DOMAIN_RANGE_THREAT }),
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
 * The threat this rule writes, which is NONE: `warning` derives `MEDIUM` via `threatForSeverity`.
 *
 * Same shape and same reason as A9's: the census reads the decision, and the builder spreads it.
 */
export const KG_RELATIONSHIP_UNATTRIBUTED_THREAT: Threat | undefined = undefined;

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
    ...(KG_RELATIONSHIP_UNATTRIBUTED_THREAT === undefined
      ? {}
      : { threat: KG_RELATIONSHIP_UNATTRIBUTED_THREAT }),
  };
}
