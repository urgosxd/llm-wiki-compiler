/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/pair-cap-per-pass-boundary.test.ts
 * @description The cap-3 case that tells the per-pass reading of
 * `LLMWIKI_CONTRADICTION_MAX_PAIRS` apart from a total-bound reading of it, at a cap and a
 * node corpus the sibling suite does not use (S3).
 *
 * WHY THIS FILE EXISTS. The two readings answer differently whenever BOTH passes hold
 * candidates: at a cap of `1` the run bills `2` (one per pass) and a total reading bills
 * `1`, which `pair-cap-both-passes.test.ts` already pins — so the cap-1 figure DOES tell
 * the readings apart, and it is not this file that rescues it. What one cap value cannot
 * rule out is a regression that multiplies per pass at some other value, or one that hides
 * because the node corpus is too small for the ceiling to bite: that sibling case holds one
 * edge pair and three node candidates. The corpus here holds SIX edge candidates and 20 node
 * candidates (the class carries a real definition; a bare name yields zero since
 * `odd/tasks/node-pass-cull.md` S2), and the cross-pass case sets the cap at `3`, so the per-pass reading bills `6`
 * (3 edge + 3 node) where a total reading bills `3`, and both passes really are truncated.
 * The assertion is therefore about the SHAPE of the bound, at a second cap, not about a
 * number.
 *
 * The other two cases bound the same claim from the other side: a cap above the whole diff
 * bills everything and drops nothing (`26`), and an unset variable resolves to the single
 * house default in BOTH places THIS FILE reads it — the engine's report and an optionless
 * `selectNodeCandidates` call — which is the one home L12 established.
 *
 * Every request goes to `ScriptedJevClient`, so nothing here reaches a vendor, and the
 * request list is the billed-attempt count rather than an inference from a result.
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
import { DEFAULT_MAX_CANDIDATE_PAIRS } from "./candidates.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { runContradictionEngine } from "./evaluate.js";
import { selectNodeCandidates } from "./node-candidates.js";
import type { NodeClassVocabulary } from "./node-candidates.js";
import { scriptedJevClient } from "../jev/doubles.js";

/**
 * One declared class WITH a real definition, so every entity yields a candidate; a bare
 * name yields zero since `odd/tasks/node-pass-cull.md` S2.
 */
const ONTOLOGY: NodeClassVocabulary = {
  entityTypes: [{ name: "Policy", definition: "a binding rule that mandates or forbids behaviour" }],
  version: "test-1.0.0",
};

/** Twenty touched entities of that class: `20` node-ontology pairs (the node-node family is removed). */
const TWENTY_POLICIES = Array.from({ length: 20 }, (_, index) =>
  fixtureNode(`ent-policy-${String(index).padStart(2, "0")}`, `policy ${String(index)}`, "Policy"),
);

/** The pre-cap node total for twenty same-class nodes. */
const NODE_CANDIDATES = 20;

/** Four `uses` rows from one subject: `C(4,2) = 6` edge candidates pre-cap. */
const EDGE_CANDIDATES = 6;

/** The most calls any case can cause, so a scripted answer is never the reason a case fails. */
const MAX_CALLS = NODE_CANDIDATES + EDGE_CANDIDATES;

/** Both passes at once: the twenty policies, and the subject the four `uses` rows leave from. */
const CHANGE = changeFor(["ent-ada", ...TWENTY_POLICIES.map((node) => node.id)]);

/**
 * The engine configuration with the pair cap as given.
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
 * One engine run over the corpus that satisfies both passes, with what it cost.
 *
 * @param maxPairs - The cap to configure, or `undefined` to leave the variable unset.
 * @returns The run result and the number of billed `decide()` calls it made.
 */
async function runBothPasses(maxPairs?: number) {
  const answers = Array.from({ length: MAX_CALLS }, () => contradictionAnswer());
  const client = scriptedJevClient(answers);
  const result = await runContradictionEngine(
    {
      change: CHANGE,
      source: fixedEdgeSource(fanOutEdges(4)),
      nodes: TWENTY_POLICIES,
      classVocabulary: ONTOLOGY,
    },
    { config: configWith(maxPairs), client, model: FIXTURE_MODEL },
  );
  return { result, decisions: client.requests.length };
}

describe("the ceiling is per pass, not per run (S3)", () => {
  it("bills two ceilings under a cap of three: six calls, not three", async () => {
    const { result, decisions } = await runBothPasses(3);

    // The discriminating figure: per pass 3 + 3 = 6. A total-bound reading would answer 3.
    expect(decisions).toBe(6);
    expect(result.truncation).toMatchObject({ maxPairs: 3, totalCandidates: EDGE_CANDIDATES, keptCandidates: 3 });
    expect(result.nodeTruncation).toEqual({
      maxPairs: 3,
      totalCandidates: NODE_CANDIDATES,
      keptCandidates: 3,
      droppedCandidates: NODE_CANDIDATES - 3,
      droppedByClass: { decidable: 0, undecidable: NODE_CANDIDATES - 3 },
    });
  });

  it("bills the whole diff and drops nothing when the cap is above it", async () => {
    const { result, decisions } = await runBothPasses(500);

    expect(decisions).toBe(MAX_CALLS);
    expect(result.truncation).toEqual({
      maxPairs: 500,
      totalCandidates: EDGE_CANDIDATES,
      keptCandidates: EDGE_CANDIDATES,
      droppedCandidates: 0,
      droppedByClass: { decidable: 0, undecidable: 0 },
    });
    expect(result.nodeTruncation).toEqual({
      maxPairs: 500,
      totalCandidates: NODE_CANDIDATES,
      keptCandidates: NODE_CANDIDATES,
      droppedCandidates: 0,
      droppedByClass: { decidable: 0, undecidable: 0 },
    });
  });

  it("answers the single house default when the variable is unset", async () => {
    const { result } = await runBothPasses();
    const optionless = selectNodeCandidates(TWENTY_POLICIES, CHANGE, ONTOLOGY);

    // One home for the default: the engine's report and an optionless call agree by construction.
    expect(result.nodeTruncation.maxPairs).toBe(DEFAULT_MAX_CANDIDATE_PAIRS);
    expect(optionless.maxPairs).toBe(DEFAULT_MAX_CANDIDATE_PAIRS);
    expect(optionless.totalCandidates).toBe(NODE_CANDIDATES);
  });
});
