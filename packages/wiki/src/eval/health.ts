/**
 * Health score evaluator for the eval harness.
 *
 * Aggregates the output of all 10+ lint rules into a single 0–100 score.
 * Errors on critical rules (broken links/citations, duplicates) cost 4 pts
 * each; contradicted pages cost 2 pts; all other warnings/info cost 1 pt each,
 * except the maintenance OBSERVATIONS named in OBSERVATION_RULES, which cost
 * nothing. The final score is clamped to [0, 100].
 */

import {
  checkBrokenWikilinks,
  checkBrokenCitations,
  checkMalformedClaimCitations,
  checkOrphanedPages,
  checkMissingSummaries,
  checkDuplicateConcepts,
  checkEmptyPages,
  checkLowConfidencePages,
  checkContradictedPages,
  checkInferredWithoutCitations,
  checkSchemaCrossLinks,
} from "../linter/rules.js";
import { loadSchema } from "../schema/loader.js";
import { countCandidates } from "../compiler/candidates.js";
import { lint } from "../linter/index.js";
import type { LintResult } from "../linter/types.js";
import type { HealthResult, HealthRuleResult } from "./types.js";

const MAX_SCORE = 100;
const ERROR_DEDUCTION = 4;
const CONTRADICTED_DEDUCTION = 2;
const DEFAULT_DEDUCTION = 1;

/** Rules treated as high-severity errors (−4 pts per violation). */
const ERROR_RULES = new Set([
  "broken-wikilink",
  "broken-citation",
  "duplicate-concept",
]);

/**
 * Rules whose findings are MAINTENANCE OBSERVATIONS rather than page-quality defects: their
 * severity is `info`, and their purpose is to be COUNTED in the lint health report
 * (`lint().health`, axes A6 and A7) — never to score a page. An orphan article is not a defect
 * (Wikipedia is full of them), and a lexical missing-link hit is an observation, because the
 * matcher cannot disambiguate homonyms.
 *
 * Excluded BY RULE ID, not by severity, and deliberately so. What an `info` finding costs in
 * general is a product decision this list does not make: `pending-target` is an info-severity
 * shipped rule with its own named zero, and a future info rule inherits the default rather than
 * arriving free by accident. These two ids were registered by the maintenance-checks feature and
 * charged one point each only because the default says "any non-error costs 1" — which silently
 * moved every score of a corpus carrying an orphan or an unlinked mention.
 */
const OBSERVATION_RULES = new Set(["orphan-concept", "missing-link"]);

/** Compute the point deduction for a single lint result. */
export function deductionFor(result: LintResult): number {
  if (OBSERVATION_RULES.has(result.rule)) return 0;
  if (result.rule === "pending-target") return 0;
  if (ERROR_RULES.has(result.rule)) return ERROR_DEDUCTION;
  if (result.rule === "contradicted-page") return CONTRADICTED_DEDUCTION;
  return DEFAULT_DEDUCTION;
}

/** Aggregate lint results into a per-rule summary with deduction totals. */
function aggregateRules(results: LintResult[]): HealthRuleResult[] {
  const map = new Map<string, HealthRuleResult>();
  for (const result of results) {
    const existing = map.get(result.rule);
    const deduction = deductionFor(result);
    if (existing) {
      existing.count++;
      existing.deduction += deduction;
    } else {
      map.set(result.rule, {
        rule: result.rule,
        count: 1,
        severity: result.severity,
        deduction,
      });
    }
  }
  return Array.from(map.values());
}

/**
 * Run all lint rules against the project root and return an aggregated
 * health score plus per-rule breakdown.
 * @param root - Absolute path to the project root.
 */
/**
 * Run all lint rules via the canonical linter orchestrator and return
 * flat results. Delegates to lint() so the rule list stays in sync with
 * the linter — no manual list to maintain. Used by evaluateHealth and
 * by page-health-distribution so both see the same diagnostics.
 */
export async function runAllLintRules(root: string): Promise<LintResult[]> {
  const summary = await lint(root);
  return summary.results;
}

export async function evaluateHealth(root: string): Promise<HealthResult> {
  const [allResults, pendingReviews] = await Promise.all([
    runAllLintRules(root),
    countCandidates(root).catch(() => 0),
  ]);

  const rules = aggregateRules(allResults);
  const totalDeduction = rules.reduce((sum, r) => sum + r.deduction, 0);
  const score = Math.max(0, MAX_SCORE - totalDeduction);

  return { score, maxScore: MAX_SCORE, rules, pendingReviews };
}
