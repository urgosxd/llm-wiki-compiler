/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/node-conflict-rule.test.ts
 * @description T2: node against node — two entities the classifier calls a direct contradiction
 * become exactly ONE `kg.semantic-node-conflict` finding, and every candidate costs exactly one
 * request whether or not it is reported.
 *
 * WHY THIS FILE EXISTS. A node pair is a claim pair like any other, so the rule must be a
 * projection of the SAME assessment the edge rule uses — one engine run, one severity gate, one
 * finding per judged pair. Three facts are pinned one by one, because each can break silently:
 *
 * - the finding's own fields, so a node contradiction is recognizable as an ENTITY finding that
 *   blocks with `HIGH` rather than as a relationship finding with a rewritten subject;
 * - the request COUNT, so "one request per candidate" is a number and not a claim about latency —
 *   a run that asked twice would still report one finding;
 * - the non-contradiction case, where the answer is SPENT and produces nothing: a rule that skipped
 *   the call would look identical in the finding list while billing differently.
 */

import { describe, expect, it } from "vitest";

import {
  changeFor,
  classified,
  contradictionAnswer,
  enabledRuntime,
  fixtureNode,
  fixedEdgeSource,
} from "./contradiction-test-fixtures.js";
import { KG_SEMANTIC_NODE_CONFLICT_RULE, detectSemanticContradictions } from "../lint/semantic-contradiction.js";

/** Two touched entities of ONE declared class, which is the only pair they can make. */
const TWO_POLICIES = [
  fixtureNode("ent-retention", "retención", "Policy"),
  fixtureNode("ent-deletion", "borrado", "Policy"),
];

describe("node against node: one judged pair, one entity finding (S3)", () => {
  it("reports the contradiction as one entity finding naming both entities", async () => {
    const { runtime } = enabledRuntime([contradictionAnswer()]);

    const findings = await detectSemanticContradictions(
      changeFor(["ent-retention", "ent-deletion"]),
      { source: fixedEdgeSource([]), runtime, nodes: TWO_POLICIES },
    );

    expect(findings).toHaveLength(1);
    const [finding] = findings;
    expect(finding?.rule).toBe(KG_SEMANTIC_NODE_CONFLICT_RULE);
    expect(finding?.class).toBe("entity");
    expect(finding?.threat).toBe("HIGH");
    // The row-id order of the pair, which is what makes the subject — and the derived id — stable.
    expect(finding?.subject).toBe("'borrado' and 'retención'");
  });

  it("asks the classifier once for the one candidate it retrieved", async () => {
    const { runtime, client } = enabledRuntime([contradictionAnswer()]);

    await detectSemanticContradictions(changeFor(["ent-retention", "ent-deletion"]), {
      source: fixedEdgeSource([]),
      runtime,
      nodes: TWO_POLICIES,
    });

    expect(client.requests).toHaveLength(1);
  });

  it("reports nothing but still spends the call when the answer is not a contradiction", async () => {
    const { runtime, client } = enabledRuntime([classified("compatible", 0.9)]);

    const findings = await detectSemanticContradictions(
      changeFor(["ent-retention", "ent-deletion"]),
      { source: fixedEdgeSource([]), runtime, nodes: TWO_POLICIES },
    );

    expect(findings).toEqual([]);
    expect(client.requests).toHaveLength(1);
  });
});
