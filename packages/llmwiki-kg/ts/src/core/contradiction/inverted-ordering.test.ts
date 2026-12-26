/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/inverted-ordering.test.ts
 * @description The ordering-inversion contradiction class (S2, S3, S5): opposite-direction edges of
 * a relationship type the Stack declares antisymmetric are classified `inverted_ordering`, the
 * classification joins the contradictory set WITHOUT a band clamp, its policy base is
 * `human_review`, and the antisymmetric declaration outranks a multi-valued one for an inverted
 * pair.
 *
 * WHY THIS FILE EXISTS. U2 made the reversal pair a CANDIDATE (`candidates.ts`, unordered endpoint
 * set, declared antisymmetric types only). A candidate is not a verdict: the pair reached the
 * classifier as two claims with opposite `subjectId`/`objectId` and no guard arm recognised it, so
 * the model's own answer stood. The measured CU-01 shape — `activo PRECEDES firma` against
 * `firma PRECEDES activo`, one type declared antisymmetric — therefore produced whatever the model
 * guessed instead of a structural ordering contradiction.
 *
 * Every case drives the PUBLIC evaluation path (`runContradictionEngine`, `recommendSemanticAction`,
 * `keepsFinding`) or the pure selector: no database, no vendor, and no internal storage. The
 * describes stay small so a failure names the rule that moved.
 */
import { describe, expect, it } from "vitest";

import {
  FIXTURE_MODEL,
  changeFor,
  classified,
  fixtureEdge,
  fixedEdgeSource,
  usagePair,
} from "./contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { runContradictionEngine } from "./evaluate.js";
import type { EngineRunResult } from "./evaluate.js";
import { normalizeEdge } from "./normalize.js";
import { assessSemanticConflict } from "../semantic/assess.js";
import { recommendSemanticAction } from "../semantic/policy.js";
import { semanticClaim } from "../semantic/semantic-test-fixtures.js";
import { scriptedJevClient } from "../jev/doubles.js";
import type { JevDecisionResponse } from "../jev/types.js";
import type { RelationshipEdge } from "./types.js";

/** The declared antisymmetric type the CU-01 probe measured. */
const DECLARED = "PRECEDES";

/** One scripted answer that lets the structural rule speak: `compatible`, confident, `severe`. */
const DECISIVE_ANSWER = classified("compatible", 0.9, "severe");

/**
 * The two stored edges of one reversal: `activo PRECEDES firma` and `firma PRECEDES activo`.
 *
 * @param type - The relationship type both edges carry.
 * @returns The two edges, in a fixed order.
 */
function reversalEdges(type: string = DECLARED): readonly RelationshipEdge[] {
  return [fixtureEdge("e1", type, "firma", "activo"), fixtureEdge("e2", type, "activo", "firma")];
}

/** One enabled engine run: the edges, the declarations and the scripted answers the test names. */
interface EngineRun {
  /** The retrieved edges. */
  readonly edges: readonly RelationshipEdge[];
  /** The touched entity ids; `["activo"]` by default. */
  readonly touched?: readonly string[];
  /** The types the Stack declares antisymmetric, when the test declares any. */
  readonly antisymmetric?: readonly string[];
  /** The predicates the deployment declares multi-valued, as the environment variable spells them. */
  readonly multiValued?: string;
  /** The scripted vendor answers; one decisive answer by default. */
  readonly answers?: readonly JevDecisionResponse[];
}

/**
 * Runs the enabled engine and reports the spend beside the result.
 *
 * @param options - The edges, the declarations and the scripted answers.
 * @returns What the run reported and how many requests it billed.
 */
async function runEngine(options: EngineRun): Promise<{
  readonly result: EngineRunResult;
  readonly requests: number;
}> {
  const client = scriptedJevClient(options.answers ?? [DECISIVE_ANSWER]);
  const config = parseContradictionEngineConfig({
    LLMWIKI_CONTRADICTION_ENGINE: "1",
    ...(options.multiValued === undefined
      ? {}
      : { LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES: options.multiValued }),
  });
  const result = await runContradictionEngine(
    {
      change: changeFor(options.touched ?? ["activo"]),
      source: fixedEdgeSource(options.edges),
      ...(options.antisymmetric === undefined
        ? {}
        : { antisymmetricRelationshipTypes: options.antisymmetric }),
    },
    { config, client, model: FIXTURE_MODEL },
  );
  return { result, requests: client.requests.length };
}

/**
 * Runs the engine over the reversal pair with the declaration under test.
 *
 * @param options - The type, the declarations and the scripted answer.
 * @returns What the run reported and how many requests it billed.
 */
function runReversal(
  options: { readonly type?: string; readonly multiValued?: string; readonly answers?: readonly JevDecisionResponse[] } = {},
): Promise<{ readonly result: EngineRunResult; readonly requests: number }> {
  return runEngine({
    edges: reversalEdges(options.type ?? DECLARED),
    antisymmetric: [DECLARED],
    ...(options.multiValued === undefined ? {} : { multiValued: options.multiValued }),
    ...(options.answers === undefined ? {} : { answers: options.answers }),
  });
}

/** The announcements a reader and the store read off a decided and an open verdict. */
const DECIDED_EXPLANATION =
  "inverted_ordering: decided by the structural rule inverted_ordering; severity band severe";

/** The open-verdict explanation the model's own answer leaves behind, at the `moderate` band. */
const OPEN_PARTIAL_CONFLICT = classified("partial_conflict", 0.8, "moderate");

/**
 * The candidate keys one run billed, in pass order.
 *
 * @param result - What the run reported.
 * @returns One key per billed evaluation.
 */
function keysOf(result: EngineRunResult): readonly string[] {
  return result.evaluations.map((row) => row.candidate.key);
}

describe("inverted_ordering: the decided verdict (S2)", () => {
  it("classifies a declared antisymmetric reversal as inverted_ordering whatever the model answers", async () => {
    const { result, requests } = await runReversal();

    expect(requests).toBe(1);
    expect(result.assessments).toHaveLength(1);
    expect(result.assessments[0]?.assessment.classification).toBe("inverted_ordering");
    expect(result.assessments[0]?.assessment.recommendation).toBe("human_review");
    expect(result.severity.keptFindings).toBe(1);
  });

  it("names the structural basis in the explanation, and keeps the model's band", async () => {
    const { result } = await runReversal();
    const [finding] = result.assessments;

    expect(finding?.assessment.explanation).toBe(DECIDED_EXPLANATION);
    expect(finding?.assessment.severityBand).toBe("severe");
    expect(finding?.assessment.confidence).toBe(0.9);
  });
});

/**
 * Two edges of the declared type between the given endpoints, in list order.
 *
 * @param first - The first edge's `[from, to]`.
 * @param second - The second edge's `[from, to]`.
 * @returns The two edges, ids `e1` and `e2`.
 */
function twoEdges(
  first: readonly [string, string],
  second: readonly [string, string],
): readonly RelationshipEdge[] {
  return [
    fixtureEdge("e1", DECLARED, first[1], first[0]),
    fixtureEdge("e2", DECLARED, second[1], second[0]),
  ];
}

/**
 * Asserts a pair of edges yields no candidate, no request and no finding.
 *
 * @param edges - The two edges under test.
 */
async function expectNoCandidate(edges: readonly RelationshipEdge[]): Promise<void> {
  const { result, requests } = await runEngine({ edges, antisymmetric: [DECLARED] });

  expect(result.truncation.totalCandidates).toBe(0);
  expect(result.assessments).toEqual([]);
  expect(requests).toBe(0);
}

/** The declaration every probe in this file states: the one antisymmetric type. */
const DECLARED_TYPES = [DECLARED];

describe("inverted_ordering: a self-loop of a declared type is never an inversion (S2)", () => {
  const selfLoops = twoEdges(["activo", "activo"], ["activo", "activo"]);

  it("emits no candidate for two identical self-loop edges of a declared type", async () => {
    await expectNoCandidate(selfLoops);
  });

  it("leaves the guard open, so the model's partial_conflict stands instead of an accusation", async () => {
    const assessment = await assessSemanticConflict(
      {
        claimA: normalizeEdge(selfLoops[0]!, "stack-1"),
        claimB: normalizeEdge(selfLoops[1]!, "stack-1"),
        evidenceIds: [],
        antisymmetricPredicates: [DECLARED],
      },
      { client: scriptedJevClient([OPEN_PARTIAL_CONFLICT]), model: FIXTURE_MODEL },
    );

    expect(assessment.classification).toBe("partial_conflict");
    expect(assessment.explanation).toContain("left open by the guards");
  });
});

describe("inverted_ordering: a distinct-object pair of a declared type is not an inversion (S2)", () => {
  it("never pairs two edges whose SUBJECTS differ, whatever the declaration says", async () => {
    await expectNoCandidate(twoEdges(["obj-a", "activo"], ["obj-b", "activo"]));
  });

  it("leaves one subject's two objects to the model, and is suppressed as multi-valued", async () => {
    const edges = twoEdges(["activo", "obj-a"], ["activo", "obj-b"]);
    const judged = await runEngine({ edges, antisymmetric: DECLARED_TYPES, answers: [OPEN_PARTIAL_CONFLICT] });
    const suppressed = await runEngine({ edges, antisymmetric: DECLARED_TYPES, multiValued: DECLARED });

    expect(judged.result.assessments.map((row) => row.assessment.classification)).toEqual([
      "partial_conflict",
    ]);
    expect(suppressed.requests).toBe(0);
    expect(suppressed.result.suppressedCandidates).toBe(1);
    expect(suppressed.result.assessments).toEqual([]);
  });
});

describe("inverted_ordering: the edge order settles nothing (S2)", () => {
  it("yields the same candidate and verdict whichever edge the source lists first", async () => {
    const forward = await runReversal();
    const backward = await runEngine({
      edges: [...reversalEdges()].reverse(),
      antisymmetric: [DECLARED],
    });

    expect(keysOf(backward.result)).toEqual(keysOf(forward.result));
    expect(backward.result.assessments.map((row) => row.assessment.classification)).toEqual([
      "inverted_ordering",
    ]);
  });

  it("stays inverted_ordering in the reversed order when the type is also multi-valued", async () => {
    const backward = await runEngine({
      edges: [...reversalEdges()].reverse(),
      antisymmetric: [DECLARED],
      multiValued: DECLARED,
    });

    expect(backward.requests).toBe(1);
    expect(backward.result.suppressedCandidates).toBe(0);
    expect(backward.result.assessments.map((row) => row.assessment.classification)).toEqual([
      "inverted_ordering",
    ]);
  });
});

describe("inverted_ordering: no inversion where the declaration does not name one (S2)", () => {
  it("emits no candidate and no finding for a reversal of an undeclared type", async () => {
    const { result, requests } = await runReversal({ type: "PART_OF" });

    expect(result.truncation.totalCandidates).toBe(0);
    expect(requests).toBe(0);
    expect(result.assessments).toEqual([]);
  });
});

describe("inverted_ordering: direction agreement is never an inversion (S2)", () => {
  it("emits no candidate for two same-direction edges of a declared type", async () => {
    await expectNoCandidate(twoEdges(["firma", "activo"], ["firma", "activo"]));
  });
});

describe("inverted_ordering: one candidate per edge-id pair (S2, U2 dedupe)", () => {
  it("bills the force-opposed pair under its own key and the two reversals beside it", async () => {
    const pos = { polarity: "positive", modality: "required" } as const;
    const neg = { polarity: "negative", modality: "required" } as const;
    const edges = [
      { ...fixtureEdge("e1", DECLARED, "firma", "activo"), ...pos },
      { ...fixtureEdge("e2", DECLARED, "firma", "activo"), ...neg },
      fixtureEdge("e3", DECLARED, "activo", "firma"),
    ];
    const answers = [DECISIVE_ANSWER, DECISIVE_ANSWER, DECISIVE_ANSWER];
    const { result, requests } = await runEngine({ edges, antisymmetric: [DECLARED], answers });
    const rows = result.evaluations.filter((row) => row.kind === "edge-pair");

    expect(requests).toBe(3);
    expect(new Set(rows.map((row) => row.candidate.key)).size).toBe(3);
    expect(rows.map((row) => row.assessment.classification)).toEqual([
      "direct_contradiction",
      "inverted_ordering",
      "inverted_ordering",
    ]);
  });
});

describe("inverted_ordering: policy and the reporting floor (S3)", () => {
  it("recommends human_review as the base action, whatever the band and sufficiency", () => {
    const claimA = semanticClaim({ id: "claim-1", subjectId: "activo", predicate: DECLARED, objectId: "firma" });
    const claimB = semanticClaim({
      id: "claim-2",
      subjectId: "firma",
      predicate: DECLARED,
      objectId: "activo",
      provenance: { sourceId: "source-2" },
    });

    const recommendation = recommendSemanticAction({
      classification: "inverted_ordering",
      severityBand: "none",
      sufficiency: 1,
      claimA,
      claimB,
    });

    expect(recommendation).toBe("human_review");
  });

  it("withholds the reversal below the reported-confidence floor and counts the drop", async () => {
    const { result } = await runReversal({
      answers: [classified("compatible", 0.69, "severe")],
    });

    expect(result.assessments).toEqual([]);
    expect(result.severity.droppedFindings).toBe(1);
  });
});

describe("inverted_ordering: the antisymmetric declaration outranks a multi-valued one (S2)", () => {
  it("still yields inverted_ordering when the same type is declared both ways", async () => {
    const { result, requests } = await runReversal({ multiValued: DECLARED });

    expect(requests).toBe(1);
    expect(result.suppressedCandidates).toBe(0);
    expect(result.assessments.map((row) => row.assessment.classification)).toEqual([
      "inverted_ordering",
    ]);
  });
});

describe("the current from\\0type key is unaffected by the guard arm", () => {
  it("keeps the functional pair of the current key as a candidate when the declaration is present", async () => {
    const { result, requests } = await runEngine({
      edges: usagePair(),
      touched: ["ent-ada"],
      antisymmetric: [DECLARED],
      answers: [classified("partial_conflict", 0.8, "moderate")],
    });

    expect(result.truncation.totalCandidates).toBe(1);
    expect(requests).toBe(1);
    expect(result.assessments.map((row) => row.assessment.classification)).toEqual([
      "partial_conflict",
    ]);
  });
});

describe("the multi-valued declaration still suppresses a non-inverted pair", () => {
  it("settles a distinct-object multi-valued pair without a request", async () => {
    const { result, requests } = await runEngine({
      edges: usagePair(),
      touched: ["ent-ada"],
      multiValued: "uses",
    });

    expect(result.suppressedCandidates).toBe(1);
    expect(result.assessments).toEqual([]);
    expect(requests).toBe(0);
  });
});
