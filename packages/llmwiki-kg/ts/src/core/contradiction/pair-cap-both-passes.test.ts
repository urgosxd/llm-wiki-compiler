/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/pair-cap-both-passes.test.ts
 * @description `LLMWIKI_CONTRADICTION_MAX_PAIRS` bounds the NODE pass as well as the
 * edge pass, measured through the engine run a compile actually causes (S3, S16).
 *
 * WHY THIS FILE EXISTS. The variable is named MAX_PAIRS, not MAX_EDGE_PAIRS, and the
 * ceiling it promises is the ceiling on pair candidates one ingest hands the
 * classifier. It only ever reached the edge pass: `runNodePass` called
 * `selectNodeCandidates` without options, so the module default answered instead and a
 * configured cap of `1` still permitted one edge pair plus up to two hundred node
 * pairs. The operator read `1` and bought `201` decisions.
 *
 * WHY BOTH SIDES ARE ASSERTED, ALWAYS. A cap of `1` alone proves nothing: a node pass
 * that stopped assessing nodes altogether would keep zero and look stricter, and a cap
 * that had become a constant `1` would pass while destroying the default. So the same
 * three-entity corpus is run twice and the ONLY difference is whether the variable is
 * set: `1` keeps one node pair, and an unset variable keeps all three under the single
 * house default `DEFAULT_MAX_CANDIDATE_PAIRS`. The pre-cap total of three is asserted in
 * both cases, so the cap is visibly the thing that changed and is visibly not the
 * default.
 *
 * The figures, from the formulas rather than from a snapshot: three touched entities
 * of ONE declared class yield `N = 3` `node-ontology` pairs, so `totalCandidates` is `3`
 * before any cap. (The `node-node` family, which added `N(N-1)/2 = 3` pairs, was removed by
 * `odd/tasks/node-pass-cull.md` S1.) The class carries a real definition: since
 * `odd/tasks/node-pass-cull.md` S2 a bare type name yields zero `node-ontology`
 * candidates, which would make these cap cases vacuous.
 *
 * Every request goes to `ScriptedJevClient`, so nothing here reaches a vendor, and the
 * request list is the billed-attempt count rather than an inference from a result.
 *
 * The second describe covers the REPORT rather than the selection: a run that judged nothing
 * still states the ceiling it would have applied, and that ceiling is the same resolved value
 * — so a report can never print a number the code did not use.
 */

import { describe, expect, it } from "vitest";

import {
  FIXTURE_MODEL,
  changeFor,
  contradictionAnswer,
  fanOutEdges,
  fixtureNode,
  fixedEdgeSource,
} from "./contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { runContradictionEngine } from "./evaluate.js";
import { DEFAULT_MAX_CANDIDATE_PAIRS } from "./candidates.js";
import type { NodeClassVocabulary } from "./node-candidates.js";
import { scriptedJevClient } from "../jev/doubles.js";

/**
 * One declared class WITH a real definition, so the corpus yields node candidates; a bare
 * name yields zero since `odd/tasks/node-pass-cull.md` S2.
 */
const ONTOLOGY: NodeClassVocabulary = {
  entityTypes: [{ name: "Policy", definition: "a binding rule that mandates or forbids behaviour" }],
  version: "test-1.0.0",
};

/** Three touched entities of that one class: the corpus that yields three node candidates. */
const THREE_POLICIES = [
  fixtureNode("ent-deletion", "borrado", "Policy"),
  fixtureNode("ent-retention", "retención", "Policy"),
  fixtureNode("ent-review", "revisión", "Policy"),
];

/** The change set the compile produced: all three entities touched, and no edge row. */
const CHANGE = changeFor(THREE_POLICIES.map((node) => node.id));

/** A change set that touched nothing, which is one of the two reasons a run judges nothing. */
const NOTHING_TOUCHED = changeFor([]);

/** `N` for `N = 3`: three `node-ontology` pairs (the node-node family is removed). */
const NODE_CANDIDATES = 3;

/**
 * The engine configuration with the switch on and the pair cap as given.
 *
 * @param maxPairs - The cap to configure, or `undefined` to leave the variable unset.
 * @returns The parsed configuration.
 */
function configWith(maxPairs?: number) {
  return parseContradictionEngineConfig({
    LLMWIKI_CONTRADICTION_ENGINE: "1",
    ...(maxPairs === undefined ? {} : { LLMWIKI_CONTRADICTION_MAX_PAIRS: String(maxPairs) }),
  });
}

/**
 * One engine run over the node-only corpus, with what it cost.
 *
 * The edge source is empty on purpose: the question is the NODE pass, and an edge pair
 * would blur the request count into a sum of two passes.
 *
 * @param maxPairs - The cap to configure, or `undefined` to leave the variable unset.
 * @returns The run result and the number of billed `decide()` calls it made.
 */
async function runNodePassWith(maxPairs?: number) {
  const answers = Array.from({ length: NODE_CANDIDATES }, () => contradictionAnswer());
  const client = scriptedJevClient(answers);
  const result = await runContradictionEngine(
    { change: CHANGE, source: fixedEdgeSource([]), nodes: THREE_POLICIES, classVocabulary: ONTOLOGY },
    { config: configWith(maxPairs), client, model: FIXTURE_MODEL },
  );
  return { result, decisions: client.requests.length };
}

describe("the configured pair cap bounds the node pass too (S3, S16)", () => {
  it("keeps one node pair and bills one decision when the cap is one", async () => {
    const { result, decisions } = await runNodePassWith(1);

    // Three existed, one was admitted: the cap is the variable's value, and the removed
    // two are reported rather than silently dropped.
    expect(result.nodeTruncation).toEqual({
      maxPairs: 1,
      totalCandidates: NODE_CANDIDATES,
      keptCandidates: 1,
      droppedCandidates: NODE_CANDIDATES - 1,
      // No node pair is decidable from a declaration on a row, so the node pass attributes its
      // whole drop to the undecidable class rather than leaving it a bare number.
      droppedByClass: { decidable: 0, undecidable: NODE_CANDIDATES - 1 },
    });
    expect(result.nodeAssessments).toHaveLength(1);
    // The bill follows the kept pair, which is the whole point of a ceiling.
    expect(decisions).toBe(1);
  });

  it("keeps all three node pairs and bills three decisions when the cap is unset", async () => {
    const { result, decisions } = await runNodePassWith();

    // Bounded by the house default, not by the cap: the same corpus, three kept.
    expect(result.nodeTruncation).toEqual({
      maxPairs: DEFAULT_MAX_CANDIDATE_PAIRS,
      totalCandidates: NODE_CANDIDATES,
      keptCandidates: NODE_CANDIDATES,
      droppedCandidates: 0,
      droppedByClass: { decidable: 0, undecidable: 0 },
    });
    expect(result.nodeAssessments).toHaveLength(NODE_CANDIDATES);
    expect(decisions).toBe(NODE_CANDIDATES);
  });
});

/**
 * One engine run that judges nothing, with what it cost.
 *
 * Both reasons a run judges nothing reach the same report — the switch is off, or the
 * compile touched no entity — so the caller says which one applies and nothing else
 * changes.
 *
 * @param reason - Which of the two reasons to reproduce.
 * @param maxPairs - The cap to configure, or `undefined` to leave the variable unset.
 * @returns The run result and the number of billed `decide()` calls it made.
 */
async function runJudgingNothing(reason: "switched-off" | "nothing-touched", maxPairs?: number) {
  const client = scriptedJevClient([]);
  const config = configWith(maxPairs);
  const result = await runContradictionEngine(
    { change: reason === "nothing-touched" ? NOTHING_TOUCHED : CHANGE, source: fixedEdgeSource([]) },
    { config: reason === "switched-off" ? { ...config, enabled: false } : config, client, model: FIXTURE_MODEL },
  );
  return { result, decisions: client.requests.length };
}

describe("the ceiling a report states is the one the code resolved (S3, S16)", () => {
  it("states the configured cap in both truncation records when the change touched nothing", async () => {
    const { result, decisions } = await runJudgingNothing("nothing-touched", 1);

    // A report reading 200 under a configured 1 is the same lie the selection path no
    // longer tells: the node record must carry the resolved cap, not a second default.
    expect(result.nodeTruncation).toEqual({
      maxPairs: 1,
      totalCandidates: 0,
      keptCandidates: 0,
      droppedCandidates: 0,
      droppedByClass: { decidable: 0, undecidable: 0 },
    });
    expect(result.truncation.maxPairs).toBe(1);
    expect(decisions).toBe(0);
  });

  it("states the configured cap in both truncation records when the switch is off", async () => {
    const { result, decisions } = await runJudgingNothing("switched-off", 1);

    expect(result.truncation.maxPairs).toBe(1);
    expect(result.nodeTruncation.maxPairs).toBe(1);
    expect(result.assessments).toEqual([]);
    expect(result.nodeAssessments).toEqual([]);
    expect(decisions).toBe(0);
  });
});

/** Twenty touched entities of ONE class: `20` node-ontology pairs (no node-node pair exists). */
const TWENTY_POLICIES = Array.from({ length: 20 }, (_, index) =>
  fixtureNode(`ent-policy-${String(index).padStart(2, "0")}`, `policy ${String(index)}`, "Policy"),
);

/** The pre-cap node total for twenty same-class nodes: `N`. */
const MANY_NODE_CANDIDATES = 20;

/** Both passes at once: the twenty nodes, and the two `uses` rows that make one EDGE pair. */
const BOTH_PASSES_CHANGE = changeFor(["ent-ada", ...TWENTY_POLICIES.map((node) => node.id)]);

/**
 * One engine run over a corpus that satisfies BOTH passes, with what it cost.
 *
 * The script is generous rather than exact: a regression that bills per pass must fail on the
 * COUNT, not on an exhausted script that hides which number was wrong.
 *
 * @param maxPairs - The cap to configure.
 * @returns The run result and the number of billed `decide()` calls it made.
 */
async function runBothPassesWith(maxPairs: number) {
  const answers = Array.from({ length: MANY_NODE_CANDIDATES + 1 }, () => contradictionAnswer());
  const client = scriptedJevClient(answers);
  const result = await runContradictionEngine(
    {
      change: BOTH_PASSES_CHANGE,
      source: fixedEdgeSource(fanOutEdges(2)),
      nodes: TWENTY_POLICIES,
      classVocabulary: ONTOLOGY,
    },
    { config: configWith(maxPairs), client, model: FIXTURE_MODEL },
  );
  return { result, decisions: client.requests.length };
}

describe("the cap bounds the bill ACROSS both passes (S3, S16)", () => {
  it("bills two decisions for a cap of one, one per pass, never a per-pass allowance", async () => {
    const { result, decisions } = await runBothPassesWith(1);

    // The cross-pass figure FIRST, because it is the one no per-pass assertion can prove: a
    // regression that reintroduced a per-pass allowance would not read `2` here.
    expect(decisions).toBe(2);
    // Then each pass's own record: given the configured 1, each kept exactly one of what it held.
    expect(result.truncation).toMatchObject({ maxPairs: 1, keptCandidates: 1 });
    expect(result.nodeTruncation).toEqual({
      maxPairs: 1,
      totalCandidates: MANY_NODE_CANDIDATES,
      keptCandidates: 1,
      droppedCandidates: MANY_NODE_CANDIDATES - 1,
      droppedByClass: { decidable: 0, undecidable: MANY_NODE_CANDIDATES - 1 },
    });
  });
});
