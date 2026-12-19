/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/multi-valued-declaration.test.ts
 * @description The multi-valued declaration as a DEPLOYMENT sets it: one environment variable
 * reaches the spend, the guards and the rendered request state, and the two behaviours the unit
 * must NOT change stay exactly as they are (S2, S3, S4).
 *
 * WHY THIS FILE EXISTS. The declaration existed as a parameter and had no configuration channel,
 * so a production deployment could not state it at all: cardinality stayed UNKNOWN for every
 * predicate, and the measured run turned `ACTS_IN` on one subject with 8 objects into 28 billed
 * pairs of one MEDIUM `partial_conflict` finding (37 findings in total across the five
 * predicates). The unit therefore proves the fix where the money is — the parsed environment
 * driving `runContradictionEngine` — and proves beside it that closing that channel did not
 * close the door the unit leaves open:
 *
 * - an UNKNOWN predicate (`IS_A`, two distinct objects, nothing declared) still reaches the model
 *   and still reports its `partial_conflict` at the `moderate` band U1's C2 detection depends on;
 * - an `opposed_polarity` pair still decides `direct_contradiction` and still reaches `HIGH`.
 *
 * Every assertion is on an observable effect of the run: the request count, the assessments, the
 * suppressed count, the truncation record and the state the vendor was asked about. Nothing here
 * reaches a vendor — every client is `ScriptedJevClient` — and nothing here declares a predicate
 * through engine deps: the parsed environment is the single authority (`odd/tasks/predicate-cardinality.md`,
 * D1).
 */

import { describe, expect, it } from "vitest";

import { parseContradictionEngineConfig } from "./engine-config.js";
import {
  FIXTURE_MODEL,
  changeFor,
  classified,
  contradictionAnswer,
  fixtureEdge,
  fixedEdgeSource,
  runUsagePair,
} from "./contradiction-test-fixtures.js";
import { runContradictionEngine } from "./evaluate.js";
import { DEFAULT_MIN_REPORTED_CONFIDENCE, keepsFinding } from "./severity.js";
import type { RelationshipEdge } from "./types.js";
import { findingOf } from "../lint/semantic-contradiction.js";
import { scriptedJevClient } from "../jev/doubles.js";

/** The five predicates the production run measured as genuinely multi-valued. */
const PRODUCTION_MULTI_VALUED = "ACTS_IN,CONSTRAINS,PART_OF,GRANTS,INTEGRATES_WITH";

/**
 * The engine as a deployment configures it: switched on, the five production predicates
 * declared multi-valued, every other setting at its house default.
 *
 * @param multiValued - The declaration list to parse; the five production predicates by default.
 * @returns The parsed configuration.
 */
function productionConfig(multiValued: string = PRODUCTION_MULTI_VALUED) {
  return parseContradictionEngineConfig({
    LLMWIKI_CONTRADICTION_ENGINE: "1",
    LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES: multiValued,
  });
}

/**
 * `count` edges from the fixture subject to distinct objects, all under one predicate.
 *
 * @param type - The predicate.
 * @param count - How many distinct objects, i.e. C(count, 2) candidate pairs.
 * @returns The edges.
 */
function fanOut(type: string, count: number): readonly RelationshipEdge[] {
  return Array.from({ length: count }, (_, index) =>
    fixtureEdge(`e-${type}-${String(index)}`, type, `obj-${type}-${String(index)}`),
  );
}

/**
 * Scripted answers for one run, enough that a run which wrongly asks still completes.
 *
 * @param count - How many answers to script.
 * @returns The scripted steps.
 */
function answers(count: number): readonly ReturnType<typeof contradictionAnswer>[] {
  return Array.from({ length: count }, () => contradictionAnswer());
}

/**
 * Runs the engine over one declared predicate's fan-out, with enough scripted answers that a run
 * which wrongly asks still completes instead of failing on an exhausted script.
 *
 * @param predicate - The predicate to fan out.
 * @param objects - How many distinct objects the subject points at.
 * @param pairs - C(objects, 2), the number of candidate pairs that fan-out produces.
 * @returns The run's client and result.
 */
async function runDeclaredFanOut(predicate: string, objects: number, pairs: number) {
  const client = scriptedJevClient(answers(pairs));
  const result = await runContradictionEngine(
    {
      change: changeFor(["ent-ada"], objects),
      source: fixedEdgeSource(fanOut(predicate, objects)),
    },
    { config: productionConfig(), client, model: FIXTURE_MODEL },
  );
  return { client, result };
}

/**
 * Asserts that a run asked nothing and accounted for every pair as suppressed.
 *
 * @param client - The scripted client the run used.
 * @param result - What the run reported.
 * @param pairs - The number of candidate pairs the fixture produces.
 */
function expectFullySuppressed(
  client: ReturnType<typeof scriptedJevClient>,
  result: Awaited<ReturnType<typeof runContradictionEngine>>,
  pairs: number,
): void {
  expect(client.requests).toHaveLength(0);
  expect(result.assessments).toEqual([]);
  expect(result.evaluations).toEqual([]);
  expect(result.suppressedCandidates).toBe(pairs);
  expect(result.truncation).toEqual({
    maxPairs: 200,
    totalCandidates: pairs,
    keptCandidates: pairs,
    droppedCandidates: 0,
    droppedByClass: { decidable: 0, undecidable: 0 },
  });
  expect(result.severity).toEqual({
    minConfidence: 0.7,
    assessedFindings: 0,
    keptFindings: 0,
    droppedFindings: 0,
  });
}

describe("the five production predicates cost nothing once the deployment declares them (S2, S4)", () => {
  const cases = [
    { predicate: "ACTS_IN", objects: 8, pairs: 28 },
    { predicate: "CONSTRAINS", objects: 4, pairs: 6 },
    { predicate: "PART_OF", objects: 2, pairs: 1 },
    { predicate: "GRANTS", objects: 2, pairs: 1 },
    { predicate: "INTEGRATES_WITH", objects: 2, pairs: 1 },
  ] as const;

  for (const { predicate, objects, pairs } of cases) {
    it(`${predicate} with ${objects} objects asks nothing and suppresses all ${pairs} pairs`, async () => {
      const { client, result } = await runDeclaredFanOut(predicate, objects, pairs);

      expectFullySuppressed(client, result, pairs);
    });
  }

  it("leaves an undeclared predicate assessed exactly as before", async () => {
    const { client, result } = await runUsagePair(productionConfig(), answers(1));

    expect(client.requests).toHaveLength(1);
    expect(result.assessments).toHaveLength(1);
    expect(result.suppressedCandidates).toBe(0);
    expect(result.severity.keptFindings).toBe(1);
  });
});

describe("the two declarations keep their precedence through the environment (D1)", () => {
  it("treats a predicate named on both lists as single-valued, and asks the model", async () => {
    const config = parseContradictionEngineConfig({
      LLMWIKI_CONTRADICTION_ENGINE: "1",
      LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES: "uses",
      LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES: "uses,depends_on",
    });
    const { client, result } = await runUsagePair(config, answers(1));

    expect(client.requests).toHaveLength(1);
    expect(result.suppressedCandidates).toBe(0);
    const state = JSON.parse(client.requests[0]?.state ?? "{}") as { predicateCardinality?: string };
    expect(state.predicateCardinality).toBe("single_valued");
  });
});

describe("the UNKNOWN default still reports C2 (S3, S4)", () => {
  it("keeps a partial_conflict on IS_A at the moderate band above the 0.7 floor", async () => {
    const edges = [
      fixtureEdge("is-a-1", "IS_A", "obj-change-of-role-and-remuneration-band"),
      fixtureEdge("is-a-2", "IS_A", "obj-change-of-remuneration-band"),
    ];
    const client = scriptedJevClient([classified("partial_conflict", 0.83, "severe")]);
    const result = await runContradictionEngine(
      { change: changeFor(["ent-ada"], 2), source: fixedEdgeSource(edges) },
      { config: productionConfig(), client, model: FIXTURE_MODEL },
    );

    expect(client.requests).toHaveLength(1);
    const state = JSON.parse(client.requests[0]?.state ?? "{}") as { predicateCardinality?: string };
    expect(state.predicateCardinality).toBe("unknown");
    expect(result.suppressedCandidates).toBe(0);
    expect(result.assessments).toHaveLength(1);
    const assessment = result.assessments[0]?.assessment;
    expect(assessment?.classification).toBe("partial_conflict");
    expect(assessment?.severityBand).toBe("moderate");
    expect(keepsFinding(assessment!, DEFAULT_MIN_REPORTED_CONFIDENCE)).toBe(true);
    expect(result.severity).toEqual({
      minConfidence: 0.7,
      assessedFindings: 1,
      keptFindings: 1,
      droppedFindings: 0,
    });
  });
});

/**
 * Runs the engine over an opposed-force pair about ONE object, under the given configuration.
 *
 * @param config - The parsed engine configuration the run uses.
 * @returns What the run reported, and the scripted client it used.
 */
async function runOpposedPair(config: ReturnType<typeof parseContradictionEngineConfig>) {
  const client = scriptedJevClient([contradictionAnswer(0.9)]);
  const result = await runContradictionEngine(
    {
      change: changeFor(["ent-servicio-pagos"], 2),
      source: fixedEdgeSource([rowAt("r-pos", "positive"), rowAt("r-neg", "negative")]),
    },
    { config, client, model: FIXTURE_MODEL },
  );
  return { client, result };
}

/**
 * Asserts that a run over the opposed-force pair asked once and reported a HIGH contradiction.
 *
 * @param client - The scripted client the run used.
 * @param result - What the run reported.
 */
function expectOpposedHigh(
  client: ReturnType<typeof scriptedJevClient>,
  result: Awaited<ReturnType<typeof runContradictionEngine>>,
): void {
  expect(client.requests).toHaveLength(1);
  expect(result.assessments).toHaveLength(1);
  const row = result.assessments[0]!;
  expect(row.assessment.classification).toBe("direct_contradiction");
  expect(row.assessment.explanation).toContain("opposed_polarity");
  expect(findingOf(row).threat).toBe("HIGH");
}

describe("an opposed_polarity pair still decides HIGH (S4)", () => {
  it("keeps the structural contradiction and its HIGH threat tier", async () => {
    const { client, result } = await runOpposedPair(productionConfig());

    expectOpposedHigh(client, result);
  });
});

describe("a declared multi-valued predicate never suppresses a same-object pair (S2, S4)", () => {
  it("still assesses an opposed_polarity pair whose predicate is declared multi-valued", async () => {
    const { client, result } = await runOpposedPair(productionConfig("REQUIERE"));

    expect(result.suppressedCandidates).toBe(0);
    expectOpposedHigh(client, result);
  });

  it("still suppresses a DISTINCT-object pair of that same declared predicate", async () => {
    const edges = [
      fixtureEdge("e-1", "REQUIERE", "ent-redis", "ent-servicio-pagos"),
      fixtureEdge("e-2", "REQUIERE", "ent-postgres", "ent-servicio-pagos"),
    ];
    const client = scriptedJevClient(answers(1));
    const result = await runContradictionEngine(
      { change: changeFor(["ent-servicio-pagos"], 2), source: fixedEdgeSource(edges) },
      { config: productionConfig("REQUIERE"), client, model: FIXTURE_MODEL },
    );

    expect(client.requests).toHaveLength(0);
    expect(result.suppressedCandidates).toBe(1);
    expect(result.assessments).toEqual([]);
  });
});

/** One stored row about the fixture object, with the force it states. */
function rowAt(id: string, polarity: "positive" | "negative"): RelationshipEdge {
  return {
    ...fixtureEdge(id, "REQUIERE", "ent-redis", "ent-servicio-pagos"),
    polarity,
    modality: "required",
  };
}
