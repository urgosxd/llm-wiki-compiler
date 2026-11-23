/**
 * @file packages/llmwiki-kg/ts/src/core/lint/cycle-axis.ts
 * @description S5, A10's one record: the cycles `detectGraphCycles` found among the relationship
 * types the ontology declares ACYCLIC, counted beside the edges those types' graphs hold — a
 * measurement OVER the detector's findings, never a second walk of the same rows.
 *
 * ## The one-detector rule
 *
 * The findings arrive as a parameter, exactly as A9's `measureRelationshipConsistency` takes what
 * `detectRelationshipConsistency` reported. Nothing here re-decides whether a path closes a cycle:
 * it counts and names what the detector found. What it DOES read for itself is the declaration —
 * the refusal conditions below are properties of the declaration, not of the findings — and the
 * denominator, which is a property of the substrate the rule ran over.
 *
 * ## Why the refusal stays the default, and stays the same sentence (S1)
 *
 * Judging a cycle is only meaningful for a relationship type the ontology declares acyclic: a cycle
 * in a symmetric, directional or unspecified relation is not a defect at all. When nothing is
 * declared, no type can be selected for a trail, so this axis cannot be measured — and it says so
 * with the sentence it has always served (pinned verbatim by the suite beside this file), because a
 * consumer that filtered on that reason yesterday must not have to relearn it today.
 *
 * The refusal is NOT inferred from the data. A Stack whose rows happen to hold no cycle is not
 * thereby acyclic — turning absence of evidence into an axiom is the failure this axis exists to
 * prevent — so the state is decided by the DECLARATION alone, before a single row is read.
 *
 * ## Why a structural zero states its reason and an empty population does not
 *
 * `measuredAxis` derives `measured-empty` from `population === 0`, which already says the declared
 * types' graphs are empty: there is no figure to explain. A `0` over a NON-empty population is the
 * other kind of zero — a search that ran and found nothing — and it must name the types it searched
 * and the edges it left out, or a reader cannot tell it from a check nobody performed.
 *
 * Read-only and deterministic (S1): every statement behind this module is a `select`, and the result
 * depends only on the rows present.
 */
import { measuredAxis, refusedAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord, HealthNamedItem } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";
import { KG_RELATIONSHIP_CYCLE_RULE } from "../rdf/rules.js";
import { countAcyclicRelationships } from "./graph-cycles.js";
import type { KgFinding } from "./findings.js";
import { readStackDeclaration } from "./type-consistency.js";

/** A10's id in the report. One module per axis, so the id has exactly one home. */
export const GRAPH_CYCLES_AXIS = "A10-graph-cycles";

/**
 * Why cycle validation is unavailable, pinned verbatim: the declaration names no acyclic type, so
 * no type can be selected for a trail.
 */
export const NO_ACYCLIC_TYPE_REASON =
  "the ontology declares no acyclic relationship type, so cycle validation is unavailable";

/**
 * What the denominator counted, in words: the edges of the declared acyclic types' own graphs.
 *
 * The unit is not obvious from the digits — A9 counts relationship rows too, over every pair the
 * declaration constrains — so the label says which rows these are and what makes them an edge: the
 * declared type, and the absence of a supersession stamp.
 */
export const CYCLES_POPULATION_LABEL =
  "relationship rows whose type the ontology declares acyclic and that are not superseded, each " +
  "one an edge of its type's graph";

/**
 * Why a non-empty measurement found no cycle: what was searched, and what it left out.
 *
 * A structural zero must say why it is zero. The two facts a reader needs are which types were
 * searched and that a superseded edge never participates (S6), because either one alone would let
 * them believe the zero covered something it did not.
 *
 * @param acyclicTypes - The relationship types the ontology declares acyclic.
 * @returns The sentence the record carries under `measured` with a count of `0`.
 */
export function acyclicTypesZeroReason(acyclicTypes: readonly string[]): string {
  const named = [...acyclicTypes].sort().join(", ");
  return (
    "no cycle was found among the relationships of the declared acyclic relationship types " +
    `[${named}], counting only relationships that are not superseded`
  );
}

/**
 * The named items this rule produced: the cycle a reader can act on, and the sentence stating it.
 *
 * Filtered by rule even though the detector emits only this one: a caller passing a whole lint's
 * findings to several measurements must not have another rule's findings counted here.
 *
 * @param findings - Every finding the run produced, whichever rule spoke.
 * @returns One item per finding of this rule, in the order the findings arrived.
 */
function itemsOf(findings: readonly KgFinding[]): readonly HealthNamedItem[] {
  return findings
    .filter((finding) => finding.rule === KG_RELATIONSHIP_CYCLE_RULE)
    .map((finding) => ({ id: finding.subject, detail: finding.message }));
}

/**
 * Measure A10 over one Stack, from the findings its detector produced.
 *
 * @param tx - Transaction or handle carrying the declaration read and the population read. Nothing
 *   is written through it.
 * @param stackId - The Stack the findings describe.
 * @param findings - The findings `detectGraphCycles` produced for this Stack. The second parameter
 *   of every measurement in this package: findings are the subject, the reads only supply the
 *   denominator and the refusal condition.
 * @returns The record. `no-verificado` with {@link NO_ACYCLIC_TYPE_REASON} when the declaration
 *   names no acyclic relationship type — the default, unchanged; `measured-empty` when the declared
 *   types hold no live edge; otherwise the cycles counted over those edges, `measured` with a count
 *   of `0` and its structural reason when the search found none.
 * @throws {OntologyError} When the stored declaration is present but malformed — the same failure
 *   the detector raises, raised once rather than reported as a clean zero.
 */
export async function measureGraphCycles(
  tx: Database,
  stackId: string,
  findings: readonly KgFinding[],
): Promise<HealthAxisRecord> {
  const ontology = await readStackDeclaration(tx, stackId);
  const acyclicTypes = ontology?.acyclicRelationshipTypes ?? [];
  if (acyclicTypes.length === 0) {
    return refusedAxis({ axis: GRAPH_CYCLES_AXIS, reason: NO_ACYCLIC_TYPE_REASON });
  }
  const population = await countAcyclicRelationships(tx, stackId, acyclicTypes);
  const items = itemsOf(findings);
  return measuredAxis({
    axis: GRAPH_CYCLES_AXIS,
    count: items.length,
    population,
    populationLabel: CYCLES_POPULATION_LABEL,
    // A zero over a non-empty population is a search that ran; it says what it searched.
    ...(population > 0 && items.length === 0
      ? { reason: acyclicTypesZeroReason(acyclicTypes) }
      : {}),
    items,
  });
}
