/**
 * @file packages/wiki/src/services/ingest/jobs/lint-findings.test.ts
 * @description The reconciliation the job record publishes, asserted per dimension and at the
 * aggregate: `Σ findingsByThreat.values + untieredCount === findingCount`.
 *
 * ## Why the invariant is now a MEASUREMENT and not an identity
 *
 * With no `severity -> threat` table (`packages/foundation/src/lint-threat.ts`), a finding either
 * DECLARES a tier or declares none, and nothing fills one in. Every rule this lint can fire is
 * either deterministic — its tier is declared once, in `linter/rule-threats.ts` (wiki) and
 * `core/lint/rule-catalog.ts` (KG) — or judged per finding by the engine that produced it, in which
 * case it writes the tier itself. So the two halves still partition the findings exactly, and the
 * sum is checked here over a mix of all three states rather than assumed to hold because a default
 * made it true.
 *
 * ## Why the aggregate case is not the per-dimension case repeated
 *
 * A dimension's counts are produced from ITS findings; the record's counts are produced from every
 * finding at once. A reducer that dropped an untiered finding, or bucketed it as `LOW`, would keep
 * the aggregate sum right by coincidence in one arrangement and wrong in another — which is why the
 * mixed set below carries an untiered finding in each dimension and one with no stamp at all.
 */

import { describe, expect, it } from "vitest";

import type { DimensionName } from "../../../dimensions/types.js";
import type { LintResult } from "../../../linter/types.js";
import type { ReportedFinding } from "./corpus-report.js";
import { findingsByDimensionOf, findingsByThreatOf } from "./lint-findings.js";

/**
 * One finding, with the threat and dimension a caller states.
 *
 * @param rule - The rule id, used as the message too so a failure names its case.
 * @param threat - The declared tier, or `undefined` for a finding that declares none.
 * @param dimension - The stamped dimension, or `undefined` when the finding carries no stamp.
 * @returns The finding, with `threat` ABSENT (not `undefined`) when none was declared.
 */
function finding(
  rule: string,
  threat: "HIGH" | "MEDIUM" | "LOW" | undefined,
  dimension?: DimensionName,
): ReportedFinding {
  const base: LintResult = {
    rule,
    severity: "warning",
    file: `/x/${rule}.md`,
    message: rule,
    ...(threat === undefined ? {} : { threat }),
  };
  return dimension === undefined ? base : { ...base, dimension };
}

/** The sum of a counts map: the left-hand half of the invariant. */
function total(counts: Readonly<Partial<Record<string, number>>>): number {
  return Object.values(counts).reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

/**
 * A set mixing all three states at the aggregate: declared deterministically, declared by a semantic
 * engine, and not declared at all — including one finding that carries no dimension stamp.
 */
const MIXED_FINDINGS: readonly ReportedFinding[] = [
  finding("broken-wikilink", "MEDIUM", "wiki"),
  finding("orphan-concept", "LOW", "wiki"),
  finding("kg.relationship-cycle", "MEDIUM", "kg"),
  finding("kg.semantic-contradiction", "HIGH", "kg"),
  // Untiered: a `provider-judgement` finding whose engine stated no gravity, and one with no stamp
  // at all. Neither may enter a bucket.
  finding("low-confidence", undefined, "wiki"),
  finding("unclassified", undefined),
];

/** The same three states, arranged so each dimension can be reduced on its own. */
const DIMENSION_FINDINGS: readonly ReportedFinding[] = [
  finding("broken-wikilink", "MEDIUM", "wiki"),
  finding("low-confidence", undefined, "wiki"),
  finding("kg.type-unused", "LOW", "kg"),
  finding("kg.relationship-cycle", "MEDIUM", "kg"),
  finding("kg.semantic-node-conflict", "HIGH", "kg"),
  finding("unstamped", undefined),
];

describe("findingsByThreatOf — the two halves partition the findings", () => {
  it("reconciles at the AGGREGATE over declared, semantic and untiered findings", () => {
    const findings = MIXED_FINDINGS;
    const { counts, untieredCount } = findingsByThreatOf(findings);
    expect(counts).toEqual({ HIGH: 1, MEDIUM: 2, LOW: 1 });
    expect(untieredCount).toBe(2);
    expect(total(counts) + untieredCount).toBe(findings.length);
  });

  it("reconciles PER DIMENSION, each from that dimension's own findings", () => {
    const findings = DIMENSION_FINDINGS;
    const byDimension = findingsByDimensionOf(findings);
    expect([...byDimension.buckets.keys()]).toEqual(["wiki", "kg"]);
    for (const [dimension, bucket] of byDimension.buckets) {
      const { counts, untieredCount } = findingsByThreatOf(bucket);
      expect(total(counts) + untieredCount, dimension).toBe(bucket.length);
    }
    // And the aggregate still reconciles with the same findings, unstamped included.
    const aggregate = findingsByThreatOf(findings);
    expect(total(aggregate.counts) + aggregate.untieredCount).toBe(findings.length);
    expect(byDimension.unstampedCount).toBe(1);
  });

  it("leaves a level absent instead of writing a zero for it", () => {
    // `HIGH: 0` would be read by a client as "a high finding exists and there are none of them",
    // and the key's absence is what lets a caller tell "no level was produced" from "this level
    // produced nothing".
    expect(findingsByThreatOf([finding("orphan-concept", "LOW")])).toEqual({
      counts: { LOW: 1 },
      untieredCount: 0,
    });
    expect(findingsByThreatOf([])).toEqual({ counts: {}, untieredCount: 0 });
    expect(findingsByThreatOf([finding("low-confidence", undefined)])).toEqual({
      counts: {},
      untieredCount: 1,
    });
  });
});
