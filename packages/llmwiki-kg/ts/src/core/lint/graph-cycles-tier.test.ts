/**
 * @file packages/llmwiki-kg/ts/src/core/lint/graph-cycles-tier.test.ts
 * @description The tier on `kg.relationship-cycle` is what decides whether an ingest is refused,
 * and this file makes that differential PERMANENT — with the tier the rule actually declares.
 *
 * ## Why this exists next to the detector instead of in the route suite
 *
 * `odd/tasks/wiki-hold-path-proof.md`'s T4 proved the differential once, by rewriting the tier at
 * `graph-cycles.ts:129` and re-running a real-database suite — a measurement that left no trace in
 * the tree, because a source rewrite cannot be committed as a test. The claim it measured is the one
 * this feature rests on: everything else about the finding is identical between a run that refuses
 * and a run that proceeds, so the TIER alone decides.
 *
 * The same claim is expressible through the two real public functions that own it — the detector
 * (`cycleFinding`) and the ONE verdict producer (`lintVerdict`, `@repo/foundation`) — with no
 * database, no rewrite and no double of either. So it is pinned here, in the module's own directory,
 * and it fails the day the rule stops declaring the tier it declares or the verdict stops reading it.
 *
 * ## Why the differential now runs UPWARD
 *
 * `odd/tasks/kg-cycle-tier.md` (S3) demoted the rule to `MEDIUM`: nothing consumes the declared
 * acyclicity, so a cycle is a report and must not refuse an ingest. The pair below therefore takes
 * the shipped finding as the ADMITTED half and lifts the tier to `HIGH` as the refusing half, which
 * keeps the measurement identical while following production. The lifting is explicit and local: the
 * value the rule declares is asserted from `cycleFinding`, never written by this file.
 *
 * ## What it does not claim
 *
 * Not that the finding is STORED, not that the wiki coordinator folds it, and not that an admission
 * writes anything: those are behavioural claims about real rows, and
 * `packages/api/src/host/wiki-hold-path-proof.test.ts` and
 * `routes/ingest/compile-verdict-refusal-tier.test.ts` prove them over a real Stack. A verdict over
 * a finding and a decision over stored rows are different classes of evidence, and neither stands in
 * for the other.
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
function shippedFinding(): KgFinding {
  return cycleFinding(CYCLE_TYPE, CYCLE_PATH);
}

/** The same finding with ONLY its tier lifted: the one variable the differential moves. */
function blockingFinding(): KgFinding {
  return { ...shippedFinding(), threat: "HIGH" };
}

describe("the tier, and only the tier, decides whether this finding blocks (S3)", () => {
  it("emits MEDIUM from the shipped detector", () => {
    // The producer's own declaration, read off the value rather than off the source text.
    expect(shippedFinding().threat).toBe("MEDIUM");
    expect(shippedFinding().rule).toBe("kg.relationship-cycle");
  });

  it("feeds that finding to the verdict and gets the proceed decision", () => {
    const verdict = lintVerdict([shippedFinding()]);

    // A tolerable criterion reports and does not refuse: this is the demotion's whole effect.
    expect(verdict).toEqual({ decision: "proceed", causes: [] });
  });

  it("refuses the same finding when only the tier is lifted to HIGH", () => {
    const shipped = shippedFinding();
    const blocking = blockingFinding();
    // The differential's own precondition, asserted instead of assumed: ONE field differs.
    const differing = (Object.keys(shipped) as (keyof KgFinding)[]).filter(
      (key) => shipped[key] !== blocking[key],
    );
    expect(differing).toEqual(["threat"]);

    const verdict = lintVerdict([blocking]);
    expect(verdict.decision).toBe("review");
    expect(verdict.causes).toHaveLength(1);
    expect(verdict.causes[0]).toEqual(blocking);
  });
});
