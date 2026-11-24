/**
 * @file packages/llmwiki-kg/ts/src/core/health/total-axes.ts
 * @description S1 of the KG MEDIUM-tier unit: the health axis records whose measurement is
 * TOTAL, declared as data with the code that makes each one total.
 *
 * ## Why a declaration, when the axes could simply not refuse
 *
 * "This axis can never report `no-verificado`" is a fact about the code that a reader cannot see
 * from the outside: a `no-verificado` record and an axis that was never evaluated look identical
 * to a consumer, and an axis that cannot refuse looks identical to one that forgot. Gap 1 of this
 * unit asked the question that way — why can `A1a`/`A1b`/`A1c`/`A3`/`A4` never say "not
 * measured"? — and the honest answer turned out to be that they never need to: the report composes
 * every axis with no `try`/`catch` and no per-axis guard (`core/health/report.ts:70-78`), so an
 * axis that could not be measured has no representation at all and the report is simply never
 * produced. A served record is therefore always a real measurement.
 *
 * What the axes CAN report is a measurement of nothing, and `@repo/foundation/health-report`
 * already carries the state for it: `measured-empty` is derived from `population === 0`, so
 * "measured nothing" and "measured and clean" are separated by a state that exists and is pinned
 * (`packages/foundation/src/health-report.ts:96-100`). So the artifact this module contributes is
 * the DECLARATION, not a new branch: which axes are total, and the statement that makes each one
 * total, kept beside the axes themselves so the absence of a refusal is stated where a reader
 * looks for it instead of being inferred from a missing `refusedAxis` import.
 *
 * ## No refusal branch, and why adding one would be worse than nothing
 *
 * A `refusedAxis` path in any of these three modules would be unreachable in production — the
 * report is never produced for a Stack whose axis could not be read — and reachable in a test only
 * through a stubbed `tx`. A test that has to stub the transaction to reach a branch has proven that
 * the branch is syntax, not that the axis can fail, and the branch would then sit beside a
 * measurement that is total by construction, implying a failure mode the module does not have. The
 * absence is declared here instead, and `total-axes.test.ts` pins it against the report the route
 * serves: every declared record is `measured-empty` over an empty Stack, `measured` over a
 * populated one, and never `no-verificado` in either run.
 *
 * ## Why the ids are imported and never re-typed
 *
 * A declaration keyed by a second copy of an axis id is a declaration that can agree with itself
 * while disagreeing with the report: the id string would be right here and wrong there, and no test
 * comparing the map with itself could notice. So every id comes from the module that serves the
 * record, and the one composition that is not a constant — A4's per-table suffix — is built from
 * that module's own axis id, the same way the module builds it
 * (`core/health/class-composition.ts:226`).
 *
 * ## Why the record type is derived and not written out
 *
 * `Record<(typeof TOTAL_AXIS_IDS)[number], …>` makes the map EXHAUSTIVE: a key that is dropped, or
 * a record added to the tuple and not to the map, fails to compile. A `readonly TotalAxisRecord[]`
 * would let a record vanish silently, which is the exact defect this file exists to prevent one
 * level up.
 *
 * Read-only, deterministic, no model call (S2): this module declares constants and reads nothing.
 */
import {
  DIRECT_ATTRIBUTION_AXIS,
  EVIDENCE_ATTRIBUTION_AXIS,
  TRANSITIVE_ATTRIBUTION_AXIS,
} from "./attribution.js";
import { CLASS_COMPOSITION_AXIS } from "./class-composition.js";
import { ENDPOINT_INTEGRITY_AXIS } from "./endpoint-integrity.js";

/**
 * A4's entity record, spelled the way the module that serves it spells it.
 *
 * `measureClassComposition` names each record `${CLASS_COMPOSITION_AXIS}/${stack.suffix}`
 * (`core/health/class-composition.ts:226`) from the two table specs whose suffixes are the closed
 * literal union `"entities" | "relationships"` (`:67`, used at `:82` and `:92`). The suffixes are
 * not exported constants, so they are composed here from the exported id: re-typing the whole id
 * would be a second copy of a contract, while composing it keeps the one home of the prefix. The
 * suite pins the composed ids against the served report, so a drifted suffix fails as a dead
 * declaration.
 */
const ENTITY_COMPOSITION_RECORD = `${CLASS_COMPOSITION_AXIS}/entities` as const;

/** A4's relationship record, composed for the same reason as its entity sibling. */
const RELATIONSHIP_COMPOSITION_RECORD = `${CLASS_COMPOSITION_AXIS}/relationships` as const;

/**
 * Every record id whose measurement is total, in the report's own order.
 *
 * FIVE id constants and SIX records: `A4-class-composition` serves one record per table, which is
 * why the count of records is one larger than the count of modules they come from. (The feature
 * document's T4 line says "the five total axis records"; the number of records is six.)
 */
export const TOTAL_AXIS_IDS = [
  DIRECT_ATTRIBUTION_AXIS,
  TRANSITIVE_ATTRIBUTION_AXIS,
  EVIDENCE_ATTRIBUTION_AXIS,
  ENDPOINT_INTEGRITY_AXIS,
  ENTITY_COMPOSITION_RECORD,
  RELATIONSHIP_COMPOSITION_RECORD,
] as const;

/** One declared record id, derived from {@link TOTAL_AXIS_IDS} so the union cannot drift. */
export type TotalAxisId = (typeof TOTAL_AXIS_IDS)[number];

/** One total axis: which record, and the code that makes its measurement total. */
export interface TotalAxisDeclaration {
  /** The record id, as the report serves it. */
  readonly axis: TotalAxisId;
  /**
   * Why this record cannot be `no-verificado`, citing the statement that makes it total.
   *
   * Stated as the population the record was measured over, because that is what "total" means
   * here: every row one statement can return was counted, so there is no row class the record
   * could have failed to see and no failure left for a refusal to describe.
   */
  readonly reason: string;
}

/**
 * The total axes, keyed by id so a key can never be silently dropped.
 *
 * Each `reason` names the statement, not the axis's prose: a declaration that said "this axis is
 * total" and stopped would be a claim about itself, and the only thing that makes the claim
 * checkable is the `path:line` of the measurement it rests on.
 */
export const TOTAL_AXES: Record<TotalAxisId, TotalAxisDeclaration> = {
  [DIRECT_ATTRIBUTION_AXIS]: {
    axis: DIRECT_ATTRIBUTION_AXIS,
    reason:
      "Total: the denominator is rows.length of ONE select over this Stack's relationship rows " +
      "(core/health/attribution.ts:389-390), and the count is the structural 0 the missing " +
      "document column makes certain, so the record always states a measurement of the rows that " +
      "were read and never a refusal.",
  },
  [TRANSITIVE_ATTRIBUTION_AXIS]: {
    axis: TRANSITIVE_ATTRIBUTION_AXIS,
    reason:
      "Total: both figures come from the same one select over this Stack's relationship rows " +
      "(core/health/attribution.ts:389-390) — the denominator is rows.length and the numerator is " +
      "a filter of those same rows — so no row of the population can be missing from the count " +
      "and nothing is left for a refusal to describe.",
  },
  [EVIDENCE_ATTRIBUTION_AXIS]: {
    axis: EVIDENCE_ATTRIBUTION_AXIS,
    reason:
      "Total: the denominator is rows.length of the one relationship read " +
      "(core/health/attribution.ts:389-390) and the numerator classifies every one of those rows " +
      "as evidenced or not, so the measurement is over the whole population and the record is " +
      "always a result rather than a refusal.",
  },
  [ENDPOINT_INTEGRITY_AXIS]: {
    axis: ENDPOINT_INTEGRITY_AXIS,
    reason:
      "Total: one count(*) over this Stack's relationship rows — with the dangling subset as a " +
      "count(*) filter of the same statement (core/health/endpoint-integrity.ts:106-118) — so the " +
      "population and the numerator are the same snapshot and the record cannot be a refusal.",
  },
  [ENTITY_COMPOSITION_RECORD]: {
    axis: ENTITY_COMPOSITION_RECORD,
    reason:
      "Total: count(*) and count(*) filter over ontology_entities in one statement " +
      "(core/health/class-composition.ts:126-136), where ontology_verdict is NOT NULL and " +
      "constrained to the closed domain ('accepted','rejected') " +
      "(db/migration_kg_ontology_verdict.sql:75-78), so accepted + rejected == count(*) and no " +
      "row class can vanish from the split.",
  },
  [RELATIONSHIP_COMPOSITION_RECORD]: {
    axis: RELATIONSHIP_COMPOSITION_RECORD,
    reason:
      "Total: count(*) and count(*) filter over ontology_relationships in one statement " +
      "(core/health/class-composition.ts:126-136), where ontology_verdict is NOT NULL and " +
      "constrained to the closed domain ('accepted','rejected') " +
      "(db/migration_kg_ontology_verdict.sql:102-105), so accepted + rejected == count(*) and no " +
      "row class can vanish from the split.",
  },
};
