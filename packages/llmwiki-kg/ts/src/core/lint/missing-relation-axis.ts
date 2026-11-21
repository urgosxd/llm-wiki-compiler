/**
 * @file packages/llmwiki-kg/ts/src/core/lint/missing-relation-axis.ts
 * @description S7, A6's one axis record: the findings `detectMissingRelations` produced, counted
 * by UNORDERED PAIR over the pair population the shipped record already publishes — a measurement
 * OVER the detector's findings, never a second detector that happens to agree.
 *
 * ## The one-detector rule
 *
 * The findings arrive as a parameter, exactly as the wiki's `measureBrokenWikilinks(pages, findings)`
 * takes what `checkBrokenWikilinks` reported, and as every measurement in this package does. Nothing
 * here re-decides whether a pair is missing a relation: it counts and names what the detector found.
 * What it DOES read for itself is the denominator, because a population is a property of the rows the
 * rule ran over and not of its findings — a pair an edge already joins produces no finding and still
 * counts among the pairs the rule looked at.
 *
 * ## Two units, and why the record's is the pair
 *
 * A finding is per `(pair, document, chunk)`: a reader acts on one by opening the chunk it names, so
 * a pair missing in two chunks is two facts about two places and the detector must keep saying so.
 * The record measures something narrower — "which two entities are unlinked" — and that answer does
 * not multiply with the number of places the pair was seen: one subject, one count, one item whose
 * detail carries every chunk the pair was missing in, joined in the detector's own order. So `count`
 * is the number of DISTINCT finding subjects, never the number of findings: counting findings here
 * would divide a reader's attention by how often the same pair recurs, and would make the figure
 * incomparable with the pair population it is shown beside.
 *
 * ## Which denominator, and why `count <= population` holds by construction
 *
 * The shipped label counts `entity pairs sharing a source chunk in this Stack, each unordered pair
 * counted once`, so the denominator is that population, read from the detector's own pair fold
 * (`readCoOccurringPairCount`, in `./missing-relation.ts`) rather than retyped or re-derived here.
 * A second fold would be a second definition of pair identity — the class of bug this campaign
 * already paid for once — so the fold lives in exactly one module and this axis asks it for its
 * size. Every subject with a finding is one of exactly those pairs, so `count <= population` holds
 * by construction, which `measuredAxis` enforces: a count outside its own denominator is refused
 * there as a lie, never clamped.
 *
 * ## The record's identity is the shipped one, imported rather than retyped
 *
 * `A6-missing-relation` is live today on the health route, and S7 re-points that record at this
 * measurement, so a record whose `axis` or `populationLabel` changed on the way would be a second
 * record in the same position of the same report — the duplication this campaign exists to remove.
 * Both strings are therefore IMPORTED from the one module that owns them (`./axis-identity.ts`),
 * never copied, and a test beside this file pins them a second time verbatim.
 *
 * ## Why an empty population is measured and not refused
 *
 * `measuredAxis` derives `measured-empty` from `population === 0`. A Stack whose evidence co-observes
 * no pair of entities was measured and found nothing, which is a real result; refusing it would tell
 * an operator the axis was never measured. Nothing here can be refused for want of a declaration
 * either — the rule compares two sets of rows that already exist, and no absence makes it mute.
 */
import { measuredAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord, HealthNamedItem } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";
import { MISSING_RELATION_AXIS, MISSING_RELATION_POPULATION_LABEL } from "./axis-identity.js";
import type { KgFinding } from "./findings.js";
import { KG_MISSING_RELATION_RULE, readCoOccurringPairCount } from "./missing-relation.js";

/**
 * The named items this rule produced: the subject a reader recognizes, and the sentences locating it.
 *
 * Filtered by rule even though the detector emits only this one: a caller passing a whole lint's
 * findings to several measurements must not have another rule's findings counted here. The id is the
 * subject — one unordered pair — so the findings a pair produced across several chunks collapse into
 * ONE item, and the details that told them apart are joined into the detail, in the order the
 * detector emitted them (rule, class, subject, message), which is a property of the rows and not of
 * the order they were stored in.
 *
 * @param findings - Every finding the run produced, whichever rule spoke.
 * @returns One item per distinct subject of this rule, in the order the findings arrived.
 */
function itemsOf(findings: readonly KgFinding[]): readonly HealthNamedItem[] {
  const details = new Map<string, string[]>();
  for (const finding of findings) {
    if (finding.rule !== KG_MISSING_RELATION_RULE) continue;
    const held = details.get(finding.subject);
    if (held === undefined) details.set(finding.subject, [finding.message]);
    else held.push(finding.message);
  }
  return [...details].map(([id, messages]) => ({ id, detail: messages.join("; ") }));
}

/**
 * The denominator A6 publishes: every distinct unordered pair sharing a source chunk, once.
 *
 * Read through the detector's own pair fold rather than rebuilt here, because the fold — the
 * grouping per `(document, chunk)` and the dedup across chunks — has exactly one home in this
 * package (`readCoOccurringPairCount`, beside the detector). A copy of it here would be a second
 * definition of pair identity, and two definitions of a fold disagree eventually.
 *
 * @param tx - Transaction or handle carrying the population read. Nothing is written through it.
 * @param stackId - The Stack whose co-occurring pairs are counted.
 * @returns How many distinct unordered pairs the Stack's evidence co-observes in a source chunk.
 */
async function pairPopulation(tx: Database, stackId: string): Promise<number> {
  return await readCoOccurringPairCount(tx, stackId);
}

/**
 * Measure A6 over one Stack, from the findings its detector produced.
 *
 * @param tx - Transaction or handle carrying the population read. Nothing is written through it.
 * @param stackId - The Stack the findings describe.
 * @param findings - The findings `detectMissingRelations` produced for this Stack. The second
 *   parameter of every measurement in this package: findings are the subject, the reads only supply
 *   the denominator.
 * @returns The record, under the shipped axis id and population label, carrying the DISTINCT missing
 *   pairs counted over every distinct co-occurring pair the evidence holds — one item per pair, its
 *  *   detail naming every chunk the pair was missing in. `measured-empty` when the evidence
 *   co-observes no pair at all.
 */
export async function measureMissingRelations(
  tx: Database,
  stackId: string,
  findings: readonly KgFinding[],
): Promise<HealthAxisRecord> {
  const items = itemsOf(findings);
  return measuredAxis({
    axis: MISSING_RELATION_AXIS,
    count: items.length,
    population: await pairPopulation(tx, stackId),
    populationLabel: MISSING_RELATION_POPULATION_LABEL,
    items,
  });
}
