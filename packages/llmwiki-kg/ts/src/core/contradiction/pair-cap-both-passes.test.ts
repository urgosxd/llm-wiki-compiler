/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/pair-cap-both-passes.test.ts
 * @description `LLMWIKI_CONTRADICTION_MAX_PAIRS` bounds the NODE pass as well as the
 * edge pass, measured through the engine run a compile actually causes (S3, S16).
 *
 * WHY THIS FILE EXISTS. The variable is named MAX_PAIRS, not MAX_EDGE_PAIRS, and the
 * ceiling it promises is the ceiling on pair candidates one ingest hands the
 * classifier. It only ever reached the edge pass: `runNodePass` called
 * `selectNodeCandidates` without options, so `DEFAULT_MAX_NODE_PAIRS` answered
 * instead and a configured cap of `1` still permitted one edge pair plus up to two
 * hundred node pairs. The operator read `1` and bought `201` decisions.
 *
 * WHY BOTH SIDES ARE ASSERTED, ALWAYS. A cap of `1` alone proves nothing: a node pass
 * that stopped assessing nodes altogether would keep zero and look stricter, and a cap
 * that had become a constant `1` would pass while destroying the default. So the same
 * three-entity corpus is run twice and the ONLY difference is whether the variable is
 * set: `1` keeps one node pair, and an unset variable keeps all six under
 * `DEFAULT_MAX_NODE_PAIRS`. The pre-cap total of six is asserted in both cases, so the
 * cap is visibly the thing that changed and is visibly not the default.
 *
 * The figures, from the formulas rather than from a snapshot: three touched entities
 * of ONE declared class yield `N(N-1)/2 = 3` `node-node` pairs plus `N = 3`
 * `node-ontology` pairs, so `totalCandidates` is `6` before any cap.
 *
 * Every request goes to `ScriptedJevClient`, so nothing here reaches a vendor, and the
 * request list is the billed-attempt count rather than an inference from a result.
 */

import { describe, expect, it } from "vitest";

import {
  FIXTURE_MODEL,
  changeFor,
  contradictionAnswer,
  fixtureNode,
  fixedEdgeSource,
} from "./contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { runContradictionEngine } from "./evaluate.js";
import { DEFAULT_MAX_NODE_PAIRS } from "./node-candidates.js";
import { validateOntology } from "../ontology.js";
import { scriptedJevClient } from "../jev/doubles.js";

/** One declared class, so all three entities are comparable with each other AND with it. */
const ONTOLOGY = validateOntology({ entityTypes: ["Policy"], relationshipTypes: ["cites"] });

/** Three touched entities of that one class: the corpus that yields six node candidates. */
const THREE_POLICIES = [
  fixtureNode("ent-deletion", "borrado", "Policy"),
  fixtureNode("ent-retention", "retención", "Policy"),
  fixtureNode("ent-review", "revisión", "Policy"),
];

/** The change set the compile produced: all three entities touched, and no edge row. */
const CHANGE = changeFor(THREE_POLICIES.map((node) => node.id));

/** `N(N-1)/2 + N` for `N = 3`: three `node-node` pairs and three `node-ontology` pairs. */
const NODE_CANDIDATES = 6;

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

    // Six existed, one was admitted: the cap is the variable's value, and the removed
    // five are reported rather than silently dropped.
    expect(result.nodeTruncation).toEqual({
      maxPairs: 1,
      totalCandidates: NODE_CANDIDATES,
      keptCandidates: 1,
      droppedCandidates: NODE_CANDIDATES - 1,
    });
    expect(result.nodeAssessments).toHaveLength(1);
    // The bill follows the kept pair, which is the whole point of a ceiling.
    expect(decisions).toBe(1);
  });

  it("keeps all six node pairs and bills six decisions when the cap is unset", async () => {
    const { result, decisions } = await runNodePassWith();

    // Bounded by the house default, not by the cap: the same corpus, six kept.
    expect(result.nodeTruncation).toEqual({
      maxPairs: DEFAULT_MAX_NODE_PAIRS,
      totalCandidates: NODE_CANDIDATES,
      keptCandidates: NODE_CANDIDATES,
      droppedCandidates: 0,
    });
    expect(result.nodeAssessments).toHaveLength(NODE_CANDIDATES);
    expect(decisions).toBe(NODE_CANDIDATES);
  });
});
