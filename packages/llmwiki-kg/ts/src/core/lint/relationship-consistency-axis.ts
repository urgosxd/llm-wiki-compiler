/**
 * @file packages/llmwiki-kg/ts/src/core/lint/relationship-consistency-axis.ts
 * @description A9's one axis record: the violations `detectRelationshipConsistency` found, counted
 * beside the relationship rows they were judged against — a measurement OVER the detector's
 * findings, never a second count of the same rows.
 *
 * ## The one-detector rule
 *
 * The findings arrive as a parameter, exactly as the wiki's `measureBrokenWikilinks(pages,
 * findings)` takes what `checkBrokenWikilinks` reported. Nothing here re-decides whether a pair is
 * forbidden: it counts and names what the detector found. What it DOES read for itself is the
 * denominator — the Stack's relationship row count — because a population is a property of the
 * substrate the rule ran over, not of its findings.
 *
 * ## Why the refusal is the product when there is nothing to judge
 *
 * A9 cannot fire for two different reasons, and neither is a zero: the Stack declared no ontology
 * at all, or the declaration carries no relationship domain or range. Both ship as `no-verificado`
 * with the reason stated, because a `0` would read exactly like a comparison that found nothing,
 * and a reader has no way to tell the two apart from the digits. The reasons are therefore part of
 * the contract, pinned verbatim by the test beside this file.
 *
 * ## Why an empty Stack is measured instead of refused
 *
 * `measuredAxis` derives `measured-empty` from `population === 0`. A Stack with a constraining
 * ontology and no relationship rows was measured and found nothing, which is a real result;
 * refusing it would tell an operator the axis was never measured when it was. A refusal means the
 * QUESTION could not be asked, and here it could.
 */
import { measuredAxis, refusedAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord, HealthNamedItem } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";
import type { KgFinding } from "./findings.js";
import {
  KG_RELATIONSHIP_DOMAIN_RANGE_RULE,
  readRelationshipRowCount,
} from "./relationship-consistency.js";
import { readStackDeclaration } from "./type-consistency.js";

/** A9's id in the report. One module per axis, so the id has exactly one home. */
export const RELATIONSHIP_CONSISTENCY_AXIS = "A9-relationship-domain-range";

/**
 * Why the record is refused when the column is NULL, pinned verbatim: an unexplained unknown
 * cannot be told apart from an axis nobody checked.
 *
 * The name is A9's own, not the shared `NO_ONTOLOGY_REASON`: A8's refusal and this one are two
 * different sentences about two different comparisons, so one name for both would be two served
 * strings behind one identifier — the failure mode a name is supposed to make impossible.
 */
export const NO_ONTOLOGY_DOMAIN_RANGE_REASON =
  "the index declares no ontology, so no domain or range can be judged";

/** Why the record is refused when the declaration constrains no relationship type. */
export const NO_CONSTRAINT_REASON =
  "the index declares no relationship domain or range, so no pair can be judged";

/**
 * What the denominator counted, in words: relationship rows, and the pair each one was judged as.
 *
 * The unit is not obvious from the digits — A4's relationship axis counts rows too, over a
 * different question — so the label says which rows and what was done with them. Named for its
 * axis for the same reason the reason above is: A11 emits a relationship label too, and it counts
 * a different thing (`every ontology verdict`, not `every verdict class` judged as a pair).
 */
export const RELATIONSHIP_CONSISTENCY_POPULATION_LABEL =
  "relationship rows in this Stack, every verdict class, each pair judged against the domain and " +
  "range its own relationship type declares";

/**
 * The named items this rule produced: the subject a reader recognizes, and the sentence explaining
 * it.
 *
 * Filtered by rule because the detector emits more than this one — the unattributed-result
 * diagnostic and the declared-requirement rule travel beside A9's findings — so a caller passing a
 * whole lint's findings to several measurements must not have another rule's counted here.
 *
 * @param findings - Every finding the run produced, whichever rule spoke.
 * @returns One item per finding of this rule, in the order the findings arrived.
 */
function itemsOf(findings: readonly KgFinding[]): readonly HealthNamedItem[] {
  return findings
    .filter((finding) => finding.rule === KG_RELATIONSHIP_DOMAIN_RANGE_RULE)
    .map((finding) => ({ id: finding.subject, detail: finding.message }));
}

/**
 * Measure A9 over one Stack, from the findings its detector produced.
 *
 * @param tx - Transaction or handle carrying the population read and the declaration read. Nothing
 *   is written through it.
 * @param stackId - The Stack the findings describe.
 * @param findings - The findings `detectRelationshipConsistency` produced for this Stack. The
 *   second parameter of every measurement in this package: findings are the subject, the reads only
 *   supply the denominator and the refusal conditions.
 * @returns The record. `no-verificado` with its reason when the Stack declared no ontology or the
 *   declaration constrains no relationship type; otherwise the violations counted over the Stack's
 *   relationship rows, `measured-empty` when it holds none.
 * @throws {OntologyError} When the stored declaration is present but malformed — the same failure
 *   the detector raises, raised once rather than reported as a clean zero.
 */
export async function measureRelationshipConsistency(
  tx: Database,
  stackId: string,
  findings: readonly KgFinding[],
): Promise<HealthAxisRecord> {
  const ontology = await readStackDeclaration(tx, stackId);
  if (ontology === undefined) {
    return refusedAxis({ axis: RELATIONSHIP_CONSISTENCY_AXIS, reason: NO_ONTOLOGY_DOMAIN_RANGE_REASON });
  }
  if (ontology.constraintsOf.size === 0) {
    return refusedAxis({ axis: RELATIONSHIP_CONSISTENCY_AXIS, reason: NO_CONSTRAINT_REASON });
  }
  const items = itemsOf(findings);
  return measuredAxis({
    axis: RELATIONSHIP_CONSISTENCY_AXIS,
    count: items.length,
    population: await readRelationshipRowCount(tx, stackId),
    populationLabel: RELATIONSHIP_CONSISTENCY_POPULATION_LABEL,
    items,
  });
}
