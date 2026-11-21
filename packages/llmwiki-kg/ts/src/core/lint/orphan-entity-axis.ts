/**
 * @file packages/llmwiki-kg/ts/src/core/lint/orphan-entity-axis.ts
 * @description A5's one axis record: the orphans `detectOrphanEntities` found, counted beside
 * every entity row of the Stack they were measured over — a measurement OVER the detector's
 * findings, never a second query of the same rows.
 *
 * ## The one-detector rule
 *
 * The findings arrive as a parameter, exactly as the wiki's `measureBrokenWikilinks(pages,
 * findings)` takes what `checkBrokenWikilinks` reported. Nothing here re-decides whether an
 * entity is an orphan: it counts and names what the detector found. What it DOES read for itself
 * is the denominator — the Stack's entity row count — because a population is a property of the
 * substrate the rule ran over, not of its findings. That is the same split
 * `measureRelationshipConsistency` makes, and the reason a `0` here means "no finding", never
 * "no query".
 *
 * ## Why the axis identity is imported and not retyped
 *
 * The health report already serves this record under `A5-orphan-entity`, with a population label
 * that names the class in words. Re-pointing that record at this measurement must not change its
 * identity for any consumer, so both strings are IMPORTED from the module that owns them
 * (`./axis-identity.ts`) rather than copied: a second literal is how a report's record quietly
 * becomes a second record of the same name.
 *
 * ## Why an empty Stack is measured instead of refused
 *
 * `measuredAxis` derives `measured-empty` from `population === 0`. A Stack with no entity row was
 * measured and found nothing, which is a real result; refusing it would tell an operator the axis
 * was never measured when it was. A refusal means the QUESTION could not be asked, and this
 * question can always be asked of any Stack. No `reason` travels with the record either, because
 * an orphan count needs no explanation beyond what the label and the items already say.
 */
import { measuredAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord, HealthNamedItem } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";
import { ORPHAN_ENTITY_AXIS, ORPHAN_ENTITY_POPULATION_LABEL } from "./axis-identity.js";
import type { KgFinding } from "./findings.js";
import { KG_ORPHAN_ENTITY_RULE, readEntityRowCount } from "./orphan-entity.js";

/**
 * The named items A5's rule produced: the entity a reader recognizes, and the sentence explaining
 * it.
 *
 * Filtered by rule even though today's detector emits only this one: a caller passing a whole
 * lint's findings to several measurements must not have another rule's findings counted here.
 *
 * @param findings - Every finding the run produced, whichever rule spoke.
 * @returns One item per finding of this rule, in the order the findings arrived.
 */
function itemsOf(findings: readonly KgFinding[]): readonly HealthNamedItem[] {
  return findings
    .filter((finding) => finding.rule === KG_ORPHAN_ENTITY_RULE)
    .map((finding) => ({ id: finding.subject, detail: finding.message }));
}

/**
 * Measure A5 over one Stack, from the findings its detector produced.
 *
 * @param tx - Transaction or handle carrying the population read. Nothing is written through it.
 * @param stackId - The Stack the findings describe.
 * @param findings - The findings `detectOrphanEntities` produced for this Stack. The second
 *   parameter of every measurement in this package: findings are the subject, the read only
 *   supplies the denominator.
 * @returns The record under the axis id and population label the health report already serves:
 *   the orphan count over the Stack's entity rows, with one named item per orphan. A Stack with
 *   no entity row is `measured-empty`, never a refusal.
 */
export async function measureOrphanEntities(
  tx: Database,
  stackId: string,
  findings: readonly KgFinding[],
): Promise<HealthAxisRecord> {
  const items = itemsOf(findings);
  return measuredAxis({
    axis: ORPHAN_ENTITY_AXIS,
    count: items.length,
    population: await readEntityRowCount(tx, stackId),
    populationLabel: ORPHAN_ENTITY_POPULATION_LABEL,
    items,
  });
}
