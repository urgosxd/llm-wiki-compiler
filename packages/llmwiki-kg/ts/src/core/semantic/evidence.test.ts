/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/evidence.test.ts
 * @description Selecting the evidence an assessment stands on, and refusing an
 * invented id instead of quietly dropping it (S9).
 *
 * WHY THIS FILE EXISTS. S9 says the classifier may not invent `evidenceIds`, and it
 * says HOW: "rejected, not filtered". Those are different programs. A filter returns
 * an assessment whose evidence list happens to contain only validated ids, so the
 * result looks right while the classifier silently answered a question the caller's
 * evidence does not support — and nobody ever learns an id was invented. A rejection
 * returns nothing at all, which is why the tests below assert the documented error
 * TYPE and its named `inventedIds`, and one of them proves no partial list can be
 * obtained: there is no resolved value to inspect, only a throw.
 *
 * The ids are asserted in the caller's order rather than sorted, because a selector's
 * order is the caller's statement about what mattered; re-ordering here would be a
 * second opinion on evidence the caller already validated.
 */

import { describe, expect, it } from "vitest";

import { InventedEvidenceIdError, selectAssessmentEvidence } from "./evidence.js";

const PROVIDED = ["evidence-1", "evidence-2"] as const;

describe("selectAssessmentEvidence: a validated selection passes through (S9)", () => {
  it("returns exactly the selected ids when every one of them was provided", () => {
    expect(selectAssessmentEvidence(["evidence-2"], PROVIDED)).toEqual(["evidence-2"]);
  });

  it("returns the whole provided set for the whole-set selection, in the caller's order", () => {
    expect(selectAssessmentEvidence(["evidence-2", "evidence-1"], PROVIDED)).toEqual(["evidence-2", "evidence-1"]);
  });

  it("accepts an empty selection", () => {
    expect(selectAssessmentEvidence([], PROVIDED)).toEqual([]);
  });

  it("accepts a repeated id, because de-duplication is not this module's decision to make", () => {
    expect(selectAssessmentEvidence(["evidence-1", "evidence-1"], PROVIDED)).toEqual(["evidence-1", "evidence-1"]);
  });
});

describe("selectAssessmentEvidence: an invented id is rejected, not filtered (S9)", () => {
  it("throws InventedEvidenceIdError naming exactly the ids outside the provided set", () => {
    try {
      selectAssessmentEvidence(["evidence-1", "evidence-invented"], PROVIDED);
    } catch (error) {
      expect(error).toBeInstanceOf(InventedEvidenceIdError);
      expect((error as InventedEvidenceIdError).inventedIds).toEqual(["evidence-invented"]);
      return;
    }
    throw new Error("the selection was accepted, so an invented id was laundered into an assessment");
  });

  it("names every invented id, not just the first one it meets", () => {
    expect(() => selectAssessmentEvidence(["ghost-1", "evidence-1", "ghost-2"], PROVIDED)).toThrow(
      InventedEvidenceIdError,
    );
    try {
      selectAssessmentEvidence(["ghost-1", "evidence-1", "ghost-2"], PROVIDED);
    } catch (error) {
      expect((error as InventedEvidenceIdError).inventedIds).toEqual(["ghost-1", "ghost-2"]);
    }
  });

  it("rejects the whole selection rather than returning the valid part of it", () => {
    let resolved: readonly string[] | undefined;
    try {
      resolved = selectAssessmentEvidence(["evidence-1", "evidence-invented"], PROVIDED);
    } catch {
      resolved = undefined;
    }
    expect(resolved).toBeUndefined();
  });
});
