/**
 * @file packages/llmwiki-kg/ts/src/core/lint/graph-cycles-tier.test.ts
 * @description The `HIGH` on `kg.relationship-cycle` is what turns an ingest into a refusal, and
 * this file makes that differential PERMANENT.
 *
 * ## Why this exists next to the detector instead of in the route suite
 *
 * `odd/tasks/wiki-hold-path-proof.md`'s T4 proved the differential once, by rewriting
 * `threat: "HIGH"` to `"MEDIUM"` at `graph-cycles.ts:129` and re-running a real-database suite — a
 * measurement that left no trace in the tree, because a source rewrite cannot be committed as a
 * test. The claim it measured is the one this feature rests on: everything else about the finding
 * is identical between a run that refuses and a run that proceeds, so the TIER alone decides.
 *
 * The same claim is expressible through the two real public functions that own it — the detector
 * (`cycleFinding`) and the ONE verdict producer (`lintVerdict`, `@repo/foundation`) — with no
 * database, no rewrite and no double of either. So it is pinned here, in the module's own
 * directory, and it fails the day the rule stops declaring `HIGH` or the verdict stops reading it.
 *
 * ## What it does not claim
 *
 * Not that the finding is STORED, not that the wiki coordinator folds it, and not that a refusal
 * writes nothing: those are behavioural claims about real rows, and
 * `packages/api/src/host/wiki-hold-path-proof.test.ts` proves them over a real Stack. A verdict
 * over a finding and a refusal over stored rows are different classes of evidence, and neither
 * stands in for the other.
 */
import { describe, expect, it } from "vitest";

import { lintVerdict } from "@repo/foundation";
import { cycleFinding } from "./graph-cycles.js";
import type { KgFinding } from "./findings.js";

/** The relationship type whose acyclicity the finding is about. */
const CYCLE_TYPE = "DEPENDE_DE";

/** One closed ring of three distinct nodes: the shape `findCycles` returns for a stored cycle. */
const CYCLE_PATH: readonly string[] = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
];

/** The finding the shipped detector emits for that ring. */
function highThreatFinding(): KgFinding {
  return cycleFinding(CYCLE_TYPE, CYCLE_PATH);
}

/** The same finding with ONLY its tier rewritten: the one variable the differential moves. */
function mediumThreatFinding(): KgFinding {
  return { ...highThreatFinding(), threat: "MEDIUM" };
}

describe("the tier, and only the tier, decides whether this finding blocks (S3)", () => {
  it("emits HIGH from the shipped detector", () => {
    // The producer's own declaration, read off the value rather than off the source text.
    expect(highThreatFinding().threat).toBe("HIGH");
    expect(highThreatFinding().rule).toBe("kg.relationship-cycle");
  });

  it("feeds that finding to the verdict and gets the review decision", () => {
    const verdict = lintVerdict([highThreatFinding()]);

    expect(verdict.decision).toBe("review");
    expect(verdict.causes).toHaveLength(1);
    expect(verdict.causes[0]).toEqual(highThreatFinding());
  });

  it("proceeds for the same finding with only the tier changed", () => {
    const high = highThreatFinding();
    const medium = mediumThreatFinding();
    // The differential's own precondition, asserted instead of assumed: ONE field differs.
    const differing = (Object.keys(high) as (keyof KgFinding)[]).filter(
      (key) => high[key] !== medium[key],
    );
    expect(differing).toEqual(["threat"]);

    expect(lintVerdict([medium])).toEqual({ decision: "proceed", causes: [] });
  });
});
