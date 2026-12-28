/**
 * @file packages/llmwiki-kg/ts/src/core/lint/rule-catalog.ts
 * @description The KG rule ids, split into the two engines that can produce them, and the threat
 * every DETERMINISTIC id declares — a total map, so an id added without a tier does not compile.
 *
 * ## Why the split is the design, and not bookkeeping
 *
 * The threat axis answers a question the severity cannot: may a run finish, or does a human have to
 * rule on this finding first (`packages/foundation/src/lint-threat.ts`). Two different engines can
 * answer it, and they must answer it in different places:
 *
 * - A SEMANTIC rule (`kg.semantic-*`) is judged per finding by the engine. `HIGH` is one model
 *   calling a loss grave and being confident about it, `MEDIUM` is the same model calling it mild;
 *   the rule itself has no default and may not have one, because a default would be a verdict
 *   invented where the engine already stated one. Those ids appear here ONLY as ids: they are named
 *   in {@link SEMANTIC_RULE_IDS} and deliberately absent from {@link RULE_THREATS}.
 *
 * - A DETERMINISTIC rule always produces the same shape: the stored rows are read, one declared
 *   constraint decides, and the finding is the same finding every run. There is no per-instance
 *   verdict to ask for, so asking would be inventing one — which is exactly the fabricated `LOW`
 *   that `threatForSeverity` published for 889 corpus findings and that was deleted with its only
 *   caller. Deterministic rules therefore DECLARE their tier, once, in the map below, and the
 *   finding carries what the rule declared.
 *
 * ## What "exhaustive" means here, precisely
 *
 * `RULE_THREATS` is `Record<DeterministicRuleId, Threat>` over the union DERIVED from
 * {@link DETERMINISTIC_RULE_IDS}. Three consequences, in the order they matter:
 *
 * 1. Adding an id to that tuple without a row in the map is a COMPILE error, not a runtime default
 *    and not a silent `undefined` — the map cannot be short a key while the type says it is total.
 * 2. Adding a row for an id the tuple does not name is also a compile error (excess property), so
 *    the two cannot disagree in either direction.
 * 3. Every value is the id's own `…_THREAT` constant, imported from the module that emits the
 *    finding, so this map cannot state a tier the emitting rule does not: there is one value and
 *    two readers, never two sentences that could drift.
 *
 * What this file CANNOT assert alone is that the tuple names every id the package can mint: a rule
 * module that exported another id would not be in {@link DETERMINISTIC_RULE_IDS} until somebody
 * typed it here. That half is closed where the ids are actually catalogued for consumers —
 * `packages/llmwiki-kg/ts/src/mcp/accept-finding.ts`'s hand-written `RuleId` union — by a TYPE-level
 * assertion in `rule-threat-census.test.ts`: `RuleId` minus these two halves must be `never`, so a
 * new id breaks `typecheck:tests` until this file classifies it, and classifying it as
 * deterministic breaks `tsc --noEmit` until it carries a tier. Core may not import the MCP layer, so
 * that assertion lives in the test that may.
 *
 * ## Why the semantic ids are listed instead of merely omitted
 *
 * An omission proves nothing: a rule nobody classified and a rule that correctly needs no default
 * look identical in a map that simply does not mention them. Naming them makes the second half of
 * the invariant checkable — the two sets are disjoint (proved at compile time in
 * `rule-threat-census.test.ts`, the one file that may name the MCP layer's `RuleId`) and their
 * union is what `RuleId` has to be.
 */

import type { Threat } from "@repo/foundation";

import { KG_RELATIONSHIP_CYCLE_THREAT } from "./graph-cycles.js";
import {
  KG_MISSING_RELATION_RULE,
  KG_MISSING_RELATION_THREAT,
} from "./missing-relation.js";
import {
  KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE,
  KG_ORPHAN_ENTITY_REJECTED_ONLY_THREAT,
  KG_ORPHAN_ENTITY_RULE,
  KG_ORPHAN_ENTITY_THREAT,
} from "./orphan-entity.js";
import {
  KG_RELATIONSHIP_CYCLE_RULE,
  KG_RELATIONSHIP_DOMAIN_RANGE_RULE,
  KG_RELATIONSHIP_DOMAIN_RANGE_THREAT,
  KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE,
  KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_THREAT,
  KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
  KG_RELATIONSHIP_REQUIRED_MISSING_THREAT,
  KG_RELATIONSHIP_UNATTRIBUTED_RULE,
  KG_RELATIONSHIP_UNATTRIBUTED_THREAT,
} from "../rdf/rules.js";
import { KG_PROSE_CONTRADICTION_RULE } from "./prose-contradiction-rule.js";
import {
  KG_SEMANTIC_CONTRADICTION_RULE,
  KG_SEMANTIC_TYPE_MISMATCH_RULE,
} from "./semantic-contradiction.js";
import {
  KG_ONTOLOGY_ACYCLICITY_RULE,
  KG_ONTOLOGY_ACYCLICITY_THREAT,
  KG_TYPE_UNDECLARED_RULE,
  KG_TYPE_UNDECLARED_THREAT,
  KG_TYPE_UNUSED_RULE,
  KG_TYPE_UNUSED_THREAT,
} from "./type-consistency.js";

/**
 * The ids whose threat the ENGINE decides per finding, and which therefore declare no default.
 *
 * Named by their own modules' constants, in the order those modules export them. Nothing reads this
 * at runtime — it exists so the split is stated once for both directions of the invariant.
 */
export const SEMANTIC_RULE_IDS = [
  KG_SEMANTIC_CONTRADICTION_RULE,
  KG_SEMANTIC_TYPE_MISMATCH_RULE,
  KG_PROSE_CONTRADICTION_RULE,
] as const;

/** One id the semantic engine produces: its threat is a judgement, never a rule default. */
export type SemanticRuleId = (typeof SEMANTIC_RULE_IDS)[number];

/**
 * The ids whose threat is a property of the RULE, so each one declares exactly one in
 * {@link RULE_THREATS}.
 *
 * This tuple is the type's source of truth: it IS `DeterministicRuleId`, and the map below is total
 * over it. An id missing from the map, or a map row with no id here, fails to compile.
 */
export const DETERMINISTIC_RULE_IDS = [
  KG_MISSING_RELATION_RULE,
  KG_ONTOLOGY_ACYCLICITY_RULE,
  KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE,
  KG_ORPHAN_ENTITY_RULE,
  KG_RELATIONSHIP_CYCLE_RULE,
  KG_RELATIONSHIP_DOMAIN_RANGE_RULE,
  KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE,
  KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
  KG_RELATIONSHIP_UNATTRIBUTED_RULE,
  KG_TYPE_UNDECLARED_RULE,
  KG_TYPE_UNUSED_RULE,
] as const;

/** One id a deterministic rule produces, and therefore one id that must declare a tier. */
export type DeterministicRuleId = (typeof DETERMINISTIC_RULE_IDS)[number];

/**
 * Every id this catalogue classifies is `DeterministicRuleId | SemanticRuleId`.
 *
 * The disjointness of that union is proved at compile time beside the exhaustiveness proof, in
 * `rule-threat-census.test.ts`: only that file may name the MCP layer's `RuleId`, so it is where an
 * id landing on both sides — or on neither — has to fail.
 */

/**
 * The threat each deterministic rule declares, read from the constant that rule's builder consumes.
 *
 * The bands, and the criterion behind each row (`odd/tasks/rule-threat-tiers.md`, S2):
 *
 * - `HIGH` — a finding whose remedy requires a HUMAN RULING before an ingest may proceed. In this
 *   system `HIGH` is the tier that refuses a run (`BLOCKING_DIMENSIONS = ["kg"]`,
 *   `packages/wiki/src/dimensions/blocking-eligibility.ts:40`), so it is a product decision about
 *   who stops the run and never merely a statement about how bad the graph looks.
 *   `kg.relationship-required-missing`: the Stack's own declaration states a mandatory count and the
 *   graph does not meet it, so a human ruling on the document being ingested is meaningful.
 *   `kg.relationship-max-count-exceeded`: the same test over the other bound — the declaration
 *   states a maximum and the graph asserts more — so the ruling is the same ruling on the same
 *   document. It is a SEPARATE rule and not a second sentence under its sibling's id, because the
 *   fact is the opposite one: no edge is absent, an edge the Stack forbids is present.
 * - `MEDIUM` — the graph asserts something its own model denies, or a structural check the
 *   declaration would have enabled cannot run at all.
 *   `kg.type-undeclared`: rows carry a class the declaration defines nowhere.
 *   `kg.relationship-domain-range`: a row connects classes its own type does not permit.
 *   `kg.relationship-cycle`: a cycle exists in a type the declaration calls acyclic.
 *   `kg.ontology-acyclicity-undeclared`: nothing is declared acyclic, so NO cycle can be judged —
 *   the check is inapplicable rather than a verdict, which is why it is not `HIGH` (see that
 *   constant's doc for the full ruling).
 * - `LOW` — information about the model or the corpus, asserting nothing false.
 *   `kg.orphan-entity`, `kg.missing-relation` (gaps in the graph), `kg.type-unused` (a declaration
 *   ahead of the corpus), `kg.relationship-unattributed-result` (a projection coverage diagnostic).
 *
 * The rejected-only state is `MEDIUM` exactly because it is the sibling of a `LOW`: an entity no
 * edge names is a gap, while an entity whose EVERY edge the ontology refused is a connection the
 * graph claims and its own declaration denies.
 */
export const RULE_THREATS: Readonly<Record<DeterministicRuleId, Threat>> = {
  [KG_MISSING_RELATION_RULE]: KG_MISSING_RELATION_THREAT,
  [KG_ONTOLOGY_ACYCLICITY_RULE]: KG_ONTOLOGY_ACYCLICITY_THREAT,
  [KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE]: KG_ORPHAN_ENTITY_REJECTED_ONLY_THREAT,
  [KG_ORPHAN_ENTITY_RULE]: KG_ORPHAN_ENTITY_THREAT,
  [KG_RELATIONSHIP_CYCLE_RULE]: KG_RELATIONSHIP_CYCLE_THREAT,
  [KG_RELATIONSHIP_DOMAIN_RANGE_RULE]: KG_RELATIONSHIP_DOMAIN_RANGE_THREAT,
  [KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE]: KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_THREAT,
  [KG_RELATIONSHIP_REQUIRED_MISSING_RULE]: KG_RELATIONSHIP_REQUIRED_MISSING_THREAT,
  [KG_RELATIONSHIP_UNATTRIBUTED_RULE]: KG_RELATIONSHIP_UNATTRIBUTED_THREAT,
  [KG_TYPE_UNDECLARED_RULE]: KG_TYPE_UNDECLARED_THREAT,
  [KG_TYPE_UNUSED_RULE]: KG_TYPE_UNUSED_THREAT,
};
