/**
 * @file packages/llmwiki-kg/ts/src/core/lint/required-relationship-stack.test.ts
 * @description S2 over the stored rows: `lintKgStack` reports a Stack that does not carry the
 * requirement its own ontology declares, at the blocking tier the rule declares — which is what
 * makes the finding reach `list_findings`, `lint_kg` and the ingest verdict.
 *
 * ## Why the assertion is the composed report and not the detector
 *
 * `detectRelationshipConsistency` answers findings, and a finding the report never composes is a
 * finding no surface serves. The rule declares `HIGH`, and the tier only means something once it
 * travels: `lintKgStack` folds its findings into `lintVerdict`, so a `HIGH` among them is the
 * `review` a compile route answers by refusing. Both halves are pinned here, over a real Stack.
 */
import { describe, expect, it } from "vitest";
import { threatOf } from "@repo/foundation";

import { withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import { lintKgStack } from "./lint-stack.js";

/** The rule id as a consumer filters on it. */
const RULE = "kg.relationship-required-missing";

/** A declaration stating S1's own requirement: a use case needs at least one business rule. */
const DECLARATION = {
  entityTypes: ["USE_CASE", "BUSINESS_RULE"],
  relationshipTypes: ["REQUIRES"],
  requirements: [{ entityType: "USE_CASE", relationshipType: "REQUIRES", minCount: 1 }],
};

describe("S2 — the requirement reaches the composed report, at the tier the rule declares", () => {
  it("reports the unmet requirement of a stored Stack as a HIGH finding naming the entity", async () => {
    const findings = await withKgAxisFixture("required-relationship", async (fixture) => {
      await fixture.ontology(DECLARATION);
      await fixture.build({
        entities: [
          { name: "checkout", type: "USE_CASE" },
          { name: "pricing", type: "BUSINESS_RULE" },
        ],
      });
      return (await lintKgStack(fixture.db, fixture.stackId)).findings;
    });

    const [finding] = findings.filter((entry) => entry.rule === RULE);
    if (finding === undefined) throw new Error("the unmet requirement reached no report");
    expect(finding.subject).toBe("checkout");
    expect(finding.class).toBe("entity");
    expect(finding.severity).toBe("error");
    // The consumer-facing answer, which is what `list_findings` serialises and `lintVerdict` reads.
    expect(threatOf(finding)).toBe("HIGH");
  });
});
