/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/node-conflict-rule.test.ts
 * @description T2: node against node — two entities the classifier calls a direct contradiction
 * become exactly ONE `kg.semantic-node-conflict` finding that names both of them.
 *
 * WHY THIS CASE EXISTS. A node pair is a claim pair like any other, so the rule must be a
 * projection of the SAME judgement the edge rule consumes: one severity gate, one finding per
 * judged pair, under its own rule id. What can break silently is the finding's own fields — a node
 * contradiction reported as a relationship finding with a rewritten subject would still be one
 * finding carrying a `HIGH` threat, and no count would notice. The candidate is selected by
 * production's own `selectNodeCandidates`, so the pair compared here is the pair the engine would
 * compare, and the judgement is handed to the rule directly.
 *
 * The per-candidate request COUNT this file used to assert belongs to the engine's budget rather
 * than to this rule, and is pinned where it lives: `evaluate.test.ts` and
 * `evaluate-cardinality.test.ts` count the calls a node pass spends.
 */
import { describe, expect, it } from "vitest";

import { changeFor, contradictionAssessment, fixtureNode } from "./contradiction-test-fixtures.js";
import { selectNodeCandidates } from "./node-candidates.js";
import type { NodeCandidate } from "./node-candidates.js";
import { KG_SEMANTIC_NODE_CONFLICT_RULE, nodeFindingOf } from "../lint/semantic-contradiction.js";

/** Two touched entities of ONE declared class, which is the only pair they can make. */
const TWO_POLICIES = [
  fixtureNode("ent-retention", "retención", "Policy"),
  fixtureNode("ent-deletion", "borrado", "Policy"),
];

/** The change set that makes both entities the neighbourhood. */
const CHANGE = changeFor(["ent-retention", "ent-deletion"]);

/**
 * The one candidate two same-class entities retrieve, selected the way the engine selects it.
 *
 * @returns The node pair.
 */
function candidate(): NodeCandidate {
  const [only] = selectNodeCandidates(TWO_POLICIES, CHANGE).candidates;
  if (only === undefined) throw new Error("the same-class pair produced no candidate");
  return only;
}

describe("node against node: one judged pair, one entity finding (S3)", () => {
  it("reports the contradiction as one entity finding naming both entities", () => {
    const finding = nodeFindingOf({ candidate: candidate(), assessment: contradictionAssessment(0.9) });

    expect(finding.rule).toBe(KG_SEMANTIC_NODE_CONFLICT_RULE);
    expect(finding.class).toBe("entity");
    expect(finding.threat).toBe("HIGH");
    // The row-id order of the pair, which is what makes the subject — and the derived id — stable.
    expect(finding.subject).toBe("'borrado' and 'retención'");
  });
});
