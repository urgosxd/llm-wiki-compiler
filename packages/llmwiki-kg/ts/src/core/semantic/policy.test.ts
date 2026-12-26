/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/policy.test.ts
 * @description The recommendation table, its two escalations and its window rule
 * (S8, S10, L8).
 *
 * WHY THIS FILE EXISTS. The recommendation is the only part of the classifier that
 * tells somebody to act, so it is the part where a plausible-looking shortcut does
 * real damage: a `direct_contradiction` that returns `propose_supersession` deletes
 * knowledge, and a policy that reads `confidence` turns one probability into an
 * automatic decision (S10). The tests below pin one row per classification, both
 * escalations and their boundaries, and the window rule that decides whether a
 * temporal change may be superseded at all.
 *
 * The severity band in the table tests is `low` and the sufficiency `0.9` on purpose:
 * every row is asserted with BOTH escalations out of the way, so a row that reads
 * `no_action` cannot be passing because something else happened to fire.
 */

import { describe, expect, it } from "vitest";

import {
  SEVERITY_ESCALATION_BAND,
  SUFFICIENCY_THRESHOLD,
  recommendSemanticAction,
  validityWindowsAreOrderedAndDisjoint,
} from "./policy.js";
import type { SemanticRecommendation } from "./policy.js";
import type { SemanticClaim, SemanticClassification } from "./types.js";

/**
 * A claim with a full validity window, so a window test overrides exactly the bound
 * it is about.
 *
 * @param overrides - The fields this test varies.
 * @returns A complete claim.
 */
function claim(overrides: Partial<SemanticClaim> = {}): SemanticClaim {
  return {
    id: "claim-a",
    subjectId: "auth-service",
    predicate: "requires",
    objectId: "redis",
    statement: "AuthService requires Redis in production",
    polarity: "positive",
    modality: "required",
    context: { domainId: "infrastructure", environment: "production", validFrom: "2024-01-01", validTo: "2024-06-01" },
    provenance: { sourceId: "source-1" },
    ...overrides,
  };
}

/**
 * Runs the policy with both escalations disarmed unless a test asks for one.
 *
 * @param overrides - The policy inputs this test varies.
 * @returns The recommendation.
 */
function recommend(overrides: Partial<Parameters<typeof recommendSemanticAction>[0]> = {}): SemanticRecommendation {
  return recommendSemanticAction({
    classification: "compatible",
    severityBand: "low",
    sufficiency: 0.9,
    claimA: claim({ id: "claim-a" }),
    claimB: claim({ id: "claim-b", context: { domainId: "infrastructure", environment: "production", validFrom: "2024-06-01" } }),
    ...overrides,
  });
}

/** A validity window as the rule sees it: the two string bounds, nothing parsed. */
type Window = readonly [validFrom: string, validTo?: string];

/**
 * Builds a production claim carrying exactly the window given.
 *
 * The rule compares the caller's strings and nothing else — no clock, no parsing — so
 * a test states the two bounds it means. A window passed without an upper bound stays
 * open, which is what the shared-boundary and gap cases need from the later claim.
 *
 * @param id - Which claim of the pair this is.
 * @param window - The lower bound, and the upper bound when the window is closed.
 * @returns The claim.
 */
function claimWithWindow(id: string, [validFrom, validTo]: Window): SemanticClaim {
  const context: SemanticClaim["context"] = { domainId: "infrastructure", environment: "production", validFrom };
  return claim({ id, context: validTo === undefined ? context : { ...context, validTo } });
}

/**
 * Asserts the rule accepts two windows it can order, in the argument order given.
 *
 * One helper for the three accepted pairs, so the claim construction is written once
 * while each call site still states the pair it is about.
 *
 * @param first - The window of the claim passed first.
 * @param second - The window of the claim passed second.
 */
function expectAcceptedAsOrdered(first: Window, second: Window): void {
  const ruleAccepts = validityWindowsAreOrderedAndDisjoint(
    claimWithWindow("claim-a", first),
    claimWithWindow("claim-b", second),
  );
  expect(ruleAccepts).toBe(true);
}

const BASE_TABLE: readonly (readonly [SemanticClassification, SemanticRecommendation])[] = [
  ["compatible", "no_action"],
  ["equivalent", "no_action"],
  ["context_mismatch", "preserve_both"],
  ["partial_conflict", "investigate"],
  ["direct_contradiction", "human_review"],
  ["inverted_ordering", "human_review"],
  ["insufficient_information", "human_review"],
];

describe("recommendSemanticAction: the base table (L8)", () => {
  it.each(BASE_TABLE)("on %s recommends %s with no escalation in play", (classification, expected) => {
    expect(recommend({ classification })).toBe(expected);
  });
});

describe("validityWindowsAreOrderedAndDisjoint (L8)", () => {
  it("accepts an earlier window that ends before the later one starts", () => {
    expectAcceptedAsOrdered(["2024-01-01", "2024-06-01"], ["2024-07-01"]);
  });

  it("accepts the same windows named in the other order, so the rule is symmetric", () => {
    expectAcceptedAsOrdered(["2024-07-01"], ["2024-01-01", "2024-06-01"]);
  });

  it("treats a shared boundary instant as non-overlapping, since a window ends where the next begins", () => {
    expectAcceptedAsOrdered(["2024-01-01", "2024-06-01"], ["2024-06-01"]);
  });

  it("refuses two overlapping windows", () => {
    const earlier = claim();
    const overlapping = claim({
      context: { domainId: "infrastructure", environment: "production", validFrom: "2024-05-01", validTo: "2024-12-31" },
    });
    expect(validityWindowsAreOrderedAndDisjoint(earlier, overlapping)).toBe(false);
  });

  it("refuses a pair where one claim carries no validFrom", () => {
    const noStart = claim({ context: { domainId: "infrastructure", environment: "production", validTo: "2023-01-01" } });
    expect(validityWindowsAreOrderedAndDisjoint(noStart, claim({ id: "claim-b" }))).toBe(false);
  });

  it("refuses a pair where neither window was ever closed", () => {
    const open = { domainId: "infrastructure", environment: "production", validFrom: "2024-01-01" } as const;
    expect(validityWindowsAreOrderedAndDisjoint(claim({ context: open }), claim({ id: "claim-b", context: { ...open, validFrom: "2025-01-01" } }))).toBe(false);
  });
});

describe("recommendSemanticAction: temporal change (L8)", () => {
  it("proposes supersession for an ordered, non-overlapping pair", () => {
    expect(recommend({ classification: "temporal_change" })).toBe("propose_supersession");
  });

  it("preserves both when the windows overlap, because neither replaces the other", () => {
    const overlapping = claim({
      id: "claim-b",
      context: { domainId: "infrastructure", environment: "production", validFrom: "2024-05-01", validTo: "2024-12-31" },
    });
    expect(recommend({ classification: "temporal_change", claimB: overlapping })).toBe("preserve_both");
  });

  it("preserves both when the windows cannot be ordered at all", () => {
    const undated = claim({ context: { domainId: "infrastructure", environment: "production" } });
    expect(recommend({ classification: "temporal_change", claimA: undated, claimB: undated })).toBe("preserve_both");
  });
});

describe("recommendSemanticAction: severity escalation (L8, S8)", () => {
  it.each(["severe", "critical"] as const)("escalates investigate to human_review at %s", (severityBand) => {
    expect(recommend({ classification: "partial_conflict", severityBand })).toBe("human_review");
  });

  it.each(["none", "low", "moderate"] as const)("leaves investigate alone below %s", (severityBand) => {
    expect(recommend({ classification: "partial_conflict", severityBand })).toBe("investigate");
  });

  it("never escalates into supersession or no_action, whatever the band", () => {
    expect(recommend({ classification: "direct_contradiction", severityBand: "none" })).toBe("human_review");
    expect(recommend({ classification: "direct_contradiction", severityBand: "critical" })).toBe("human_review");
  });

  it("names the escalation band it compares against", () => {
    expect(SEVERITY_ESCALATION_BAND).toBe("severe");
  });
});

describe("recommendSemanticAction: sufficiency escalation (L8)", () => {
  it("forces human_review when sufficiency is below the threshold", () => {
    expect(recommend({ classification: "compatible", sufficiency: SUFFICIENCY_THRESHOLD - 0.0001 })).toBe("human_review");
  });

  it("treats exactly the threshold as sufficient", () => {
    expect(recommend({ classification: "compatible", sufficiency: SUFFICIENCY_THRESHOLD })).toBe("no_action");
  });

  it("overrides a supersession the classification would otherwise propose", () => {
    expect(recommend({ classification: "temporal_change", sufficiency: 0 })).toBe("human_review");
  });

  it("pins the threshold at one half", () => {
    expect(SUFFICIENCY_THRESHOLD).toBe(0.5);
  });
});
