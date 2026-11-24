/**
 * @file src/dimensions/classifier-only-report.test.ts
 * @description S4 of `odd/tasks/wiki-medium-only.md`: the wiki linter must still run and still
 * REPORT. Removing its ability to block an ingest must not remove its findings from the report, and
 * the case that proves it is the one where NO dimension reported anything of its own — a
 * classifier-only `HIGH`.
 *
 * ## Why the window on the report is the suppression hook
 *
 * `IngestOutcome` carries per-dimension state and no findings, and a non-blocking run produces no
 * refusal: for a run that neither refuses nor holds, the caller-supplied suppressor is the ONLY
 * caller-side view of the folded report. That makes it the honest place to assert "the finding is
 * still reported" — a finding that never reaches the fold never reaches the filter either, which is
 * exactly the regression these cases exist to catch.
 *
 * ## Why the database is a recorder
 *
 * The facts at stake are "did a commit run" and "was a transaction opened", and both are visible
 * without storage: a rollout that rolled back also leaves no rows, so a row count cannot tell "never
 * committed" from "committed and rolled back". `DatabaseHandle` is structural, so a recorder
 * satisfies it with no cast and no database.
 *
 * ## Why the finding declares `HIGH`
 *
 * The classifier is the WIKI linter's output, and the human's rule is that the wiki has no blocking
 * tier. So the sharpest form of the requirement is a wiki-origin `HIGH`: it must be reported, and it
 * must not decide the run.
 *
 * The harness both this file and `provenance-survives-suppression.test.ts` build their ingests from
 * lives in `finding-provenance.fixtures.ts`; the finding does not, because a fixtures module is not
 * a module `packages/wiki/src` ships and this one must declare the tier it is about (L14).
 */
import { describe, expect, it } from "vitest";

import { ingestDimensions } from "./coordinator.js";
import { effectsOf, harness, STACK_ID, type StampedFinding } from "./finding-provenance.fixtures.js";
import type { LintResult } from "../linter/types.js";

/** The rule the classifier reports. It declares `HIGH` and must still not decide the run. */
const FIXTURE_HIGH_THREAT = "fixture-classifier-only-high";

/**
 * The classifier's finding: wiki-origin by construction, and blocking by tier.
 *
 * @returns A finding shaped like the wiki lint surface produces.
 */
function classifierHigh(): LintResult {
  return {
    rule: FIXTURE_HIGH_THREAT,
    severity: "error",
    file: "sources/fixture.md",
    message: `${FIXTURE_HIGH_THREAT} says so`,
    threat: "HIGH",
  };
}

/** What every case here expects of a run that reported and did not block. */
const COMMITTED_BOTH = {
  commits: ["wiki", "kg"],
  discards: [],
  transactions: 1,
  states: ["committed", "committed"],
} as const;

describe("a classifier-only finding with no dimension report is still REPORTED (S4)", () => {
  it("reaches the fold stamped and wiki-origin, and the ingest commits both dimensions", async () => {
    const { db, record, dimensions, input } = harness();
    const reports: StampedFinding[][] = [];

    const outcome = await ingestDimensions(db, STACK_ID, input, dimensions, {
      classifyThreats: () => [classifierHigh()],
      // Pass-through: a suppressor that keeps everything is "no suppression", observed.
      suppressResolved: ({ findings }) => {
        reports.push([...findings]);
        return Promise.resolve(findings);
      },
    });

    // REPORTED: the finding survived into the fold, stamped, with its provenance still `wiki`.
    expect(reports).toHaveLength(1);
    expect(reports[0]?.map((finding) => [finding.rule, finding.threat, finding.dimension])).toEqual([
      [FIXTURE_HIGH_THREAT, "HIGH", "wiki"],
    ]);
    expect(typeof reports[0]?.[0]?.id).toBe("string");
    // NOT BLOCKING: no dimension refused, so both commits ran in the one transaction.
    expect(effectsOf(record, outcome)).toEqual(COMMITTED_BOTH);
  });
});

describe("a classifier-only finding is SUPPRESSED, not dropped before the filter (S4)", () => {
  it("consults the configured suppressor with the finding, and still commits both dimensions", async () => {
    const { db, record, dimensions, input } = harness();
    const asked: string[] = [];
    const seen: StampedFinding[] = [];

    const outcome = await ingestDimensions(db, STACK_ID, input, dimensions, {
      classifyThreats: () => [classifierHigh()],
      // The human's record already covers this finding, so the filter answers with nothing.
      suppressResolved: ({ stackId, findings }) => {
        asked.push(stackId);
        seen.push(...findings);
        return Promise.resolve([]);
      },
    });

    // Suppression RAN: an early return on an empty DIMENSION report would hide the finding before
    // the filter entirely, which reads downstream as "the linter found nothing".
    expect(asked).toEqual([STACK_ID]);
    expect(seen.map((finding) => [finding.rule, finding.threat, finding.dimension])).toEqual([
      [FIXTURE_HIGH_THREAT, "HIGH", "wiki"],
    ]);
    // Suppressed is not blocked: an empty answer removes findings, it never refuses a run.
    expect(effectsOf(record, outcome)).toEqual(COMMITTED_BOTH);
  });
});
