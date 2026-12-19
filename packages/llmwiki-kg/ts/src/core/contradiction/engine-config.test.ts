/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/engine-config.test.ts
 * @description The engine's own switch: off by default, one value that turns it on,
 * and a pair ceiling that falls back rather than failing a process (S10).
 *
 * WHY THIS FILE EXISTS. "Off by default" is the entire safety property of this unit
 * (S10): the engine is not wired into any path yet, and the day it is, a deployment
 * with no configuration must still behave exactly as it does today. So F1 asserts
 * the whole default object, not just `enabled`, and F2 asserts the NEGATIVE cases as
 * carefully as the positive one — `"true"`, `"yes"`, `"0"` and a blank all leaving
 * the engine off, because a truthiness test would silently enable it for a value
 * nobody chose. F3 pins the fallback of the numeric hint, which is a bound rather
 * than a correctness setting: "0", "-5" and "abc" cannot spend more or less than the
 * house default.
 *
 * X1-X3 pin the THIRD setting this unit gained (S14): `exclusivePredicates`, the
 * caller's declaration of which predicates are single-valued. The default is the
 * EMPTY list, and that is the honest shipped behaviour rather than a placeholder:
 * with nothing declared the semantic guards decide every retrieved pair `compatible`,
 * so the engine reports zero contradictions. X2 pins the CSV reading (trim, drop
 * blanks, blank means empty) and X3 pins that the result is frozen and de-duplicated,
 * because it is handed to a pure guard evaluator that must not see a list mutate
 * underneath it.
 *
 * M1-M3 pin the FOURTH setting (S15, `odd/tasks/predicate-cardinality.md` D1):
 * `multiValuedPredicates`, read from `LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES`
 * through the same `readStringList`. Its default is the empty list too — which is what
 * keeps every predicate UNKNOWN and keeps the model judging collisions — and the same
 * CSV reading, dedupe and freeze are asserted here rather than assumed from the sibling
 * list, because the two are parsed by one helper but exported as two settings.
 */

import { describe, expect, it } from "vitest";

import { DEFAULT_MAX_CANDIDATE_PAIRS, parseContradictionEngineConfig } from "./engine-config.js";

/** What one environment declares about the engine. */
interface EnvCase {
  readonly env: Record<string, string | undefined>;
  readonly enabled: boolean;
}

describe("parseContradictionEngineConfig: off by default (S10)", () => {
  it("leaves the engine disabled with the house pair ceiling when nothing is set", () => {
    expect(parseContradictionEngineConfig({})).toEqual({
      enabled: false,
      maxPairs: 200,
      exclusivePredicates: [],
      multiValuedPredicates: [],
    });
  });

  it("enables the engine only for exactly \"1\", after trimming", () => {
    const cases: readonly EnvCase[] = [
      { env: { LLMWIKI_CONTRADICTION_ENGINE: "1" }, enabled: true },
      { env: { LLMWIKI_CONTRADICTION_ENGINE: " 1 " }, enabled: true },
      { env: { LLMWIKI_CONTRADICTION_ENGINE: "true" }, enabled: false },
      { env: { LLMWIKI_CONTRADICTION_ENGINE: "yes" }, enabled: false },
      { env: { LLMWIKI_CONTRADICTION_ENGINE: "0" }, enabled: false },
      { env: { LLMWIKI_CONTRADICTION_ENGINE: "" }, enabled: false },
    ];

    const parsed = cases.map((declared) => ({
      enabled: parseContradictionEngineConfig(declared.env).enabled,
      expected: declared.enabled,
    }));

    expect(parsed.every((result) => result.enabled === result.expected)).toBe(true);
  });
});

describe("parseContradictionEngineConfig: the pair ceiling (S10, S12)", () => {
  it("accepts a positive integer as the ceiling", () => {
    const config = parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_MAX_PAIRS: " 250 " });

    expect(config.maxPairs).toBe(250);
  });

  it("falls back to the house default for a zero, a negative and a non-numeric value", () => {
    const values = ["0", "-5", "abc"];

    const maxPairs = values.map(
      (value) => parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_MAX_PAIRS: value }).maxPairs,
    );

    expect(maxPairs).toEqual(values.map(() => DEFAULT_MAX_CANDIDATE_PAIRS));
    expect(DEFAULT_MAX_CANDIDATE_PAIRS).toBe(200);
  });
});

describe("parseContradictionEngineConfig: the exclusivity declaration (S14)", () => {
  it("declares no exclusive predicate by default, so the engine detects nothing", () => {
    expect(parseContradictionEngineConfig({}).exclusivePredicates).toEqual([]);
  });

  it("reads a comma-separated list, trimming entries and dropping the empty ones", () => {
    const parsed = ["uses,requires", "uses, ,requires", ""].map(
      (value) => parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES: value }).exclusivePredicates,
    );

    expect(parsed).toEqual([["uses", "requires"], ["uses", "requires"], []]);
  });

  it("returns a frozen list with duplicates collapsed to one entry", () => {
    const declared = parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES: "uses,uses" })
      .exclusivePredicates;

    expect(declared).toEqual(["uses"]);
    expect(Object.isFrozen(declared)).toBe(true);
  });
});

describe("parseContradictionEngineConfig: the multi-valued declaration (S15)", () => {
  it("declares no multi-valued predicate by default, so every predicate stays unknown", () => {
    expect(parseContradictionEngineConfig({}).multiValuedPredicates).toEqual([]);
  });

  it("reads a comma-separated list, trimming entries and dropping the empty ones", () => {
    const parsed = ["ACTS_IN,CONSTRAINS", "ACTS_IN, ,CONSTRAINS", ""].map(
      (value) =>
        parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES: value })
          .multiValuedPredicates,
    );

    expect(parsed).toEqual([["ACTS_IN", "CONSTRAINS"], ["ACTS_IN", "CONSTRAINS"], []]);
  });

  it("returns a frozen list with duplicates collapsed to one entry", () => {
    const declared = parseContradictionEngineConfig({
      LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES: "ACTS_IN, ACTS_IN ",
    }).multiValuedPredicates;

    expect(declared).toEqual(["ACTS_IN"]);
    expect(Object.isFrozen(declared)).toBe(true);
  });
});
