/**
 * @file packages/llmwiki-kg/ts/src/core/lint/type-consistency-axis.ts
 * @description A8's two axis records — the undeclared direction and the unused direction — each a
 * measurement OVER the findings `detectTypeConsistency` already produced, never a second count of
 * the same rows.
 *
 * ## Why two records and not one
 *
 * The shared record carries exactly one `count` beside one `population`, and the two directions of
 * A8 have two different denominators that point in opposite ways: the undeclared direction counts
 * violations among the values the GRAPH holds, the unused direction counts violations among the
 * values the DECLARATION names. Folding them into one record would state one side's numerator over
 * the other side's denominator, and the reader would have no way to tell. The shared shape carries
 * no `direction` field by contract decision (`packages/foundation/src/health-report.ts`), so two
 * directions ship as two records — the same arrangement A1a/A1b/A1c and A4's pair already use.
 *
 * ## The one-detector rule
 *
 * The findings come in as a parameter, exactly as the wiki's `measureBrokenWikilinks(pages,
 * findings)` takes the findings `checkBrokenWikilinks` reported. Nothing here re-decides whether a
 * type is undeclared: it counts and names what the detector found. What it DOES read for itself is
 * the population — the distinct type values present, and the types declared — because a
 * denominator is a property of the substrate the rule ran over, not of its findings. That is the
 * same split the wiki measurement makes when it counts the links in the pages it was given.
 *
 * ## Why an absent ontology refuses BOTH records, and an empty Stack does not
 *
 * A Stack whose `stacks.ontology` column is NULL declared nothing, so "declared versus used" has
 * no second side: the comparison is unavailable, and a `0` would read exactly like a comparison
 * that found nothing. `refusedAxis` states that once, with its reason, and carries no figure a
 * reader could mistake for a result.
 *
 * An ontology present with zero types is the opposite case — and note `measuredAxis` derives
 * `measured-empty` from `population === 0`, so a Stack with no rows at all is a real measurement of
 * nothing: the undeclared record measures zero distinct values (correctly reporting nothing
 * undeclared), while the unused record still counts the declarations nothing uses. Refusing those
 * would tell an operator the axis was never measured when it was.
 */
import { measuredAxis, refusedAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord, HealthNamedItem } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";
import type { KgFinding } from "./findings.js";
import {
  KG_TYPE_UNDECLARED_RULE,
  KG_TYPE_UNUSED_RULE,
  readStackDeclaration,
  readUsedTypes,
} from "./type-consistency.js";

/** A8's undeclared direction: type values the rows hold that the declaration does not name. */
export const TYPE_UNDECLARED_AXIS = "A8-type-undeclared";

/** A8's unused direction: types the declaration names that no row of this Stack uses. */
export const TYPE_UNUSED_AXIS = "A8-type-unused";

/**
 * Why both records are refused when the column is NULL, pinned verbatim: an unexplained unknown
 * cannot be told apart from an axis nobody checked.
 *
 * Deliberately NOT exported: A9's refusal is a different sentence about a different comparison, so
 * one shared `NO_ONTOLOGY_REASON` would have been two served strings behind one importable name.
 * The verbatim pin lives in `type-consistency-axis.test.ts`; nothing outside this module reads it.
 */
const NO_ONTOLOGY_REASON =
  "the index declares no ontology, so declared-versus-used types cannot be compared";

/**
 * What the undeclared record measured, in words — the class of values and the class it was compared
 * against, because a denominator without its unit is a number a reader has to guess about.
 */
export const UNDECLARED_POPULATION_LABEL =
  "distinct entity and relationship type values present in this Stack, every verdict class, " +
  "counted once each and compared with the type values the index ontology declares";

/**
 * What the unused record measured, in words — the declarations, over the same comparison.
 *
 * Entity types and relationship types are counted together here because they are one side of one
 * comparison; every finding they produce still names its own class.
 */
export const UNUSED_POPULATION_LABEL =
  "entity types and relationship types the index ontology declares, each counted once and " +
  "compared with the distinct type values present in this Stack";

/**
 * The named items a rule produced: the subject a reader recognizes, and the sentence it explains.
 *
 * @param findings - Every finding this run produced, whichever rule spoke.
 * @param rule - The one rule whose findings are wanted.
 * @returns One item per finding, in the order the findings arrived.
 */
function itemsOf(findings: readonly KgFinding[], rule: string): readonly HealthNamedItem[] {
  return findings
    .filter((finding) => finding.rule === rule)
    .map((finding) => ({ id: finding.subject, detail: finding.message }));
}

/**
 * A8's records for a Stack whose declaration is absent: two refusals, never two zeros.
 *
 * @returns Both records in `no-verificado`, carrying the reason verbatim.
 */
function refusedRecords(): readonly [HealthAxisRecord, HealthAxisRecord] {
  return [
    refusedAxis({ axis: TYPE_UNDECLARED_AXIS, reason: NO_ONTOLOGY_REASON }),
    refusedAxis({ axis: TYPE_UNUSED_AXIS, reason: NO_ONTOLOGY_REASON }),
  ];
}

/**
 * Measure A8 over one Stack, from the findings its detector produced.
 *
 * @param tx - Transaction or handle carrying the population reads. Nothing is written through it.
 * @param stackId - The Stack the findings describe.
 * @param findings - The findings `detectTypeConsistency` produced for this Stack. The second
 *   parameter of every measurement in this package: findings are the subject, the reads only supply
 *   the denominators.
 * @returns Two records in the fixed order `[undeclared, unused]`. Both are refused when the Stack
 *   declared no ontology; otherwise the undeclared record counts its findings over the distinct
 *   type values the rows hold, and the unused record counts its findings over the types the
 *   ontology declares.
 * @throws {OntologyError} When the stored declaration is present but malformed — the same failure
 *   the detector raises, raised once rather than reported as a clean zero.
 */
export async function measureTypeConsistency(
  tx: Database,
  stackId: string,
  findings: readonly KgFinding[],
): Promise<readonly [HealthAxisRecord, HealthAxisRecord]> {
  const ontology = await readStackDeclaration(tx, stackId);
  if (ontology === undefined) return refusedRecords();

  const used = await readUsedTypes(tx, stackId);
  const declared = [...ontology.entityTypes, ...ontology.relationshipTypes];
  const undeclared = itemsOf(findings, KG_TYPE_UNDECLARED_RULE);
  const unused = itemsOf(findings, KG_TYPE_UNUSED_RULE);
  return [
    measuredAxis({
      axis: TYPE_UNDECLARED_AXIS,
      count: undeclared.length,
      population: used.entity.length + used.relationship.length,
      populationLabel: UNDECLARED_POPULATION_LABEL,
      items: undeclared,
    }),
    measuredAxis({
      axis: TYPE_UNUSED_AXIS,
      count: unused.length,
      population: declared.length,
      populationLabel: UNUSED_POPULATION_LABEL,
      items: unused,
    }),
  ];
}
