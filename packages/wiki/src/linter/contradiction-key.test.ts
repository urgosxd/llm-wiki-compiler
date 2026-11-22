/**
 * Behavioral pins for the contradiction key (S7) and the evidence fingerprint (S10).
 *
 * Every assertion is about the STRING a caller receives — its shape, its literal value, and which
 * other strings it is equal to — never about hashing internals. The duplicate-pair case is the one
 * this file exists for: two ingests that report the same disagreement in opposite order must land
 * on one key, and only a verbatim comparison of the two derived strings proves it.
 *
 * The two literal goldens (`cck:de1b33f04cbff87d`, `ev1:e19b2080a0b33372`) are computed outside
 * this module from the formula the spec writes down, so they pin the canonical hash INPUT and not
 * merely the fact that the function is deterministic relative to itself. A derivation that stayed
 * order-free while hashing a different shape would pass every relational assertion here and fail
 * those two.
 */
import { describe, expect, it } from "vitest";

import {
  CONTRADICTION_KEY_HEX_LENGTH,
  CONTRADICTION_KEY_PREFIX,
  EVIDENCE_FINGERPRINT_HEX_LENGTH,
  EVIDENCE_FINGERPRINT_PREFIX,
  contradictionKey,
  evidenceFingerprint,
  resolutionKey,
} from "./contradiction-key.js";
import { deriveLintFindingId } from "./finding-id.js";
import type { Contradiction, ContradictionSide, LintResult } from "./types.js";

const STACK = "stack-a";

/** One side of a disagreement: an identity plus the assertions/evidence backing it. */
const side = (identity: string, evidence: readonly string[] = []): ContradictionSide => ({
  identity,
  evidence,
});

/** A disagreement between exactly two sides, which is all S7 allows. */
const pair = (first: ContradictionSide, second: ContradictionSide): Contradiction => ({
  sides: [first, second],
});

const SIDE_A = side("assertion:a", ["source:a#1", "source:a#2"]);
const SIDE_B = side("assertion:b", ["source:b#1"]);

/** A blocking finding, optionally carrying the contradiction it names. */
const highFinding = (contradiction?: Contradiction): LintResult => ({
  rule: "contradiction",
  severity: "error",
  file: "concepts/a.md",
  message: "two sources disagree about the launch date",
  line: 7,
  threat: "HIGH",
  ...(contradiction === undefined ? {} : { contradiction }),
});

describe("the contradiction key does not depend on ingestion order", () => {
  it("gives A-then-B and B-then-A the same key, verbatim", () => {
    expect(contradictionKey(pair(SIDE_A, SIDE_B))).toBe(contradictionKey(pair(SIDE_B, SIDE_A)));
  });

  it("gives the same key when the same contradiction is built twice", () => {
    const rebuilt = (): Contradiction => ({
      sides: [
        { identity: "assertion:a", evidence: ["source:a#1", "source:a#2"] },
        { identity: "assertion:b", evidence: ["source:b#1"] },
      ],
    });
    expect(contradictionKey(rebuilt())).toBe(contradictionKey(rebuilt()));
  });

  it("derives the one key the spec's formula writes down", () => {
    expect(contradictionKey(pair(SIDE_A, SIDE_B))).toBe("cck:de1b33f04cbff87d");
  });
});

describe("the contradiction key is recognisable out of context", () => {
  it("is the cck: prefix plus sixteen lowercase hex characters", () => {
    const key = contradictionKey(pair(SIDE_A, SIDE_B));
    expect(key).toMatch(/^cck:[0-9a-f]{16}$/);
    expect(key).toHaveLength(CONTRADICTION_KEY_PREFIX.length + CONTRADICTION_KEY_HEX_LENGTH);
    expect(CONTRADICTION_KEY_PREFIX).toBe("cck:");
    expect(CONTRADICTION_KEY_HEX_LENGTH).toBe(16);
  });
});

describe("different disagreements get different keys", () => {
  it("distinguishes a pair that shares one side from the other", () => {
    const other = contradictionKey(pair(SIDE_A, side("assertion:c")));
    expect(other).not.toBe(contradictionKey(pair(SIDE_A, SIDE_B)));
    expect(other).toBe("cck:6d8a39e9640becf7");
  });
});

describe("evidence is the fingerprint's business, not the key's", () => {
  it("keeps one key when only the evidence behind the sides changes", () => {
    const grew = pair(
      side("assertion:a", ["source:a#1", "source:a#2", "source:z#9"]),
      side("assertion:b", []),
    );
    expect(contradictionKey(grew)).toBe(contradictionKey(pair(SIDE_A, SIDE_B)));
  });
});

describe("the evidence fingerprint follows the union, not the arrangement", () => {
  it("is unchanged by evidence listed on both sides", () => {
    const duplicated = pair(
      side("assertion:a", ["source:a#1", "source:a#2", "source:b#1"]),
      side("assertion:b", ["source:b#1"]),
    );
    expect(evidenceFingerprint(duplicated)).toBe(evidenceFingerprint(pair(SIDE_A, SIDE_B)));
  });

  it("is unchanged by the order evidence is listed in", () => {
    const reordered = pair(
      side("assertion:a", ["source:a#2", "source:a#1"]),
      side("assertion:b", ["source:b#1"]),
    );
    expect(evidenceFingerprint(reordered)).toBe(evidenceFingerprint(pair(SIDE_A, SIDE_B)));
  });

  it("changes when one more evidence identity joins the union", () => {
    const grew = pair(
      side("assertion:a", ["source:a#1", "source:a#2"]),
      side("assertion:b", ["source:b#1", "source:b#2"]),
    );
    expect(evidenceFingerprint(grew)).not.toBe(evidenceFingerprint(pair(SIDE_A, SIDE_B)));
  });

  it("derives the one fingerprint the spec's formula writes down", () => {
    expect(evidenceFingerprint(pair(SIDE_A, SIDE_B))).toBe("ev1:e19b2080a0b33372");
    expect(evidenceFingerprint(pair(SIDE_A, SIDE_B))).toMatch(/^ev1:[0-9a-f]{16}$/);
    expect(EVIDENCE_FINGERPRINT_PREFIX).toBe("ev1:");
    expect(EVIDENCE_FINGERPRINT_HEX_LENGTH).toBe(16);
  });
});

describe("a HIGH whose findings are not contradictions still resolves, on its finding id", () => {
  it("falls back to the wf: id the stamp derives when no contradiction is carried", () => {
    const finding = highFinding();
    const key = resolutionKey(STACK, finding, 0);
    expect(key).toBe(deriveLintFindingId(STACK, finding, 0));
    expect(key).toMatch(/^wf:[0-9a-f]{16}$/);
  });

  it("takes the occurrence into account only on that fallback", () => {
    expect(resolutionKey(STACK, highFinding(), 1)).not.toBe(resolutionKey(STACK, highFinding(), 0));
  });
});

describe("a contradiction finding resolves on its contradiction key", () => {
  it("hands back the cck: key rather than the per-occurrence finding id", () => {
    const contradiction = pair(SIDE_A, SIDE_B);
    const finding = highFinding(contradiction);
    expect(resolutionKey(STACK, finding, 0)).toBe(contradictionKey(contradiction));
    expect(resolutionKey(STACK, finding, 0)).toMatch(/^cck:[0-9a-f]{16}$/);
  });

  it("never collides with a wf: id, not even for the very same finding", () => {
    const contradiction = pair(SIDE_A, SIDE_B);
    expect(resolutionKey(STACK, highFinding(contradiction), 0)).not.toBe(
      resolutionKey(STACK, highFinding(), 0),
    );
  });

  it("ignores the occurrence, because it names the disagreement and not one report row", () => {
    const finding = highFinding(pair(SIDE_A, SIDE_B));
    expect(resolutionKey(STACK, finding, 3)).toBe(resolutionKey(STACK, finding, 0));
  });
});
