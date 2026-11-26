/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-policy.test.ts
 * @description S6: the resolution policy PROPOSES and never decides.
 *
 * ## What this file is protecting
 *
 * A policy that decided would be a machine closing a human's disagreement, and the three rules the
 * parent pinned are DEFAULTS a human can change — so they are pinned here as one table, in the one
 * place they are stated, rather than scattered through the resolver that must never call them.
 *
 * ## Why the "writes nothing" case needs a real database
 *
 * "It only returns a value" is not an assertion: a pure function that also opened a connection
 * would look identical to a caller reading its signature. So the last case stores a row through the
 * real write path, asks the policy about the row the reader hands back, and then reads the row
 * again: the recommendation moves neither `status` nor `resolved_at` nor anything else.
 */
import { describe, expect, it } from "vitest";

import { withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import { contradictionEvidenceFingerprint } from "./contradiction-evidence.js";
import { proposeResolution } from "./contradiction-policy.js";
import {
  persistContradictionFindings,
  readContradictionFindings,
} from "./contradiction-store.js";
import type {
  ContradictionFindingInput,
  StoredContradictionFinding,
} from "./contradiction-store.js";

/** One finding, as the rule hands it to the store. */
const FINDING: ContradictionFindingInput = {
  id: "kgf:0123456789abcdef",
  rule: "kg.semantic-contradiction",
  severity: "error",
  threat: "HIGH",
  tier: "provider-judgement",
  class: "relationship",
  subject: "USES",
  message: "USES carries two values the assessor judged contradictory.",
};

/** The evidence reference the store records beside the row. */
function fingerprint(stackId: string): string {
  return contradictionEvidenceFingerprint({
    stackId,
    touchedEntityIds: ["66666666-6666-4666-8666-666666666666"],
    writtenRelationships: 1,
  });
}

/**
 * One stored finding, as the reader answers it, with only `runs` varied by a case.
 *
 * Built as a literal rather than by writing the row, because the rules are a function of the stored
 * COUNT and a case that had to compile a graph three times to reach `runs: 3` would be testing the
 * store's upsert instead of the policy.
 *
 * @param runs - How many assessments have seen this finding.
 * @returns The row a reader would have handed the policy.
 */
function findingSeen(runs: number): StoredContradictionFinding {
  return {
    stackId: "55555555-5555-4555-8555-555555555555",
    findingId: FINDING.id,
    rule: FINDING.rule,
    threat: "HIGH",
    tier: "provider-judgement",
    class: "relationship",
    subject: FINDING.subject,
    message: FINDING.message,
    // The judgement columns (S3): null here because this rule reads `runs` and nothing else, and the
    // policy is a function of the count, never of what the model answered.
    confidence: null,
    classification: null,
    severityBand: null,
    explanation: null,
    evidenceFingerprint: "ev1:0123456789abcdef",
    status: "reported",
    resolvedAt: null,
    runs,
    firstSeenAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-02T00:00:00.000Z",
  };
}

/** The three pinned rules as one table: the count that fires a rule, and what it proposes. */
const RULES = [
  { runs: 1, status: "request_more_evidence" },
  { runs: 2, status: "mark_disputed" },
  { runs: 3, status: "human_review" },
] as const;

describe("what the policy proposes for a stored finding", () => {
  it.each(RULES)("proposes $status for a finding seen $runs time(s)", ({ runs, status }) => {
    const proposal = proposeResolution(findingSeen(runs));
    expect(proposal.status).toBe(status);
    // One line, naming the count it reasoned from: a reason a human cannot check is decoration.
    expect(proposal.reason).toContain(String(runs));
    expect(proposal.reason).not.toContain("\n");
  });
});

describe("what the policy is not allowed to do", () => {
  it("writes nothing: the stored row is identical after a recommendation", async () => {
    await withKgAxisFixture("contradiction-policy-readonly", async (fixture) => {
      await fixture.db.transaction(async (tx) => {
        await persistContradictionFindings(tx, fixture.stackId, [FINDING], fingerprint(fixture.stackId));
      });
      const before = await fixture.db.transaction((tx) =>
        readContradictionFindings(tx, fixture.stackId),
      );
      const stored = before[0];
      if (stored === undefined) throw new Error("the store wrote no finding to ask about");

      // It really recommended something — a function that threw or answered `reported` would pass
      // the row comparison below for the wrong reason.
      expect(proposeResolution(stored).status).not.toBe("reported");

      const after = await fixture.db.transaction((tx) =>
        readContradictionFindings(tx, fixture.stackId),
      );
      expect(after).toEqual(before);
      expect(after[0]?.status).toBe("reported");
      expect(after[0]?.resolvedAt).toBeNull();
    });
  });
});
